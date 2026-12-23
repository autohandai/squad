//! Squad's private worker runs with its own data folder in the environment.
//! Anything it starts inherits that, and macOS `open` passes it on: an app
//! opened that way took the signed-in owner's data folder for a fresh Squad
//! home and showed setup (ADR-0352). The desktop app always belongs to the
//! outermost Squad folder, so it puts the environment right before using it.

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

const HOME: &str = "AUTOHAND_SQUAD_HOME";
const SERVICE_HOME: &str = "AUTOHAND_SQUAD_SERVICE_HOME";
/// Meant for the worker alone; a desktop app never starts with them.
const WORKER_ONLY: [&str; 6] = [
    SERVICE_HOME,
    "AUTOHAND_SQUAD_APP_STATE_DIR",
    "AUTOHAND_SQUAD_LOGS_DIR",
    "AUTOHAND_SQUAD_WORKER_CONTEXT",
    "AUTOHAND_SQUAD_WORKER_TOKEN",
    "AUTOHAND_SQUAD_NATIVE_GRANT_TOKEN",
];

/// The Squad folder an owner's data folder lives in, however deep the nesting:
/// `<root>/owners/<owner>/datasets/<dataset>/state/...` gives `<root>`.
fn outermost(path: &Path) -> Option<PathBuf> {
    let parts: Vec<Component> = path.components().collect();
    let is = |index: usize, name: &str| {
        parts
            .get(index)
            .is_some_and(|part| part.as_os_str() == name)
    };
    (1..parts.len())
        .find(|&at| is(at, "owners") && is(at + 2, "datasets") && is(at + 4, "state"))
        .map(|at| parts[..at].iter().collect())
}

/// The Squad folder to use, when the environment came from a private worker.
fn repaired(home: Option<OsString>, service_home: Option<OsString>) -> Option<PathBuf> {
    let path = |value: Option<OsString>| value.filter(|v| !v.is_empty()).map(PathBuf::from);
    let (home, service_home) = (path(home), path(service_home));
    home.as_deref()
        .and_then(outermost)
        .or_else(|| service_home.map(|root| outermost(&root).unwrap_or(root)))
}

/// Call first in `main`, before any thread starts or any path is read.
pub fn repair() {
    let Some(root) = repaired(std::env::var_os(HOME), std::env::var_os(SERVICE_HOME)) else {
        return;
    };
    for name in WORKER_ONLY {
        std::env::remove_var(name);
    }
    std::env::set_var(HOME, root);
}

#[cfg(test)]
mod launch_environment_tests {
    use super::*;

    fn fix(home: &str, service: &str) -> Option<PathBuf> {
        repaired(Some(home.into()), Some(service.into()))
    }

    #[test]
    fn a_workers_data_folder_leads_back_to_the_squad_folder() {
        let once = "/u/.autohand/squad/owners/a/datasets/b/state";
        let twice = format!("{once}/owners/a/datasets/c/state");
        let root = Some(PathBuf::from("/u/.autohand/squad"));
        assert_eq!(fix(once, "/u/.autohand/squad"), root);
        assert_eq!(fix(once, ""), root);
        assert_eq!(fix(&twice, once), root);
        assert_eq!(fix("", once), root);
    }

    #[test]
    fn an_ordinary_or_chosen_folder_is_left_alone() {
        assert_eq!(repaired(None, None), None);
        assert_eq!(fix("/u/.autohand/squad", ""), None);
        assert_eq!(fix("/u/owners/projects/squad", ""), None);
    }
}
