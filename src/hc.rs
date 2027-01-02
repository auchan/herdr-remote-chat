//! herdr-core, through its `hc` command.

use crate::process::{self, Failure};
use crate::spaces::{self, Documents, Space};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::watch;
use tokio::time::timeout;

/// `hc` exits with this when the program is waiting for a person.
pub const EXIT_BLOCKED: i32 = 9;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Terminal {
    pub address: String,
    pub remote: bool,
    /// Agent name, or None for a plain shell.
    pub provider: Option<String>,
    /// blocked, error, done, working, idle or shell.
    pub status: String,
    /// permission, question or auth, when blocked and the agent said so.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_msg: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_ms: Option<u64>,
    pub title: String,
    pub cwd: String,
    /// Herdr's space it belongs to, see [`Space::id`].
    pub space: Option<String>,
    /// Checked out in `cwd`; only known on this computer.
    pub branch: Option<String>,
    /// Without an agent: something other than the shell is running.
    pub busy: bool,
    /// How often it has stopped working.
    pub turn: u64,
    /// It counts as working only for what it left running, and is free for the next message.
    pub background: bool,
    /// No person has looked at it since its last turn, see [`seen_turn`].
    pub unseen: bool,
    #[serde(skip)]
    pub pid: Option<u32>,
    #[serde(skip)]
    pub raw_title: String,
    #[serde(skip)]
    pub created_ms: Option<u64>,
}

/// Another computer added to Herdr, whether or not anything runs there.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Machine {
    pub name: String,
    /// connecting, connected, needs_login or unreachable.
    pub state: String,
}

/// What `hc machine ls` lists, but for the short-lived ones of agents, which Herdr leaves out too.
pub fn machines_from(list: &Value) -> Option<Vec<Machine>> {
    let kept = list["machines"].as_array()?.iter().filter(|m| m["temporary"] != true);
    let text = |m: &Value, key: &str| m[key].as_str().map(str::to_string);
    Some(kept.filter_map(|m| Some(Machine { name: text(m, "name")?, state: text(m, "state")? })).collect())
}

/// Nothing tells of changes to them, so ask as often as Herdr does.
async fn watch_machines(tx: watch::Sender<Vec<Machine>>) {
    loop {
        let list = hc(&["machine", "ls", "--json"], QUICK).await.ok();
        if let Some(machines) = list.and_then(|out| machines_from(&serde_json::from_str(&out).ok()?)) {
            tx.send_if_modified(|known| {
                let changed = *known != machines;
                *known = machines;
                changed
            });
        }
        tokio::time::sleep(Duration::from_secs(15)).await;
    }
}

#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    /// Increases with every change, and across restarts of the bridge.
    pub rev: u64,
    pub terminals: Vec<Terminal>,
    pub spaces: Vec<Space>,
    pub machines: Vec<Machine>,
    pub error: Option<String>,
}

pub fn is_valid_address(address: &str) -> bool {
    let part = |s: &str| {
        !s.is_empty() && !s.starts_with('-') && s.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    match address.split_once('/') {
        Some((machine, terminal)) => part(machine) && part(terminal),
        None => part(address),
    }
}

fn is_shell(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(
        name.strip_suffix(".exe").unwrap_or(&name),
        "powershell" | "pwsh" | "cmd" | "zsh" | "bash" | "sh" | "fish" | "nu"
    )
}

fn status_rank(status: &str) -> u8 {
    match status {
        "blocked" => 0,
        "error" => 1,
        "working" => 2,
        "done" | "idle" => 3,
        _ => 4,
    }
}

/// The last turn a person looked at. Every Herdr client reads and raises this label, so that an
/// agent seen on one of them is no longer "done" on any.
fn seen_turn(record: &Value) -> Option<u64> {
    record.pointer("/labels/herdr.seen")?.as_str()?.parse().ok()
}

/// Claude Code's "1 shell still running", once its turn is over.
fn is_left_running(message: &str) -> bool {
    let what = message.strip_suffix(" still running").unwrap_or("");
    what.starts_with(|c: char| c.is_ascii_digit())
        && what.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | ',' | '·'))
}

impl Terminal {
    /// It answers or asks something, so a menu can't be opened now.
    pub fn is_busy(&self) -> bool {
        self.status == "blocked" || (self.status == "working" && !self.background)
    }
}

