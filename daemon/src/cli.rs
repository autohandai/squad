use crate::analytics::{collect_analytics_snapshot, AnalyticsSnapshot, DEFAULT_ANALYTICS_PORT};
use crate::config::{resolve_config, ConfigOverrides, PartialSquadConfig, SquadConfig};
use crate::daemon::{read_queue_items, QueueResponse, StatusResponse};
use crate::state::{
    default_state_paths, read_daemon_record, read_tray_record, read_web_server_record,
    remove_analytics_record, remove_daemon_record, remove_web_server_record, write_tray_record,
    write_web_server_record, StatePaths, TrayRecord, WebServerRecord, DEFAULT_PORT,
};
use crate::telemetry::{append_telemetry_event, launcher_event};
use anyhow::{anyhow, bail, Context, Result};
use clap::{Parser, Subcommand};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::net::TcpStream;
#[cfg(target_family = "unix")]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use tokio::time::sleep;

/// Only the Node bridge receives the private native pairing environment. Every
/// other runtime helper and sidecar must drop it before process creation.
pub(crate) fn non_bridge_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    command.env_remove("AUTOHAND_SQUAD_NATIVE_GRANT_TOKEN");
    command
}

#[derive(Debug, Parser)]
#[command(name = "squad")]
#[command(about = "Standalone Autohand Squad runtime launcher")]
pub struct SquadCli {
    #[arg(long, global = true)]
    pub host: Option<String>,
    #[arg(long, global = true)]
    pub port: Option<u16>,
    #[arg(long, global = true)]
    pub fixed_port: Option<u16>,
    #[arg(long, global = true)]
    pub open_url: Option<String>,
    #[arg(long, global = true)]
    pub hosted_ui_url: Option<String>,
    #[arg(long, global = true)]
    pub proxy_url: Option<String>,
    #[arg(long, global = true)]
    pub api_gateway_url: Option<String>,
    #[arg(long, global = true)]
    pub api_base_url: Option<String>,
    #[arg(long, global = true)]
    pub api_auth_token: Option<String>,
    #[arg(long, global = true)]
    pub company_secret: Option<String>,
    #[arg(long, global = true)]
    pub update_channel: Option<String>,
    #[arg(long, global = true)]
    pub launch_at_login_policy: Option<String>,
    #[arg(long, global = true)]
    pub telemetry_policy: Option<String>,
    #[arg(long, global = true)]
    pub account_email: Option<String>,
    #[arg(long, global = true)]
    pub plan_state: Option<String>,
    #[command(subcommand)]
    pub command: Option<SquadCommand>,
}

#[derive(Debug, Clone, Subcommand)]
pub enum SquadCommand {
    Start,
    /// Sign in to the Autohand account with the browser device flow.
    Login,
    /// Sign out of the Autohand account (shared with the Autohand CLI).
    Logout,
    Doctor,
    Status,
    Restart,
    /// Stop only services owned by the selected Squad state root.
    Stop,
    Queue,
    Open,
    Config,
    AnalyticsStart {
        #[arg(long, default_value_t = DEFAULT_ANALYTICS_PORT)]
        analytics_port: u16,
    },
    AnalyticsStatus {
        #[arg(long, default_value_t = DEFAULT_ANALYTICS_PORT)]
        analytics_port: u16,
    },
    AnalyticsStop {
        #[arg(long, default_value_t = DEFAULT_ANALYTICS_PORT)]
        analytics_port: u16,
    },
    /// Start Squad as a web server: the bridge and web app on --web-port,
    /// without the desktop window.
    #[command(visible_alias = "server")]
    Serve {
        #[arg(long)]
        server_path: Option<PathBuf>,
        #[arg(long)]
        dev: bool,
        #[arg(long, default_value_t = DEFAULT_PORT)]
        web_port: u16,
    },
    /// Show whether the Squad web server is running.
    #[command(visible_alias = "server-status")]
    ServeStatus {
        #[arg(long, default_value_t = DEFAULT_PORT)]
        web_port: u16,
    },
    /// Stop the Squad web server.
    #[command(visible_alias = "server-stop")]
    ServeStop {
        #[arg(long, default_value_t = DEFAULT_PORT)]
        web_port: u16,
    },
    /// Run the MCP control plane over stdio for Claude Desktop, Cursor or
    /// another MCP client (ADR-0109). Talks to the local bridge only.
    Mcp {
        /// Bridge origin. Defaults to http://<host>:<web-port>; loopback only.
        #[arg(long)]
        bridge: Option<String>,
        #[arg(long, default_value_t = DEFAULT_PORT)]
        web_port: u16,
        /// server.mjs of the runtime whose control plane should run.
        #[arg(long)]
        server_path: Option<PathBuf>,
    },
}

