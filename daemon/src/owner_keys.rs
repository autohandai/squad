//! Squad's owner and native keys (ADR-0305).
//!
//! The daemon mints both when it starts and keeps them in memory. The bridge
//! gets them on its stdin when the daemon starts it; Squad's signed app gets
//! them over a Unix socket in the state folder, after macOS confirms that the
//! connecting process's code satisfies a requirement: Squad's Team ID and the
//! identifier of its app or `squad` sidecar. Any process can connect; only
//! Squad's own code passes. Neither key is written to a file, an environment
//! variable, a log or a URL.
//!
//! Not a wall against code that runs as the person (ADR-0303's threat model):
//! it can still edit Squad's state files. It keeps the keys away from a
//! member's shell, other macOS users and accidental calls.
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
#[cfg(unix)]
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OwnerKeys {
    pub owner_key: String,
    pub native_key: String,
}

impl std::fmt::Debug for OwnerKeys {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("OwnerKeys(..)")
    }
}

fn random_hex() -> Result<String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).context("read random bytes")?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

impl OwnerKeys {
    pub fn mint() -> Result<Self> {
        Ok(Self {
            owner_key: random_hex()?,
            native_key: random_hex()?,
        })
    }

    /// The one line the bridge reads from its stdin.
    pub fn stdin_line(&self) -> String {
        format!("{}\n", serde_json::to_string(self).expect("keys serialize"))
    }

    fn valid(&self) -> bool {
        let hex =
            |value: &str| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit());
        hex(&self.owner_key) && hex(&self.native_key)
    }
}

/// Where the daemon listens for Squad's app.
pub fn socket_path(root: &Path) -> PathBuf {
    root.join("owner.sock")
}

/// Written when an older daemon is still finishing running work on upgrade,
/// so the app can say why it has no key yet; removed by the next daemon.
pub fn handover_path(root: &Path) -> PathBuf {
    root.join("owner-handover.json")
}
pub const HANDOVER_REASON: &str = "Squad's service from the previous version is finishing its running work before it hands over to this version, so changes can't be saved yet. Nothing was stopped. When that work is done, quit Squad and open it again.";

/// The identifier of the only code allowed to ask for the keys: Squad's app.
/// Never a command-line tool. A signature proves which binary runs, not who
/// ran it, and any process can run `squad`: with it allowed, a member paired
/// itself in two commands (ADR-0305).
pub const PEER_IDENTIFIERS: [&str; 1] = ["ai.autohand.squad"];

/// The requirement a peer must satisfy: Squad's Team ID, Squad's identifiers.
pub fn requirement_for_team(team: &str) -> String {
    let identifiers = PEER_IDENTIFIERS
        .iter()
        .map(|identifier| format!("identifier \"{identifier}\""))
        .collect::<Vec<_>>()
        .join(" or ");
    format!(
        "anchor apple generic and certificate leaf[subject.OU] = \"{team}\" and ({identifiers})"
    )
}

/// This process's Team ID, from its own signature, or None when unsigned or ad-hoc.
pub fn own_team_id() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let output = std::process::Command::new("/usr/bin/codesign")
        .args(["-dv", &exe.to_string_lossy()])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stderr);
    text.lines()
        .find_map(|line| line.strip_prefix("TeamIdentifier="))
        .map(str::trim)
        .filter(|team| !team.is_empty() && *team != "not set")
        .map(str::to_string)
}

