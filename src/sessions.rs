//! Finds the session log behind a terminal.

use crate::open_files;
use crate::parsers::{Provider, antigravity, claude, mtime_ms, opt_string, pi, read_first_record, str_at};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MatchKind {
    /// Chosen by the user.
    Manual,
    /// The agent process itself identifies this session.
    Exact,
    /// Newest session of the same directory: plausible, and labelled as a guess in the UI.
    Directory,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionMatch {
    pub provider: Provider,
    pub path: PathBuf,
    pub kind: MatchKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionBinding {
    pub provider: Provider,
    pub file_path: PathBuf,
}

pub struct TerminalFacts<'a> {
    pub provider: Provider,
    pub pid: Option<u32>,
    pub cwd: &'a str,
    pub title: &'a str,
    /// When its terminal was opened.
    pub since: Option<u64>,
}

/// Never falls back to "the newest session anywhere": showing one agent's conversation while
/// sending to another is worse than showing none.
pub fn find_session(home: &Path, facts: &TerminalFacts) -> Option<SessionMatch> {
    let found = |path, kind| Some(SessionMatch { provider: facts.provider, path, kind });
    match facts.provider {
        Provider::Claude => {
            if let Some(id) = facts.pid.and_then(|pid| claude_session_id(home, pid)) {
                // A session that has not written its log yet has no file; that is not a miss.
                return found(claude_log(home, &id)?, MatchKind::Exact);
            }
            let dir = home.join(".claude/projects").join(encode_claude_project_dir(facts.cwd));
            found(newest(jsonl_in(&dir))?, MatchKind::Directory)
        }
        Provider::Codex => {
            let logs = codex_logs(home);
            let recent: Vec<PathBuf> = logs.iter().filter(|p| !is_side_thread(p)).take(40).cloned().collect();
            if let Some(path) = facts.pid.and_then(|pid| open_files::held_by(pid, &recent)) {
                return found(path, MatchKind::Exact);
            }
            let in_cwd = |path: &&PathBuf| is_codex_in(path, facts.cwd);
            // The daemon owns the file rather than the terminal's process, but Codex puts the
            // thread name in the terminal title.
            let named = codex_ids_titled(home, facts.title);
            if let Some(path) = logs.iter().filter(|p| named.iter().any(|id| file_name(p).contains(id))).find(in_cwd) {
                return found(path.clone(), MatchKind::Exact);
            }
            found(recent.iter().find(in_cwd)?.clone(), MatchKind::Directory)
        }
        Provider::Antigravity => {
            let locks: Vec<PathBuf> = files_in(&home.join(".gemini/antigravity-cli/presence"), "lock");
            let lock = open_files::held_by(facts.pid?, &locks)?;
            let log = antigravity_log(home, lock.file_stem()?.to_str()?);
            log.is_file().then_some(())?;
            found(log, MatchKind::Exact)
        }
        Provider::Pi => {
            // It names no file, but it has written to it since the terminal was opened.
            let mut logs = jsonl_in(&pi_folder(home, facts.cwd));
            logs.retain(|p| fs::metadata(p).is_ok_and(|m| mtime_ms(&m) >= facts.since.unwrap_or(0)));
            sort_newest(&mut logs);
            let named = |path: &&PathBuf| pi_title(path).0.is_some_and(|name| is_pi_title(facts.title, &name));
            if let Some(path) = logs.iter().take(20).find(named) {
                return found(path.clone(), MatchKind::Exact);
            }
            let kind = if logs.len() == 1 && facts.since.is_some() { MatchKind::Exact } else { MatchKind::Directory };
            found(logs.into_iter().next()?, kind)
        }
    }
}

/// The agent's process itself tells its session, whether or not that has a log yet.
pub fn names_its_own(home: &Path, facts: &TerminalFacts) -> bool {
    match facts.provider {
        Provider::Claude => facts.pid.is_some_and(|pid| claude_session_id(home, pid).is_some()),
        Provider::Antigravity => find_session(home, facts).is_some(),
        // By its title at best, which another session may have too.
        Provider::Codex | Provider::Pi => false,
    }
}

/// The id by which an agent goes on with a session, from the path of its log.
pub fn id_of(provider: Provider, log: &Path) -> Option<String> {
    let stem = log.file_stem()?.to_str()?;
    let id = match provider {
        Provider::Claude => stem,
        // After the time.
        Provider::Codex => stem.get(stem.len().checked_sub(36)?..)?,
        Provider::Antigravity => log.ancestors().nth(3).map(file_name)?,
        Provider::Pi => stem.split_once('_')?.1,
    };
    // It becomes part of a command.
    let plain = id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    plain.then(|| id.to_string())
}

/// Where to go on with a session, given a folder it was in. Claude finds it only in the one it was
/// started in, while its log also tells of those it went to from there.
pub fn folder_of(provider: Provider, log: &Path, seen: &str, cwd: &str) -> String {
    let project = log.parent().map(file_name).unwrap_or("");
    let is_it = |folder: &&str| encode_claude_project_dir(folder) == project;
    let above = || Path::new(seen).ancestors().filter_map(Path::to_str);
    let found = (provider == Provider::Claude).then(|| above().chain([cwd]).find(is_it)).flatten();
    found.unwrap_or(if seen.is_empty() { cwd } else { seen }).to_string()
}

/// The agent's process names a session it hasn't written down yet, as after `/clear`.
pub fn is_unwritten(home: &Path, facts: &TerminalFacts) -> bool {
    let id = facts.pid.filter(|_| facts.provider == Provider::Claude).and_then(|pid| claude_session_id(home, pid));
    id.is_some_and(|id| claude_log(home, &id).is_none())
}

pub fn claude_session_id(home: &Path, pid: u32) -> Option<String> {
    let raw = fs::read(home.join(format!(".claude/sessions/{pid}.json"))).ok()?;
    let id = str_at(&serde_json::from_slice(&raw).ok()?, "sessionId").to_string();
    (!id.is_empty()).then_some(id)
}

fn claude_log(home: &Path, id: &str) -> Option<PathBuf> {
    let name = format!("{id}.jsonl");
    fs::read_dir(home.join(".claude/projects"))
        .ok()?
        .flatten()
        .map(|dir| dir.path().join(&name))
        .find(|path| path.is_file())
}

fn antigravity_log(home: &Path, id: &str) -> PathBuf {
    home.join(".gemini/antigravity-cli/brain").join(id).join(".system_generated/logs/transcript.jsonl")
}

fn pi_folder(home: &Path, cwd: &str) -> PathBuf {
    home.join(".pi/agent/sessions").join(encode_pi_dir(cwd))
}

pub fn encode_pi_dir(cwd: &str) -> String {
    let cwd = cwd.trim_end_matches(['/', '\\']);
    let name = cwd.strip_prefix(['/', '\\']).unwrap_or(cwd).replace(['/', '\\', ':'], "-");
    format!("--{name}--")
}

/// "π - name - folder"
fn is_pi_title(title: &str, name: &str) -> bool {
    title.split_once(" - ").and_then(|(_, rest)| rest.strip_prefix(name)).is_some_and(|rest| rest.starts_with(" - "))
}

/// The name of a session and its first message. A name comes early, or late when it is changed.
fn pi_title(path: &Path) -> (Option<String>, Option<String>) {
    const PART: u64 = 256 << 10;
    let read = || {
        let mut file = File::open(path).ok()?;
        let size = file.metadata().ok()?.len();
        let mut buf = Vec::new();
        file.by_ref().take(PART).read_to_end(&mut buf).ok()?;
        if size > PART {
            buf.push(b'\n');
            file.seek(SeekFrom::Start(PART.max(size - PART))).ok()?;
            file.read_to_end(&mut buf).ok()?;
        }
        Some(buf)
    };
    let buf = read().unwrap_or_default();
    pi::title(buf.split(|b| *b == b'\n').filter_map(|line| serde_json::from_slice(line).ok()))
}

/// All rollout logs, newest first.
fn codex_logs(home: &Path) -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                if depth < 4 {
                    walk(&path, depth + 1, out);
                }
            } else if path.extension().is_some_and(|e| e == "jsonl") {
                out.push(path);
            }
        }
    }
    let mut out = Vec::new();
    walk(&home.join(".codex/sessions"), 0, &mut out);
    sort_newest(&mut out);
    out
}