pub const DEFAULT_WEB_PORT: u16 = 19821;
const DEFAULT_READY_TIMEOUT_MS: u64 = 30_000;
const READY_POLL_INTERVAL: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl CommandOutput {
    fn ok(stdout: impl Into<String>) -> Self {
        Self {
            code: 0,
            stdout: stdout.into(),
            stderr: String::new(),
        }
    }

    fn error(stderr: impl Into<String>) -> Self {
        Self {
            code: 1,
            stdout: String::new(),
            stderr: stderr.into(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebShutdownResponse {
    data: Option<WebShutdownData>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebShutdownData {
    stopped_runs: usize,
}

pub async fn run_squad_cli() -> Result<i32> {
    let args = SquadCli::parse();
    let output = run_squad_command(args).await?;
    if !output.stdout.is_empty() {
        print!("{}", output.stdout);
    }
    if !output.stderr.is_empty() {
        eprint!("{}", output.stderr);
    }
    Ok(output.code)
}

pub async fn run_squad_command(args: SquadCli) -> Result<CommandOutput> {
    let paths = default_state_paths();
    run_squad_command_with_paths(args, paths).await
}

pub async fn run_squad_command_with_paths(
    args: SquadCli,
    paths: StatePaths,
) -> Result<CommandOutput> {
    run_squad_command_with_paths_inner(args, paths, true).await
}

pub async fn run_squad_service_command_with_paths(
    args: SquadCli,
    paths: StatePaths,
) -> Result<CommandOutput> {
    run_squad_command_with_paths_inner(args, paths, false).await
}

async fn run_squad_command_with_paths_inner(
    args: SquadCli,
    paths: StatePaths,
    tray_requested: bool,
) -> Result<CommandOutput> {
    paths.ensure()?;
    let overrides = overrides_from_args(&args);
    let config = resolve_config(&paths, overrides.clone())?;
    let command = args.command.unwrap_or(SquadCommand::Open);
    record_launcher_command(&paths, &config, command_name(&command));
    match command {
        SquadCommand::Start => start_stack(&paths, &config, false, tray_requested).await,
        SquadCommand::Login => {
            let output = crate::ui::run_cli_login(paths.clone(), overrides).await?;
            Ok(CommandOutput::ok(output))
        }
        SquadCommand::Logout => {
            let output = crate::ui::run_cli_logout(paths.clone(), overrides).await?;
            Ok(CommandOutput::ok(output))
        }
        SquadCommand::Doctor => doctor(&paths, &config),
        SquadCommand::Status => stack_status(&paths, &config).await,
        SquadCommand::Restart => restart_stack(&paths, &config, tray_requested).await,
        SquadCommand::Stop => stop_stack(&paths, &config).await,
        SquadCommand::Queue => queue(&paths, &config).await,
        SquadCommand::Open => start_stack(&paths, &config, true, tray_requested).await,
        SquadCommand::Config => {
            let mut public = config.clone();
            public.api_auth_token = None;
            public.company_secret = None;
            public.account_email = crate::ownership::read_active_context(&paths)
                .ok()
                .flatten()
                .map(|context| context.actor.email);
            json_output(&public)
        }
        SquadCommand::AnalyticsStart { analytics_port } => {
            analytics_start(&paths, &config, analytics_port).await
        }
        SquadCommand::AnalyticsStatus { analytics_port } => {
            analytics_status(&paths, &config, analytics_port).await
        }
        SquadCommand::AnalyticsStop { analytics_port } => {
            analytics_stop(&paths, &config, analytics_port).await
        }
        SquadCommand::Serve {
            server_path,
            dev,
            web_port,
        } => serve(&paths, &config, server_path, dev, web_port).await,
        SquadCommand::ServeStatus { web_port } => serve_status(&paths, &config, web_port).await,
        SquadCommand::ServeStop { web_port } => serve_stop(&paths, &config, web_port).await,
        SquadCommand::Mcp {
            bridge,
            web_port,
            server_path,
        } => mcp(&paths, &config, bridge, web_port, server_path),
    }
}

fn overrides_from_args(args: &SquadCli) -> ConfigOverrides {
    PartialSquadConfig {
        host: args.host.clone(),
        port: args.port,
        fixed_port: args.fixed_port,
        open_url: args.open_url.clone(),
        hosted_ui_url: args.hosted_ui_url.clone(),
        proxy_url: args.proxy_url.clone(),
        api_gateway_url: args.api_gateway_url.clone(),
        api_base_url: args.api_base_url.clone(),
        api_auth_token: args.api_auth_token.clone(),
        company_secret: args.company_secret.clone(),
        update_channel: args.update_channel.clone(),
        launch_at_login_policy: args.launch_at_login_policy.clone(),
        telemetry_policy: args.telemetry_policy.clone(),
        account_email: args.account_email.clone(),
        plan_state: args.plan_state.clone(),
    }
}

fn command_name(command: &SquadCommand) -> &'static str {
    match command {
        SquadCommand::Start => "start",
        SquadCommand::Login => "login",
        SquadCommand::Logout => "logout",
        SquadCommand::Doctor => "doctor",
        SquadCommand::Status => "status",
        SquadCommand::Restart => "restart",
        SquadCommand::Stop => "stop",
        SquadCommand::Queue => "queue",
        SquadCommand::Open => "open",
        SquadCommand::Config => "config",
        SquadCommand::AnalyticsStart { .. } => "analytics-start",
        SquadCommand::AnalyticsStatus { .. } => "analytics-status",
        SquadCommand::AnalyticsStop { .. } => "analytics-stop",
        SquadCommand::Serve { .. } => "serve",
        SquadCommand::ServeStatus { .. } => "serve-status",
        SquadCommand::ServeStop { .. } => "serve-stop",
        SquadCommand::Mcp { .. } => "mcp",
    }
}

fn record_launcher_command(paths: &StatePaths, config: &SquadConfig, command: &str) {
    if config.telemetry_enabled() {
        let _ = append_telemetry_event(
            paths,
            launcher_event(
                format!("launcher.{command}"),
                Some(json!({
                    "command": command,
                    "openUrl": &config.open_url,
                    "host": &config.host,
                    "port": config.port
                })),
            ),
        );
    }
}

async fn start_stack(
    paths: &StatePaths,
    config: &SquadConfig,
    open_requested: bool,
    tray_requested: bool,
) -> Result<CommandOutput> {
    let startup = crate::startup_ports::prepare_desktop_startup(paths, config)?;
    start_stack_with_analytics_port(
        paths,
        &startup.config,
        open_requested,
        tray_requested,
        startup.analytics_port,
    )
    .await
}

async fn start_stack_with_analytics_port(
    paths: &StatePaths,
    config: &SquadConfig,
    open_requested: bool,
    tray_requested: bool,
    analytics_port: u16,
) -> Result<CommandOutput> {
    let web_port = web_port_from_open_url(&config.open_url).unwrap_or(DEFAULT_WEB_PORT);
    let daemon_config = stack_daemon_config(config, Some(web_port));
    let mut code = 0;
    let mut output = Vec::new();

    // An older daemon still running (an update that couldn't stop it, a copy
    // dragged over a running app) has no key socket, so this app couldn't
    // save. When this build can hand out keys, replace it (ADR-0305).
    #[cfg(target_os = "macos")]
    if fetch_status(&daemon_config).await.is_ok()
        && !crate::owner_keys::socket_path(&paths.root).exists()
        && crate::owner_keys::peer_requirement().is_some()
    {
        // The old daemon finishes its own running work before it exits
        // (stop waits for it); wait a minute, and if it is still finishing,
        // say so where the window will read it instead of cutting it short.
        let _ = stop(paths, &daemon_config).await;
        let mut waited = 0;
        while waited < 60 && fetch_status(&daemon_config).await.is_ok() {
            sleep(Duration::from_secs(1)).await;
            waited += 1;
        }
        if fetch_status(&daemon_config).await.is_ok() {
            let _ = std::fs::write(
                crate::owner_keys::handover_path(&paths.root),
                serde_json::json!({ "reason": crate::owner_keys::HANDOVER_REASON, "since": crate::state::now_string() }).to_string(),
            );
        }
    }
    for result in [
        start(paths, &daemon_config).await?,
        analytics_start(paths, &daemon_config, analytics_port).await?,
    ] {
        if result.code != 0 {
            code = result.code;
        }
        output.push(result.stdout);
        output.push(result.stderr);
    }

    if is_local_open_url(&config.open_url) {
        let result = serve(paths, config, None, false, web_port).await?;
        if result.code != 0 {
            code = result.code;
        }
        output.push(result.stdout);
        output.push(result.stderr);
    }

    if tray_requested {
        match spawn_tray(paths, &daemon_config, &config.open_url) {
            Ok(Some(message)) => output.push(message),
            Ok(None) => {}
            Err(error) => {
                code = 1;
                output.push(format!("Autohand Squad tray did not start: {error:#}\n"));
            }
        }
    }

    if open_requested {
        match open_url(&config.open_url) {
            Ok(()) => output.push(format!("Opened {}\n", config.open_url)),
            Err(error) => {
                code = 1;
                output.push(format!("Could not open {}: {error:#}\n", config.open_url));
            }
        }
    }

    Ok(CommandOutput {
        code,
        stdout: output
            .into_iter()
            .filter(|item| !item.is_empty())
            .collect::<String>(),
        stderr: String::new(),
    })
}

async fn stack_status(paths: &StatePaths, config: &SquadConfig) -> Result<CommandOutput> {
    let context = crate::ownership::read_active_context(paths)?;
    let web_port = web_port_from_open_url(&config.open_url).unwrap_or(DEFAULT_WEB_PORT);
    let daemon_config =
        daemon_config_from_record(paths, &stack_daemon_config(config, Some(web_port)));
    let daemon = context.as_ref().and_then(|context| {
        local_json_request_for_context::<StatusResponse>(
            &daemon_config,
            context,
            "GET",
            "/status",
            None,
        )
        .ok()
    });
    let analytics_port = crate::startup_ports::analytics_port_for(paths, &config.host);
    let analytics_running = analytics_is_ready(&daemon_config, analytics_port);
    let analytics = post_to_with_context::<AnalyticsSnapshot>(
        &daemon_config.host,
        analytics_port,
        "GET",
        "/metrics",
        None,
        context.as_ref().map(|context| context.generation.as_str()),
    )
    .ok();
    let web = if is_local_open_url(&config.open_url) {
        post_to_with_context::<serde_json::Value>(
            &config.host,
            web_port,
            "GET",
            "/api/runtime",
            None,
            context.as_ref().map(|context| context.generation.as_str()),
        )
        .ok()
    } else {
        None
    };
    let tray = read_tray_record(paths)?.map(|record| {
        json!({
            "pid": record.pid,
            "host": record.host,
            "daemonPort": record.daemon_port,
            "openUrl": record.open_url,
            "running": process_is_running(record.pid),
            "startedAt": record.started_at
        })
    });

    if context
        .as_ref()
        .is_some_and(|context| !crate::ownership::still_current(paths, context))
    {
        bail!("The selected Squad changed. Run the command again.");
    }
    json_output(&json!({
        "success": true,
        "openUrl": config.open_url,
        "web": {
            "url": if is_local_open_url(&config.open_url) { Some(format!("http://{}:{web_port}", config.host)) } else { None },
            "running": web.is_some(),
            "runtime": web
        },
        "daemon": {
            "url": daemon_config.base_url(),
            "running": daemon.is_some(),
            "status": daemon
        },
        "analytics": {
            "url": format!("http://{}:{}", daemon_config.host, analytics_port),
            "running": analytics_running,
            "snapshot": analytics
        },
        "tray": tray
    }))
}

async fn restart_stack(
    paths: &StatePaths,
    config: &SquadConfig,
    tray_requested: bool,
) -> Result<CommandOutput> {
    let stop_output = stop_stack(paths, config).await?;
    let start_output = start_stack(paths, config, false, tray_requested).await?;
    Ok(CommandOutput {
        code: stop_output.code.max(start_output.code),
        stdout: format!("{}{}", stop_output.stdout, start_output.stdout),
        stderr: format!("{}{}", stop_output.stderr, start_output.stderr),
    })
}

async fn stop_stack(paths: &StatePaths, config: &SquadConfig) -> Result<CommandOutput> {
    let web_port = read_web_server_record(paths)
        .ok()
        .flatten()
        .filter(|record| record.host == config.host)
        .map(|record| record.port)
        .unwrap_or_else(|| web_port_for(config));
    let daemon_config =
        daemon_config_from_record(paths, &stack_daemon_config(config, Some(web_port)));
    let mut code = 0;
    let mut output = Vec::new();

    if is_local_open_url(&config.open_url) {
        let result = serve_stop(paths, config, web_port).await?;
        if result.code != 0 {
            code = result.code;
        }
        output.push(result.stdout);
        output.push(result.stderr);
    }

    // The selected bridge shuts down its own tracked sessions and children.
    // A process name or a shared member home cannot prove instance ownership.
    // Never sweep other Squad instances after this root-scoped shutdown.

    let analytics_port = crate::startup_ports::analytics_port_for(paths, &config.host);
    for result in [
        analytics_stop(paths, &daemon_config, analytics_port).await?,
        stop(paths, &daemon_config).await?,
    ] {
        if result.code != 0 {
            code = result.code;
        }
        output.push(result.stdout);
        output.push(result.stderr);
    }

    Ok(CommandOutput {
        code,
        stdout: output
            .into_iter()
            .filter(|item| !item.is_empty())
            .collect::<String>(),
        stderr: String::new(),
    })
}

async fn start(paths: &StatePaths, config: &SquadConfig) -> Result<CommandOutput> {
    if let Ok(status) = fetch_status(config).await {
        return Ok(CommandOutput::ok(format!(
            "Autohand Squad is already running at {}\nqueue: {}\n",
            status.url, status.queue_depth
        )));
    }

    let daemon = locate_daemon_binary(paths)?;
    spawn_daemon(paths, config, &daemon)?;
    if let Some(status) =
        wait_until(|| fetch_status_blocking(config).ok(), readiness_timeout()).await
    {
        return Ok(CommandOutput::ok(format!(
            "Autohand Squad started at {}\nstate: {}\n",
            status.url,
            paths.root.display()
        )));
    }

    Ok(CommandOutput::error(format!(
        "Autohand Squad daemon did not become ready. Logs: {}\n",
        paths.server_log.display()
    )))
}

async fn stop(paths: &StatePaths, config: &SquadConfig) -> Result<CommandOutput> {
    if !crate::startup_ports::own_daemon(paths, config, config.port)
        && crate::startup_ports::owned_daemon(paths, config).is_none()
    {
        return Ok(CommandOutput::ok(
            "No verified Squad daemon is running at this address; no process was stopped.\n",
        ));
    }
    match post_lifecycle(config, "/stop").await {
        Ok(message) => Ok(CommandOutput::ok(format!("{}\n", message.message))),
        Err(_) => {
            if let Ok(Some(record)) = read_daemon_record(paths) {
                if record.host == config.host && record.port == config.port {
                    if crate::startup_ports::owned_daemon(paths, config) == Some(record.pid)
                        && terminate_process(record.pid)
                    {
                        let _ = remove_daemon_record(paths);
                        return Ok(CommandOutput::ok("Autohand Squad daemon stopped\n"));
                    }
                    if !process_is_running(record.pid) {
                        let _ = remove_daemon_record(paths);
                    }
                }
            }
            Ok(CommandOutput::ok(
                "Autohand Squad daemon is already stopped\n",
            ))
        }
    }
}

async fn queue(paths: &StatePaths, _config: &SquadConfig) -> Result<CommandOutput> {
    let context = crate::ownership::read_active_context(paths)?;
    let items = context
        .as_ref()
        .map(|context| read_queue_items(&context.data_paths))
        .transpose()?
        .unwrap_or_default();
    if context
        .as_ref()
        .is_some_and(|context| !crate::ownership::still_current(paths, context))
    {
        bail!("The selected Squad changed. Run the command again.");
    }
    json_output(&QueueResponse {
        success: true,
        items,
    })
}

async fn analytics_start(
    paths: &StatePaths,
    config: &SquadConfig,
    analytics_port: u16,
) -> Result<CommandOutput> {
    if analytics_is_ready(config, analytics_port) {
        return Ok(CommandOutput::ok(format!(
            "Autohand Squad analytics is already running at http://{}:{}\n",
            config.host, analytics_port
        )));
    }

    let analytics = locate_analytics_binary(paths)?;
    spawn_analytics(paths, config, analytics_port, &analytics)?;
    if wait_until(
        || analytics_is_ready(config, analytics_port).then_some(()),
        readiness_timeout(),
    )
    .await
    .is_some()
    {
        return Ok(CommandOutput::ok(format!(
            "Autohand Squad analytics started at http://{}:{}\n",
            config.host, analytics_port
        )));
    }

    Ok(CommandOutput::error(format!(
        "Autohand Squad analytics did not become ready. Logs: {}\n",
        paths.analytics_log.display()
    )))
}

async fn analytics_status(
    paths: &StatePaths,
    config: &SquadConfig,
    analytics_port: u16,
) -> Result<CommandOutput> {
    match fetch_analytics(config, analytics_port).await {
        Ok(snapshot) => json_output(&snapshot),
        Err(error) => {
            let snapshot = collect_analytics_snapshot(paths, "squad-cli-fallback");
            Ok(CommandOutput {
                code: 1,
                stdout: format!("{}\n", serde_json::to_string_pretty(&snapshot)?),
                stderr: format!(
                    "Autohand Squad analytics is not responding at http://{}:{}: {}\n",
                    config.host, analytics_port, error
                ),
            })
        }
    }
}

async fn analytics_stop(
    paths: &StatePaths,
    config: &SquadConfig,
    analytics_port: u16,
) -> Result<CommandOutput> {
    if !crate::startup_ports::own_analytics(paths, config, analytics_port)
        && crate::startup_ports::owned_analytics(paths, config, analytics_port).is_none()
    {
        return Ok(CommandOutput::ok("No verified Squad analytics service is running at this address; no process was stopped.\n"));
    }
    if post_to::<serde_json::Value>(
        config.host.as_str(),
        analytics_port,
        "POST",
        "/stop",
        Some(""),
    )
    .is_ok()
    {
        for _ in 0..30 {
            if !analytics_is_ready(config, analytics_port) {
                let _ = remove_analytics_record(paths);
                return Ok(CommandOutput::ok("Autohand Squad analytics stopped\n"));
            }
            sleep(Duration::from_millis(100)).await;
        }
    }

    if let Ok(Some(record)) = crate::state::read_analytics_record(paths) {
        if record.host == config.host
            && record.port == analytics_port
            && crate::startup_ports::owned_analytics(paths, config, analytics_port)
                == Some(record.pid)
            && terminate_process(record.pid)
        {
            let _ = remove_analytics_record(paths);
            return Ok(CommandOutput::ok("Autohand Squad analytics stopped\n"));
        }
        if record.host == config.host
            && record.port == analytics_port
            && !process_is_running(record.pid)
        {
            let _ = remove_analytics_record(paths);
        }
    }

    Ok(CommandOutput::ok(
        "Autohand Squad analytics is already stopped\n",
    ))
}

async fn serve(
    paths: &StatePaths,
    config: &SquadConfig,
    server_path: Option<PathBuf>,
    dev: bool,
    web_port: u16,
) -> Result<CommandOutput> {
    crate::startup_ports::require_owned_web_protocol(paths, config.host.as_str(), web_port)?;
    // A running bridge without keys goes to the daemon, which restarts it
    // with them; one with keys, or with no daemon to give them, stays.
    #[cfg(unix)]
    let keyless = web_runtime_is_ready(config.host.as_str(), web_port)
        && server_path.is_none()
        && web_port == web_port_for(config)
        && web_gate(config.host.as_str(), web_port).as_deref() != Some("enforce")
        && crate::owner_keys::socket_path(&paths.root).exists()
        && crate::owner_keys::start_bridge(&paths.root, dev).is_ok();
    #[cfg(not(unix))]
    let keyless = false;
    if keyless && wait_for_web_runtime(config.host.as_str(), web_port, readiness_timeout()).await {
        return Ok(CommandOutput::ok(format!(
            "Autohand Squad web server restarted with its keys at http://{}:{}\n",
            config.host, web_port
        )));
    }
    if web_runtime_is_ready(config.host.as_str(), web_port) {
        if !crate::startup_ports::own_web(paths, config.host.as_str(), web_port) {
            bail!("Another Squad data folder owns this web address. Choose another port or close that instance; it was left running.");
        }
        return Ok(CommandOutput::ok(format!(
            "Autohand Squad web server is already running at http://{}:{}\n",
            config.host, web_port
        )));
    }

    let explicit_server = server_path.clone();
    let server_path = locate_web_server(paths, server_path)?;
    if !dev {
        let dist_index = server_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("dist")
            .join("index.html");
        if !dist_index.exists() {
            return Ok(CommandOutput::error(format!(
                "Autohand Squad web build was not found at {}. Build the app once, or run `squad serve --dev`.\n",
                dist_index.display()
            )));
        }
    }
    // The daemon starts its own bridge with Squad's keys (ADR-0305). Without a
    // daemon that can (an older one, another platform, a pinned server path)
    // the bridge starts here without keys, as before.
    #[cfg(unix)]
    let started_by_daemon = explicit_server.is_none() && web_port == web_port_for(config) && {
        // A daemon that just started may not be listening yet: give it a
        // moment rather than start a bridge it can't hand its keys to.
        let daemon_alive = read_daemon_record(paths)
            .ok()
            .flatten()
            .is_some_and(|record| process_is_running(record.pid));
        let mut attempt = 0;
        loop {
            match crate::owner_keys::start_bridge(&paths.root, dev) {
                Ok(()) => break true,
                Err(_)
                    if daemon_alive
                        && attempt < 15
                        && crate::owner_keys::socket_path(&paths.root).exists() =>
                {
                    break false
                }
                Err(_) if daemon_alive && attempt < 15 => {
                    attempt += 1;
                    std::thread::sleep(Duration::from_millis(200));
                }
                Err(_) => break false,
            }
        }
    };
    #[cfg(not(unix))]
    let started_by_daemon = false;
    if !started_by_daemon {
        spawn_web_server(paths, config, &server_path, dev, web_port)?;
    }
    if wait_for_web_runtime(config.host.as_str(), web_port, readiness_timeout()).await {
        return Ok(CommandOutput::ok(format!(
            "Autohand Squad web server started at http://{}:{}\n",
            config.host, web_port
        )));
    }

    Ok(CommandOutput::error(format!(
        "Autohand Squad web server did not become ready. Logs: {}\n",
        paths.web_server_log.display()
    )))
}

/// `squad mcp`: hand the terminal to the bundled Node control plane. The script
/// ships beside server.mjs in every runtime layout (source checkout, staged
/// desktop runtime, portable archive), so it is resolved from the same place
/// as the web server. The Node entry refuses a non-loopback bridge itself.
fn mcp(
    paths: &StatePaths,
    config: &SquadConfig,
    bridge: Option<String>,
    web_port: u16,
    server_path: Option<PathBuf>,
) -> Result<CommandOutput> {
    let server_path = locate_web_server(paths, server_path)?;
    let server_dir = server_path.parent().unwrap_or_else(|| Path::new("."));
    let script = server_dir
        .join("server")
        .join("control-plane")
        .join("mcp-server.mjs");
    if !script.exists() {
        return Ok(CommandOutput::error(format!(
            "The control plane entry was not found at {}. Reinstall Autohand Squad or run `bun run mcp` from the source checkout.\n",
            script.display()
        )));
    }
    let bridge = bridge.unwrap_or_else(|| format!("http://{}:{}", config.host, web_port));
    let node_runtime = locate_node_runtime()?;
    let mut command = non_bridge_command(&node_runtime);
    command
        .arg(&script)
        .arg("--bridge")
        .arg(&bridge)
        .current_dir(server_dir)
        .env("AUTOHAND_SQUAD_HOME", &paths.root)
        .env("PATH", gui_path_env())
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    #[cfg(target_family = "unix")]
    {
        // exec never returns on success: the MCP client owns this process.
        let error = command.exec();
        Err(anyhow!(
            "start {} {}: {error}",
            node_runtime.display(),
            script.display()
        ))
    }
    #[cfg(not(target_family = "unix"))]
    {
        let status = command
            .status()
            .with_context(|| format!("start {} {}", node_runtime.display(), script.display()))?;
        Ok(CommandOutput {
            code: status.code().unwrap_or(1),
            stdout: String::new(),
            stderr: String::new(),
        })
    }
}

async fn serve_status(
    paths: &StatePaths,
    config: &SquadConfig,
    web_port: u16,
) -> Result<CommandOutput> {
    match fetch_web_runtime(config.host.as_str(), web_port) {
        Ok(runtime) => json_output(&runtime),
        Err(_) => {
            let record = read_web_server_record(paths)?;
            let message = match record {
                Some(record) if record.port == web_port && record.host == config.host => format!(
                    "Autohand Squad web server is not responding at http://{}:{}. Last server pid: {}\n",
                    config.host, web_port, record.pid
                ),
                None => format!(
                    "Autohand Squad web server is not running at http://{}:{}\n",
                    config.host, web_port
                ),
                Some(_) => format!(
                    "Autohand Squad web server is not running at http://{}:{}\n",
                    config.host, web_port
                ),
            };
            Ok(CommandOutput::error(message))
        }
    }
}

async fn serve_stop(
    paths: &StatePaths,
    config: &SquadConfig,
    web_port: u16,
) -> Result<CommandOutput> {
    if let Ok(health) =
        post_to::<serde_json::Value>(&config.host, web_port, "GET", "/api/health", None)
    {
        if health["ownership"] == 1
            && health["service"] == "autohand-squad-bridge"
            && health["stateDir"]
                .as_str()
                .is_some_and(|root| Path::new(root) == paths.root)
        {
            // Protocol 1 must prove its own drain. Never fall back to killing
            // a PID after a rejected or uncertain machine-control request.
            return stop_owned_broker(paths, &config.host, web_port, &health).await;
        }
    }
    if !crate::startup_ports::own_web(paths, &config.host, web_port)
        && crate::startup_ports::owned_web(paths, config, web_port).is_none()
    {
        return Ok(CommandOutput::ok(
            "No verified Squad bridge is running at this address; no process was stopped.\n",
        ));
    }
    if let Ok(response) = post_to::<WebShutdownResponse>(
        config.host.as_str(),
        web_port,
        "POST",
        "/api/shutdown",
        Some(""),
    ) {
        let stopped_runs = response.data.map(|data| data.stopped_runs).unwrap_or(0);
        if wait_for_web_stop(config.host.as_str(), web_port).await {
            let _ = remove_web_server_record(paths);
            return Ok(CommandOutput::ok(format!(
                "Autohand Squad web server stopped at http://{}:{}\nAutohand Squad managed web runs stopped: {}\n",
                config.host, web_port, stopped_runs
            )));
        }
    }

    if let Ok(Some(record)) = read_web_server_record(paths) {
        if record.host == config.host
            && record.port == web_port
            && crate::startup_ports::owned_web(paths, config, web_port) == Some(record.pid)
            && terminate_process(record.pid)
        {
            let _ = wait_for_web_stop(config.host.as_str(), web_port).await;
            let _ = remove_web_server_record(paths);
            return Ok(CommandOutput::ok(format!(
                "Autohand Squad web server stopped at http://{}:{}\n",
                config.host, web_port
            )));
        }
    }

    match fetch_web_runtime(config.host.as_str(), web_port) {
        Ok(runtime) if is_squad_web_runtime(&runtime) => {
            if terminate_squad_web_listener(web_port) {
                if wait_for_web_stop(config.host.as_str(), web_port).await {
                    let _ = remove_web_server_record(paths);
                    return Ok(CommandOutput::ok(format!(
                        "Autohand Squad web server stopped at http://{}:{}\n",
                        config.host, web_port
                    )));
                }
            }
        }
        Ok(_) => {}
        Err(_) => {
            let _ = remove_web_server_record(paths);
            return Ok(CommandOutput::ok(
                "Autohand Squad web server is already stopped\n",
            ));
        }
    }

    if fetch_web_runtime(config.host.as_str(), web_port).is_err() {
        let _ = remove_web_server_record(paths);
        return Ok(CommandOutput::ok(
            "Autohand Squad web server is already stopped\n",
        ));
    }

    Ok(CommandOutput::error(format!(
        "Autohand Squad web server is still responding at http://{}:{} but no managed pid was found\n",
        config.host, web_port
    )))
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct BrokerControl {
    version: u8,
    broker_id: String,
    token: String,
}

async fn stop_owned_broker(
    paths: &StatePaths,
    host: &str,
    port: u16,
    health: &serde_json::Value,
) -> Result<CommandOutput> {
    if host != "localhost"
        && !host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback())
    {
        bail!("Owned Squad shutdown requires a loopback address");
    }
    let control_path = paths.root.join("ownership-control.json");
    let control: BrokerControl = crate::ownership::read_private_json(&control_path, 4096)?;
    if control.version != 1
        || health["brokerId"].as_str() != Some(control.broker_id.as_str())
        || control.token.len() != 64
        || !control
            .token
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        bail!("Squad's local service changed; no process was stopped");
    }
    let pid = health["pid"]
        .as_u64()
        .filter(|pid| *pid > 0 && *pid <= u32::MAX as u64)
        .ok_or_else(|| anyhow!("Invalid Squad broker identity"))?;
    let started_at = health["startedAt"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow!("Invalid Squad broker start identity"))?;
    let before = read_web_server_record(paths)?;
    let address = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.into()
    };
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(60))
        .build()?;
    let response = client
        .post(format!("http://{address}:{port}/api/shutdown"))
        .header("x-squad-ownership-control", &control.token)
        .header("connection", "close")
        .json(&json!({"version":1,"brokerId":control.broker_id,"pid":pid,"startedAt":started_at}))
        .send()
        .await?;
    if !response.status().is_success() {
        bail!("Squad did not authorize or finish its service drain; no process was force-stopped");
    }
    let ack: serde_json::Value = response.json().await?;
    if ack["success"] != true
        || ack["drained"] != true
        || ack["brokerId"].as_str() != Some(control.broker_id.as_str())
        || ack["pid"].as_u64() != Some(pid)
        || ack["startedAt"].as_str() != Some(started_at)
    {
        bail!("Squad did not prove that this service finished draining");
    }
    let mut stopped = false;
    for _ in 0..60 {
        if let Ok(Err(error)) = tokio::time::timeout(
            Duration::from_millis(300),
            tokio::net::TcpStream::connect((host, port)),
        )
        .await
        {
            if error.kind() == std::io::ErrorKind::ConnectionRefused {
                stopped = true;
                break;
            }
        }
        sleep(Duration::from_millis(100)).await;
    }
    let current: BrokerControl = crate::ownership::read_private_json(&control_path, 4096)?;
    if !stopped || current != control {
        bail!(
            "Squad's listener did not stop, or another service replaced it; records were preserved"
        );
    }
    if let (Some(before), Some(current)) = (before, read_web_server_record(paths)?) {
        if before.pid == pid as u32
            && before.host == host
            && before.port == port
            && current.pid == before.pid
            && current.host == before.host
            && current.port == before.port
            && current.started_at == before.started_at
            && current.server_path == before.server_path
        {
            remove_web_server_record(paths)?;
        }
    }
    Ok(CommandOutput::ok(format!(
        "Autohand Squad service drained and stopped at http://{address}:{port}\n"
    )))
}

async fn fetch_status(config: &SquadConfig) -> Result<StatusResponse> {
    fetch_status_blocking(config)
}

pub(crate) fn fetch_status_blocking(config: &SquadConfig) -> Result<StatusResponse> {
    local_json_request(config, "GET", "/status", None)
}

/// Readiness window for daemon, analytics, and web startup. Cold machines
/// (especially Windows with the bundled Node runtime) regularly exceed the
/// old five-second window; the desktop entry point must not report failure
/// while the service is still coming up.
pub fn readiness_timeout() -> Duration {
    std::env::var("AUTOHAND_SQUAD_READY_TIMEOUT_MS")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value >= 1_000)
        .map(Duration::from_millis)
        .unwrap_or(Duration::from_millis(DEFAULT_READY_TIMEOUT_MS))
}

