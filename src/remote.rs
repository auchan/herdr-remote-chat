//! Conversations on other machines. While somebody looks at one, a script over there follows its log,
//! and the last part of that is copied here, where it is read like any other.

use crate::app::App;
use crate::hc::{self, Terminal};
use crate::parsers::{ENOUGH_MESSAGES, Provider};
use crate::process::Failure;
use crate::sessions::{self, MatchKind, SessionMatch, SessionSummary};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tokio::sync::Notify;

/// How much of a log to fetch: soon something to see, then more if that held only few messages.
const FIRST: u64 = 1 << 20;
const MORE: u64 = 6 << 20;
/// Half seconds the script waits for something new.
const ROUNDS: u32 = 20;
/// Nobody looks any more: stop following, and later let go of the copy.
const PARK: Duration = Duration::from_secs(40);
const FORGET: Duration = Duration::from_secs(1800);

#[derive(Debug, Clone, Default, PartialEq)]
pub enum Found {
    /// Not looked yet.
    #[default]
    Pending,
    /// Nothing was said yet.
    New,
    Nothing,
    /// The copy, and the log's path over there.
    Log(SessionMatch, String),
}

struct Follower {
    found: Found,
    used: Instant,
    wake: Arc<Notify>,
    /// How much of the beginning of the log the copy lacks.
    missing: u64,
}

#[derive(Default)]
pub struct Followers(Mutex<HashMap<String, Follower>>);

impl Followers {
    pub fn found(&self, address: &str) -> Found {
        self.0.lock().unwrap().get(address).map(|f| f.found.clone()).unwrap_or_default()
    }

    pub fn missing(&self, address: &str) -> u64 {
        self.0.lock().unwrap().get(address).map_or(0, |f| f.missing)
    }

    /// Look again, as after another session was chosen.
    pub fn wake(&self, address: &str) {
        if let Some(follower) = self.0.lock().unwrap().get(address) {
            follower.wake.notify_one();
        }
    }

    fn set_missing(&self, address: &str, missing: u64) {
        if let Some(follower) = self.0.lock().unwrap().get_mut(address) {
            follower.missing = missing;
        }
    }

    fn set(&self, address: &str, found: Found) {
        if let Some(follower) = self.0.lock().unwrap().get_mut(address) {
            follower.found = found;
        }
    }
}

/// Somebody looks at this terminal of another machine. Needs the runtime.
pub fn follow(app: &Arc<App>, terminal: &Terminal) {
    if !terminal.remote || provider_of(terminal).is_none() {
        return;
    }
    let mut followers = app.remote.0.lock().unwrap();
    if let Some(follower) = followers.get_mut(&terminal.address) {
        if follower.used.elapsed() > PARK {
            follower.wake.notify_one();
        }
        follower.used = Instant::now();
        return;
    }
    let wake = Arc::new(Notify::new());
    let follower = Follower { found: Found::Pending, used: Instant::now(), wake: wake.clone(), missing: 0 };
    followers.insert(terminal.address.clone(), follower);
    tokio::spawn(run(app.clone(), terminal.address.clone(), wake));
}

fn provider_of(terminal: &Terminal) -> Option<Provider> {
    terminal.provider.as_deref().and_then(Provider::parse)
}

/// What the script goes by.
#[derive(Debug, Clone, PartialEq)]
struct Facts {
    provider: Provider,
    pid: String,
    folder: String,
    cwd: String,
    name: String,
    since: u64,
    turn: u64,
    manual: String,
}

fn facts(app: &App, address: &str) -> Option<Facts> {
    let terminal = app.terminal(address)?;
    let provider = provider_of(&terminal)?;
    let manual = app.binding(address).filter(|b| b.provider == provider);
    Some(Facts {
        provider,
        pid: terminal.pid.map(|pid| pid.to_string()).unwrap_or_default(),
        folder: folder_of(provider, &terminal.cwd),
        name: thread_name(provider, &terminal.raw_title, &terminal.cwd),
        since: terminal.created_ms.unwrap_or(0) / 1000,
        turn: terminal.turn,
        manual: manual.map(|b| b.file_path.to_string_lossy().into_owned()).unwrap_or_default(),
        cwd: terminal.cwd,
    })
}

fn folder_of(provider: Provider, cwd: &str) -> String {
    match provider {
        Provider::Claude => sessions::encode_claude_project_dir(cwd),
        Provider::Pi => sessions::encode_pi_dir(cwd),
        _ => String::new(),
    }
}