/// The code directory hash of a signed file, from `codesign`.
fn cdhash(path: &Path) -> Option<String> {
    let output = std::process::Command::new("/usr/bin/codesign")
        .args(["-dvvv", &path.to_string_lossy()])
        .output()
        .ok()?;
    String::from_utf8_lossy(&output.stderr)
        .lines()
        .find_map(|line| line.strip_prefix("CDHash="))
        .map(str::trim)
        .filter(|hash| hash.len() >= 40 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .map(str::to_string)
}

/// The requirement this daemon holds peers to, and whether it has keys at all:
/// only a daemon inside an app bundle does. A portable or server install may be
/// team-signed, but no seal covers the JavaScript beside it, so keys would go
/// to a bridge anyone running as the person can edit.
pub fn peer_requirement() -> Option<String> {
    requirement_for(own_bundle().as_deref(), own_team_id)
}

/// - No bundle: None, and the bridge starts without keys.
/// - A bundle signed with a Team ID (a release): that team and Squad's app.
/// - An ad-hoc bundle (a local build): the exact app binary beside this daemon,
///   by code hash. Weaker: ad-hoc code has no hardened runtime.
fn requirement_for(bundle: Option<&Path>, team: impl Fn() -> Option<String>) -> Option<String> {
    let bundle = bundle?;
    if let Some(team) = team() {
        return Some(requirement_for_team(&team));
    }
    cdhash(&bundle.join("Contents/MacOS/autohand-squad")).map(|hash| format!("cdhash H\"{hash}\""))
}

/// Environment a bridge with keys keeps. Everything else is dropped, because
/// whoever starts Squad chooses it (`launchctl setenv`, `open --env`): NODE_OPTIONS
/// or an SDK path would run its code inside the bridge, with the keys.
pub fn keeps_env(name: &str) -> bool {
    const NAMES: [&str; 17] = [
        "HOME",
        "USER",
        "LOGNAME",
        "SHELL",
        "PATH",
        "LANG",
        "TMPDIR",
        "TERM",
        "TZ",
        "SSH_AUTH_SOCK",
        "XPC_FLAGS",
        "XPC_SERVICE_NAME",
        "__CF_USER_TEXT_ENCODING",
        "NODE_EXTRA_CA_CERTS",
        "AUTOHAND_SQUAD_NATIVE_NOTIFICATIONS",
        "CODEX_HOME",
        "CLAUDE_CONFIG_DIR",
    ];
    let upper = name.to_ascii_uppercase();
    NAMES.contains(&name)
        || name.starts_with("LC_")
        || matches!(
            upper.as_str(),
            "HTTP_PROXY" | "HTTPS_PROXY" | "ALL_PROXY" | "NO_PROXY"
        )
        || (name.ends_with("_API_KEY") && !name.starts_with("AUTOHAND_SQUAD"))
        || rehearsal_env(name)
}

/// A rehearsal build may be pointed at fixtures. Decided when it is compiled,
/// never by its environment; releases are built without it.
fn rehearsal_env(name: &str) -> bool {
    option_env!("AUTOHAND_SQUAD_REHEARSAL_BUILD") == Some("1")
        && (name.starts_with("AUTOHAND_") || name == "NODE_OPTIONS")
}

/// The app bundle this process runs from, when it runs from one.
pub fn own_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    (macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && bundle.extension()? == "app")
        .then(|| bundle.to_path_buf())
}

/// Why the bundle's seal doesn't hold, or None when it does. `codesign
/// --verify --strict` checks every file the signature covers, including the
/// bridge's JavaScript in Contents/Resources: the code the daemon would run
/// with the keys on its stdin (ADR-0305).
pub fn seal_problem(bundle: &Path) -> Option<String> {
    let output = match std::process::Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict", &bundle.to_string_lossy()])
        .output()
    {
        Ok(output) => output,
        Err(error) => {
            return Some(format!(
                "Squad couldn't check its own signature ({error}). Reinstall Squad."
            ))
        }
    };
    if output.status.success() {
        return None;
    }
    let detail = String::from_utf8_lossy(&output.stderr)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("")
        .to_string();
    eprintln!("bundle seal: {detail}");
    Some("Squad's app files were changed after it was signed, so it won't hand out its key. Reinstall Squad from autohand.ai.".to_string())
}

static SEAL: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Check this process's own bundle now and remember the answer for the
/// socket. Outside a bundle there is nothing to check.
pub fn check_own_seal() -> Option<String> {
    let problem = own_bundle().and_then(|bundle| seal_problem(&bundle));
    *SEAL.lock().unwrap_or_else(|poison| poison.into_inner()) = problem.clone();
    problem
}

#[derive(Deserialize)]
struct Ask {
    action: String,
    #[serde(default)]
    dev: bool,
}