async fn wait_until<T>(mut probe: impl FnMut() -> Option<T>, timeout: Duration) -> Option<T> {
    let started = std::time::Instant::now();
    loop {
        if let Some(value) = probe() {
            return Some(value);
        }
        if started.elapsed() >= timeout {
            return None;
        }
        sleep(READY_POLL_INTERVAL).await;
    }
}

pub async fn wait_for_web_runtime(host: &str, web_port: u16, timeout: Duration) -> bool {
    wait_until(
        || web_runtime_is_ready(host, web_port).then_some(()),
        timeout,
    )
    .await
    .is_some()
}

/// Start the daemon, analytics, and web server without opening a browser or
/// spawning a tray. Used by the desktop entry point after preflight.
pub async fn start_services(paths: &StatePaths, config: &SquadConfig) -> Result<CommandOutput> {
    start_stack(paths, config, false, false).await
}

pub(crate) async fn start_services_with_analytics_port(
    paths: &StatePaths,
    config: &SquadConfig,
    analytics_port: u16,
) -> Result<CommandOutput> {
    start_stack_with_analytics_port(paths, config, false, false, analytics_port).await
}

pub fn web_port_for(config: &SquadConfig) -> u16 {
    web_port_from_open_url(&config.open_url).unwrap_or(DEFAULT_WEB_PORT)
}

