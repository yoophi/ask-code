use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

const LIMIT: u64 = 1024 * 1024;
pub type Response<T> = Result<T, String>;
pub fn err(e: impl ToString) -> String {
    e.to_string()
}
fn excluded(s: &str) -> bool {
    matches!(
        s,
        "private"
            | "Private"
            | ".git"
            | "node_modules"
            | "target"
            | "dist"
            | ".todos"
            | ".next"
            | ".venv"
            | "build"
            | "coverage"
    )
}

pub fn root(path: &Path) -> Response<PathBuf> {
    let allowed = |p: &Path| {
        !p.components()
            .any(|c| matches!(c.as_os_str().to_str(), Some("private" | "Private" | ".git")))
    };
    if !allowed(path) {
        return Err("제외된 경로입니다.".into());
    }
    let p = path.canonicalize().map_err(err)?;
    if !allowed(&p) || !p.is_dir() || p.to_str().is_none() {
        return Err("열 수 없는 폴더입니다.".into());
    }
    Ok(p)
}

fn resolve(root: &Path, relative: &str) -> Response<PathBuf> {
    let mut path = root.to_owned();
    for part in Path::new(relative).components() {
        let Component::Normal(name) = part else {
            return Err("저장소 상대 경로가 필요합니다.".into());
        };
        if excluded(&name.to_string_lossy()) {
            return Err("제외된 경로입니다.".into());
        }
        path.push(name);
        if fs::symlink_metadata(&path).map_err(err)?.is_symlink() {
            return Err("심볼릭 링크는 열지 않습니다.".into());
        }
    }
    let real = path.canonicalize().map_err(err)?;
    if !real.starts_with(root)
        || real
            .strip_prefix(root)
            .unwrap()
            .components()
            .any(|c| excluded(&c.as_os_str().to_string_lossy()))
    {
        return Err("허용되지 않은 경로입니다.".into());
    }
    Ok(real)
}

#[derive(Default)]
pub struct Workspace(pub Mutex<Option<PathBuf>>);
impl Workspace {
    pub fn activate(&self, path: PathBuf) {
        *self.0.lock().unwrap() = Some(path)
    }
    pub fn check(&self, path: PathBuf) -> Response<PathBuf> {
        if self.0.lock().unwrap().as_ref() != Some(&path) {
            return Err("열린 폴더가 바뀌었습니다.".into());
        }
        Ok(path)
    }
}

#[tauri::command]
pub async fn choose_folder(
    app: AppHandle,
    state: State<'_, Workspace>,
) -> Response<Option<PathBuf>> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = root(&folder.into_path().map_err(err)?)?;
    state.activate(path.clone());
    Ok(Some(path))
}
#[derive(Serialize)]
pub struct Entry {
    name: String,
    dir: bool,
}