/// Starts this daemon's own bridge with the keys on its stdin.
pub type BridgeStarter = std::sync::Arc<dyn Fn(bool) -> Result<()> + Send + Sync>;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keys: Option<OwnerKeys>,
    /// Where this daemon's bridge is: the only place the keys may be sent.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub origin: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::os::unix::io::AsRawFd;
    use std::os::unix::net::UnixStream;

    type CFTypeRef = *const c_void;
    const SOL_LOCAL: libc::c_int = 0;
    const LOCAL_PEERTOKEN: libc::c_int = 0x006;
    const UTF8: u32 = 0x0800_0100;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFDataCreate(allocator: CFTypeRef, bytes: *const u8, length: isize) -> CFTypeRef;
        fn CFStringCreateWithBytes(
            allocator: CFTypeRef,
            bytes: *const u8,
            length: isize,
            encoding: u32,
            external: u8,
        ) -> CFTypeRef;
        fn CFDictionaryCreate(
            allocator: CFTypeRef,
            keys: *const CFTypeRef,
            values: *const CFTypeRef,
            count: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFTypeRef;
        fn CFRelease(value: CFTypeRef);
        static kCFTypeDictionaryKeyCallBacks: u8;
        static kCFTypeDictionaryValueCallBacks: u8;
    }
    #[link(name = "Security", kind = "framework")]
    extern "C" {
        fn SecCodeCopyGuestWithAttributes(
            host: CFTypeRef,
            attributes: CFTypeRef,
            flags: u32,
            guest: *mut CFTypeRef,
        ) -> i32;
        fn SecRequirementCreateWithString(
            text: CFTypeRef,
            flags: u32,
            requirement: *mut CFTypeRef,
        ) -> i32;
        fn SecCodeCheckValidity(code: CFTypeRef, flags: u32, requirement: CFTypeRef) -> i32;
        static kSecGuestAttributeAudit: CFTypeRef;
    }

    struct Owned(CFTypeRef);
    impl Drop for Owned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    /// Does the process at the other end of `stream` satisfy `requirement`?
    /// Uses the connection's audit token, so a reused pid can't stand in.
    pub fn peer_satisfies(stream: &UnixStream, requirement: &str) -> Result<bool, String> {
        let mut token = [0_u32; 8];
        let mut length = std::mem::size_of_val(&token) as libc::socklen_t;
        // SAFETY: token is a valid buffer of `length` bytes for the kernel to fill.
        let status = unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                SOL_LOCAL,
                LOCAL_PEERTOKEN,
                token.as_mut_ptr().cast(),
                &mut length,
            )
        };
        if status != 0 || length as usize != std::mem::size_of_val(&token) {
            return Err("The connecting process could not be identified.".into());
        }
        // SAFETY: every Core Foundation object created here is released by Owned.
        unsafe {
            let data = Owned(CFDataCreate(
                std::ptr::null(),
                token.as_ptr().cast(),
                length as isize,
            ));
            let keys = [kSecGuestAttributeAudit];
            let values = [data.0];
            let attributes = Owned(CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                std::ptr::addr_of!(kCFTypeDictionaryKeyCallBacks).cast(),
                std::ptr::addr_of!(kCFTypeDictionaryValueCallBacks).cast(),
            ));
            let mut guest: CFTypeRef = std::ptr::null();
            if SecCodeCopyGuestWithAttributes(std::ptr::null(), attributes.0, 0, &mut guest) != 0
                || guest.is_null()
            {
                return Err("macOS could not find the connecting process's code.".into());
            }
            let guest = Owned(guest);
            let text = Owned(CFStringCreateWithBytes(
                std::ptr::null(),
                requirement.as_ptr(),
                requirement.len() as isize,
                UTF8,
                0,
            ));
            let mut parsed: CFTypeRef = std::ptr::null();
            if SecRequirementCreateWithString(text.0, 0, &mut parsed) != 0 || parsed.is_null() {
                return Err("The signing requirement is not valid.".into());
            }
            let parsed = Owned(parsed);
            Ok(SecCodeCheckValidity(guest.0, 0, parsed.0) == 0)
        }
    }
}