fn doctor(paths: &StatePaths, config: &SquadConfig) -> Result<CommandOutput> {
    let report = crate::preflight::run_preflight(paths, config);
    let text = format!("{}\n", serde_json::to_string_pretty(&report)?);
    Ok(CommandOutput {
        code: if report.ok { 0 } else { 1 },
        stdout: text,
        stderr: String::new(),
    })
}

async fn post_lifecycle(
    config: &SquadConfig,
    path: &str,
) -> Result<crate::daemon::LifecycleResponse> {
    local_json_request(config, "POST", path, Some(""))
}

pub(crate) fn local_json_request<T>(
    config: &SquadConfig,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<T>
where
    T: DeserializeOwned,
{
    post_to(config.host.as_str(), config.port, method, path, body)
}

/// Use the caller's captured account lease; never recapture a different account.
pub(crate) fn local_json_request_for_context<T>(
    config: &SquadConfig,
    context: &crate::ownership::OwnedContext,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<T>
where
    T: DeserializeOwned,
{
    post_to_with_context(
        config.host.as_str(),
        config.port,
        method,
        path,
        body,
        Some(&context.generation),
    )
}

pub(crate) fn post_to<T>(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<T>
where
    T: DeserializeOwned,
{
    post_to_with_context(host, port, method, path, body, None)
}

fn post_to_with_context<T>(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    body: Option<&str>,
    generation: Option<&str>,
) -> Result<T>
where
    T: DeserializeOwned,
{
    if generation.is_some()
        && host != "localhost"
        && !host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback())
    {
        bail!("Private Squad requests require a loopback address");
    }
    let context_header = match generation {
        Some(value)
            if !value.is_empty()
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-') =>
        {
            format!("X-Squad-Context: {value}\r\n")
        }
        Some(_) => bail!("Invalid Squad context generation"),
        None => String::new(),
    };
    let mut stream = TcpStream::connect((host, port))
        .with_context(|| format!("connect http://{host}:{port}"))?;
    stream.set_read_timeout(Some(Duration::from_millis(800)))?;
    stream.set_write_timeout(Some(Duration::from_millis(800)))?;
    let body = body.unwrap_or("");
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {}:{}\r\nAccept: application/json\r\n{context_header}Content-Length: {}\r\nConnection: close\r\n\r\n{}",
        host,
        port,
        body.len(),
        body
    );
    stream.write_all(request.as_bytes())?;
    let mut response = String::new();
    stream.read_to_string(&mut response)?;
    let (headers, body) = response
        .split_once("\r\n\r\n")
        .ok_or_else(|| anyhow!("invalid HTTP response"))?;
    let status = headers
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(0);
    if !(200..300).contains(&status) {
        bail!("{path} request failed with HTTP {status}");
    }
    serde_json::from_str(body).with_context(|| format!("parse {path} response"))
}

async fn fetch_analytics(config: &SquadConfig, analytics_port: u16) -> Result<AnalyticsSnapshot> {
    fetch_analytics_blocking(config, analytics_port)
}

pub(crate) fn fetch_analytics_blocking(
    config: &SquadConfig,
    analytics_port: u16,
) -> Result<AnalyticsSnapshot> {
    post_to(
        config.host.as_str(),
        analytics_port,
        "GET",
        "/metrics",
        None,
    )
}

pub(crate) fn fetch_web_runtime(host: &str, web_port: u16) -> Result<serde_json::Value> {
    post_to(host, web_port, "GET", "/api/runtime", None)
}

/// Liveness must not rebuild metrics, probe a CLI, or read account files.
pub(crate) fn analytics_is_ready(config: &SquadConfig, port: u16) -> bool {
    post_to::<serde_json::Value>(&config.host, port, "GET", "/health", None)
        .is_ok_and(|value| {
            value["success"] == true
                && (value["service"] == "autohand-squad-analytics"
                    // Releases before the structured health response.
                    || value["message"] == format!("autohand-squad-analytics http://{}:{port}", config.host))
        })
}

/// How the bridge at this port decides writes (`enforce` with keys), from its
/// health answer; None from an older bridge that doesn't say (ADR-0305).
pub(crate) fn web_gate(host: &str, port: u16) -> Option<String> {
    let response = reqwest::blocking::Client::builder()
        .timeout(Duration::from_millis(800))
        .build()
        .ok()?
        .get(format!("http://{host}:{port}/api/health"))
        .send()
        .ok()?;
    let body: serde_json::Value = response.json().ok()?;
    body["gate"].as_str().map(str::to_string)
}

pub(crate) fn web_runtime_is_ready(host: &str, port: u16) -> bool {
    match post_to::<serde_json::Value>(host, port, "GET", "/api/health", None) {
        Ok(value) => {
            value["success"] == true
                && value["service"] == "autohand-squad-bridge"
                && value["ownership"] == 1
        }
        Err(_) => false,
    }
}

async fn wait_for_web_stop(host: &str, web_port: u16) -> bool {
    for _ in 0..25 {
        if fetch_web_runtime(host, web_port).is_err() {
            return true;
        }
        sleep(Duration::from_millis(100)).await;
    }
    false
}

fn is_squad_web_runtime(value: &serde_json::Value) -> bool {
    value.get("success").and_then(|item| item.as_bool()) == Some(true)
        && value
            .pointer("/data/squadWorkspaceRoot")
            .and_then(|item| item.as_str())
            .is_some()
        && value
            .pointer("/data/autohandPath")
            .and_then(|item| item.as_str())
            .is_some()
}

fn terminate_squad_web_listener(web_port: u16) -> bool {
    for pid in listener_pids_for_port(web_port) {
        if process_command(pid)
            .as_deref()
            .is_some_and(is_squad_web_process)
            && terminate_process(pid)
        {
            return true;
        }
    }
    false
}

pub(crate) fn listener_pids_for_port(web_port: u16) -> Vec<u32> {
    #[cfg(target_family = "unix")]
    {
        let port_filter = format!("-iTCP:{web_port}");
        non_bridge_command("lsof")
            .args(["-nP", &port_filter, "-sTCP:LISTEN", "-t"])
            .output()
            .ok()
            .map(|output| listener_pids_from_lsof_output(&String::from_utf8_lossy(&output.stdout)))
            .unwrap_or_default()
    }

    #[cfg(not(target_family = "unix"))]
    {
        Vec::new()
    }
}

fn process_command(pid: u32) -> Option<String> {
    #[cfg(target_family = "unix")]
    {
        non_bridge_command("ps")
            .args(["-p", &pid.to_string(), "-o", "command="])
            .output()
            .ok()
            .and_then(|output| {
                if output.status.success() {
                    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
                } else {
                    None
                }
            })
    }

    #[cfg(not(target_family = "unix"))]
    {
        None
    }
}

fn listener_pids_from_lsof_output(output: &str) -> Vec<u32> {
    output
        .lines()
        .filter_map(|line| line.trim().parse::<u32>().ok())
        .collect()
}

fn is_squad_web_process(command: &str) -> bool {
    let command = command.replace('\\', "/");
    let lower = command.to_ascii_lowercase();
    if !lower.contains("server.mjs") {
        return false;
    }
    // The launcher starts `node server.mjs --host … --port …` with the
    // working directory set to the resources folder, so the command line
    // usually carries no path at all; the listener-port filter that calls
    // this function already scopes it to the Squad web port.
    // Only a Node process running server.mjs counts. A bare path substring
    // (the checkout name, the app bundle) is not enough: shells, editors, and
    // scripts mention those paths too and must never be stopped.
    let node_process = lower.contains("/node ")
        || lower.starts_with("node ")
        || lower.contains("node.exe ")
        || lower.contains("bun ");
    node_process
        && (lower.contains("server.mjs --host")
            || lower.contains("server.mjs --dev")
            || lower.contains("server.mjs --port")
            || lower.contains("autohandswe/server.mjs")
            || lower.contains("contents/resources/runtime/server.mjs")
            || lower.contains("contents/resources/server.mjs")
            || lower.contains("autohand-squad-ui/server.mjs")
            || lower.contains("autohand squad/server.mjs"))
}

pub(crate) fn daemon_config_from_record(paths: &StatePaths, config: &SquadConfig) -> SquadConfig {
    let mut next = config.clone();
    if let Ok(Some(record)) = read_daemon_record(paths) {
        next.host = record.host;
        next.port = record.port;
    }
    next
}

pub(crate) fn stack_daemon_config(config: &SquadConfig, web_port: Option<u16>) -> SquadConfig {
    let mut next = config.clone();
    if web_port.is_some_and(|port| port == next.port) {
        next.port = next.port.saturating_add(1).max(1);
        next.fixed_port = Some(next.port);
    }
    next
}

pub(crate) fn web_port_from_open_url(open_url: &str) -> Option<u16> {
    let after_scheme = open_url
        .strip_prefix("http://")
        .or_else(|| open_url.strip_prefix("https://"))?;
    let authority = after_scheme.split('/').next().unwrap_or(after_scheme);
    let port = authority.rsplit_once(':')?.1;
    port.parse::<u16>().ok()
}

pub(crate) fn is_local_open_url(open_url: &str) -> bool {
    let Some(after_scheme) = open_url
        .strip_prefix("http://")
        .or_else(|| open_url.strip_prefix("https://"))
    else {
        return false;
    };
    let authority = after_scheme.split('/').next().unwrap_or(after_scheme);
    let host = if let Some(rest) = authority.strip_prefix('[') {
        rest.split(']')
            .next()
            .map(|inner| format!("[{inner}]"))
            .unwrap_or_default()
    } else {
        authority.split(':').next().unwrap_or("").to_string()
    };
    matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]")
}

