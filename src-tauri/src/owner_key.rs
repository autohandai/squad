//! Squad's owner and native keys in the app (ADR-0305).
//!
//! The app asks the daemon for them over its Unix socket; the daemon answers
//! only after macOS confirms this app's code signature. The owner key goes to
//! Squad's main and Quick Chat windows through `squad_owner_key`, in memory;
//! the native key never leaves Rust: it proves to the bridge that Squad's own
//! app sent a Computer Use consent. Both are kept here only.
use crate::{lock, Shell, MAIN_WINDOW};
use autohand_squad_runtime::owner_keys::{fetch, OwnerKeys};
use std::sync::{Mutex, OnceLock};
use tauri::{Url, WebviewWindow};

static KEYS: OnceLock<Mutex<Option<OwnerKeys>>> = OnceLock::new();
static LAST_ERROR: OnceLock<Mutex<String>> = OnceLock::new();

fn slot() -> &'static Mutex<Option<OwnerKeys>> {
    KEYS.get_or_init(|| Mutex::new(None))
}

static ORIGIN: OnceLock<Mutex<String>> = OnceLock::new();

/// Where this app's window and requests go; the keys are asked for it only.
pub(crate) fn bind(url: &str) {
    let origin = Url::parse(url).map(|url| url.origin().ascii_serialization()).unwrap_or_default();
    *lock(ORIGIN.get_or_init(|| Mutex::new(String::new()))) = origin;
}

/// Ask the daemon again (after a restart it holds new keys).
pub(crate) fn refresh() -> Result<OwnerKeys, String> {
    let root = crate::default_paths().root;
    let origin = lock(ORIGIN.get_or_init(|| Mutex::new(String::new()))).clone();
    if origin.is_empty() {
        return Err("Squad is still starting.".into());
    }
    match fetch(&root, &origin) {
        Ok(keys) => {
            *lock(slot()) = Some(keys.clone());
            Ok(keys)
        }
        Err(error) => {
            *lock(slot()) = None;
            *lock(LAST_ERROR.get_or_init(|| Mutex::new(String::new()))) = error.clone();
            Err(error)
        }
    }
}

static LAST_ASKED: OnceLock<Mutex<Option<std::time::Instant>>> = OnceLock::new();

/// The keys, asking the daemon again at most every five seconds while it has
/// none to give. The cached copy is read and its lock released before asking:
/// holding it while `refresh` locked it again deadlocked the app's main
/// thread whenever the daemon refused (found on a bundle with a broken seal,
/// stuck on "Starting Squad…").
fn keys() -> Option<OwnerKeys> {
    let cached = lock(slot()).clone();
    if cached.is_some() {
        return cached;
    }
    {
        let mut asked = lock(LAST_ASKED.get_or_init(|| Mutex::new(None)));
        if asked.is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(5)) {
            return None;
        }
        *asked = Some(std::time::Instant::now());
    }
    refresh().ok()
}

/// The owner key for a request this app makes itself, or "" without one.
pub(crate) fn owner_header() -> String {
    keys().map(|keys| keys.owner_key).unwrap_or_default()
}

/// The native key for the Computer Use consent, when the daemon gave one.
pub(crate) fn native_key() -> Option<String> {
    keys().map(|keys| keys.native_key)
}

/// Only Squad's own windows, at the bridge they were opened on.
fn trusted(label: &str, caller: &Url, bridge: &Url) -> Result<(), String> {
    if !matches!(label, MAIN_WINDOW | crate::quick_chat::QUICK_CHAT_WINDOW)
        || caller.origin() != bridge.origin()
        || !caller.username().is_empty()
        || caller.password().is_some()
        || bridge.scheme() != "http"
        || !matches!(bridge.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
    {
        return Err("Only Squad's own window can hold its key.".into());
    }
    Ok(())
}

/// The window's key, or why there isn't one and what to do (ADR-0305 step e).
#[tauri::command]
pub(crate) async fn squad_owner_key(
    window: WebviewWindow,
    shell: tauri::State<'_, std::sync::Arc<Shell>>,
) -> Result<String, String> {
    let bridge = lock(&shell.app_url)
        .as_deref()
        .and_then(|url| Url::parse(url).ok())
        .ok_or("Squad is still starting.")?;
    let caller = window.url().map_err(|error| error.to_string())?;
    trusted(window.label(), &caller, &bridge)?;
    tauri::async_runtime::spawn_blocking(|| {
        let cached = lock(slot()).clone();
        match cached {
            Some(keys) => Ok(keys.owner_key),
            None => refresh().map(|keys| keys.owner_key),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// With no daemon to answer, asking for the key returns at once, twice:
    /// it used to deadlock on its own lock.
    #[test]
    fn no_keys_returns_instead_of_deadlocking() {
        let root = std::env::temp_dir().join(format!("squad-owner-key-shell-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::env::set_var("AUTOHAND_SQUAD_HOME", &root);
        bind("http://127.0.0.1:29821/squad");
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let first = owner_header();
            let second = owner_header();
            let _ = sender.send((first, second, native_key()));
        });
        let answer = receiver.recv_timeout(std::time::Duration::from_secs(10)).expect("owner_header deadlocked");
        assert_eq!(answer, (String::new(), String::new(), None));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_squads_windows_at_the_bridge_get_the_key() {
        let bridge = Url::parse("http://127.0.0.1:19821").unwrap();
        let page = Url::parse("http://127.0.0.1:19821/members/kahu").unwrap();
        assert!(trusted(MAIN_WINDOW, &page, &bridge).is_ok());
        assert!(trusted(crate::quick_chat::QUICK_CHAT_WINDOW, &page, &bridge).is_ok());
        assert!(trusted("artifact-preview", &page, &bridge).is_err());
        assert!(trusted(MAIN_WINDOW, &Url::parse("http://127.0.0.1:19999/").unwrap(), &bridge).is_err());
        assert!(trusted(MAIN_WINDOW, &Url::parse("https://example.com/").unwrap(), &bridge).is_err());
    }
}
