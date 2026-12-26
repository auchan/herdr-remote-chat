//! Herdr's spaces. The app keeps them in a document in herdr-core, and labels every terminal with
//! its space; a terminal labelled with a space Herdr doesn't know gets a new one there.

use crate::hc::Records;
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const DOCUMENT: &str = "herdr-app";

/// Each machine's document; "" is this computer.
pub type Documents = BTreeMap<String, Value>;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Space {
    /// With the machine in front, like a terminal's address.
    pub id: String,
    pub name: String,
    pub machine: Option<String>,
    pub folder: String,
    /// The color Herdr shows: one of its theme's (`ansi4`) or `#rrggbb`.
    pub color: Option<String>,
    /// How Herdr lays out the terminals, tab by tab.
    pub tabs: Vec<Node>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Node {
    Terminal(String),
    Split { row: bool, children: Vec<Node>, weights: Vec<f64> },
}

pub fn qualify(id: &str, machine: &str) -> String {
    if machine.is_empty() { id.to_string() } else { format!("{machine}/{id}") }
}

fn machine_of(address: &str) -> &str {
    address.split_once('/').map_or("", |(machine, _)| machine)
}

fn node(value: &Value, machine: &str) -> Option<Node> {
    if let Some(terminal) = value.pointer("/content/terminal").and_then(Value::as_str) {
        return Some(Node::Terminal(qualify(terminal, machine)));
    }
    let (mut children, weights): (Vec<Node>, Vec<f64>) = value["children"]
        .as_array()?
        .iter()
        .filter_map(|child| {
            let weight = child.pointer("/size/weight").and_then(Value::as_f64).filter(|w| *w > 0.0).unwrap_or(1.0);
            Some((node(child, machine)?, weight))
        })
        .unzip();
    match children.len() {
        0 => None,
        1 => children.pop(),
        _ => Some(Node::Split { row: value["type"] != "column", children, weights }),
    }
}

fn last_part(path: &str) -> &str {
    path.rsplit(['/', '\\']).find(|s| !s.is_empty()).unwrap_or(path)
}

/// In Herdr's order, then those only the terminals know of.
pub fn spaces_of(documents: &Documents, records: &Records, colors: &Map<String, Value>) -> Vec<Space> {
    let label = |record: &Map<String, Value>, name: &str| {
        record.get("labels").and_then(|l| l[name].as_str()).filter(|s| !s.is_empty()).map(str::to_string)
    };
    // Space -> the name Herdr writes on its terminals, and the folder of the first one.
    let mut known: BTreeMap<String, (Option<String>, String)> = BTreeMap::new();
    for (address, record) in records.iter().filter(|(_, r)| r.get("state").is_some_and(|s| s == "live")) {
        let Some(id) = label(record, "herdr.space") else { continue };
        let place = label(record, "where").and_then(|w| w.rsplit_once(" / ").map(|(name, _)| name.to_string()));
        let entry = known.entry(qualify(&id, machine_of(address))).or_default();
        entry.0 = entry.0.take().or(place);
        if entry.1.is_empty() {
            let cwd =
                record.get("foreground").and_then(|f| f["cwd"].as_str()).or(record.get("cwd").and_then(Value::as_str));
            entry.1 = cwd.unwrap_or_default().to_string();
        }
    }
    let mut spaces = Vec::new();
    let mut add = |id: String, saved: &Value, known: Option<(Option<String>, String)>| {
        let machine = machine_of(&id).to_string();
        let (place, cwd) = known.unwrap_or_default();
        let folder = if cwd.is_empty() { saved["folder"].as_str().unwrap_or_default().to_string() } else { cwd };
        let name = saved["name"].as_str().filter(|n| !n.is_empty()).map(str::to_string).or(place);
        spaces.push(Space {
            name: name.unwrap_or_else(|| last_part(&folder).to_string()),
            color: colors.get(&id).and_then(Value::as_str).map(str::to_string),
            tabs: saved["tabs"].as_array().into_iter().flatten().filter_map(|t| node(&t["root"], &machine)).collect(),
            machine: Some(machine).filter(|m| !m.is_empty()),
            folder,
            id,
        });
    };
    for (machine, document) in documents {
        for saved in document["spaces"].as_array().into_iter().flatten() {
            let Some(id) = saved["id"].as_str() else { continue };
            let id = qualify(id, machine);
            let facts = known.remove(&id);
            add(id, saved, facts);
        }
    }
    for (id, facts) in known {
        add(id, &Value::Null, Some(facts));
    }
    spaces.sort_by(|a, b| a.machine.cmp(&b.machine));
    spaces
}

/// The colors the desktop app gave its spaces, when it runs on this computer.
pub fn saved_colors(home: &Path) -> Map<String, Value> {
    std::fs::read(home.join(".config/herdr-app/shared.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .and_then(|shared| shared["space.colors"].as_object().cloned())
        .unwrap_or_default()
}

/// The documents of these machines. One that can't be read is left out.
pub async fn read_documents(machines: Vec<String>) -> Documents {
    let mut documents = Documents::new();
    let read = async {
        let mut child = crate::hc::command()
            .arg("connect")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let (mut stdin, stdout) = (child.stdin.take()?, child.stdout.take()?);
        let ask = |id: usize, method: &str, params: Value| {
            format!("{}\n", json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
        };
        let mut asked = ask(0, "hello", json!({"client": "herdr-remote-chat"}));
        for (i, machine) in machines.iter().enumerate() {
            let on = Some(machine).filter(|m| !m.is_empty());
            asked += &ask(i + 1, "doc.get", json!({"name": DOCUMENT, "on": on}));
        }
        stdin.write_all(asked.as_bytes()).await.ok()?;
        let mut lines = BufReader::new(stdout).lines();
        let mut left = machines.len();
        while left > 0 {
            let answer: Value = serde_json::from_str(&lines.next_line().await.ok()??).ok()?;
            let machine = answer["id"].as_u64().and_then(|id| machines.get((id as usize).checked_sub(1)?));
            if let Some(machine) = machine {
                left -= 1;
                if let Some(document) = answer.pointer("/result/value").filter(|v| v.is_object()) {
                    documents.insert(machine.clone(), document.clone());
                }
            }
        }
        Some(())
    };
    let _ = tokio::time::timeout(Duration::from_secs(8), read).await;
    documents
}

/// The branch checked out in a folder, or the commit's first characters.
pub fn branch_of(folder: &Path) -> Option<String> {
    let git = folder.ancestors().map(|dir| dir.join(".git")).find(|git| git.exists())?;
    // In a worktree, .git is a file that points to its folder.
    let git = match std::fs::read_to_string(&git) {
        Ok(text) => git.parent()?.join(text.trim().strip_prefix("gitdir:")?.trim()),
        Err(_) => git,
    };
    let head = std::fs::read_to_string(git.join("HEAD")).ok()?;
    let head = head.trim();
    Some(match head.strip_prefix("ref: refs/heads/") {
        Some(branch) => branch.to_string(),
        None => head.get(..7)?.to_string(),
    })
}