/// Codex runs helpers, such as the reviewer of its approvals, as threads with logs of their own. The
/// same process holds those open and often wrote to them last, but nobody talks to them.
fn is_side_thread(path: &Path) -> bool {
    static KNOWN: LazyLock<Mutex<HashMap<PathBuf, bool>>> = LazyLock::new(Default::default);
    if let Some(known) = KNOWN.lock().unwrap().get(path) {
        return *known;
    }
    // Without its first line yet, ask again next time.
    let Some(first) = read_first_record(path) else { return false };
    let side = first.pointer("/payload/source/subagent").is_some_and(|s| !s.is_null());
    KNOWN.lock().unwrap().insert(path.to_path_buf(), side);
    side
}

fn codex_cwd(path: &Path) -> Option<String> {
    read_first_record(path)?.pointer("/payload/cwd").and_then(Value::as_str).map(str::to_string)
}

fn is_codex_in(path: &Path, folder: &str) -> bool {
    codex_cwd(path).is_some_and(|cwd| normalize_path(&cwd) == normalize_path(folder))
}

/// Latest name of each thread: the index is append-only, so later lines win.
fn codex_thread_names(home: &Path) -> HashMap<String, String> {
    fs::read_to_string(home.join(".codex/session_index.jsonl"))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .map(|v| (str_at(&v, "id").to_string(), str_at(&v, "thread_name").to_string()))
        .collect()
}

