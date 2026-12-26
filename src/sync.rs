//! Long polling. The client says what it has; the answer comes as soon as something differs,
//! or empty after [`HOLD`]. Every exchange is an ordinary HTTP request, so it works through
//! any proxy, and a phone that slept simply asks again with its old position.

use crate::access;
use crate::app::App;
use crate::hc::{self, Terminal};
use crate::parsers::{ChatMessage, Provider};
use crate::sessions::MatchKind;
use serde::{Deserialize, Serialize};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

pub const HOLD: Duration = Duration::from_secs(25);
const TICK: Duration = Duration::from_millis(300);
const PAGE: usize = 150;
const NO_SESSION: &str = "none";

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Position {
    pub agents: u64,
    pub access: u64,
    /// Terminal being viewed, with the position in its chat.
    pub address: Option<String>,
    pub epoch: String,
    pub rev: u64,
    /// Hash of the screen the client shows.
    pub screen: String,
    /// The client shows the terminal itself, so it needs the screen and its history.
    pub terminal: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct Update {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agents: Option<Agents>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access: Option<Versioned<access::Status>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat: Option<Chat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screen: Option<Screen>,
}

#[derive(Debug, Serialize)]
pub struct Versioned<T> {
    pub rev: u64,
    #[serde(flatten)]
    pub value: T,
}

#[derive(Debug, Serialize)]
pub struct Agents {
    pub rev: u64,
    pub terminals: Vec<Terminal>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Chat {
    pub address: String,
    pub epoch: String,
    pub rev: u64,
    /// Replace everything instead of merging by id.
    pub reset: bool,
    #[serde(rename = "match")]
    pub kind: Option<MatchKind>,
    pub provider: Option<Provider>,
    /// Earlier messages can be fetched.
    pub more: bool,
    pub messages: Vec<ChatMessage>,
}

#[derive(Debug, Serialize)]
pub struct Screen {
    pub address: String,
    pub hash: String,
    pub text: String,
}

impl Update {
    fn is_empty(&self) -> bool {
        self.agents.is_none() && self.access.is_none() && self.chat.is_none() && self.screen.is_none()
    }
}

struct Waiting<'a>(&'a App);

impl<'a> Waiting<'a> {
    fn new(app: &'a App) -> Self {
        app.clients.fetch_add(1, Ordering::Relaxed);
        Self(app)
    }
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.clients.fetch_sub(1, Ordering::Relaxed);
    }
}

pub async fn wait_for_update(app: &Arc<App>, at: &Position, hold: Duration) -> Update {
    let _waiting = Waiting::new(app);
    let deadline = Instant::now() + hold;
    let mut terminals = app.terminals.subscribe();
    let mut access = app.access.subscribe();
    let mut shutdown = app.shutdown.subscribe();
    let mut screen_read: Option<Instant> = None;

    loop {
        let mut update = Update::default();
        {
            let snapshot = terminals.borrow_and_update();
            if snapshot.rev != at.agents {
                update.agents = Some(Agents {
                    rev: snapshot.rev,
                    terminals: snapshot.terminals.clone(),
                    error: snapshot.error.clone(),
                });
            }
        }
        {
            let status = access.borrow_and_update();
            if status.rev != at.access {
                update.access = Some(Versioned { rev: status.rev, value: status.clone() });
            }
        }
        let viewed = at.address.as_deref().and_then(|address| app.terminal(address));
        if let Some(terminal) = &viewed {
            let (chat, has_session) = chat_since(app, terminal, at).await;
            update.chat = chat;
            let wanted = at.terminal || !has_session || terminal.status == "blocked";
            let pause = Duration::from_millis(if terminal.remote { 2000 } else { 1000 });
            if wanted && screen_read.is_none_or(|t| t.elapsed() >= pause) {
                update.screen = changed_screen(terminal, at).await;
                screen_read = Some(Instant::now());
            }
        }

        let left = deadline.saturating_duration_since(Instant::now());
        if !update.is_empty() || left.is_zero() || *shutdown.borrow() {
            return update;
        }
        let nap = if viewed.is_some() { TICK.min(left) } else { left };
        tokio::select! {
            _ = terminals.changed() => {}
            _ = access.changed() => {}
            _ = shutdown.changed() => {}
            _ = tokio::time::sleep(nap) => {}
        }
    }
}

/// The chat if it differs from the client's, and whether there is a session at all.
async fn chat_since(app: &Arc<App>, terminal: &Terminal, at: &Position) -> (Option<Chat>, bool) {
    let (app, terminal) = (app.clone(), terminal.clone());
    let (epoch, rev) = (at.epoch.clone(), at.rev);
    tokio::task::spawn_blocking(move || {
        let session = app.session_of(&terminal);
        let opened = session.and_then(|s| app.reader(&s).ok().map(|reader| (s, reader)));
        let Some((session, reader)) = opened else {
            let chat = (epoch != NO_SESSION).then(|| Chat {
                address: terminal.address,
                epoch: NO_SESSION.into(),
                rev: 0,
                reset: true,
                kind: None,
                provider: None,
                more: false,
                messages: Vec::new(),
            });
            return (chat, false);
        };
        let reader = reader.lock().unwrap();
        let transcript = reader.transcript();
        // The kind of match is part of the identity, so that a change of it is announced.
        let current = format!("{}/{}", reader.epoch(), session.kind as u8);
        let reset = current != epoch;
        if !reset && transcript.rev() == rev {
            return (None, true);
        }
        let all = transcript.messages();
        let messages: Vec<ChatMessage> = if reset {
            all[all.len().saturating_sub(PAGE)..].to_vec()
        } else {
            all.iter().filter(|m| m.rev > rev).cloned().collect()
        };
        let chat = Chat {
            address: terminal.address,
            epoch: current,
            rev: transcript.rev(),
            reset,
            kind: Some(session.kind),
            provider: Some(session.provider),
            more: all.len() > PAGE,
            messages,
        };
        (Some(chat), true)
    })
    .await
    .unwrap_or((None, false))
}

/// Up to a page of messages before `before`, and whether there are more.
pub fn earlier_messages(app: &App, terminal: &Terminal, before: u64) -> (Vec<ChatMessage>, bool) {
    let Some(reader) = app.session_of(terminal).and_then(|s| app.reader(&s).ok()) else {
        return (Vec::new(), false);
    };
    let reader = reader.lock().unwrap();
    let all = reader.transcript().messages();
    let end = all.partition_point(|m| m.id < before);
    let start = end.saturating_sub(PAGE);
    (all[start..end].to_vec(), start > 0)
}

async fn changed_screen(terminal: &Terminal, at: &Position) -> Option<Screen> {
    let history = if at.terminal { 200 } else { 0 };
    let text = match hc::read_screen(&terminal.address, history).await {
        Ok(text) => text,
        Err(e) => format!("Cannot read the terminal: {}", e.message),
    };
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    let hash = format!("{:x}", hasher.finish());
    (hash != at.screen).then(|| Screen { address: terminal.address.clone(), hash, text })
}
