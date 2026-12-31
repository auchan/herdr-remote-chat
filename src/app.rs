use crate::access::Access;
use crate::auth::{Pairing, new_secret};
use crate::config::{Config, write_private};
use crate::controls::{self, Choice, Settings};
use crate::files::Pages;
use crate::graphics::Graphics;
use crate::hc::{Snapshot, Terminal};
use crate::parsers::{Provider, SessionReader};
use crate::remote::{Followers, Found};
use crate::sessions::{self, MatchKind, SessionBinding, SessionMatch, TerminalFacts};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

pub type SharedReader = Arc<Mutex<SessionReader>>;

pub struct App {
    pub token: String,
    /// The desktop panel's, instead of the token. See [`crate::runtime::Runtime`].
    pub key: String,
    pub port: u16,
    pub home: PathBuf,
    pub data_dir: PathBuf,
    pub config: Mutex<Config>,
    pub access: Arc<Access>,
    pub terminals: watch::Sender<Snapshot>,
    pub pairing: Pairing,
    /// Clients waiting in a long poll right now.
    pub clients: AtomicUsize,
    pub shutdown: watch::Sender<bool>,
    bindings: Mutex<HashMap<String, SessionBinding>>,
    matches: Mutex<HashMap<String, CachedMatch>>,
    readers: Mutex<HashMap<PathBuf, (SharedReader, Instant)>>,
    /// Working an agent's menus takes several steps that nobody else may come between.
    hands: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub choices: Mutex<HashMap<String, (Instant, Vec<Choice>)>>,
    /// Conversations on other machines.
    pub remote: Followers,
    /// Pictures shown in terminals.
    pub graphics: Graphics,
    /// Web pages opened from a chat.
    pub pages: Pages,
    /// Context windows by model, as the agents gave them.
    windows: Mutex<HashMap<String, u64>>,
}

struct CachedMatch {
    at: Instant,
    pid: Option<u32>,
    turn: u64,
    found: Option<SessionMatch>,
}

fn read_json<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    std::fs::read(path).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default()
}