fn codex_ids_titled(home: &Path, title: &str) -> Vec<String> {
    // "thread name | folder", possibly behind a spinner glyph.
    let title = title.rsplit_once(" | ").map_or(title, |(name, _)| name).trim();
    codex_thread_names(home)
        .into_iter()
        .filter(|(id, name)| !id.is_empty() && name.chars().count() >= 2 && title.ends_with(name.as_str()))
        .map(|(id, _)| id)
        .collect()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub provider: Provider,
    pub id: String,
    pub file_path: PathBuf,
    pub mtime_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
}

/// Recent sessions of one provider, for choosing by hand: those of one folder, or of all. Antigravity
/// doesn't say in its logs which folder they are of.
pub fn list_sessions(home: &Path, provider: Provider, cwd: Option<&str>, max: usize) -> Vec<SessionSummary> {
    let mut paths = match provider {
        Provider::Claude if let Some(cwd) = cwd => {
            jsonl_in(&home.join(".claude/projects").join(encode_claude_project_dir(cwd)))
        }
        Provider::Claude => subdirs(&home.join(".claude/projects")).iter().flat_map(|d| jsonl_in(d)).collect(),
        Provider::Codex => codex_logs(home),
        Provider::Pi if let Some(cwd) = cwd => jsonl_in(&pi_folder(home, cwd)),
        Provider::Pi => subdirs(&home.join(".pi/agent/sessions")).iter().flat_map(|d| jsonl_in(d)).collect(),
        Provider::Antigravity => subdirs(&home.join(".gemini/antigravity-cli/brain"))
            .iter()
            .map(|d| antigravity_log(home, file_name(d)))
            .filter(|p| p.is_file())
            .collect(),
    };
    sort_newest(&mut paths);
    let wanted = |path: &PathBuf| {
        provider != Provider::Codex || !is_side_thread(path) && cwd.is_none_or(|cwd| is_codex_in(path, cwd))
    };
    let paths: Vec<PathBuf> = paths.into_iter().filter(wanted).take(max).collect();
    let names = if provider == Provider::Codex { codex_thread_names(home) } else { HashMap::new() };
    paths
        .into_iter()
        .map(|path| {
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
            let (id, title, folder) = match provider {
                Provider::Claude => {
                    let (title, folder) = claude_title(&path).unwrap_or_default();
                    (stem, title, folder)
                }
                Provider::Codex => {
                    let named = names.iter().find(|(id, _)| !id.is_empty() && stem.contains(id.as_str()));
                    let (id, title) = named.map_or((stem.clone(), None), |(id, name)| (id.clone(), Some(name.clone())));
                    (id, title, codex_cwd(&path))
                }
                Provider::Antigravity => {
                    let id = path.ancestors().nth(3).map(file_name).unwrap_or("").to_string();
                    let title =
                        read_first_record(&path).map(|r| antigravity::user_request(str_at(&r, "content")).to_string());
                    (id, title, None)
                }
                Provider::Pi => {
                    let (name, first) = pi_title(&path);
                    let id = stem.split_once('_').map_or(stem.as_str(), |(_, id)| id).to_string();
                    (id, name.or(first), read_first_record(&path).and_then(|r| opt_string(&r, "cwd")))
                }
            };
            let mtime_ms = fs::metadata(&path).map_or(0, |m| mtime_ms(&m));
            let title = title.map(|t| t.chars().take(80).collect::<String>().replace('\n', " "));
            SessionSummary { provider, id, file_path: path, mtime_ms, title: title.filter(|t| !t.is_empty()), folder }
        })
        .collect()
}