pub fn terminal_from(record: &Value) -> Option<Terminal> {
    let text = |path: &str| record.pointer(path).and_then(Value::as_str).filter(|s| !s.trim().is_empty());
    if text("/state") != Some("live") {
        return None;
    }
    let address = text("/address")?.to_string();
    let program = text("/foreground/name");
    let provider = text("/status/app").filter(|app| !is_shell(app)).map(str::to_string);
    let cwd = text("/foreground/cwd").or(text("/cwd")).unwrap_or("").to_string();
    let folder = cwd.rsplit(['/', '\\']).find(|s| !s.is_empty()).unwrap_or("");
    let raw_title = text("/title").unwrap_or("").to_string();
    // Shells put their own path or command line in the title, which says nothing.
    let shown_title = provider.as_ref().and(text("/status/title").or(text("/title")));
    let title = shown_title
        .filter(|t| !t.to_ascii_lowercase().ends_with(".exe"))
        .or(program.filter(|_| provider.is_none()))
        .unwrap_or(folder);
    // Codex appends the folder, which is shown separately.
    let title = title.strip_suffix(&format!(" | {folder}")).unwrap_or(title);
    // Pi: "π - name - folder", or without a name.
    let title = title.strip_prefix("π - ").map_or(title, |t| t.strip_suffix(&format!(" - {folder}")).unwrap_or(t));
    let title = title.to_string();
    let turn = record.get("turn").and_then(Value::as_u64).unwrap_or(0);
    let seen = seen_turn(record);
    let status = match (&provider, text("/status/state")) {
        (Some(_), Some(state @ ("done" | "idle"))) => match seen {
            Some(seen) if turn > seen => "done",
            Some(_) => "idle",
            None => state,
        },
        (Some(_), Some(state)) => state,
        (Some(_), None) => "idle",
        (None, _) => "shell",
    };
    let background = status == "working" && text("/status/msg").is_some_and(is_left_running);
    Some(Terminal {
        background,
        space: text("/labels/herdr.space")
            .map(|id| spaces::qualify(id, address.split_once('/').map_or("", |(machine, _)| machine))),
        branch: None,
        busy: provider.is_none() && program.is_some_and(|p| !is_shell(p)),
        remote: address.contains('/'),
        address,
        status: status.to_string(),
        status_kind: text("/status/kind").map(str::to_string),
        status_msg: text("/status/msg").map(str::to_string),
        status_ms: record.get("status_ms").and_then(Value::as_u64),
        title,
        cwd,
        pid: record.pointer("/foreground/pid").and_then(Value::as_u64).map(|pid| pid as u32),
        unseen: provider.is_some() && seen.is_none_or(|seen| turn > seen),
        turn,
        provider,
        raw_title,
        created_ms: record.get("created_ms").and_then(Value::as_u64),
    })
}

pub type Records = BTreeMap<String, Map<String, Value>>;

pub fn terminals_of(records: &Records) -> Vec<Terminal> {
    let mut list: Vec<Terminal> = records.values().filter_map(|r| terminal_from(&Value::Object(r.clone()))).collect();
    list.sort_by_key(|t| (status_rank(&t.status), std::cmp::Reverse(t.status_ms.unwrap_or(0))));
    list
}

#[derive(Debug, PartialEq, Eq)]
pub enum Applied {
    Nothing,
    Changed,
    /// The event doesn't carry enough to update in place.
    NeedsSnapshot,
    /// Herdr rearranged its spaces.
    Spaces,
}

/// Apply one line of `hc events --json` to the known terminals.
pub fn apply_event(records: &mut Records, line: &Value) -> Applied {
    if let Some(terminals) = line.get("terminals").and_then(Value::as_array) {
        records.clear();
        for terminal in terminals {
            if let (Some(address), Some(record)) = (terminal["address"].as_str(), terminal.as_object()) {
                records.insert(address.to_string(), record.clone());
            }
        }
        return Applied::Changed;
    }
    match line["method"].as_str() {
        Some("event") => {}
        Some("heartbeat") => return Applied::Nothing,
        _ => return Applied::NeedsSnapshot,
    }
    let params = &line["params"];
    let known = params["terminal"].as_str().and_then(|address| records.get_mut(address));
    match (params["type"].as_str(), known, params["data"].as_object()) {
        (Some("doc"), _, _) => Applied::Spaces,
        (Some("size"), _, _) => Applied::Nothing,
        // Its `state` is how the turn went. A record's own `state` says whether the terminal lives.
        (Some("turn"), Some(record), Some(data)) => {
            record.extend(data.iter().filter(|(key, _)| *key != "state").map(|(k, v)| (k.clone(), v.clone())));
            Applied::Changed
        }
        (Some("status" | "title" | "labels"), Some(record), Some(data)) => {
            record.extend(data.clone());
            Applied::Changed
        }
        _ => Applied::NeedsSnapshot,
    }
}

