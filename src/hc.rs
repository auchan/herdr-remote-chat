//! herdr-core, through its `hc` command.

use crate::process::{self, Failure};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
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
    #[serde(skip)]
    pub pid: Option<u32>,
    #[serde(skip)]
    pub raw_title: String,
}

#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    /// Increases with every change, and across restarts of the bridge.
    pub rev: u64,
    pub terminals: Vec<Terminal>,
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
    let title = title.strip_suffix(&format!(" | {folder}")).unwrap_or(title).to_string();
    let status = match (&provider, text("/status/state")) {
        (Some(_), Some(state)) => state,
        (Some(_), None) => "idle",
        (None, _) => "shell",
    };
    Some(Terminal {
        remote: address.contains('/'),
        address,
        status: status.to_string(),
        status_kind: text("/status/kind").map(str::to_string),
        status_msg: text("/status/msg").map(str::to_string),
        status_ms: record.get("status_ms").and_then(Value::as_u64),
        title,
        cwd,
        pid: record.pointer("/foreground/pid").and_then(Value::as_u64).map(|pid| pid as u32),
        provider,
        raw_title,
    })
}

type Records = BTreeMap<String, Map<String, Value>>;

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
        (Some("doc" | "size"), _, _) => Applied::Nothing,
        (Some("status" | "turn" | "title" | "labels"), Some(record), Some(data)) => {
            record.extend(data.clone());
            Applied::Changed
        }
        _ => Applied::NeedsSnapshot,
    }
}

/// Follows `hc events` for as long as the bridge runs.
pub async fn watch_terminals(tx: watch::Sender<Snapshot>) {
    loop {
        // Ok means a fresh snapshot is due: reconnect at once.
        if let Err(message) = follow(&tx).await {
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

async fn follow(tx: &watch::Sender<Snapshot>) -> Result<(), String> {
    /// Foreground programs change without an event, so start over now and then (about 20 ms).
    const RESNAPSHOT: Duration = Duration::from_secs(30);

    let mut cmd = hc_command();
    cmd.args(["events", "--json"]).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("cannot run hc: {e}"))?;
    let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
    let started = tokio::time::Instant::now();
    let mut records = Records::new();
    let mut connected = false;

    loop {
        let limit = if connected { RESNAPSHOT.saturating_sub(started.elapsed()) } else { Duration::from_secs(10) };
        let line = match timeout(limit, lines.next_line()).await {
            Ok(Ok(Some(line))) => line,
            Err(_) if connected => return Ok(()),
            Err(_) => return Err("it does not respond".into()),
            Ok(_) => return Err("the connection was lost".into()),
        };
        let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
        match apply_event(&mut records, &event) {
            Applied::Nothing => {}
            Applied::NeedsSnapshot => {
                // Give a burst of changes a moment to settle.
                tokio::time::sleep(Duration::from_millis(100)).await;
                return Ok(());
            }
            Applied::Changed => {
                connected = true;
                let terminals = terminals_of(&records);
                tx.send_if_modified(|s| {
                    let changed = s.terminals != terminals || s.error.is_some();
                    if changed {
                        *s = Snapshot { rev: s.rev + 1, terminals, error: None };
                    }
                    changed
                });
            }
        }
    }
}

/// Started from a Herdr terminal, we inherit its identity, and hc would present what the user
/// sends as a message from that terminal's agent.
fn hc_command() -> tokio::process::Command {
    let mut cmd = process::command("hc");
    cmd.env_remove("HC_TERMINAL_ID");
    cmd
}

async fn hc(args: &[&str], timeout: Duration) -> Result<String, Failure> {
    let mut cmd = hc_command();
    cmd.args(args);
    process::run(cmd, timeout).await
}

const QUICK: Duration = Duration::from_secs(8);

// `--` keeps text that starts with a dash from being read as an option.

pub async fn read_screen(address: &str, history: u32) -> Result<String, Failure> {
    let lines = history.min(400).to_string();
    let text = hc(&["read", "--lines", &lines, "--", address], QUICK).await?;
    Ok(text.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim_end().to_string())
}

pub async fn send_text(address: &str, text: &str) -> Result<(), Failure> {
    hc(&["send", "--", address, text], Duration::from_secs(20)).await.map(drop)
}

pub async fn send_keys(address: &str, keys: &[String]) -> Result<(), Failure> {
    let mut args = vec!["keys", "--", address];
    args.extend(keys.iter().map(String::as_str));
    hc(&args, QUICK).await.map(drop)
}

pub async fn interrupt(address: &str) -> Result<(), Failure> {
    // hc itself watches for an effect for the given time before it answers.
    hc(&["interrupt", "--timeout", "5", "--", address], Duration::from_secs(12)).await.map(drop)
}