/// Its title and folder.
fn claude_title(path: &Path) -> Option<(Option<String>, Option<String>)> {
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(size.saturating_sub(256 << 10))).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let (mut custom, mut auto, mut first, mut folder) = (None, None, None, None);
    for line in text.lines() {
        if folder.is_none() && line.contains("\"cwd\":") {
            let record = serde_json::from_str::<Value>(line).unwrap_or_default();
            folder = record.get("cwd").and_then(Value::as_str).map(str::to_string);
        }
        if !(line.contains("-title\"") || (first.is_none() && line.contains("\"type\":\"user\""))) {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(line) else { continue };
        match str_at(&record, "type") {
            "custom-title" => custom = Some(str_at(&record, "customTitle").to_string()),
            "ai-title" => auto = Some(str_at(&record, "aiTitle").to_string()),
            "user" if first.is_none() => {
                first = record.pointer("/message/content").and_then(Value::as_str).and_then(claude::clean_user_text);
            }
            _ => {}
        }
    }
    Some((custom.or(auto).or(first), folder))
}

/// Only session logs may be opened on request; anything else would expose arbitrary files.
pub fn is_session_log(home: &Path, provider: Provider, path: &Path) -> bool {
    let root = match provider {
        Provider::Claude => home.join(".claude/projects"),
        Provider::Codex => home.join(".codex/sessions"),
        Provider::Antigravity => home.join(".gemini/antigravity-cli/brain"),
        Provider::Pi => home.join(".pi/agent/sessions"),
    };
    let (Ok(root), Ok(path)) = (root.canonicalize(), path.canonicalize()) else {
        return false;
    };
    path.starts_with(root) && path.is_file() && path.extension().is_some_and(|e| e == "jsonl")
}

pub fn is_same_file(a: &Path, b: &Path) -> bool {
    a == b || a.canonicalize().is_ok_and(|a| b.canonicalize().is_ok_and(|b| a == b))
}

pub fn normalize_path(path: &str) -> String {
    let path = path.replace('\\', "/");
    let path = path.trim_end_matches('/');
    if cfg!(windows) { path.to_lowercase() } else { path.to_string() }
}

pub fn encode_claude_project_dir(cwd: &str) -> String {
    cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

fn file_name(path: &Path) -> &str {
    path.file_name().and_then(|n| n.to_str()).unwrap_or("")
}

fn subdirs(dir: &Path) -> Vec<PathBuf> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries.map(|e| e.path()).filter(|p| p.is_dir()).collect()
}

fn files_in(dir: &Path, extension: &str) -> Vec<PathBuf> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries.map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == extension)).collect()
}

fn jsonl_in(dir: &Path) -> Vec<PathBuf> {
    files_in(dir, "jsonl")
}

fn sort_newest(paths: &mut [PathBuf]) {
    paths.sort_by_cached_key(|p| std::cmp::Reverse(fs::metadata(p).map_or(0, |m| mtime_ms(&m))));
}

fn newest(mut paths: Vec<PathBuf>) -> Option<PathBuf> {
    sort_newest(&mut paths);
    paths.into_iter().next()
}
