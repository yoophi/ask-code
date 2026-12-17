//! One standalone Markdown file per acknowledged question, outside the checkout.
use crate::repository::{err, Response, Workspace};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    id: Uuid,
    asked_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    updated_at: Option<u64>,
    question: String,
    path: Option<String>,
    hash: Option<String>,
    start: Option<u32>,
    end: Option<u32>,
    wiki: Option<String>,
    complete: bool,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Turn {
    #[serde(flatten)]
    meta: Metadata,
    answer: String,
}

fn directory(data: &Path, repo: &Path) -> PathBuf {
    let digest = Sha256::digest(repo.as_os_str().as_encoded_bytes());
    data.join("history").join("v1").join(format!("{digest:x}"))
}

fn folder(app: &AppHandle, state: &Workspace, repo: PathBuf) -> Response<PathBuf> {
    let repo = state.check(repo)?;
    Ok(directory(&app.path().app_data_dir().map_err(err)?, &repo))
}

fn file(dir: &Path, asked_at: u64, id: Uuid) -> PathBuf {
    dir.join(format!("{asked_at}-{id}.md"))
}

fn save(dir: &Path, turn: &Turn) -> Response<()> {
    fs::create_dir_all(dir).map_err(err)?;
    let target = file(dir, turn.meta.asked_at, turn.meta.id);
    // A single-line JSON mapping is also valid YAML. Never parse the answer as metadata.
    let header = serde_json::to_string(&turn.meta).map_err(err)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    write!(temp, "---\naskCode: {header}\n---\n\n{}", turn.answer).map_err(err)?;
    temp.persist(target).map_err(err)?;
    Ok(())
}

fn parse(text: &str) -> Option<Turn> {
    let (header, answer) = text
        .strip_prefix("---\naskCode: ")?
        .split_once("\n---\n\n")?;
    Some(Turn {
        meta: serde_json::from_str(header).ok()?,
        answer: answer.to_owned(),
    })
}

fn list(dir: &Path) -> Response<Vec<Turn>> {
    let mut turns = vec![];
    let files = match fs::read_dir(dir) {
        Ok(files) => files,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(turns),
        Err(e) => return Err(err(e)),
    };
    for entry in files {
        let entry = entry.map_err(err)?;
        let path = entry.path();
        if path.extension().is_none_or(|ext| ext != "md")
            || !entry.file_type().map_err(err)?.is_file()
        {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        if let Some(turn) = parse(&text) {
            if path == file(dir, turn.meta.asked_at, turn.meta.id) {
                turns.push(turn);
            }
        }
    }
    turns.sort_by_key(|turn| std::cmp::Reverse(turn.meta.asked_at));
    Ok(turns)
}

#[tauri::command]
pub async fn save_turn(
    app: AppHandle,
    state: State<'_, Workspace>,
    repo: PathBuf,
    turn: Turn,
) -> Response<()> {
    save(&folder(&app, &state, repo)?, &turn)
}

#[tauri::command]
pub async fn list_turns(
    app: AppHandle,
    state: State<'_, Workspace>,
    repo: PathBuf,
) -> Response<Vec<Turn>> {
    let dir = folder(&app, &state, repo)?;
    tauri::async_runtime::spawn_blocking(move || list(&dir))
        .await
        .map_err(err)?
}

#[tauri::command]
pub async fn delete_turn(
    app: AppHandle,
    state: State<'_, Workspace>,
    repo: PathBuf,
    asked_at: u64,
    id: Uuid,
) -> Response<()> {
    fs::remove_file(file(&folder(&app, &state, repo)?, asked_at, id)).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn standalone_history_is_scoped_ordered_and_replaceable() {
        let data = tempfile::tempdir().unwrap();
        let a = directory(data.path(), Path::new("/one/repo"));
        let b = directory(data.path(), Path::new("/two/repo"));
        let mut turn = Turn {
            meta: Metadata {
                id: Uuid::new_v4(),
                asked_at: 3,
                updated_at: None,
                question: "질문\n---\n\n내용".into(),
                path: Some("a.ts".into()),
                hash: None,
                start: Some(2),
                end: Some(4),
                wiki: Some("run".into()),
                complete: false,
            },
            answer: String::new(),
        };
        save(&a, &turn).unwrap();
        assert_eq!(list(&a).unwrap()[0], turn);
        turn.meta.complete = true;
        turn.meta.updated_at = Some(5);
        turn.answer = "## 호출부\n\n---\n\n[정의](a.ts#L2)".into();
        save(&a, &turn).unwrap();
        let refreshed = list(&a).unwrap();
        assert_eq!(refreshed.len(), 1);
        assert_eq!(refreshed[0], turn);
        let path = file(&a, 3, turn.meta.id);
        assert!(fs::read_to_string(&path).unwrap().ends_with(&turn.answer));
        turn.meta.asked_at = 2;
        save(&a, &turn).unwrap();
        fs::write(a.join("broken.md"), "broken").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&path, a.join("link.md")).unwrap();
        let saved = list(&a).unwrap();
        assert_eq!(saved.len(), 2);
        assert_eq!(saved[1], turn);
        assert!(list(&b).unwrap().is_empty());
        fs::remove_file(path).unwrap();
        assert_eq!(list(&a).unwrap(), vec![turn]);
        assert!(serde_json::from_str::<Uuid>(r#""../bad""#).is_err());
    }
}