pub(crate) fn locate_daemon_binary(paths: &StatePaths) -> Result<PathBuf> {
    if let Ok(value) = std::env::var("AUTOHAND_SQUAD_DAEMON") {
        let candidate = PathBuf::from(value);
        if candidate.exists() {
            return Ok(candidate);
        }
    }

    let exe_name = if cfg!(windows) {
        "autohand-squad-daemon.exe"
    } else {
        "autohand-squad-daemon"
    };

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let sibling = dir.join(exe_name);
            if sibling.exists() {
                return Ok(sibling);
            }
        }
    }

    let installed = paths.bin_dir.join(exe_name);
    if installed.exists() {
        return Ok(installed);
    }

    find_on_path(exe_name).ok_or_else(|| {
        anyhow!(
            "autohand-squad-daemon was not found. Install the Squad runtime under {} or set AUTOHAND_SQUAD_DAEMON.",
            paths.bin_dir.display()
        )
    })
}

pub(crate) fn locate_analytics_binary(paths: &StatePaths) -> Result<PathBuf> {
    if let Ok(value) = std::env::var("AUTOHAND_SQUAD_ANALYTICS") {
        let candidate = PathBuf::from(value);
        if candidate.exists() {
            return Ok(candidate);
        }
    }

    let exe_name = if cfg!(windows) {
        "autohand-squad-analytics.exe"
    } else {
        "autohand-squad-analytics"
    };

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let sibling = dir.join(exe_name);
            if sibling.exists() {
                return Ok(sibling);
            }
        }
    }

    let installed = paths.bin_dir.join(exe_name);
    if installed.exists() {
        return Ok(installed);
    }

    find_on_path(exe_name).ok_or_else(|| {
        anyhow!(
            "autohand-squad-analytics was not found. Install the Squad runtime under {} or set AUTOHAND_SQUAD_ANALYTICS.",
            paths.bin_dir.display()
        )
    })
}

/// Set by the Tauri desktop shell to its own executable. That process owns
/// the window and the tray, so the legacy `autohand-squad-tray` binary is not
/// required and must not be spawned next to it.
pub const DESKTOP_SHELL_ENV: &str = "AUTOHAND_SQUAD_DESKTOP_SHELL";

pub fn desktop_shell_binary() -> Option<PathBuf> {
    let path = PathBuf::from(std::env::var_os(DESKTOP_SHELL_ENV)?);
    path.is_file().then_some(path)
}

pub(crate) fn locate_tray_binary(paths: &StatePaths) -> Result<PathBuf> {
    if let Ok(value) = std::env::var("AUTOHAND_SQUAD_TRAY") {
        let candidate = PathBuf::from(value);
        if candidate.exists() {
            return Ok(candidate);
        }
    }

    let exe_name = if cfg!(windows) {
        "autohand-squad-tray.exe"
    } else {
        "autohand-squad-tray"
    };

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let sibling = dir.join(exe_name);
            if sibling.exists() {
                return Ok(sibling);
            }
        }
    }

    let installed = paths.bin_dir.join(exe_name);
    if installed.exists() {
        return Ok(installed);
    }

    find_on_path(exe_name).ok_or_else(|| {
        anyhow!(
            "autohand-squad-tray was not found. Install the Squad runtime under {} or set AUTOHAND_SQUAD_TRAY.",
            paths.bin_dir.display()
        )
    })
}

pub(crate) fn locate_web_server(
    paths: &StatePaths,
    server_path: Option<PathBuf>,
) -> Result<PathBuf> {
    if let Some(candidate) = server_path {
        if candidate.exists() {
            return dunce::canonicalize(&candidate)
                .with_context(|| format!("resolve {}", candidate.display()));
        }
        bail!("web server file was not found at {}", candidate.display());
    }

    if let Ok(value) = std::env::var("AUTOHAND_SQUAD_WEB_SERVER") {
        let candidate = PathBuf::from(value);
        if candidate.exists() {
            return dunce::canonicalize(&candidate)
                .with_context(|| format!("resolve {}", candidate.display()));
        }
    }

    let candidate = web_server_candidates(paths)
        .into_iter()
        .find(|candidate| candidate.exists())
        .ok_or_else(|| anyhow!("server.mjs was not found. Run from the autohandSWE prototype directory or set AUTOHAND_SQUAD_WEB_SERVER."))?;
    // Node's Windows module resolver expects ordinary drive/UNC paths, not the
    // verbatim prefix returned by std::fs::canonicalize for short paths.
    dunce::canonicalize(candidate).context("resolve server.mjs")
}

fn web_server_candidates(paths: &StatePaths) -> Vec<PathBuf> {
    let mut candidates = Vec::new();

    // Installed applications must prefer their immutable bundled resources
    // even when launched from a source checkout that also has server.mjs.
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(exe_dir) = current_exe.parent() {
            candidates.extend(packaged_resource_candidates_from(exe_dir));
        }
    }
    candidates.push(paths.root.join("web").join("server.mjs"));
    candidates.push(paths.root.join("server.mjs"));

    if let Ok(current_dir) = std::env::current_dir() {
        candidates.extend(server_candidates_from(&current_dir));
    }
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(exe_dir) = current_exe.parent() {
            candidates.extend(server_candidates_from(exe_dir));
        }
    }
    candidates
}

fn packaged_resource_candidates_from(exe_dir: &Path) -> Vec<PathBuf> {
    let mut candidates = vec![
        exe_dir.join("server.mjs"),
        exe_dir.join("runtime").join("server.mjs"),
    ];
    if let Some(contents_dir) = exe_dir.parent() {
        candidates.push(contents_dir.join("Resources").join("server.mjs"));
        candidates.push(
            contents_dir
                .join("Resources")
                .join("runtime")
                .join("server.mjs"),
        );
        candidates.push(
            contents_dir
                .join("lib")
                .join("autohand-squad-ui")
                .join("server.mjs"),
        );
    }
    candidates
}

