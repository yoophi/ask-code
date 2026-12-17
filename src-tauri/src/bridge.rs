//! CLI and MCP share a local, per-user mailbox. Only the desktop process reads files.
use crate::repository::{err, read, root, Response, Workspace};
use clap::{Parser, Subcommand};
use rmcp::{handler::server::wrapper::Parameters, tool, tool_handler, tool_router, ServiceExt};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    net::Shutdown,
    os::unix::{
        fs::PermissionsExt,
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

const MAX: u64 = 256 * 1024;
#[derive(Debug, Serialize, Deserialize, schemars::JsonSchema)]
pub struct Step {
    /// Short topic label for the map.
    title: String,
    /// Markdown explanation. Include fenced mermaid diagrams for structure and flows.
    body: String,
    /// Optional UTF-8 source path relative to the repository.
    file: Option<String>,
    /// Inclusive line numbers, starting at 1. Omit both to open the whole file.
    start: Option<u32>,
    end: Option<u32>,
}
#[derive(Debug, Serialize, Deserialize, schemars::JsonSchema)]
pub struct Guide {
    /// Overall title, in the user's language.
    title: String,
    /// Ordered walkthrough, one to 32 topics.
    steps: Vec<Step>,
}
impl Guide {
    fn validate(&self, repo: &Path) -> Response<()> {
        let title_ok =
            |s: &str| !s.trim().is_empty() && s.chars().count() <= 160 && !s.contains(['\r', '\n']);
        if !title_ok(&self.title) || !(1..=32).contains(&self.steps.len()) {
            return Err("제목과 1~32개 설명 단계가 필요합니다.".into());
        }
        for step in &self.steps {
            if !title_ok(&step.title) || step.body.trim().is_empty() {
                return Err("각 단계에 제목과 설명이 필요합니다.".into());
            }
            if let Some(file) = &step.file {
                let source = read(repo, file)?;
                if let Some(start) = step.start {
                    let end = step.end.unwrap_or(start);
                    if start == 0 || end < start || end as usize > source.split('\n').count() {
                        return Err(format!("{file} 줄 범위를 확인하세요."));
                    }
                }
            }
            if step.start.is_some() && step.file.is_none()
                || step.end.is_some() && step.start.is_none()
            {
                return Err("file과 start를 지정하세요.".into());
            }
        }
        Ok(())
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Presentation {
    repo: PathBuf,
    guide: Option<Guide>,
}
#[derive(Default)]
pub struct Inbox(Mutex<Vec<Presentation>>);

#[tauri::command]
pub fn receive(inbox: State<'_, Inbox>, workspace: State<'_, Workspace>) -> Vec<Presentation> {
    let pending = std::mem::take(&mut *inbox.0.lock().unwrap());
    if let Some(last) = pending.last() {
        workspace.activate(last.repo.clone())
    }
    pending
}
fn socket() -> Response<PathBuf> {
    let dir = std::env::home_dir()
        .ok_or("HOME is missing")?
        .join(".ask-code");
    fs::create_dir_all(&dir).map_err(err)?;
    if fs::symlink_metadata(&dir).map_err(err)?.is_symlink() {
        return Err("Invalid socket directory".into());
    }
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(err)?;
    Ok(dir.join("desktop.sock"))
}
fn enqueue(app: &AppHandle, conn: &mut UnixStream) -> Response<()> {
    conn.set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(err)?;
    let mut data = vec![];
    conn.take(MAX + 1).read_to_end(&mut data).map_err(err)?;
    if data.len() as u64 > MAX {
        return Err("256 KiB limit".into());
    }
    let mut message: Presentation = serde_json::from_slice(&data).map_err(err)?;
    message.repo = root(&message.repo)?;
    if let Some(guide) = &message.guide {
        guide.validate(&message.repo)?
    }
    let inbox = app.state::<Inbox>();
    let mut pending = inbox.0.lock().unwrap();
    if pending.len() >= 16 {
        return Err("Ask Code is busy".into());
    }
    pending.push(message);
    drop(pending);
    app.emit("inbox-ready", ()).map_err(err)?;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    Ok(())
}
pub fn listen(app: AppHandle) -> Response<()> {
    let path = socket()?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_extension("lock"))
        .map_err(err)?;
    lock.try_lock().map_err(|_| "Ask Code is already running")?;
    if path.exists() {
        fs::remove_file(&path).map_err(err)?
    }
    let listener = UnixListener::bind(path).map_err(err)?;
    thread::spawn(move || {
        let _lock = lock;
        for mut stream in listener.incoming().flatten() {
            let response = enqueue(&app, &mut stream);
            let _ = serde_json::to_writer(&mut stream, &response);
        }
    });
    Ok(())
}
fn deliver(repo: PathBuf, guide: Option<Guide>) -> Response<()> {
    let data = serde_json::to_vec(&Presentation { repo, guide }).map_err(err)?;
    if data.len() as u64 > MAX {
        return Err("256 KiB limit".into());
    }
    let path = socket()?;
    let mut stream = match UnixStream::connect(&path) {
        Ok(stream) => stream,
        Err(_) => {
            // Launch Services keeps the window alive after a short-lived CLI or MCP client exits.
            // It also coalesces concurrent launches while the desktop is still binding the socket.
            launch_desktop()?;
            (0..100)
                .find_map(|_| {
                    thread::sleep(Duration::from_millis(100));
                    UnixStream::connect(&path).ok()
                })
                .ok_or("Ask Code를 실행할 수 없습니다.")?
        }
    };
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(err)?;
    stream.write_all(&data).map_err(err)?;
    stream.shutdown(Shutdown::Write).map_err(err)?;
    serde_json::from_reader(stream).map_err(err)?
}

struct Server {
    repo: PathBuf,
}
#[tool_handler(
    name = "ask-code",
    instructions = "Present the current coding task as a visual walkthrough. Use repository-relative file anchors and fenced mermaid diagrams. Never include secrets. This tool displays content locally without submitting it to another agent."
)]
impl rmcp::ServerHandler for Server {}
#[tool_router]
impl Server {
    #[tool(
        description = "Show a Markdown walkthrough in Ask Code, linked to the current repository. Use a Mermaid diagram, explain why the code changed and how to verify it. Use file, start and end to focus source lines per step."
    )]
    async fn present_explanation(
        &self,
        Parameters(guide): Parameters<Guide>,
    ) -> Result<String, String> {
        let repo = self.repo.clone();
        tokio::task::spawn_blocking(move || deliver(repo, Some(guide)))
            .await
            .map_err(err)??;
        Ok("Walkthrough accepted by Ask Code.".into())
    }
}

