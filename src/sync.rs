//! Long polling. The client says what it has; the answer comes as soon as something differs,
//! or empty after [`HOLD`]. Every exchange is an ordinary HTTP request, so it works through
//! any proxy, and a phone that slept simply asks again with its old position.

use crate::access;
use crate::app::App;
use crate::hc::{self, Terminal};
use crate::live::{self, Styled};
use crate::parsers::{self, ChatMessage, Provider, SessionReader};
use crate::remote::{self, Found};
use crate::sessions::{MatchKind, SessionMatch};
use crate::spaces::Space;
use serde::{Deserialize, Serialize};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tokio::task::JoinSet;

pub const HOLD: Duration = Duration::from_secs(25);
const TICK: Duration = Duration::from_millis(300);
const PAGE: usize = 150;
/// Lines above a terminal's screen that come with it. The page asks for more as one scrolls.
const HISTORY: u32 = 200;
const NO_SESSION: &str = "none";
/// Nor can there be one: nothing was said yet.
const NEW_SESSION: &str = "new";
/// Terminals one client may follow at once; each may cost a run of `hc` a second.
const MAX_VIEWS: usize = 12;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Position {
    pub agents: u64,
    pub access: u64,
    /// The terminals on screen.
    pub views: Vec<View>,
}

/// A terminal being viewed, with the position in its chat.
#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default)]
pub struct View {
    pub address: String,
    pub epoch: String,
    pub rev: u64,
    /// Hash of the screen the client shows.
    pub screen: String,
    /// The client shows the terminal itself, so it needs the screen.
    pub terminal: bool,
    /// It follows the terminal on a connection of its own, see [`crate::live`].
    pub live: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct Update {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agents: Option<Agents>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access: Option<Versioned<access::Status>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub chats: Vec<Chat>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub screens: Vec<Screen>,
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
    pub spaces: Vec<Space>,
    pub machines: Vec<crate::hc::Machine>,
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
    /// See [`live::Styled`].
    pub full: bool,
    pub more: bool,
}

impl Update {
    fn is_empty(&self) -> bool {
        self.agents.is_none() && self.access.is_none() && self.chats.is_empty() && self.screens.is_empty()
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
    let views = &at.views[..at.views.len().min(MAX_VIEWS)];
    let mut screens_read: Vec<Option<Instant>> = vec![None; views.len()];

    loop {
        let mut update = Update::default();
        {
            let snapshot = terminals.borrow_and_update();
            if snapshot.rev != at.agents {
                update.agents = Some(Agents {
                    rev: snapshot.rev,
                    terminals: snapshot.terminals.clone(),
                    spaces: snapshot.spaces.clone(),
                    machines: snapshot.machines.clone(),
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
        let mut screens = JoinSet::new();
        for (view, screen_read) in views.iter().zip(&mut screens_read) {
            let Some(terminal) = app.terminal(&view.address) else { continue };
            let (chat, has_session) = chat_since(app, &terminal, view).await;
            update.chats.extend(chat);
            let asks = terminal.status == "blocked" && !view.terminal;
            let wanted = asks || !view.live && (view.terminal || !has_session);
            let pause = Duration::from_millis(if terminal.remote { 2000 } else { 1000 });
            if wanted && screen_read.is_none_or(|t| t.elapsed() >= pause) {
                screens.spawn(changed_screen(terminal, view.clone(), asks));
                *screen_read = Some(Instant::now());
            }
        }
        while let Some(screen) = screens.join_next().await {
            update.screens.extend(screen.ok().flatten());
        }

        let left = deadline.saturating_duration_since(Instant::now());
        if !update.is_empty() || left.is_zero() || *shutdown.borrow() {
            return update;
        }
        let nap = if views.is_empty() { left } else { TICK.min(left) };
        tokio::select! {
            _ = terminals.changed() => {}
            _ = access.changed() => {}
            _ = shutdown.changed() => {}
            _ = tokio::time::sleep(nap) => {}
        }
    }
}

/// The chat if it differs from the client's, and whether there is one to show, if only a new one.
async fn chat_since(app: &Arc<App>, terminal: &Terminal, at: &View) -> (Option<Chat>, bool) {
    let (app, terminal) = (app.clone(), terminal.clone());
    let (epoch, rev) = (at.epoch.clone(), at.rev);
    tokio::task::spawn_blocking(move || {
        remote::follow(&app, &terminal);
        if terminal.remote && terminal.provider.is_some() && app.remote.found(&terminal.address) == Found::Pending {
            // Not known yet, which the page shows until it hears more.
            return (None, true);
        }
        let session = app.session_of(&terminal);
        let opened = session.and_then(|s| app.reader(&s).ok().map(|reader| (s, reader)));
        let Some((session, reader)) = opened else {
            let new = app.is_new(&terminal);
            let current = if new { NEW_SESSION } else { NO_SESSION };
            let chat = (epoch != current).then(|| Chat {
                address: terminal.address,
                epoch: current.into(),
                rev: 0,
                reset: true,
                kind: None,
                provider: None,
                more: false,
                messages: Vec::new(),
            });
            return (chat, new);
        };
        let reader = reader.lock().unwrap();
        let transcript = reader.transcript();
        let current = epoch_of(&reader, &session);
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
            address: terminal.address.clone(),
            epoch: current,
            rev: transcript.rev(),
            reset,
            kind: Some(session.kind),
            provider: Some(session.provider),
            more: all.len() > PAGE || reader.truncated() || app.remote.missing(&terminal.address) > 0,
            messages,
        };
        (Some(chat), true)
    })
    .await
    .unwrap_or((None, false))
}

/// Changes with the session shown for a terminal. So does the kind of match, for a change of it to be announced.
fn epoch_of(reader: &SessionReader, session: &SessionMatch) -> String {
    format!("{}/{}", reader.epoch(), session.kind as u8)
}

/// Up to a page of messages before `before`, and whether there are more. Nothing yet if the
/// terminal has another chat than `epoch` by now, which the page is about to hear.
pub fn earlier_messages(app: &App, terminal: &Terminal, before: u64, epoch: Option<&str>) -> (Vec<ChatMessage>, bool) {
    let Some((session, reader)) = app.session_of(terminal).and_then(|s| app.reader(&s).ok().map(|r| (s, r))) else {
        return (Vec::new(), false);
    };
    let reader = reader.lock().unwrap();
    if epoch.is_some_and(|epoch| epoch != epoch_of(&reader, &session)) {
        return (Vec::new(), true);
    }
    let all = reader.transcript().messages();
    let end = all.partition_point(|m| m.id < before);
    let start = end.saturating_sub(PAGE);
    let missing = app.remote.missing(&terminal.address);
    if end > 0 || !reader.truncated() && missing == 0 {
        return (all[start..end].to_vec(), start > 0 || reader.truncated() || missing > 0);
    }
    drop(reader);
    // One that can't be read now can be asked for again.
    parsers::read_earlier(session.provider, &session.path, before, missing, PAGE).unwrap_or((Vec::new(), true))
}

/// `plain` is for finding the options in it.
async fn changed_screen(terminal: Terminal, at: View, plain: bool) -> Option<Screen> {
    let styled = if plain { None } else { live::read_styled(&terminal.address, HISTORY).await.ok() };
    let Styled { text, full, more } = match styled {
        Some(screen) => screen,
        None => {
            let read = hc::read_screen(&terminal.address).await;
            let text = read.unwrap_or_else(|e| format!("Cannot read the terminal: {}", e.message));
            Styled { text, full: false, more: false }
        }
    };
    let mut hasher = DefaultHasher::new();
    (&text, full, more).hash(&mut hasher);
    let hash = format!("{:x}", hasher.finish());
    (hash != at.screen).then_some(Screen { address: terminal.address, hash, text, full, more })
}