/// Follows `hc events` for as long as the bridge runs.
pub async fn watch_terminals(tx: watch::Sender<Snapshot>, home: PathBuf) {
    // Read on the side: a machine that is away takes its time to say so.
    let documents = watch::Sender::new(Documents::new());
    let machines = watch::Sender::new(Vec::new());
    tokio::spawn(watch_machines(machines.clone()));
    loop {
        // Ok means a fresh snapshot is due: reconnect at once.
        if let Err(message) = follow(&tx, &documents, &machines, &home).await {
            tx.send_if_modified(|s| {
                let changed = s.error.as_ref() != Some(&message);
                if changed {
                    s.rev += 1;
                    s.error = Some(message);
                }
                changed
            });
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }
}

/// What the records and documents add up to. Reads files.
fn snapshot(records: &Records, documents: &Documents, home: &Path) -> (Vec<Terminal>, Vec<Space>) {
    let mut terminals = terminals_of(records);
    let mut branches: BTreeMap<String, Option<String>> = BTreeMap::new();
    // Network folders may hang.
    for t in terminals.iter_mut().filter(|t| !t.remote && !t.cwd.is_empty() && !t.cwd.starts_with(r"\\")) {
        t.branch = branches.entry(t.cwd.clone()).or_insert_with(|| spaces::branch_of(Path::new(&t.cwd))).clone();
    }
    (terminals, spaces::spaces_of(documents, records, &spaces::saved_colors(home)))
}

async fn follow(
    tx: &watch::Sender<Snapshot>,
    documents: &watch::Sender<Documents>,
    machines: &watch::Sender<Vec<Machine>>,
    home: &Path,
) -> Result<(), String> {
    /// Foreground programs change without an event, so start over now and then (about 20 ms).
    const RESNAPSHOT: Duration = Duration::from_secs(30);

    let mut cmd = command();
    cmd.args(["events", "--json"]).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("cannot run hc: {e}"))?;
    let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
    let started = tokio::time::Instant::now();
    let mut records = Records::new();
    let mut connected = false;
    let mut spaces_read = documents.subscribe();
    let mut machines_read = machines.subscribe();
    let read_spaces = |records: &Records| {
        let here = std::iter::once(String::new());
        let others = records.keys().filter_map(|a| Some(a.split_once('/')?.0.to_string()));
        // Its spaces can outlive their terminals.
        let up: Vec<String> =
            machines.borrow().iter().filter(|m| m.state == "connected").map(|m| m.name.clone()).collect();
        let machines: BTreeSet<String> = here.chain(others).chain(up).collect();
        let documents = documents.clone();
        tokio::spawn(async move {
            let read = spaces::read_documents(machines.into_iter().collect()).await;
            // Keep what is known of a machine that didn't answer.
            documents.send_if_modified(|known| {
                let mut next = known.clone();
                next.extend(read);
                let changed = next != *known;
                *known = next;
                changed
            });
        });
    };

    loop {
        let limit = if connected { RESNAPSHOT.saturating_sub(started.elapsed()) } else { Duration::from_secs(10) };
        let applied = tokio::select! {
            _ = spaces_read.changed(), if connected => Applied::Changed,
            _ = machines_read.changed(), if connected => {
                read_spaces(&records);
                Applied::Changed
            }
            line = timeout(limit, lines.next_line()) => {
                let line = match line {
                    Ok(Ok(Some(line))) => line,
                    Err(_) if connected => return Ok(()),
                    Err(_) => return Err("it does not respond".into()),
                    Ok(_) => return Err("the connection was lost".into()),
                };
                let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
                apply_event(&mut records, &event)
            }
        };
        match applied {
            Applied::Nothing => {}
            Applied::Spaces => read_spaces(&records),
            Applied::NeedsSnapshot => {
                // Give a burst of changes a moment to settle.
                tokio::time::sleep(Duration::from_millis(100)).await;
                return Ok(());
            }
            Applied::Changed => {
                if !connected {
                    connected = true;
                    read_spaces(&records);
                }
                let known = spaces_read.borrow_and_update().clone();
                let machines = machines_read.borrow_and_update().clone();
                let (seen, home) = (records.clone(), home.to_path_buf());
                let work = tokio::task::spawn_blocking(move || snapshot(&seen, &known, &home));
                let Ok((terminals, spaces)) = work.await else { continue };
                tx.send_if_modified(|s| {
                    let changed =
                        s.terminals != terminals || s.spaces != spaces || s.machines != machines || s.error.is_some();
                    if changed {
                        *s = Snapshot { rev: s.rev + 1, terminals, spaces, machines, error: None };
                    }
                    changed
                });
            }
        }
    }
}

