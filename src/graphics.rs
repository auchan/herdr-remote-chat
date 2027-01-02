//! Pictures that programs put in their terminals, by the Kitty graphics protocol.
//!
//! An agent sends a picture once, and afterwards only the characters that stand for it. herdr-core
//! doesn't repeat it to those who open the terminal later, so what agents send is kept here for them.
//! Pages also get it from here, by its id, rather than between the output, which would wait for it.

use crate::app::App;
use crate::live::{CALLS, CLOSE, CREDIT, Core, DATA};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// For one terminal. The oldest pictures go first.
const MOST: usize = 16 << 20;
const START: &[u8] = b"\x1b_G";
const END: &[u8] = b"\x1b\\";

/// The pictures in the output of one terminal, as the sequences that brought them.
#[derive(Debug, Default)]
pub struct Pictures {
    /// Output that may go on into a sequence, or is one that hasn't ended.
    rest: Vec<u8>,
    kept: Vec<(u32, Vec<u8>)>,
    /// One that comes in parts.
    coming: Option<(u32, Vec<u8>)>,
}

fn find(bytes: &[u8], what: &[u8]) -> Option<usize> {
    bytes.windows(what.len()).position(|w| w == what)
}

/// What a sequence says about its picture.
struct Control(String);

impl Control {
    fn of(sequence: &[u8]) -> Self {
        let inner = &sequence[START.len()..sequence.len() - END.len()];
        Self(String::from_utf8_lossy(inner.split(|b| *b == b';').next().unwrap_or_default()).into_owned())
    }

    fn value(&self, name: &str) -> Option<&str> {
        self.0.split(',').filter_map(|part| part.split_once('=')).find(|(k, _)| *k == name).map(|(_, value)| value)
    }

    fn id(&self) -> Option<u32> {
        self.value("i")?.parse().ok()
    }

    fn more(&self) -> bool {
        self.value("m") == Some("1")
    }
}

impl Pictures {
    pub fn read(&mut self, output: &[u8]) {
        self.rest.extend(output);
        let mut from = 0;
        while let Some(start) = find(&self.rest[from..], START).map(|i| from + i) {
            let Some(end) = find(&self.rest[start..], END).map(|i| start + i + END.len()) else {
                from = start;
                break;
            };
            let sequence = self.rest[start..end].to_vec();
            self.take(&sequence);
            from = end;
        }
        let whole = !self.rest[from..].starts_with(START);
        if whole || self.rest.len() - from > MOST {
            // The start of a sequence may have been cut in two.
            from = from.max(self.rest.len().saturating_sub(START.len() - 1));
        }
        self.rest.drain(..from);
    }

    fn take(&mut self, sequence: &[u8]) {
        let control = Control::of(sequence);
        let (more, id) = (control.more(), control.id());
        match (control.value("a"), id) {
            (None, _) if self.coming.is_some() => {
                let (_, bytes) = self.coming.as_mut().expect("checked");
                bytes.extend(sequence);
                if bytes.len() > MOST {
                    self.coming = None;
                } else if !more {
                    self.keep();
                }
            }
            (None | Some("t" | "T"), Some(id)) => {
                self.coming = Some((id, sequence.to_vec()));
                if !more {
                    self.keep();
                }
            }
            (Some("p"), Some(id)) => {
                if let Some((_, bytes)) = self.kept.iter_mut().find(|(kept, _)| *kept == id)
                    && !bytes.ends_with(sequence)
                {
                    bytes.extend(sequence);
                }
            }
            (Some("d"), id) => match control.value("d") {
                Some("A") => self.kept.clear(),
                Some("I") => self.kept.retain(|(kept, _)| Some(*kept) != id),
                _ => {}
            },
            _ => {}
        }
    }

    fn keep(&mut self) {
        let Some((id, bytes)) = self.coming.take() else { return };
        self.kept.retain(|(kept, _)| *kept != id);
        self.kept.push((id, bytes));
        while self.kept.iter().map(|(_, bytes)| bytes.len()).sum::<usize>() > MOST {
            self.kept.remove(0);
        }
    }

    pub fn all(&self) -> Vec<u8> {
        self.kept.iter().flat_map(|(_, bytes)| bytes).copied().collect()
    }

    pub fn one(&self, id: u32) -> Option<Vec<u8>> {
        self.kept.iter().find(|(kept, _)| *kept == id).map(|(_, bytes)| bytes.clone())
    }
}

/// Takes the pictures that are placed by characters out of a terminal's output.
#[derive(Debug, Default)]
pub struct TakeOut {
    /// A sequence that hasn't ended, or what may become one.
    rest: Vec<u8>,
    /// The picture whose parts are coming.
    coming: Option<u32>,
}