/// The session's name as the title gives it: "⠋ name | folder" of Codex, "π - name - folder" of Pi.
pub fn thread_name(provider: Provider, title: &str, cwd: &str) -> String {
    let folder = cwd.rsplit('/').next().unwrap_or("");
    // Codex puts "[ ! ] Action Required | " before it while it asks something.
    let title = title.split_once("Action Required | ").map_or(title, |(_, title)| title);
    let name = match provider {
        Provider::Codex => title.rsplit_once(" | ").map_or(title, |(name, _)| name).trim(),
        Provider::Pi => {
            title.split_once(" - ").and_then(|(_, rest)| rest.strip_suffix(folder)?.strip_suffix(" - ")).unwrap_or("")
        }
        _ => "",
    };
    let name = match name.split_once(' ') {
        Some((mark, rest)) if mark.chars().count() == 1 && !mark.chars().all(char::is_alphanumeric) => rest,
        _ => name,
    };
    // As it stands in the log's JSON.
    let quoted = serde_json::to_string(name).unwrap_or_default();
    quoted.trim_start_matches('"').strip_suffix('"').unwrap_or("").to_string()
}

/// The last part of a log, copied here to the same place in a file that is empty before it. The file goes with it.
struct Copy {
    file: PathBuf,
    log: String,
    kind: MatchKind,
    /// How far into the log it reaches, and whether it has it from the beginning.
    end: u64,
    whole: bool,
}

impl Copy {
    fn found(&self, provider: Provider) -> Found {
        Found::Log(SessionMatch { provider, path: self.file.clone(), kind: self.kind }, self.log.clone())
    }
}

impl Drop for Copy {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.file);
    }
}

/// Under a name that never comes again: browsers keep pictures by it.
pub fn new_file(folder: &Path, missing: u64) -> std::io::Result<PathBuf> {
    fs::create_dir_all(folder)?;
    let file = folder.join(format!("{:032x}.jsonl", rand::random::<u128>()));
    crate::config::write_private(&file, b"")?;
    if missing > 0 {
        let empty = OpenOptions::new().write(true).open(&file)?;
        make_sparse(&empty);
        empty.set_len(missing)?;
    }
    Ok(file)
}

/// Elsewhere files are so by themselves. Without it the empty part takes room, no more.
#[cfg(windows)]
fn make_sparse(file: &File) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::{IO::DeviceIoControl, Ioctl::FSCTL_SET_SPARSE};
    let (none, mut returned) = (std::ptr::null(), 0);
    // SAFETY: the handle is open, and this call takes neither input nor output.
    unsafe {
        let handle = file.as_raw_handle();
        DeviceIoControl(handle, FSCTL_SET_SPARSE, none, 0, none.cast_mut(), 0, &mut returned, std::ptr::null_mut());
    }
}

#[cfg(not(windows))]
fn make_sparse(_: &File) {}

/// Puts an earlier part of the log in its place.
pub fn fill(file: &Path, start: u64, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = OpenOptions::new().write(true).open(file)?;
    // Nothing that was read has changed, so its reader needn't look at it all again.
    let modified = file.metadata()?.modified()?;
    file.seek(SeekFrom::Start(start))?;
    file.write_all(bytes)?;
    file.set_modified(modified)
}

/// Gets some more of a log on another machine if what is here before this record runs out. Says whether it did.
pub async fn fetch_earlier(app: &Arc<App>, address: &str, before: u64) -> Result<bool, Failure> {
    let missing = app.remote.missing(address);
    let Found::Log(session, log) = app.remote.found(address) else { return Ok(false) };
    if missing == 0 || before.saturating_sub(missing) >= FIRST {
        return Ok(false);
    }
    let start = missing.saturating_sub(MORE);
    let script = r#"tail -c "+$2" "$1" | head -c "$3""#;
    let argv = ["sh", "-c", script, "sh", &log, &(start + 1).to_string(), &(missing - start).to_string()];
    let machine = address.split_once('/').map_or("", |(machine, _)| machine);
    let bytes = hc::exec_bytes(&argv.map(str::to_string), Some(machine), Duration::from_secs(60)).await?;
    if bytes.len() as u64 != missing - start {
        return Err("The earlier part of this session could not be read".to_string().into());
    }
    let filled = tokio::task::spawn_blocking({
        let file = session.path.clone();
        move || fill(&file, start, &bytes)
    });
    filled.await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    // Unless another session is shown by now, or another page got further.
    let mut followers = app.remote.0.lock().unwrap();
    if let Some(follower) = followers.get_mut(address)
        && matches!(&follower.found, Found::Log(now, _) if now.path == session.path)
    {
        follower.missing = follower.missing.min(start);
    }
    Ok(true)
}

pub fn folder(data_dir: &Path) -> PathBuf {
    data_dir.join("remote")
}