/// Started from a Herdr terminal, we inherit its identity, and hc would present what the user
/// sends as a message from that terminal's agent.
pub fn command() -> tokio::process::Command {
    let mut cmd = process::command("hc");
    cmd.env_remove("HC_TERMINAL_ID");
    cmd
}

async fn hc(args: &[&str], timeout: Duration) -> Result<String, Failure> {
    let mut cmd = command();
    cmd.args(args);
    process::run(cmd, timeout).await
}

const QUICK: Duration = Duration::from_secs(8);

// `--` keeps text that starts with a dash from being read as an option.

/// Without history: to read that, `hc` scrolls full-screen programs, in front of whoever is there.
pub async fn read_screen(address: &str) -> Result<String, Failure> {
    let text = hc(&["read", "--lines", "0", "--", address], QUICK).await?;
    Ok(text.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim_end().to_string())
}

/// Whether the agent, which was not at work, began with it within some seconds.
pub async fn send_text(address: &str, text: &str) -> Result<bool, Failure> {
    let out = hc(&["send", "--json", "--", address, text], Duration::from_secs(20)).await?;
    let sent: Value = serde_json::from_str(&out).unwrap_or_default();
    Ok(sent["started"] == true && sent["status"] != "working")
}

pub async fn mark_seen(address: &str, turn: u64) -> Result<(), Failure> {
    hc(&["label", "--", address, &format!("herdr.seen={turn}")], QUICK).await.map(drop)
}

/// Puts a file beside the terminal, on its machine, where it stays as long as the terminal. Returns
/// its path there.
pub async fn put(address: &str, file: &Path) -> Result<String, Failure> {
    let file = file.to_string_lossy();
    let out = hc(&["put", "--json", "--", address, &file], Duration::from_secs(90)).await?;
    let landed: Value = serde_json::from_str(&out).unwrap_or_default();
    let path = landed["path"].as_str().ok_or_else(|| "hc did not say where the file is".to_string())?;
    Ok(path.to_string())
}

pub async fn send_keys(address: &str, keys: &[String]) -> Result<(), Failure> {
    let mut args = vec!["keys", "--", address];
    args.extend(keys.iter().map(String::as_str));
    hc(&args, QUICK).await.map(drop)
}

/// Ends the terminal and what runs in it, which takes a program that won't go some seconds.
pub async fn end(address: &str) -> Result<(), Failure> {
    match hc(&["kill", "--json", "--", address], Duration::from_secs(20)).await {
        // Some terminals leave the list as they end, and `hc` then misses them.
        Err(failure) if !failure.message.contains("\"not_found\"") => Err(failure),
        _ => Ok(()),
    }
}

pub async fn interrupt(address: &str) -> Result<(), Failure> {
    // hc itself watches for an effect for the given time before it answers.
    hc(&["interrupt", "--timeout", "5", "--", address], Duration::from_secs(12)).await.map(drop)
}

/// Starts a terminal in one of Herdr's spaces and returns its address. The desktop app picks it up
/// by the label, now or when it next starts.
pub async fn start(argv: &[String], machine: Option<&str>, folder: &str, space: &str) -> Result<String, Failure> {
    let label = format!("herdr.space={space}");
    let mut args = vec!["run", "--bg", "--json", "--keep", "--no-parent", "--label", &label, "--label", "herdr.seen=0"];
    args.extend(["--cwd", folder]);
    args.extend(machine.iter().flat_map(|m| ["--on", m]));
    args.push("--");
    args.extend(argv.iter().map(String::as_str));
    let out = hc(&args, Duration::from_secs(20)).await?;
    let started: Value = serde_json::from_str(&out).unwrap_or_default();
    let address = started["address"].as_str().or(started["terminal"].as_str());
    Ok(address.ok_or_else(|| format!("hc did not say what it started. {}", out.trim()))?.to_string())
}

/// Runs a command to its end, without a terminal.
pub async fn exec(argv: &[String], machine: Option<&str>, timeout: Duration) -> Result<String, Failure> {
    Ok(String::from_utf8_lossy(&exec_bytes(argv, machine, timeout).await?).into_owned())
}

pub async fn exec_bytes(argv: &[String], machine: Option<&str>, timeout: Duration) -> Result<Vec<u8>, Failure> {
    let mut args = vec!["exec"];
    args.extend(machine.iter().flat_map(|m| ["--on", m]));
    args.push("--");
    args.extend(argv.iter().map(String::as_str));
    let mut cmd = command();
    cmd.args(args);
    process::run_bytes(cmd, timeout).await
}
