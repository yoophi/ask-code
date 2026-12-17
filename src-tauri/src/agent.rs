//! Connection to the Agentic Workbench server, which runs the ACP agents.

use std::path::Path;
use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use workbench_desktop_client::{
    DesktopConnection, DesktopConnectionConfig, WindowConnection, WindowIdentity, EXIT_FLUSH_LIMIT,
};

pub struct Desktop {
    server: Arc<DesktopConnection>,
    /// Window labels are never reused within one app run, so one incarnation per run is enough.
    incarnation: String,
    /// Windows that asked for a connection and have not been retired yet.
    connected: Mutex<HashSet<String>>,
}

impl Desktop {
    pub fn new(app: &AppHandle) -> tauri::Result<Self> {
        Ok(Self {
            server: DesktopConnection::new(DesktopConnectionConfig {
                // The server and the provider logins are shared with Agentic Workbench.
                data_dir: app.path().data_dir()?.join("com.yoophi.agentic-workbench"),
                executable: server_executable(),
                runtime: tauri::async_runtime::handle().inner().clone(),
                shutdown_limit: EXIT_FLUSH_LIMIT,
            }),
            incarnation: uuid::Uuid::new_v4().to_string(),
            connected: Mutex::default(),
        })
    }

    fn identity<'a>(&'a self, label: &'a str, origin: &'a str) -> WindowIdentity<'a> {
        WindowIdentity {
            label,
            incarnation: &self.incarnation,
            origin,
        }
    }

    /// Closes the window's bench, which ends its agent session. `shutdown` waits for it.
    pub fn retire(&self, label: &str) {
        if self.connected.lock().unwrap().remove(label) {
            self.server
                .retire_window_detached(label.to_owned(), self.incarnation.clone(), true);
        }
    }

    /// Quitting does not destroy the windows first, so their sessions are ended here. A session left
    /// running keeps its conversation locked, and the next launch could not continue it.
    pub async fn shutdown(&self) {
        let open: Vec<String> = self.connected.lock().unwrap().iter().cloned().collect();
        for label in open {
            self.retire(&label);
        }
        self.server.shutdown().await;
    }
}

#[tauri::command]
pub async fn agent_connection(
    window: WebviewWindow,
    state: State<'_, Desktop>,
) -> Result<WindowConnection, String> {
    let url = window.url().map_err(|error| error.to_string())?;
    // The server checks the origin at issuance and again on each browser call.
    let origin = match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) => "tauri://localhost",
        ("http", Some("tauri.localhost"), None) => "http://tauri.localhost",
        ("http", Some("localhost"), Some(1426)) if cfg!(debug_assertions) => {
            "http://localhost:1426"
        }
        _ => return Err("This window cannot connect to the agent server.".into()),
    };
    state
        .connected
        .lock()
        .unwrap()
        .insert(window.label().to_owned());
    state
        .server
        .window_connection(state.identity(window.label(), origin))
        .await
}
/// The Agentic Workbench server binary: explicit path, next to this app, the vendored dev build, then the installed app.
pub fn server_executable() -> std::path::PathBuf {
    let discovered = workbench_desktop_client::discover_server_executable(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../vendor/agentic-workspace/target"),
    );
    if discovered.is_file() || std::env::var_os("AW_WORKBENCH_SERVER_PATH").is_some() {
        return discovered;
    }
    let installed =
        Path::new("/Applications/Agentic Workbench.app/Contents/MacOS/agentic-workbench-server");
    if installed.is_file() {
        installed.into()
    } else {
        discovered
    }
}

#[derive(serde::Serialize)]
pub struct ModelOption {
    id: String,
    label: String,
}

// Workbench's model discovery can be unavailable even when the ACP process works.
// Only expose the picker fields, never account metadata or model instructions.
fn cached_models(dir: &Path) -> Option<Vec<ModelOption>> {
    let dir = crate::repository::root(dir).ok()?;
    let data = crate::repository::read(&dir, "models_cache.json").ok()?;
    let cache: serde_json::Value = serde_json::from_str(&data).ok()?;
    let models = cache.get("models")?.as_array()?;
    let mut seen = HashSet::new();
    Some(
        models
            .iter()
            .filter(|m| m["visibility"] == "list")
            .filter_map(|m| {
                let id = m["slug"].as_str()?.trim();
                if id.is_empty() || !seen.insert(id) {
                    return None;
                }
                Some(ModelOption {
                    id: id.to_owned(),
                    label: m["display_name"].as_str().unwrap_or(id).to_owned(),
                })
            })
            .collect(),
    )
}

#[tauri::command]
pub async fn cached_codex_models(app: AppHandle) -> Vec<ModelOption> {
    let dir = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| app.path().home_dir().ok().map(|p| p.join(".codex")));
    dir.and_then(|p| cached_models(&p)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_catalog_only_returns_distinct_listed_model_ids_and_labels() {
        let dir = tempfile::tempdir_in(".").unwrap();
        let path = dir.path().join("models_cache.json");
        std::fs::write(&path, "broken").unwrap();
        assert!(cached_models(dir.path()).is_none());
        std::fs::write(
            &path,
            r#"{"identity":"ignored","models":[
            {"slug":"a","display_name":"Alpha","visibility":"list","instructions":"ignored"},
            {"slug":"a","visibility":"list"}, {"slug":"b","visibility":"hide"},
            {"slug":"c","visibility":"list"}]}"#,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(cached_models(dir.path())).unwrap(),
            serde_json::json!([{"id":"a","label":"Alpha"},{"id":"c","label":"c"}])
        );
    }
}