async fn run(app: Arc<App>, address: String, wake: Arc<Notify>) {
    let mut copy: Option<Copy> = None;
    let mut last: Option<Facts> = None;
    let mut kind = String::new();
    let (mut window, mut failures) = (FIRST, 0);
    let mut changes = app.terminals.subscribe();
    loop {
        let idle = app.remote.0.lock().unwrap().get(&address).map_or(FORGET, |f| f.used.elapsed());
        let now = facts(&app, &address);
        let Some(now) = now.filter(|_| idle < FORGET) else { break };
        if idle > PARK {
            let _ = tokio::time::timeout(Duration::from_secs(60), wake.notified()).await;
            continue;
        }
        if last.as_ref().is_some_and(|l| l.provider != now.provider) {
            (copy, window) = (None, FIRST);
            kind.clear();
            app.remote.set(&address, Found::Pending);
        }
        last = Some(now.clone());
        let machine = address.split_once('/').map_or("", |(machine, _)| machine);
        let asked = ask(machine, &now, &kind, copy.as_ref(), window);
        let changed = async {
            loop {
                if changes.changed().await.is_err() {
                    std::future::pending::<()>().await;
                }
                if facts(&app, &address).as_ref() != Some(&now) {
                    break;
                }
            }
        };
        let answer = tokio::select! {
            answer = asked => answer,
            () = changed => continue,
            () = wake.notified() => continue,
        };
        // Still being shown until the new one is set.
        let mut old = None;
        let taken = match answer {
            Ok(out) => take(&app, &address, now.provider, &mut copy, &mut old, &out).map_err(|e| e.to_string()),
            Err(e) => Err(e.message),
        };
        match taken {
            Ok((said, found)) => {
                failures = 0;
                if let Found::Log(session, _) = &found {
                    // Of a new session, start small again.
                    let few = copy.as_ref().is_some_and(|c| !c.whole) && messages_in(&app, session) < ENOUGH_MESSAGES;
                    if few && window == FIRST {
                        app.remote.set(&address, found);
                        window = MORE;
                        // Which only a script that knows of no copy sends.
                        kind.clear();
                        continue;
                    }
                }
                kind = said;
                app.remote.set(&address, found);
            }
            Err(_) => {
                // The screen is still there to show. What was read so far stays.
                if app.remote.found(&address) == Found::Pending {
                    app.remote.set(&address, Found::Nothing);
                }
                failures += 1;
                let pause = Duration::from_secs(if failures < 3 { 3 } else { 15 });
                let _ = tokio::time::timeout(pause, wake.notified()).await;
            }
        }
    }
    app.remote.0.lock().unwrap().remove(&address);
}

fn messages_in(app: &App, session: &SessionMatch) -> usize {
    app.reader(session).map_or(0, |reader| reader.lock().unwrap().transcript().messages().len())
}

/// Line ends of Windows would break it.
fn script(text: &str) -> String {
    text.replace('\r', "")
}

async fn ask(machine: &str, facts: &Facts, kind: &str, copy: Option<&Copy>, window: u64) -> Result<Vec<u8>, Failure> {
    let provider = provider_name(facts.provider);
    // Without a kind, it is to send all it can.
    let copy = copy.filter(|_| !kind.is_empty());
    let argv = [
        "sh".into(),
        "-c".into(),
        script(include_str!("follow.sh")),
        "sh".into(),
        provider,
        facts.pid.clone(),
        facts.folder.clone(),
        facts.cwd.clone(),
        facts.name.clone(),
        facts.since.to_string(),
        facts.turn.to_string(),
        facts.manual.clone(),
        kind.to_string(),
        copy.map(|c| c.log.clone()).unwrap_or_default(),
        copy.map_or(0, |c| c.end).to_string(),
        window.to_string(),
        ROUNDS.to_string(),
    ];
    hc::exec_bytes(&argv, Some(machine), Duration::from_secs(45)).await
}

fn provider_name(provider: Provider) -> String {
    serde_json::to_value(provider).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
}

/// Kind, where the bytes after this line begin in the log, and its path.
pub fn parse_answer(out: &[u8]) -> Option<(&str, u64, &str, &[u8])> {
    let end = out.iter().position(|b| *b == b'\n')?;
    let mut parts = std::str::from_utf8(&out[..end]).ok()?.splitn(3, '\t');
    Some((parts.next()?, parts.next()?.parse().ok()?, parts.next()?, &out[end + 1..]))
}

/// What the script said, and what to show for it. A copy that is replaced goes to `old`.
fn take(
    app: &App,
    address: &str,
    provider: Provider,
    copy: &mut Option<Copy>,
    old: &mut Option<Copy>,
    out: &[u8],
) -> std::io::Result<(String, Found)> {
    let (said, start, log, bytes) = parse_answer(out).ok_or_else(|| std::io::Error::other("no answer"))?;
    let kind = match said {
        "manual" => MatchKind::Manual,
        "exact" => MatchKind::Exact,
        "directory" => MatchKind::Directory,
        _ => {
            *old = copy.take();
            return Ok((said.to_string(), if said == "new" { Found::New } else { Found::Nothing }));
        }
    };
    if !copy.as_ref().is_some_and(|c| c.log == log && c.end == start) {
        let file = new_file(&folder(&app.data_dir), start)?;
        app.remote.set_missing(address, start);
        *old = copy.replace(Copy { file, log: log.to_string(), kind, end: start, whole: start == 0 });
    }
    let copy = copy.as_mut().expect("just made");
    if !bytes.is_empty() {
        OpenOptions::new().append(true).open(&copy.file)?.write_all(bytes)?;
        copy.end += bytes.len() as u64;
    }
    copy.kind = kind;
    Ok((said.to_string(), copy.found(provider)))
}