#[cfg(target_os = "macos")]
pub use macos::peer_satisfies;

/// Answer one connection: the keys to Squad's own code, a reason to anyone else.
#[cfg(unix)]
pub fn answer(
    stream: &mut std::os::unix::net::UnixStream,
    keys: &OwnerKeys,
    origin: &str,
    requirement: Option<&str>,
    starter: Option<&BridgeStarter>,
) -> Result<bool> {
    stream.set_read_timeout(Some(std::time::Duration::from_secs(2)))?;
    let mut line = String::new();
    BufReader::new(stream.try_clone()?)
        .take(1024)
        .read_line(&mut line)?;
    let ask: Ask =
        serde_json::from_str(line.trim()).map_err(|_| anyhow!("Send {{\"action\":\"keys\"}}."))?;
    // Anyone may ask the daemon to start its own bridge: it runs its own
    // runtime, never a path from the request, and keeps the keys to itself.
    if ask.action == "start-bridge" {
        let result = match starter {
            Some(start) => {
                start(ask.dev && own_bundle().is_none()).map_err(|error| format!("{error:#}"))
            }
            None => Err("This Squad service does not start the bridge.".to_string()),
        };
        let reply = Answer {
            keys: None,
            origin: String::new(),
            error: result.err().unwrap_or_default(),
        };
        writeln!(stream, "{}", serde_json::to_string(&reply)?)?;
        return Ok(reply.error.is_empty());
    }
    if ask.action != "keys" {
        bail_answer(stream, "Unknown action.")?;
        return Ok(false);
    }
    if let Some(problem) = SEAL
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .clone()
    {
        bail_answer(stream, &problem)?;
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    let verdict = match requirement {
        Some(requirement) => peer_satisfies(stream, requirement),
        None => Err("This Squad service is not signed, so no app can be told its key. Use `bun run dev` for development, or install the signed Squad app.".to_string()),
    };
    #[cfg(not(target_os = "macos"))]
    let verdict: std::result::Result<bool, String> = {
        let _ = requirement;
        Err("Squad's key is only handed out on macOS.".to_string())
    };
    match verdict {
        Ok(true) => {
            let reply = Answer {
                keys: Some(keys.clone()),
                origin: origin.to_string(),
                error: String::new(),
            };
            writeln!(stream, "{}", serde_json::to_string(&reply)?)?;
            Ok(true)
        }
        Ok(false) => {
            bail_answer(stream, "Only Squad's own app can ask for its key.")?;
            Ok(false)
        }
        Err(reason) => {
            bail_answer(stream, &reason)?;
            Ok(false)
        }
    }
}

#[cfg(unix)]
fn bail_answer(stream: &mut std::os::unix::net::UnixStream, error: &str) -> Result<()> {
    writeln!(
        stream,
        "{}",
        serde_json::to_string(&Answer {
            keys: None,
            origin: String::new(),
            error: error.to_string()
        })?
    )?;
    Ok(())
}

/// Listen on `socket_path(root)` until the process ends. The socket is the
/// person's alone (0600) and replaced when a new daemon starts.
#[cfg(unix)]
pub fn serve(
    root: &Path,
    keys: OwnerKeys,
    origin: String,
    requirement: Option<String>,
    starter: Option<BridgeStarter>,
) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let path = socket_path(root);
    let _ = std::fs::remove_file(&path);
    let listener = std::os::unix::net::UnixListener::bind(&path)
        .with_context(|| format!("listen on {}", path.display()))?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut stream = stream;
            let _ = answer(
                &mut stream,
                &keys,
                &origin,
                requirement.as_deref(),
                starter.as_ref(),
            );
        }
    });
    Ok(())
}