#[derive(Parser)]
#[command(version, about = "Read-only code explorer and visual ACP chat")]
struct Cli {
    #[command(subcommand)]
    command: Option<Action>,
}
#[derive(Subcommand)]
enum Action {
    /// Open a local folder
    Open {
        #[arg(default_value = ".")]
        repo: PathBuf,
    },
    /// Present Markdown (stdin if --text omitted), or a walkthrough JSON object on stdin
    Explain {
        #[arg(long, default_value = ".")]
        repo: PathBuf,
        #[arg(long,conflicts_with_all=["title","file","start","end","text"])]
        json: bool,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        text: Option<String>,
        #[arg(long)]
        file: Option<String>,
        #[arg(long, requires = "file")]
        start: Option<u32>,
        #[arg(long, requires = "start")]
        end: Option<u32>,
    },
    /// Serve present_explanation via MCP stdio, scoped to this repository
    Mcp {
        #[arg(long, default_value = ".")]
        repo: PathBuf,
    },
}
pub fn run() -> Response<bool> {
    match Cli::parse().command {
        None => return Ok(false),
        Some(Action::Open { repo }) => deliver(root(&repo)?, None)?,
        Some(Action::Explain {
            repo,
            json,
            title,
            text,
            file,
            start,
            end,
        }) => {
            let mut body = text.unwrap_or_default();
            if body.is_empty() {
                std::io::stdin()
                    .take(MAX + 1)
                    .read_to_string(&mut body)
                    .map_err(err)?;
            }
            let title = title.unwrap_or_else(|| "작업 설명".into());
            let guide = if json {
                serde_json::from_str(&body).map_err(err)?
            } else {
                Guide {
                    title: title.clone(),
                    steps: vec![Step {
                        title,
                        body,
                        file,
                        start,
                        end,
                    }],
                }
            };
            deliver(root(&repo)?, Some(guide))?;
        }
        Some(Action::Mcp { repo }) => {
            let server = Server { repo: root(&repo)? };
            tokio::runtime::Runtime::new()
                .map_err(err)?
                .block_on(async {
                    server
                        .serve(rmcp::transport::stdio())
                        .await
                        .map_err(err)?
                        .waiting()
                        .await
                        .map_err(err)?;
                    Ok::<(), String>(())
                })?;
        }
    }
    Ok(true)
}

fn launch_desktop() -> Response<()> {
    let exe = std::env::current_exe().map_err(err)?;
    #[cfg(target_os = "macos")]
    if let Some(bundle) = exe
        .ancestors()
        .nth(3)
        .filter(|p| p.extension().is_some_and(|e| e == "app"))
    {
        let status = Command::new("/usr/bin/open")
            .arg(bundle)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .status()
            .map_err(err)?;
        return status
            .success()
            .then_some(())
            .ok_or_else(|| "Ask Code 앱을 열 수 없습니다.".into());
    }
    use std::os::unix::process::CommandExt;
    Command::new(exe)
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_walkthrough() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().canonicalize().unwrap();
        fs::write(p.join("a"), "a\nb").unwrap();
        let mut g:Guide=serde_json::from_str(r#"{"title":"work","steps":[{"title":"one","body":"two","file":"a","start":1,"end":2}]}"#).unwrap();
        assert!(g.validate(&p).is_ok());
        g.steps[0].end = Some(3);
        assert!(g.validate(&p).is_err());
        g.steps[0].file = Some("../file".into());
        assert!(g.validate(&p).is_err());
    }
}