/// Whether this can be the path of a session log over there.
pub fn is_session_log(provider: Provider, path: &str) -> bool {
    let root = match provider {
        Provider::Claude => "/.claude/projects/",
        Provider::Codex => "/.codex/sessions/",
        Provider::Antigravity => "/.gemini/antigravity-cli/brain/",
        Provider::Pi => "/.pi/agent/sessions/",
    };
    let plain = !path.contains(char::is_control) && !path.split('/').any(|part| part == "..");
    plain && path.starts_with('/') && path.contains(root) && path.ends_with(".jsonl")
}

/// A picture that Antigravity keeps beside the log, in the conversation's folder.
pub async fn file_beside(machine: &str, log: &str, path: &Path) -> Option<Vec<u8>> {
    let path = path.to_str()?;
    let (conversation, _) = log.split_once("/.system_generated/")?;
    let inside = path.strip_prefix(conversation)?.starts_with('/') && !path.split('/').any(|part| part == "..");
    if !inside {
        return None;
    }
    let argv = ["head", "-c", "33554432", "--", path].map(str::to_string);
    hc::exec_bytes(&argv, Some(machine), Duration::from_secs(60)).await.ok()
}

/// A file an answer names; `path` comes from [`crate::files::place_of`]. With a folder it has to be in
/// there, also after following links.
pub async fn read_file(machine: &str, folder: &str, path: &str) -> Option<Vec<u8>> {
    const SCRIPT: &str = r#"
        file=$1
        if [ -n "$2" ]; then
            folder=$(readlink -f -- "$2") && file=$(readlink -f -- "$1") || exit 1
            case $file in "${folder%/}"/*) ;; *) exit 1 ;; esac
        fi
        [ -f "$file" ] && [ "$(wc -c < "$file")" -le 33554432 ] && exec cat -- "$file""#;
    let argv = ["sh", "-c", SCRIPT, "sh", path, folder].map(str::to_string);
    hc::exec_bytes(&argv, Some(machine), Duration::from_secs(60)).await.ok()
}

/// As [`sessions::list_sessions`]: the records that name the sessions are laid out here like over there.
pub async fn list_sessions(
    machine: &str,
    provider: Provider,
    cwd: Option<String>,
    scratch: &Path,
) -> Result<Vec<SessionSummary>, Failure> {
    let folder = cwd.as_deref().map(|cwd| folder_of(provider, cwd)).unwrap_or_default();
    let argv =
        ["sh".into(), "-c".into(), script(include_str!("list.sh")), "sh".into(), provider_name(provider), folder];
    let out = hc::exec_bytes(&argv, Some(machine), Duration::from_secs(40)).await?;
    let home = scratch.join(format!("list-{:016x}", rand::random::<u64>()));
    let listed = tokio::task::spawn_blocking(move || {
        let over_there = lay_out(&home, &out);
        let mut listed = sessions::list_sessions(&home, provider, cwd.as_deref(), 200);
        for session in &mut listed {
            if let Ok(path) = session.file_path.strip_prefix(&home) {
                let path = path.to_string_lossy().replace('\\', "/");
                session.file_path = format!("{over_there}/{path}").into();
            }
        }
        let _ = fs::remove_dir_all(&home);
        listed
    });
    listed.await.map_err(|e| e.to_string().into())
}

/// Returns the home folder over there.
fn lay_out(home: &Path, out: &[u8]) -> String {
    let mut parts = out.split(|b| *b == 0x1e);
    let over_there = String::from_utf8_lossy(parts.next().unwrap_or_default()).trim().to_string();
    for part in parts {
        let Some(end) = part.iter().position(|b| *b == b'\n') else { continue };
        let head = String::from_utf8_lossy(&part[..end]);
        let Some((time, path)) = head.split_once('\t') else { continue };
        if !path.starts_with('.') || path.split('/').any(|p| p == "..") || path.contains([':', '\\']) {
            continue;
        }
        let file = home.join(path);
        let time = UNIX_EPOCH + Duration::from_secs(time.parse().unwrap_or(0));
        let _ = file.parent().map(fs::create_dir_all);
        let _ = File::create(&file).and_then(|mut f| f.write_all(&part[end + 1..]).and_then(|()| f.set_modified(time)));
    }
    over_there
}