/// Ask the running daemon to start its bridge (the `squad` CLI, the app's
/// bootstrap). Err when there is no such daemon, so the caller starts one itself.
#[cfg(unix)]
pub fn start_bridge(root: &Path, dev: bool) -> std::result::Result<(), String> {
    let mut stream = std::os::unix::net::UnixStream::connect(socket_path(root))
        .map_err(|error| error.to_string())?;
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(10)))
        .map_err(|error| error.to_string())?;
    writeln!(
        stream,
        "{}",
        serde_json::json!({ "action": "start-bridge", "dev": dev })
    )
    .map_err(|error| error.to_string())?;
    let mut line = String::new();
    BufReader::new(stream)
        .take(4096)
        .read_line(&mut line)
        .map_err(|error| error.to_string())?;
    let answer: Answer =
        serde_json::from_str(line.trim()).map_err(|_| "unreadable answer".to_string())?;
    if answer.error.is_empty() {
        Ok(())
    } else {
        Err(answer.error)
    }
}

/// Ask the daemon for the keys, as Squad's app does, for use at `origin` only.
/// The app's own address comes from its settings and environment, which
/// whoever starts it chooses; the daemon's answer says where its bridge really
/// is, and a mismatch yields no key to send anywhere.
#[cfg(unix)]
pub fn fetch(root: &Path, origin: &str) -> std::result::Result<OwnerKeys, String> {
    let mut stream = std::os::unix::net::UnixStream::connect(socket_path(root)).map_err(|_| {
        if handover_path(root).exists() { HANDOVER_REASON.to_string() } else { "Squad's service isn't running, or is too old to hand over its key. Quit Squad and open it again.".to_string() }
    })?;
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(5)))
        .map_err(|error| error.to_string())?;
    writeln!(stream, "{{\"action\":\"keys\"}}").map_err(|error| error.to_string())?;
    let mut line = String::new();
    BufReader::new(stream)
        .take(4096)
        .read_line(&mut line)
        .map_err(|error| error.to_string())?;
    let answer: Answer = serde_json::from_str(line.trim()).map_err(|_| {
        "Squad's service answered in a shape this app doesn't know. Update Squad.".to_string()
    })?;
    match answer.keys {
        Some(_) if answer.origin != origin => Err(format!("Squad's service is at {}, not {origin}, so this window can't use its key. Quit Squad and open it again.", answer.origin)),
        Some(keys) if keys.valid() => Ok(keys),
        _ => Err(if answer.error.is_empty() { "Squad's service did not hand over its key.".to_string() } else { answer.error }),
    }
}