fn server_candidates_from(root: &Path) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    for dir in root.ancestors().take(8) {
        candidates.push(dir.join("server.mjs"));
        candidates.push(
            dir.join("web")
                .join("prototypes")
                .join("autohandSWE")
                .join("server.mjs"),
        );
    }
    candidates
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&gui_path_env())
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.exists())
}

/// GUI applications launched from Finder, the Dock, Explorer, or a desktop
/// launcher inherit a minimal `PATH` (macOS: `/usr/bin:/bin:/usr/sbin:/sbin`).
/// Tools installed by npm, bun, cargo, Homebrew, fnm/nvm, Codex, or Claude Code
/// live outside that list. Every process we spawn receives this augmented
/// `PATH` so discovery behaves the same as in a terminal.
pub fn gui_path_env() -> std::ffi::OsString {
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let mut entries: Vec<PathBuf> = Vec::new();
    let mut push = |candidate: PathBuf| {
        if !candidate.as_os_str().is_empty() && !entries.contains(&candidate) {
            entries.push(candidate);
        }
    };
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            push(dir.to_path_buf());
        }
    }
    for dir in std::env::split_paths(&inherited) {
        push(dir);
    }
    for dir in well_known_tool_dirs() {
        push(dir);
    }
    std::env::join_paths(entries).unwrap_or(inherited)
}

fn home_dir() -> Option<PathBuf> {
    ["HOME", "USERPROFILE"]
        .into_iter()
        .find_map(|name| std::env::var_os(name))
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
}

fn well_known_tool_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let home = home_dir();
    #[cfg(target_os = "windows")]
    {
        if let Some(home) = &home {
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join(".bun").join("bin"));
            dirs.push(home.join(".cargo").join("bin"));
            dirs.push(home.join(".autohand").join("bin"));
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(&appdata).join("npm"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let local = PathBuf::from(local);
            dirs.push(local.join("Programs").join("nodejs"));
            dirs.push(local.join("fnm_multishells"));
            dirs.push(local.join("Microsoft").join("WinGet").join("Links"));
        }
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            dirs.push(PathBuf::from(&program_files).join("nodejs"));
            dirs.push(PathBuf::from(&program_files).join("Git").join("bin"));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/local/sbin"));
        dirs.push(PathBuf::from("/usr/bin"));
        dirs.push(PathBuf::from("/bin"));
        dirs.push(PathBuf::from("/usr/sbin"));
        dirs.push(PathBuf::from("/sbin"));
        dirs.push(PathBuf::from("/snap/bin"));
        if let Some(home) = &home {
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join(".bun").join("bin"));
            dirs.push(home.join(".cargo").join("bin"));
            dirs.push(home.join(".autohand").join("bin"));
            dirs.push(home.join(".npm-global").join("bin"));
            dirs.push(home.join(".volta").join("bin"));
            dirs.push(home.join(".claude").join("local"));
            dirs.push(home.join("bin"));
            for versions in [
                home.join(".nvm").join("versions").join("node"),
                home.join(".local")
                    .join("share")
                    .join("fnm")
                    .join("node-versions"),
                home.join("Library")
                    .join("Application Support")
                    .join("fnm")
                    .join("node-versions"),
            ] {
                if let Ok(entries) = std::fs::read_dir(&versions) {
                    let mut found: Vec<PathBuf> = entries
                        .flatten()
                        .map(|entry| entry.path())
                        .filter(|path| path.is_dir())
                        .collect();
                    found.sort();
                    for path in found.into_iter().rev().take(3) {
                        let bin = path.join("bin");
                        let installation_bin = path.join("installation").join("bin");
                        if installation_bin.is_dir() {
                            dirs.push(installation_bin);
                        } else if bin.is_dir() {
                            dirs.push(bin);
                        }
                    }
                }
            }
        }
    }
    dirs
}

fn node_executable_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

pub(crate) fn locate_node_runtime() -> Result<PathBuf> {
    if let Ok(value) = std::env::var("AUTOHAND_SQUAD_NODE") {
        let candidate = PathBuf::from(value);
        if candidate.exists() {
            return Ok(candidate);
        }
    }

    let executable_name = node_executable_name();
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(exe_dir) = current_exe.parent() {
            let bundled = exe_dir.join(executable_name);
            if bundled.exists() {
                return Ok(bundled);
            }
        }
    }

    find_on_path(executable_name).ok_or_else(|| {
        anyhow!(
            "Node.js was not found. Reinstall Autohand Squad or set AUTOHAND_SQUAD_NODE to a Node.js 22.13 LTS or 24+ executable."
        )
    })
}

fn is_bundled_node_runtime(node_runtime: &Path) -> bool {
    let Ok(current_exe) = std::env::current_exe() else {
        return false;
    };
    current_exe.parent() == node_runtime.parent()
}

fn bundled_autohand_cli_name() -> Option<&'static str> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("autohand-macos-arm64")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("autohand-macos-x64")
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some("autohand-windows-x64.exe")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("autohand-linux-x64")
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        Some("autohand-linux-arm64")
    } else {
        None
    }
}

pub(crate) fn bundled_autohand_cli(server_path: &Path) -> Option<PathBuf> {
    let name = bundled_autohand_cli_name()?;
    let server_dir = server_path.parent()?;
    // The vendored release (vendor/autohand-cli, pinned by package.json) is
    // what the app ships; the Agent SDK's own build is only a fallback.
    let vendored = server_dir.join("vendor").join("autohand-cli").join(name);
    if vendored.exists() {
        return Some(vendored);
    }
    let candidate = server_dir
        .join("node_modules")
        .join("@autohandai")
        .join("agent-sdk")
        .join("cli")
        .join(name);
    candidate.exists().then_some(candidate)
}

fn spawn_daemon(paths: &StatePaths, config: &SquadConfig, daemon: &Path) -> Result<()> {
    paths.ensure()?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&paths.server_log)
        .with_context(|| format!("open {}", paths.server_log.display()))?;
    let err = log.try_clone()?;
    let mut command = non_bridge_command(daemon);
    command
        .arg("--host")
        .arg(&config.host)
        .arg("--port")
        .arg(config.port.to_string())
        .arg("--open-url")
        .arg(&config.open_url)
        .arg("--launch-at-login-policy")
        .arg(&config.launch_at_login_policy)
        .arg("--telemetry-policy")
        .arg(&config.telemetry_policy)
        .arg("--api-base-url")
        .arg(&config.api_base_url)
        .arg("--update-channel")
        .arg(&config.update_channel)
        .arg("--account-email")
        .arg(config.account_email.as_deref().unwrap_or(""))
        .arg("--plan-state")
        .arg(&config.plan_state)
        .env("AUTOHAND_SQUAD_HOME", &paths.root)
        .env("PATH", gui_path_env())
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(err));
    if let Ok(server_path) = locate_web_server(paths, None) {
        command.env("AUTOHAND_SQUAD_WEB_SERVER", &server_path);
        if let Some(autohand) = bundled_autohand_cli(&server_path) {
            command.env("AUTOHAND_SQUAD_AUTOHAND_BIN", autohand);
        }
    }
    detach_background(&mut command);
    command
        .spawn()
        .with_context(|| format!("start {}", daemon.display()))?;
    Ok(())
}

fn spawn_analytics(
    paths: &StatePaths,
    config: &SquadConfig,
    analytics_port: u16,
    analytics: &Path,
) -> Result<()> {
    paths.ensure()?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&paths.analytics_log)
        .with_context(|| format!("open {}", paths.analytics_log.display()))?;
    let err = log.try_clone()?;
    let mut command = non_bridge_command(analytics);
    command
        .arg("--host")
        .arg(&config.host)
        .arg("--port")
        .arg(analytics_port.to_string())
        .env("AUTOHAND_SQUAD_HOME", &paths.root)
        .env("PATH", gui_path_env())
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(err));
    detach_background(&mut command);
    command
        .spawn()
        .with_context(|| format!("start {}", analytics.display()))?;
    Ok(())
}

fn spawn_tray(
    paths: &StatePaths,
    daemon_config: &SquadConfig,
    open_url: &str,
) -> Result<Option<String>> {
    if desktop_shell_binary().is_some() {
        return Ok(None);
    }
    if let Ok(Some(record)) = read_tray_record(paths) {
        if process_is_running(record.pid) {
            return Ok(None);
        }
    }

    let tray = locate_tray_binary(paths)?;
    paths.ensure()?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&paths.tray_log)
        .with_context(|| format!("open {}", paths.tray_log.display()))?;
    let err = log.try_clone()?;
    let mut command = non_bridge_command(&tray);
    command
        .arg("--host")
        .arg(&daemon_config.host)
        .arg("--port")
        .arg(daemon_config.port.to_string())
        .arg("--open-url")
        .arg(open_url)
        .arg("--api-base-url")
        .arg(&daemon_config.api_base_url)
        .arg("--update-channel")
        .arg(&daemon_config.update_channel)
        .arg("--launch-at-login-policy")
        .arg(&daemon_config.launch_at_login_policy)
        .arg("--telemetry-policy")
        .arg(&daemon_config.telemetry_policy)
        .arg("--account-email")
        .arg(daemon_config.account_email.as_deref().unwrap_or(""))
        .arg("--plan-state")
        .arg(&daemon_config.plan_state)
        .env("AUTOHAND_SQUAD_HOME", &paths.root)
        .env("PATH", gui_path_env())
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(err));
    if let Ok(server_path) = locate_web_server(paths, None) {
        command.env("AUTOHAND_SQUAD_WEB_SERVER", &server_path);
        if let Some(autohand) = bundled_autohand_cli(&server_path) {
            command.env("AUTOHAND_SQUAD_AUTOHAND_BIN", autohand);
        }
    }
    detach_background(&mut command);
    let child = command
        .spawn()
        .with_context(|| format!("start {}", tray.display()))?;
    let record = TrayRecord {
        pid: child.id(),
        host: daemon_config.host.clone(),
        daemon_port: daemon_config.port,
        open_url: open_url.to_string(),
        started_at: crate::state::now_string(),
    };
    write_tray_record(paths, &record)?;
    Ok(Some("Autohand Squad tray started\n".to_string()))
}

pub(crate) fn spawn_web_server(
    paths: &StatePaths,
    config: &SquadConfig,
    server_path: &Path,
    dev: bool,
    web_port: u16,
) -> Result<()> {
    spawn_web_server_with_keys(paths, config, server_path, dev, web_port, None)
}

