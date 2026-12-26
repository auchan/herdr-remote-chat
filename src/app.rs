use crate::access::Access;
use crate::auth::Pairing;
use crate::config::{Config, write_private};
use crate::hc::{Snapshot, Terminal};
use crate::parsers::{Provider, SessionReader};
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
}

struct CachedMatch {
    at: Instant,
    pid: Option<u32>,
    found: Option<SessionMatch>,
}

impl App {
    pub fn new(token: String, port: u16, home: PathBuf, data_dir: &Path, config: Config) -> Arc<Self> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(1, |d| d.as_millis() as u64);
        let bindings = std::fs::read(data_dir.join("bindings.json"))
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        Arc::new(Self {
            token,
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
        write_private(&self.data_dir.join("bindings.json"), &serde_json::to_vec_pretty(&*bindings)?)
    }

    /// Does file and process lookups: call from a blocking thread.
    pub fn session_of(&self, terminal: &Terminal) -> Option<SessionMatch> {
        const FRESH: Duration = Duration::from_secs(5);

        // Session logs of other machines are out of reach.
        let provider = terminal.provider.as_deref().filter(|_| !terminal.remote).and_then(Provider::parse)?;
        let manual = self.bindings.lock().unwrap().get(&terminal.address).cloned();
        if let Some(b) = manual.filter(|b| b.provider == provider && b.file_path.is_file()) {
            return Some(SessionMatch { provider, path: b.file_path, kind: MatchKind::Manual });
        }
        if let Some(cached) = self.matches.lock().unwrap().get(&terminal.address)
            && cached.at.elapsed() < FRESH
            && cached.pid == terminal.pid
        {
            return cached.found.clone();
        }
        let facts = TerminalFacts { provider, pid: terminal.pid, cwd: &terminal.cwd, title: &terminal.raw_title };
        let found = sessions::find_session(&self.home, &facts);
        let cached = CachedMatch { at: Instant::now(), pid: terminal.pid, found: found.clone() };
        self.matches.lock().unwrap().insert(terminal.address.clone(), cached);
        found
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