impl App {
    pub fn new(token: String, port: u16, home: PathBuf, data_dir: &Path, config: Config) -> Arc<Self> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(1, |d| d.as_millis() as u64);
        let bindings = read_json(&data_dir.join("bindings.json"));
        Arc::new(Self {
            token,
            key: new_secret(),
            port,
            home,
            data_dir: data_dir.to_path_buf(),
            config: Mutex::new(config),
            access: Arc::new(Access::new(port, now)),
            terminals: watch::Sender::new(Snapshot { rev: now, ..Snapshot::default() }),
            pairing: Pairing::default(),
            clients: AtomicUsize::new(0),
            shutdown: watch::Sender::new(false),
            bindings: Mutex::new(bindings),
            matches: Mutex::default(),
            readers: Mutex::default(),
            hands: Mutex::default(),
            choices: Mutex::default(),
            remote: Followers::default(),
            graphics: Graphics::default(),
            pages: Pages::default(),
            windows: Mutex::new(read_json(&data_dir.join("windows.json"))),
        })
    }

    pub fn terminal(&self, address: &str) -> Option<Terminal> {
        self.terminals.borrow().terminals.iter().find(|t| t.address == address).cloned()
    }

    pub fn bind(&self, address: &str, binding: Option<SessionBinding>) -> std::io::Result<()> {
        let mut bindings = self.bindings.lock().unwrap();
        match binding {
            Some(binding) => bindings.insert(address.to_string(), binding),
            None => bindings.remove(address),
        };
        self.matches.lock().unwrap().remove(address);
        self.remote.wake(address);
        write_private(&self.data_dir.join("bindings.json"), &serde_json::to_vec_pretty(&*bindings)?)
    }

    /// The session chosen by hand.
    pub fn binding(&self, address: &str) -> Option<SessionBinding> {
        self.bindings.lock().unwrap().get(address).cloned()
    }

    /// A message goes to the agent's own session, so one chosen by hand to look at gives way to it. The
    /// choice stays where the agent doesn't tell its session for certain. Blocking.
    pub fn follow_own(&self, terminal: &Terminal) -> std::io::Result<()> {
        let provider = terminal.provider.as_deref().and_then(Provider::parse);
        let (Some(provider), false, Some(_)) = (provider, terminal.remote, self.binding(&terminal.address)) else {
            return Ok(());
        };
        let facts = TerminalFacts {
            provider,
            pid: terminal.pid,
            cwd: &terminal.cwd,
            title: &terminal.raw_title,
            since: terminal.created_ms,
        };
        if sessions::names_its_own(&self.home, &facts) { self.bind(&terminal.address, None) } else { Ok(()) }
    }

    /// Whether the agent's session is known, whatever was chosen by hand: then choosing another means to go on
    /// with that. Otherwise it tells which one this is. Blocking.
    pub fn knows_session(&self, terminal: &Terminal) -> bool {
        if terminal.remote {
            let found = self.remote.found(&terminal.address);
            return matches!(found, Found::New | Found::Log(SessionMatch { kind: MatchKind::Exact, .. }, _));
        }
        let Some(provider) = terminal.provider.as_deref().and_then(Provider::parse) else { return false };
        let facts = TerminalFacts {
            provider,
            pid: terminal.pid,
            cwd: &terminal.cwd,
            title: &terminal.raw_title,
            since: terminal.created_ms,
        };
        let exact = sessions::find_session(&self.home, &facts).is_some_and(|s| s.kind == MatchKind::Exact);
        exact || self.is_new(terminal)
    }

    /// The terminal on the same machine whose agent has this session open for certain. Blocking.
    pub fn terminal_with(&self, provider: Provider, log: &Path, beside: &Terminal) -> Option<String> {
        let machine = |address: &str| address.split_once('/').map(|(machine, _)| machine.to_string());
        let same = |t: &Terminal| {
            t.provider.as_deref().and_then(Provider::parse) == Some(provider)
                && machine(&t.address) == machine(&beside.address)
        };
        let terminals: Vec<Terminal> = self.terminals.borrow().terminals.iter().filter(|t| same(t)).cloned().collect();
        let has_it = |t: &Terminal| {
            if t.remote {
                let found = self.remote.found(&t.address);
                return matches!(found, Found::Log(s, path) if s.kind == MatchKind::Exact && Path::new(&path) == log);
            }
            let facts = TerminalFacts { provider, pid: t.pid, cwd: &t.cwd, title: &t.raw_title, since: t.created_ms };
            sessions::find_session(&self.home, &facts)
                .is_some_and(|s| s.kind == MatchKind::Exact && sessions::is_same_file(&s.path, log))
        };
        terminals.into_iter().find(has_it).map(|t| t.address)
    }

    /// Does file and process lookups: call from a blocking thread.
    pub fn session_of(&self, terminal: &Terminal) -> Option<SessionMatch> {
        const FRESH: Duration = Duration::from_secs(5);

        let provider = terminal.provider.as_deref().and_then(Provider::parse)?;
        if terminal.remote {
            let found = self.remote.found(&terminal.address);
            return if let Found::Log(session, _) = found { Some(session) } else { None };
        }
        let manual = self.binding(&terminal.address);
        if let Some(b) = manual.filter(|b| b.provider == provider && b.file_path.is_file()) {
            return Some(SessionMatch { provider, path: b.file_path, kind: MatchKind::Manual });
        }
        if let Some(cached) = self.matches.lock().unwrap().get(&terminal.address)
            && cached.at.elapsed() < FRESH
            && cached.pid == terminal.pid
            && cached.turn == terminal.turn
        {
            return cached.found.clone();
        }
        let facts = TerminalFacts {
            provider,
            pid: terminal.pid,
            cwd: &terminal.cwd,
            title: &terminal.raw_title,
            since: terminal.created_ms,
        };
        // Before its first turn an agent has written nothing: the folder's newest session is another's.
        let found =
            sessions::find_session(&self.home, &facts).filter(|s| terminal.turn > 0 || s.kind != MatchKind::Directory);
        let cached = CachedMatch { at: Instant::now(), pid: terminal.pid, turn: terminal.turn, found: found.clone() };
        self.matches.lock().unwrap().insert(terminal.address.clone(), cached);
        found
    }

    /// Without a session: whether that is because nothing was said yet. Blocking.
    pub fn is_new(&self, terminal: &Terminal) -> bool {
        if terminal.remote {
            return self.remote.found(&terminal.address) == Found::New;
        }
        let provider = terminal.provider.as_deref().and_then(Provider::parse);
        provider.is_some_and(|provider| {
            let facts = TerminalFacts {
                provider,
                pid: terminal.pid,
                cwd: &terminal.cwd,
                title: &terminal.raw_title,
                since: terminal.created_ms,
            };
            terminal.turn == 0 || sessions::is_unwritten(&self.home, &facts)
        })
    }

    /// What an agent runs with, given its screen. Blocking, like [`Self::session_of`].
    pub fn settings_of(&self, terminal: &Terminal, provider: Provider, screen: &str) -> Settings {
        let log = self.session_of(terminal).and_then(|s| self.reader(&s).ok());
        let mut log = log.map(|r| r.lock().unwrap().transcript().settings.clone()).unwrap_or_default();
        let seen = controls::on_screen(provider, screen);
        if log.window.is_none() && seen.window.is_none() {
            let model = controls::merged(provider, log.clone(), seen.clone()).model;
            let mut windows = self.windows.lock().unwrap();
            log.window = model.as_ref().and_then(|m| windows.get(m).copied());
            if let (None, Some(used), Some(percent)) = (log.window, log.used, seen.percent) {
                log.window = controls::estimated_window(used, percent);
                // Few percent say little, and a later look will know better.
                if let (Some(model), Some(size), 20..) = (model, log.window, percent) {
                    windows.insert(model, size);
                }
            }
        }
        controls::merged(provider, log, seen)
    }

    pub async fn hand(&self, address: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let hand = self.hands.lock().unwrap().entry(address.to_string()).or_default().clone();
        hand.lock_owned().await
    }

    /// Keeps what is typed into the live terminal waiting, while keys go to a menu or a message is put
    /// together. Not while `hc send` runs: that itself waits for the person at the keyboard to finish.
    pub async fn hold_typing(&self, address: &str) -> tokio::sync::OwnedMutexGuard<()> {
        self.hand(&format!("{address} typing")).await
    }

    pub fn learn_window(&self, model: &str, size: u64) -> std::io::Result<()> {
        let mut windows = self.windows.lock().unwrap();
        windows.insert(model.to_string(), size);
        write_private(&self.data_dir.join("windows.json"), &serde_json::to_vec_pretty(&*windows)?)
    }

    /// The reader for a log, caught up with the file. Blocking.
    pub fn reader(&self, session: &SessionMatch) -> std::io::Result<SharedReader> {
        const IDLE: Duration = Duration::from_secs(600);

        let existing = {
            let mut readers = self.readers.lock().unwrap();
            readers.retain(|_, (_, used)| used.elapsed() < IDLE);
            readers.get_mut(&session.path).map(|(reader, used)| {
                *used = Instant::now();
                reader.clone()
            })
        };
        if let Some(reader) = existing {
            reader.lock().unwrap().poll()?;
            return Ok(reader);
        }
        let reader = Arc::new(Mutex::new(SessionReader::open(session.provider, &session.path)?));
        let mut readers = self.readers.lock().unwrap();
        // Another request may have opened it meanwhile; everyone must share one epoch.
        Ok(readers.entry(session.path.clone()).or_insert((reader, Instant::now())).0.clone())
    }
}