/// Starts the bridge; with `keys`, hands them over its stdin (ADR-0305). The
/// environment only says to expect them.
pub(crate) fn spawn_web_server_with_keys(
    paths: &StatePaths,
    config: &SquadConfig,
    server_path: &Path,
    dev: bool,
    web_port: u16,
    keys: Option<&crate::owner_keys::OwnerKeys>,
) -> Result<()> {
    paths.ensure()?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&paths.web_server_log)
        .with_context(|| format!("open {}", paths.web_server_log.display()))?;
    let err = log.try_clone()?;
    let server_dir = server_path.parent().unwrap_or_else(|| Path::new("."));
    let server_argument = web_server_launch_argument(server_path);
    // With keys, only the Node inside this bundle: AUTOHAND_SQUAD_NODE could
    // name any program, and it would read them.
    let node_runtime = match keys.and_then(|_| crate::owner_keys::own_bundle()) {
        Some(bundle) => bundle.join("Contents/MacOS").join(node_executable_name()),
        None => locate_node_runtime()?,
    };
    let mut command = Command::new(&node_runtime);
    if keys.is_some() {
        command.env_clear().envs(
            std::env::vars_os()
                .filter(|(name, _)| name.to_str().is_some_and(crate::owner_keys::keeps_env)),
        );
        if let Some(bundle) = crate::owner_keys::own_bundle() {
            command.env("AUTOHAND_SQUAD_DESKTOP_APP", bundle);
        }
    }
    // Otherwise any program of this user opens Node's debugger with a signal.
    // Only for the Node we ship: one before 22.14 refuses the flag and would
    // not start (ADR-0311).
    if is_bundled_node_runtime(&node_runtime) {
        command.arg("--disable-sigusr1");
    }
    command
        .arg(server_argument)
        .arg("--host")
        .arg(&config.host)
        .arg("--port")
        .arg(web_port.to_string())
        .current_dir(server_dir)
        .env("AUTOHAND_SQUAD_HOME", &paths.root)
        .env("PATH", gui_path_env())
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(err));
    if is_bundled_node_runtime(&node_runtime) {
        command.env("AUTOHAND_SQUAD_APP_STATE_DIR", paths.root.join("web-state"));
    }
    if let Some(autohand) = bundled_autohand_cli(server_path) {
        command.env("AUTOHAND_SQUAD_AUTOHAND_BIN", autohand);
    }
    if let Ok(tray) = locate_tray_binary(paths) {
        command.env("AUTOHAND_SQUAD_TRAY", tray);
    }
    if let Ok(daemon) = locate_daemon_binary(paths) {
        command.env("AUTOHAND_SQUAD_DAEMON", daemon);
    }
    if dev {
        command.arg("--dev");
    }
    if keys.is_some() {
        command
            .env("AUTOHAND_SQUAD_OWNER_KEYS_STDIN", "1")
            .stdin(Stdio::piped());
    }
    detach_background(&mut command);
    let mut child = command
        .spawn()
        .with_context(|| format!("start {} {}", node_runtime.display(), server_path.display()))?;
    if let (Some(keys), Some(mut stdin)) = (keys, child.stdin.take()) {
        use std::io::Write;
        stdin
            .write_all(keys.stdin_line().as_bytes())
            .context("hand the bridge its keys")?;
    }
    let pid = child.id();
    // The desktop shell (and later the daemon) outlives this bridge. Dropping
    // Child without wait leaves a zombie on Unix; kill(pid, 0) then makes the
    // supervisor wait for its entire unhealthy-but-alive timeout after reset.
    // Reap only this exact child, without a process-wide SIGCHLD handler.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    let record = WebServerRecord {
        pid,
        host: config.host.clone(),
        port: web_port,
        url: format!("http://{}:{}", config.host, web_port),
        server_path: server_path.display().to_string(),
        dev,
        started_at: crate::state::now_string(),
    };
    write_web_server_record(paths, &record)?;
    Ok(())
}

fn web_server_launch_argument(server_path: &Path) -> &std::ffi::OsStr {
    server_path.file_name().unwrap_or(server_path.as_os_str())
}

fn detach_background(command: &mut Command) {
    #[cfg(target_family = "unix")]
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
}

