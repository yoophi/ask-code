mod agent;
mod bridge;
mod history;
mod repository;
use repository::{err, Response};
use tauri::{Manager, WindowEvent};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
async fn export_map(app: tauri::AppHandle, canvas: bool, data: String) -> Response<bool> {
    let name = if canvas {
        "Ask Code.scaple.json"
    } else {
        "Ask Code.mindmap.json"
    };
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name(name)
        .add_filter("JSON", &["json"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let file = file.into_path().map_err(err)?;
    if !file.to_string_lossy().ends_with(".json") {
        return Err("JSON 파일로 저장해 주세요.".into());
    }
    std::fs::write(file, data).map_err(err)?;
    Ok(true)
}
fn main() {
    match bridge::run() {
        Ok(true) => return,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1)
        }
        Ok(false) => {}
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(repository::Workspace::default())
        .manage(bridge::Inbox::default())
        .setup(|app| {
            app.manage(agent::Desktop::new(app.handle())?);
            bridge::listen(app.handle().clone()).map_err(std::io::Error::other)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                window.state::<agent::Desktop>().retire(window.label())
            }
        })
        .invoke_handler(tauri::generate_handler![
            export_map,
            history::save_turn,
            history::list_turns,
            history::delete_turn,
            bridge::receive,
            agent::agent_connection,
            repository::choose_folder,
            repository::entries,
            repository::source,
            repository::commits,
            repository::patch
        ])
        .build(tauri::generate_context!())
        .expect("Ask Code")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                tauri::async_runtime::block_on(app.state::<agent::Desktop>().shutdown());
            }
        })
}