impl TakeOut {
    /// The output without them, the ids of those that are complete, and how many bytes were left out.
    /// Without `start` it only goes on with one it has begun.
    pub fn read(&mut self, output: &[u8], start: bool) -> (Vec<u8>, Vec<u32>, usize) {
        let had = self.rest.len() + output.len();
        self.rest.extend(output);
        let (mut out, mut done, mut from) = (Vec::with_capacity(output.len()), Vec::new(), 0);
        while let Some(at) = find(&self.rest[from..], START).map(|i| from + i) {
            out.extend(&self.rest[from..at]);
            from = at;
            let Some(end) = find(&self.rest[at..], END).map(|i| at + i + END.len()) else { break };
            let sequence = &self.rest[at..end];
            let control = Control::of(sequence);
            let begins = start && control.value("a") == Some("T") && control.value("U") == Some("1");
            if begins {
                self.coming = control.id();
            }
            match self.coming.filter(|_| begins || control.value("a").is_none()) {
                Some(id) if !control.more() => {
                    done.push(id);
                    self.coming = None;
                }
                Some(_) => {}
                None => out.extend(sequence),
            }
            from = end;
        }
        let left = &self.rest[from..];
        // What is no sequence goes on, but for an end that may be the start of one.
        let keep = if left.starts_with(START) && left.len() <= MOST {
            left.len()
        } else {
            (1..START.len()).rev().find(|n| left.ends_with(&START[..*n])).unwrap_or(0)
        };
        let until = self.rest.len() - keep;
        out.extend(&self.rest[from..until]);
        self.rest.drain(..until);
        let left_out = had - self.rest.len() - out.len();
        (out, done, left_out)
    }
}

#[derive(Debug, Default)]
pub struct Graphics(Mutex<HashMap<String, Pictures>>);

impl Graphics {
    pub fn one(&self, address: &str, id: u32) -> Option<Vec<u8>> {
        self.0.lock().unwrap().get(address)?.one(id)
    }

    /// Whether the pictures of this terminal are kept.
    pub fn keeps(&self, address: &str) -> bool {
        self.0.lock().unwrap().contains_key(address)
    }
}

/// Follows the agents on this computer for as long as the service runs.
pub async fn watch(app: Arc<App>) {
    loop {
        if let Err(message) = follow(&app).await {
            eprintln!("[herdr-remote-chat] pictures in terminals: {message}");
        }
        tokio::time::sleep(Duration::from_secs(10)).await;
    }
}

async fn follow(app: &App) -> Result<(), String> {
    let mut core = Core::connect().await?;
    let mut terminals = app.terminals.subscribe();
    let mut calls: HashMap<u64, String> = HashMap::new();
    let mut channels: HashMap<u32, String> = HashMap::new();
    let mut next = 1;
    terminals.mark_changed();
    loop {
        tokio::select! {
            changed = terminals.changed() => {
                changed.map_err(|_| "the service stops")?;
                let (listed, agents) = {
                    let now = terminals.borrow_and_update();
                    let local = || now.terminals.iter().filter(|t| !t.remote);
                    let agents: Vec<String> = local().filter(|t| t.provider.is_some()).map(|t| t.address.clone()).collect();
                    (local().map(|t| t.address.clone()).collect::<Vec<_>>(), agents)
                };
                app.graphics.0.lock().unwrap().retain(|address, _| listed.contains(address));
                for address in agents {
                    if calls.values().chain(channels.values()).any(|a| *a == address) {
                        continue;
                    }
                    core.attach(next, json!({"cols": 0, "rows": 0, "observe": true}), &address).await?;
                    calls.insert(next, address);
                    next += 1;
                }
            }
            frame = core.frames.recv() => {
                let frame = frame.ok_or("lost herdr-core")?;
                if frame.channel == CALLS {
                    let answer: Value = serde_json::from_slice(&frame.payload).unwrap_or_default();
                    let address = answer["id"].as_u64().and_then(|id| calls.remove(&id));
                    if let (Some(address), Some(channel)) = (address, answer["result"]["channel"].as_u64()) {
                        app.graphics.0.lock().unwrap().entry(address.clone()).or_default();
                        channels.insert(channel as u32, address);
                    }
                } else if frame.kind == DATA {
                    core.send(frame.channel, CREDIT, &(frame.payload.len() as u32).to_le_bytes()).await?;
                    if let Some(address) = channels.get(&frame.channel) {
                        app.graphics.0.lock().unwrap().entry(address.clone()).or_default().read(&frame.payload);
                    }
                } else if frame.kind == CLOSE {
                    channels.remove(&frame.channel);
                }
            }
        }
    }
}