/// Desktop builds on every platform call this API. Without the daemon's
/// Unix socket there is no key to hand out. Keep the existing legacy bridge
/// mode (ADR-0305) and never synthesize a credential in the app.
#[cfg(not(unix))]
pub fn fetch(_root: &Path, _origin: &str) -> std::result::Result<OwnerKeys, String> {
    Err("Squad owner keys are unavailable on this platform.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    const CHECK_ORIGIN: &str = "http://127.0.0.1:29821";

    #[cfg(not(unix))]
    #[test]
    fn desktop_can_ask_but_receives_no_unverified_keys() {
        assert!(fetch(Path::new("."), CHECK_ORIGIN).is_err());
    }

    #[test]
    fn keys_are_fresh_hex_and_never_debug_printed() {
        let first = OwnerKeys::mint().unwrap();
        let second = OwnerKeys::mint().unwrap();
        assert!(first.valid() && second.valid());
        assert_ne!(first.owner_key, second.owner_key);
        assert_ne!(first.owner_key, first.native_key);
        assert_eq!(format!("{first:?}"), "OwnerKeys(..)");
        let line = first.stdin_line();
        assert!(line.ends_with('\n') && line.contains(&first.owner_key));
    }

    /// A team-signed portable or server daemon has no seal over its JavaScript.
    #[test]
    fn a_daemon_outside_a_bundle_has_no_keys_whatever_it_is_signed_with() {
        assert_eq!(requirement_for(None, || Some("ABCDE12345".into())), None);
        assert_eq!(requirement_for(None, || None), None);
        assert!(requirement_for(
            Some(Path::new("/Applications/Autohand Squad.app")),
            || Some("ABCDE12345".into())
        )
        .unwrap()
        .contains("ABCDE12345"));
    }

    #[test]
    fn a_keyed_bridge_keeps_no_environment_that_can_run_code_in_it() {
        for name in [
            "NODE_OPTIONS",
            "NODE_PATH",
            "NODE_REPL_EXTERNAL_MODULE",
            "OPENSSL_CONF",
            "OPENSSL_MODULES",
            "DYLD_INSERT_LIBRARIES",
            "AUTOHAND_AGENT_SDK_ENTRY",
            "AUTOHAND_AGENT_SDK_DIR",
            "AUTOHAND_SQUAD_WEB_SERVER",
            "AUTOHAND_SQUAD_IDENTITY_ORIGIN",
            "AUTOHAND_SQUAD_DEV_OWNER",
            "AUTOHAND_USER_CONFIG_PATH",
            "ELECTRON_RUN_AS_NODE",
        ] {
            assert!(!keeps_env(name), "{name}");
        }
        for name in ["HOME", "PATH", "LC_ALL", "https_proxy", "OPENAI_API_KEY"] {
            assert!(keeps_env(name), "{name}");
        }
    }

    #[test]
    fn the_requirement_names_the_team_and_squads_identifiers() {
        assert_eq!(
            requirement_for_team("ABCDE12345"),
            "anchor apple generic and certificate leaf[subject.OU] = \"ABCDE12345\" and (identifier \"ai.autohand.squad\")"
        );
    }

    /// The client half of the signature test: a copy of this test binary,
    /// re-signed ad-hoc with an identifier, runs only this and prints what
    /// the daemon answered.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn owner_keys_client_helper() {
        let Ok(root) = std::env::var("AUTOHAND_OWNER_KEYS_CLIENT_ROOT") else {
            return;
        };
        let answer = match fetch(
            Path::new(&root),
            &std::env::var("AUTOHAND_OWNER_KEYS_CLIENT_ORIGIN").unwrap(),
        ) {
            Ok(keys) => Answer {
                keys: Some(keys),
                origin: String::new(),
                error: String::new(),
            },
            Err(error) => Answer {
                keys: None,
                origin: String::new(),
                error,
            },
        };
        println!("ANSWER {}", serde_json::to_string(&answer).unwrap());
    }

    /// Copies of this test binary, ad-hoc signed with an identifier, ask for
    /// the keys over the real socket: the matching identifier gets them,
    /// another identifier and this linker-signed test process don't. Real
    /// code signatures and audit tokens; an ad-hoc identifier requirement,
    /// not Squad's Team ID one, which needs a Developer ID certificate.
    #[cfg(target_os = "macos")]
    #[test]
    fn only_code_that_satisfies_the_requirement_gets_the_keys() {
        use std::process::{Command, Stdio};
        let root = std::env::temp_dir().join(format!(
            "squad-owner-keys-{}",
            random_hex().unwrap().split_at(8).0
        ));
        std::fs::create_dir_all(&root).unwrap();
        let keys = OwnerKeys::mint().unwrap();
        serve(
            &root,
            keys.clone(),
            CHECK_ORIGIN.to_string(),
            Some("identifier \"ai.autohand.squad.check\"".to_string()),
            None,
        )
        .unwrap();
        let me = std::env::current_exe().unwrap();
        let ask_at = |identifier: &str, origin: &str| {
            let copy = root.join(format!("client-{}", identifier.replace('.', "-")));
            std::fs::copy(&me, &copy).unwrap();
            let status = Command::new("/usr/bin/codesign")
                .args(["-f", "-s", "-", "-i", identifier, &copy.to_string_lossy()])
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "ad-hoc signing {identifier}");
            let output = Command::new(&copy)
                .args([
                    "--exact",
                    "owner_keys::tests::owner_keys_client_helper",
                    "--ignored",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .env("AUTOHAND_OWNER_KEYS_CLIENT_ROOT", &root)
                .env("AUTOHAND_OWNER_KEYS_CLIENT_ORIGIN", origin)
                .output()
                .unwrap();
            let text = String::from_utf8_lossy(&output.stdout).to_string();
            let line = text
                .lines()
                .find_map(|line| line.split_once("ANSWER ").map(|(_, rest)| rest))
                .unwrap_or_else(|| panic!("no answer from {identifier}: {text}"))
                .to_string();
            serde_json::from_str::<Answer>(&line).unwrap()
        };
        let ask_as = |identifier: &str| ask_at(identifier, CHECK_ORIGIN);
        let allowed = ask_as("ai.autohand.squad.check");
        assert_eq!(allowed.keys.as_ref(), Some(&keys), "{}", allowed.error);
        // The right code, started against another address: no key to send there.
        let elsewhere = ask_at("ai.autohand.squad.check", "http://127.0.0.1:29999");
        assert!(elsewhere.keys.is_none());
        assert!(
            elsewhere
                .error
                .contains("is at http://127.0.0.1:29821, not http://127.0.0.1:29999"),
            "{}",
            elsewhere.error
        );
        let other = ask_as("ai.autohand.squad.other");
        assert!(other.keys.is_none());
        assert_eq!(other.error, "Only Squad's own app can ask for its key.");
        let denied = fetch(&root, CHECK_ORIGIN).unwrap_err();
        assert_eq!(denied, "Only Squad's own app can ask for its key.");
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(socket_path(&root))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A small bundle, ad-hoc signed like a local build: its seal holds, and
    /// changing one JavaScript file in Resources breaks it with a reason.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_changed_file_in_the_bundle_breaks_its_seal() {
        use std::process::{Command, Stdio};
        let root = std::env::temp_dir().join(format!(
            "squad-seal-{}",
            random_hex().unwrap().split_at(8).0
        ));
        let bundle = root.join("Seal.app");
        std::fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        std::fs::create_dir_all(bundle.join("Contents/Resources/runtime")).unwrap();
        std::fs::write(bundle.join("Contents/Info.plist"), "<?xml version=\"1.0\" encoding=\"UTF-8\"?><!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\"><plist version=\"1.0\"><dict><key>CFBundleExecutable</key><string>seal</string><key>CFBundleIdentifier</key><string>ai.autohand.squad.sealcheck</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>").unwrap();
        std::fs::copy(
            std::env::current_exe().unwrap(),
            bundle.join("Contents/MacOS/seal"),
        )
        .unwrap();
        std::fs::write(
            bundle.join("Contents/Resources/runtime/server.mjs"),
            "console.log('bridge');\n",
        )
        .unwrap();
        let signed = Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-", &bundle.to_string_lossy()])
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(signed.success());
        assert_eq!(seal_problem(&bundle), None);
        std::fs::write(
            bundle.join("Contents/Resources/runtime/server.mjs"),
            "console.log('member');\n",
        )
        .unwrap();
        let problem = seal_problem(&bundle).expect("a changed file breaks the seal");
        assert!(
            problem.starts_with("Squad's app files were changed after it was signed"),
            "{problem}"
        );
        assert!(problem.ends_with("Reinstall Squad from autohand.ai."));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn an_older_service_still_working_is_named_as_the_reason() {
        let root = std::env::temp_dir().join(format!(
            "squad-handover-{}",
            random_hex().unwrap().split_at(8).0
        ));
        std::fs::create_dir_all(&root).unwrap();
        assert!(fetch(&root, CHECK_ORIGIN)
            .unwrap_err()
            .contains("too old to hand over its key"));
        std::fs::write(handover_path(&root), "{}").unwrap();
        assert_eq!(fetch(&root, CHECK_ORIGIN).unwrap_err(), HANDOVER_REASON);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_service_without_a_signature_tells_the_app_how_to_proceed() {
        let root = std::env::temp_dir().join(format!(
            "squad-owner-unsigned-{}",
            random_hex().unwrap().split_at(8).0
        ));
        std::fs::create_dir_all(&root).unwrap();
        serve(
            &root,
            OwnerKeys::mint().unwrap(),
            CHECK_ORIGIN.to_string(),
            None,
            None,
        )
        .unwrap();
        let error = fetch(&root, CHECK_ORIGIN).unwrap_err();
        assert!(
            error.contains("not signed") && error.contains("bun run dev"),
            "{error}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