pub(crate) fn terminate_process(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }

    #[cfg(target_family = "unix")]
    {
        let signaled = non_bridge_command("kill")
            .arg(pid.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !signaled {
            return false;
        }
        if wait_for_process_exit(pid, 20) {
            return true;
        }
        let killed = non_bridge_command("kill")
            .args(["-KILL", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        killed && wait_for_process_exit(pid, 20)
    }

    #[cfg(target_os = "windows")]
    {
        let mut command = non_bridge_command("taskkill");
        command.args(["/PID", &pid.to_string(), "/T", "/F"]);
        detach_background(&mut command);
        command
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    #[cfg(not(any(target_family = "unix", target_os = "windows")))]
    {
        false
    }
}

fn wait_for_process_exit(pid: u32, attempts: usize) -> bool {
    for _ in 0..attempts {
        if !process_is_running(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

pub(crate) fn process_is_running(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }

    #[cfg(target_family = "unix")]
    {
        non_bridge_command("kill")
            .arg("-0")
            .arg(pid.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    #[cfg(target_os = "windows")]
    {
        let mut command = non_bridge_command("tasklist");
        command.args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]);
        detach_background(&mut command);
        command
            .output()
            .map(|output| {
                // CSV rows look like "name","1234",… ; match the pid column
                // exactly instead of any substring of the output.
                String::from_utf8_lossy(&output.stdout).lines().any(|line| {
                    line.split(',')
                        .nth(1)
                        .map(|cell| cell.trim_matches('"') == pid.to_string())
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false)
    }

    #[cfg(not(any(target_family = "unix", target_os = "windows")))]
    {
        true
    }
}

pub(crate) fn open_url(url: &str) -> Result<()> {
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = non_bridge_command("open");
        command.arg(url);
        command
    };

    #[cfg(target_os = "linux")]
    let mut command = {
        let mut command = non_bridge_command("xdg-open");
        command.arg(url);
        command
    };

    #[cfg(target_os = "windows")]
    let mut command = {
        use std::os::windows::process::CommandExt;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut command = non_bridge_command("cmd");
        command.args(["/C", "start", "", url]);
        command.creation_flags(CREATE_NO_WINDOW);
        command
    };

    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("open Squad URL")?;
    Ok(())
}

fn json_output<T: Serialize>(value: &T) -> Result<CommandOutput> {
    Ok(CommandOutput::ok(format!(
        "{}\n",
        serde_json::to_string_pretty(value)?
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::StatePaths;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn server_names_are_the_serve_commands() {
        let parse = |args: &[&str]| SquadCli::try_parse_from(args).unwrap().command;
        match parse(&["squad", "server", "--web-port", "19900"]) {
            Some(SquadCommand::Serve {
                web_port: 19900,
                dev: false,
                ..
            }) => {}
            other => panic!("`squad server` should be serve, got {other:?}"),
        }
        assert!(matches!(
            parse(&["squad", "server-status"]),
            Some(SquadCommand::ServeStatus { .. })
        ));
        assert!(matches!(
            parse(&["squad", "server-stop"]),
            Some(SquadCommand::ServeStop { .. })
        ));
        assert!(matches!(
            parse(&["squad", "serve"]),
            Some(SquadCommand::Serve { .. })
        ));
    }

    #[cfg(target_family = "unix")]
    #[test]
    fn non_bridge_helpers_cannot_inherit_native_consent_token() {
        if std::env::var_os("SQUAD_NATIVE_ENV_TEST_CHILD").is_none() {
            // Re-enter just this test with a fixture credential in the parent
            // environment; do not mutate global env in the parallel test run.
            let status = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "cli::tests::non_bridge_helpers_cannot_inherit_native_consent_token",
                ])
                .env("AUTOHAND_SQUAD_NATIVE_GRANT_TOKEN", "test-fixture-only")
                .env("SQUAD_NATIVE_ENV_TEST_CHILD", "1")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }
        assert_eq!(
            std::env::var("AUTOHAND_SQUAD_NATIVE_GRANT_TOKEN").unwrap(),
            "test-fixture-only"
        );
        let mut command = non_bridge_command("sh");
        // A process's environment may contain the native token; the helper's
        // explicit removal must survive other ordinary env configuration.
        command
            .args(["-c", "test -z \"${AUTOHAND_SQUAD_NATIVE_GRANT_TOKEN+x}\""])
            .env("SQUAD_ENV_FIXTURE", "present");
        assert!(command
            .get_envs()
            .any(|(name, value)| name == "AUTOHAND_SQUAD_NATIVE_GRANT_TOKEN" && value.is_none()));
        assert!(command.status().unwrap().success());
    }

    fn temp_state_paths() -> StatePaths {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        StatePaths::from_root(std::env::temp_dir().join(format!(
            "autohand-squad-cli-test-{}-{nonce}",
            std::process::id()
        )))
    }

    /// The bridge reads its keys from stdin; nothing a member can read holds
    /// them: not the record file, not the bridge's environment (ADR-0305).
    #[cfg(target_family = "unix")]
    #[test]
    fn the_bridge_gets_its_keys_on_stdin_and_nowhere_else() {
        let paths = temp_state_paths();
        paths.ensure().unwrap();
        let server = paths.root.join("read-keys.mjs");
        let seen = paths.root.join("seen.json");
        std::fs::write(
            &server,
            format!(
                "import {{ writeFileSync }} from 'node:fs';\nlet text = '';\nprocess.stdin.setEncoding('utf8');\nprocess.stdin.on('data', chunk => {{ text += chunk; }});\nprocess.stdin.on('end', () => {{ writeFileSync({}, JSON.stringify({{ line: text.split('\\n')[0], flag: process.env.AUTOHAND_SQUAD_OWNER_KEYS_STDIN || '', env: Object.values(process.env).join(' ') }})); process.exit(0); }});\n",
                serde_json::to_string(&seen).unwrap()
            ),
        )
        .unwrap();
        std::env::set_var("AUTOHAND_AGENT_SDK_ENTRY", "/tmp/planted-sdk.mjs");
        let keys = crate::owner_keys::OwnerKeys::mint().unwrap();
        spawn_web_server_with_keys(
            &paths,
            &SquadConfig::defaults(),
            &server,
            false,
            0,
            Some(&keys),
        )
        .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        while !seen.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        let observed: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&seen).expect("the bridge fixture ran")).unwrap();
        let line: crate::owner_keys::OwnerKeys =
            serde_json::from_str(observed["line"].as_str().unwrap()).unwrap();
        assert_eq!(line, keys);
        std::env::remove_var("AUTOHAND_AGENT_SDK_ENTRY");
        assert!(
            !observed["env"].as_str().unwrap().contains("planted-sdk"),
            "the starter's environment reached the bridge"
        );
        assert_eq!(observed["flag"], "1");
        assert!(!observed["env"].as_str().unwrap().contains(&keys.owner_key));
        let record = std::fs::read_to_string(&paths.web_server_json).unwrap();
        assert!(!record.contains(&keys.owner_key) && !record.contains(&keys.native_key));
        let _ = std::fs::remove_dir_all(&paths.root);
    }

    #[cfg(target_family = "unix")]
    #[test]
    fn exited_bridge_child_is_reaped_while_its_launcher_stays_alive() {
        let paths = temp_state_paths();
        paths.ensure().unwrap();
        let server = paths.root.join("exit-immediately.mjs");
        let exit_marker = paths.root.join("exit-requested");
        std::fs::write(
            &server,
            format!(
                "import {{ writeFileSync, renameSync }} from 'node:fs';\nconst marker = {};\nwriteFileSync(marker + '.tmp', String(process.pid));\nrenameSync(marker + '.tmp', marker);\nprocess.exit(0);\n",
                serde_json::to_string(&exit_marker).unwrap()
            ),
        )
        .unwrap();
        let node_runtime = locate_node_runtime().unwrap();
        spawn_web_server(&paths, &SquadConfig::defaults(), &server, false, 0).unwrap();
        let pid = read_web_server_record(&paths).unwrap().unwrap().pid;
        // A cold Node launch on a hosted runner is not child reaping. Start
        // the short reaping deadline only once the fixture requests its exit.
        let startup_began = std::time::Instant::now();
        let startup_deadline = startup_began + Duration::from_secs(30);
        while !exit_marker.exists()
            && process_is_running(pid)
            && std::time::Instant::now() < startup_deadline
        {
            std::thread::sleep(Duration::from_millis(20));
        }
        let exit_pid = std::fs::read_to_string(&exit_marker)
            .ok()
            .and_then(|value| value.parse::<u32>().ok());
        let started = exit_pid == Some(pid);
        let startup_elapsed = startup_began.elapsed();
        let reaping_began = std::time::Instant::now();
        let deadline = reaping_began + Duration::from_secs(3);
        while started && process_is_running(pid) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        let reaped = !process_is_running(pid);
        let reaping_elapsed = reaping_began.elapsed();
        let diagnostics = if !started || !reaped {
            let status = non_bridge_command("ps")
                .args(["-o", "stat=,ppid=,etime=,comm=", "-p", &pid.to_string()])
                .output()
                .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
                .unwrap_or_default();
            format!(
                "node={node_runtime:?}, pid={pid}, exit marker pid={exit_pid:?}, startup={startup_elapsed:?}, reaping={reaping_elapsed:?}, process={status:?}, bridge log={:?}",
                std::fs::read_to_string(&paths.web_server_log).unwrap_or_default()
            )
        } else {
            String::new()
        };
        if !started && !reaped {
            // Only this fixture's recorded child may be stopped on startup
            // failure; the production waiter remains responsible for reaping.
            let _ = non_bridge_command("kill")
                .args(["-TERM", &pid.to_string()])
                .status();
            let stop_deadline = std::time::Instant::now() + Duration::from_secs(3);
            while process_is_running(pid) && std::time::Instant::now() < stop_deadline {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        std::fs::remove_dir_all(&paths.root).unwrap();
        assert!(
            started,
            "The bridge fixture never reached its exit request. {diagnostics}"
        );
        assert!(reaped, "A native launcher stays alive after reset; its exited bridge must not remain a zombie that delays supervision. {diagnostics}");
    }

    #[tokio::test]
    async fn stale_service_records_cannot_shutdown_a_foreign_listener() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{Arc, Mutex};
        let paths = temp_state_paths();
        paths.ensure().unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let running = Arc::new(AtomicBool::new(true));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let active = running.clone();
        let captured = requests.clone();
        let service = std::thread::spawn(move || {
            while active.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream
                            .set_read_timeout(Some(Duration::from_secs(2)))
                            .unwrap();
                        let mut bytes = [0; 4096];
                        let count = stream.read(&mut bytes).unwrap_or(0);
                        captured.lock().unwrap().push(
                            String::from_utf8_lossy(&bytes[..count])
                                .lines()
                                .next()
                                .unwrap_or("")
                                .to_string(),
                        );
                        let body = r#"{"success":true,"message":"unrelated local app"}"#;
                        let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(5)),
                }
            }
        });
        let mut config = SquadConfig::defaults();
        config.port = port;
        let url = format!("http://127.0.0.1:{port}");
        let pid = std::process::id();
        crate::state::write_daemon_record(
            &paths,
            &crate::state::DaemonRecord {
                pid,
                host: config.host.clone(),
                port,
                url: url.clone(),
                accepting_work: true,
                started_at: crate::state::now_string(),
                drain_requested_at: None,
            },
        )
        .unwrap();
        crate::state::write_analytics_record(
            &paths,
            &crate::state::AnalyticsRecord {
                pid,
                host: config.host.clone(),
                port,
                url: url.clone(),
                started_at: crate::state::now_string(),
            },
        )
        .unwrap();
        crate::state::write_web_server_record(
            &paths,
            &WebServerRecord {
                pid,
                host: config.host.clone(),
                port,
                url,
                started_at: crate::state::now_string(),
                server_path: "unrelated-server".into(),
                dev: false,
            },
        )
        .unwrap();
        let daemon = stop(&paths, &config).await;
        let analytics = analytics_stop(&paths, &config, port).await;
        let web = serve_stop(&paths, &config, port).await;
        assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_err());
        running.store(false, Ordering::SeqCst);
        service.join().unwrap();
        assert!(daemon.is_ok() && analytics.is_ok() && web.is_ok());
        assert!(!requests
            .lock()
            .unwrap()
            .iter()
            .any(|request| request.starts_with("POST ")));
        std::fs::remove_dir_all(paths.root).unwrap();
    }

    fn cli(command: SquadCommand) -> SquadCli {
        SquadCli {
            host: None,
            port: None,
            fixed_port: None,
            open_url: None,
            hosted_ui_url: None,
            proxy_url: None,
            api_gateway_url: None,
            api_base_url: None,
            api_auth_token: None,
            company_secret: None,
            update_channel: None,
            launch_at_login_policy: None,
            telemetry_policy: None,
            account_email: None,
            plan_state: None,
            command: Some(command),
        }
    }

    #[tokio::test]
    async fn config_command_prints_resolved_config() {
        let paths = temp_state_paths();
        let mut args = cli(SquadCommand::Config);
        args.port = Some(19821);
        let cleanup_root = paths.root.clone();
        let output = run_squad_command_with_paths(args, paths).await.unwrap();

        assert_eq!(output.code, 0);
        assert!(output.stdout.contains("\"port\": 19821"));
        assert!(output.stdout.contains("\"updateChannel\": \"stable\""));
        let _ = fs::remove_dir_all(cleanup_root);
    }

    #[tokio::test]
    async fn queue_command_falls_back_to_local_queue_directory() {
        let fixture = crate::ownership::tests::Fixture::new();
        let _auth = fixture.authenticate();
        let paths = fixture.service.clone();
        paths.ensure().unwrap();
        let cleanup_root = paths.root.clone();
        let context = crate::ownership::read_active_context(&paths)
            .unwrap()
            .unwrap();
        fs::write(
            context.data_paths.queue_dir.join("one.json"),
            r#"{"id":"one","status":"queued"}"#,
        )
        .unwrap();

        let mut args = cli(SquadCommand::Queue);
        args.host = Some("127.0.0.1".to_string());
        args.port = Some(0);
        let output = run_squad_command_with_paths(args, paths).await.unwrap();

        assert_eq!(output.code, 0);
        assert!(output.stdout.contains("\"id\": \"one\""));
        assert!(output.stdout.contains("\"success\": true"));
        let _ = fs::remove_dir_all(cleanup_root);
    }

    #[test]
    fn detects_squad_web_runtime_payload() {
        let payload = json!({
            "success": true,
            "data": {
                "autohandPath": "/Users/me/.local/bin/autohand",
                "squadWorkspaceRoot": "/Users/me/.autohandsquad"
            }
        });
        assert!(is_squad_web_runtime(&payload));
        assert!(!is_squad_web_runtime(&json!({"success": true, "data": {}})));
        assert!(is_squad_web_process(
            "node /Applications/Autohand Squad.app/Contents/Resources/server.mjs --port 19821"
        ));
        assert!(is_squad_web_process(
            r#"node.exe C:\Users\me\AppData\Local\Autohand Squad\server.mjs --port 19821"#
        ));
        assert!(is_squad_web_process(
            "node server.mjs --dev --host 127.0.0.1 --port 19821"
        ));
        // A shell or editor that merely mentions the checkout and the file is
        // not the web server and must never be stopped.
        assert!(!is_squad_web_process(
            "/bin/zsh -c cd /Users/me/Documents/autohand/web/prototypes/autohandSWE && grep server.mjs"
        ));
        assert!(!is_squad_web_process(
            "code /Users/me/Documents/autohand/web/prototypes/autohandSWE/server.mjs"
        ));
    }

    #[test]
    fn web_server_candidates_cover_state_and_binary_ancestor_layouts() {
        let paths = StatePaths::from_root("/tmp/autohand-squad");
        let candidates = web_server_candidates(&paths);

        assert!(candidates.contains(&PathBuf::from("/tmp/autohand-squad/web/server.mjs")));
        assert!(server_candidates_from(Path::new(
            "/Users/me/Documents/autohand/web/prototypes/autohandSWE/daemon/target/debug"
        ))
        .contains(&PathBuf::from(
            "/Users/me/Documents/autohand/web/prototypes/autohandSWE/server.mjs"
        )));
        assert!(packaged_resource_candidates_from(Path::new(
            "/Applications/Autohand Squad.app/Contents/MacOS"
        ))
        .contains(&PathBuf::from(
            "/Applications/Autohand Squad.app/Contents/Resources/server.mjs"
        )));
        assert!(packaged_resource_candidates_from(Path::new(
            "/Applications/Autohand Squad.app/Contents/MacOS"
        ))
        .contains(&PathBuf::from(
            "/Applications/Autohand Squad.app/Contents/Resources/runtime/server.mjs"
        )));
        assert!(
            packaged_resource_candidates_from(Path::new("/installed/squad"))
                .contains(&PathBuf::from("/installed/squad/runtime/server.mjs"))
        );
        assert!(packaged_resource_candidates_from(Path::new("/usr/bin"))
            .contains(&PathBuf::from("/usr/lib/autohand-squad-ui/server.mjs")));
    }

    #[test]
    fn web_server_launch_argument_is_relative_to_its_working_directory() {
        assert_eq!(
            web_server_launch_argument(Path::new("/installed/resources/server.mjs")),
            std::ffi::OsStr::new("server.mjs"),
        );
    }

    #[test]
    fn packaged_node_runtime_name_matches_the_current_platform() {
        if cfg!(windows) {
            assert_eq!(node_executable_name(), "node.exe");
        } else {
            assert_eq!(node_executable_name(), "node");
        }
    }

    #[test]
    fn parses_listener_pids_from_lsof_output() {
        assert_eq!(listener_pids_from_lsof_output("123\n456\n"), vec![123, 456]);
    }
}