fn list(root: &Path, path: &str) -> Response<Vec<Entry>> {
    let mut files = Vec::new();
    for item in fs::read_dir(resolve(root, path)?).map_err(err)? {
        let item = item.map_err(err)?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if excluded(&name) {
            continue;
        }
        let kind = item.file_type().map_err(err)?;
        if kind.is_file() || kind.is_dir() {
            files.push(Entry {
                name,
                dir: kind.is_dir(),
            })
        }
    }
    files.sort_by_cached_key(|e| (!e.dir, e.name.to_lowercase()));
    Ok(files)
}
#[tauri::command]
pub async fn entries(
    state: State<'_, Workspace>,
    repo: PathBuf,
    path: String,
) -> Response<Vec<Entry>> {
    list(&state.check(repo)?, &path)
}
pub fn read(root: &Path, path: &str) -> Response<String> {
    let file = resolve(root, path)?;
    if !file.is_file() {
        return Err("일반 파일만 열 수 있습니다.".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(file)
        .map_err(err)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() as u64 > LIMIT {
        return Err("1 MiB를 넘는 파일입니다.".into());
    }
    if bytes.contains(&0) {
        return Err("바이너리 파일입니다.".into());
    }
    String::from_utf8(bytes).map_err(|_| "UTF-8 텍스트 파일만 지원합니다.".into())
}
#[tauri::command]
pub async fn source(state: State<'_, Workspace>, repo: PathBuf, path: String) -> Response<String> {
    read(&state.check(repo)?, &path)
}

fn git(root: &Path, args: &[&str]) -> Response<String> {
    if !root.join(".git").exists() {
        return Err("Git 저장소의 최상위 폴더를 열어 주세요.".into());
    }
    let mut child = Command::new("git")
        .current_dir(root)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "--no-pager",
            "-c",
            "log.showSignature=false",
            "-c",
            "core.quotePath=false",
        ])
        .args(args)
        .args([
            "--",
            ".",
            ":(exclude,glob)**/private/**",
            ":(exclude,glob)**/Private/**",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(err)?;
    let mut bytes = vec![];
    let result = child
        .stdout
        .take()
        .unwrap()
        .take(LIMIT + 1)
        .read_to_end(&mut bytes);
    let status = child.wait().map_err(err)?;
    result.map_err(err)?;
    if bytes.len() as u64 > LIMIT {
        return Err("변경 내용이 1 MiB를 넘습니다.".into());
    }
    if !status.success() {
        return Err("커밋이 없거나 Git 이력을 읽을 수 없습니다.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}
#[derive(Serialize)]
pub struct Commit {
    hash: String,
    author: String,
    date: String,
    subject: String,
}
fn history(root: &Path, skip: u32) -> Response<Vec<Commit>> {
    let data = git(
        root,
        &[
            "log",
            "-n",
            "40",
            &format!("--skip={skip}"),
            "--format=%H%x00%an%x00%as%x00%s",
        ],
    )?;
    Ok(data
        .lines()
        .filter_map(|line| {
            let mut fields = line.splitn(4, '\0');
            Some(Commit {
                hash: fields.next()?.into(),
                author: fields.next()?.into(),
                date: fields.next()?.into(),
                subject: fields.next()?.into(),
            })
        })
        .collect())
}
fn diff(root: &Path, hash: &str) -> Response<String> {
    if !matches!(hash.len(), 40 | 64) || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("잘못된 커밋 ID입니다.".into());
    }
    git(
        root,
        &[
            "show",
            "--format=fuller",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--diff-merges=first-parent",
            hash,
        ],
    )
}
#[tauri::command]
pub async fn commits(
    state: State<'_, Workspace>,
    repo: PathBuf,
    skip: u32,
) -> Response<Vec<Commit>> {
    let root = state.check(repo)?;
    tauri::async_runtime::spawn_blocking(move || history(&root, skip))
        .await
        .map_err(err)?
}
#[tauri::command]
pub async fn patch(state: State<'_, Workspace>, repo: PathBuf, hash: String) -> Response<String> {
    let root = state.check(repo)?;
    tauri::async_runtime::spawn_blocking(move || diff(&root, &hash))
        .await
        .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confines_reads() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("a.rs"), "fn main() {}").unwrap();
        std::os::unix::fs::symlink(root.join("a.rs"), root.join("link")).unwrap();
        assert_eq!(list(&root, "").unwrap().len(), 1);
        assert_eq!(read(&root, "a.rs").unwrap(), "fn main() {}");
        for path in [
            "../out",
            "/etc/passwd",
            "link",
            ".git/config",
            "private/x",
            "Private/x",
        ] {
            assert!(read(&root, path).is_err())
        }
        fs::write(root.join("a.rs"), [0, 1]).unwrap();
        assert!(read(&root, "a.rs").is_err());
        fs::write(root.join("a.rs"), vec![1; LIMIT as usize + 1]).unwrap();
        assert!(read(&root, "a.rs").is_err());
    }
    #[test]
    fn browse_history() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let run = |args: &[&str]| {
            assert!(Command::new("git")
                .current_dir(p)
                .args(args)
                .output()
                .unwrap()
                .status
                .success())
        };
        run(&["init"]);
        fs::write(p.join("lib.rs"), "hello").unwrap();
        run(&["add", "lib.rs"]);
        run(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.org",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
            "commit",
            "-m",
            "first",
        ]);
        let commits = history(p, 0).unwrap();
        assert_eq!(commits[0].subject, "first");
        assert!(diff(p, &commits[0].hash).unwrap().contains("+hello"));
        assert!(diff(p, "--output=bad").is_err());
        assert!(history(p, 1).unwrap().is_empty());
    }
}
