//! How a phone reaches the bridge, which itself only listens on localhost.

mod cloudflared;
pub mod tailscale;

pub use cloudflared::{LogLine, read_log_line};

use crate::config::{AccessMode, Config};
use serde::Serialize;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::process::Child;
use tokio::sync::{Mutex, watch};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Stopped,
    Starting,
    Online,
    Failed,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    #[serde(skip)]
    pub rev: u64,
    pub phase: Phase,
    /// What is running, which may differ from what is configured.
    pub mode: AccessMode,
    pub url: Option<String>,
    pub error: Option<String>,
    pub error_code: Option<&'static str>,
    /// Page to open to finish setting up Tailscale.
    pub action_url: Option<String>,
}

/// Why a connection failed. The desktop panel words it by `code`, in its own language.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
    pub action_url: Option<String>,
}

impl Error {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), action_url: None }
    }
}

pub struct Access {
    port: u16,
    /// It is not the usual one, which another program has.
    pub moved: AtomicBool,
    status: watch::Sender<Status>,
    running: Mutex<Option<Running>>,
}

#[allow(clippy::large_enum_variant)] // There is only ever one.
enum Running {
    Cloudflared { child: Child, generation: u64 },
    Tailscale,
}

impl Access {
    /// `rev` seeds the status revision, so that it keeps increasing across restarts.
    pub fn new(port: u16, rev: u64) -> Self {
        let status = Status { rev, ..Status::default() };
        Self { port, moved: AtomicBool::new(false), status: watch::Sender::new(status), running: Mutex::new(None) }
    }

    pub fn status(&self) -> Status {
        self.status.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<Status> {
        self.status.subscribe()
    }

    fn set(&self, next: Status) -> u64 {
        self.status.send_modify(|s| *s = Status { rev: s.rev + 1, ..next });
        self.status.borrow().rev
    }

    fn fail(&self, mode: AccessMode, Error { code, message, action_url }: Error) {
        let phase = Phase::Failed;
        self.set(Status { phase, mode, error: Some(message), error_code: Some(code), action_url, ..Status::default() });
    }

    pub async fn start(self: &Arc<Self>, config: &Config) {
        self.stop().await;
        let mode = config.access_mode;
        let mut running = self.running.lock().await;
        match mode {
            AccessMode::Off => {}
            AccessMode::Quick | AccessMode::Named => {
                let named = mode == AccessMode::Named;
                if named && config.tunnel_token.is_empty() {
                    return self.fail(mode, Error::new("no_tunnel_token", "The tunnel token is missing"));
                }
                if named && self.moved.load(Ordering::Relaxed) {
                    let message = "The tunnel leads to port 8787, which another program uses. Close that program, then restart this one.";
                    return self.fail(mode, Error::new("port_taken", message));
                }
                let url = (named && !config.tunnel_url.is_empty()).then(|| config.tunnel_url.clone());
                let token = named.then_some(config.tunnel_token.as_str());
                let generation = self.set(Status { phase: Phase::Starting, mode, url, ..Status::default() });
                match cloudflared::spawn(self.port, token) {
                    Ok((child, log)) => {
                        *running = Some(Running::Cloudflared { child, generation });
                        tokio::spawn(self.clone().follow_cloudflared(log, generation));
                    }
                    Err(e) => self.fail(mode, e),
                }
            }
            AccessMode::Tailscale => {
                self.set(Status { phase: Phase::Starting, mode, ..Status::default() });
                match tailscale::serve(self.port).await {
                    Ok(url) => {
                        *running = Some(Running::Tailscale);
                        self.set(Status { phase: Phase::Online, mode, url: Some(url), ..Status::default() });
                    }
                    Err(e) => self.fail(mode, e),
                }
            }
        }
    }

    async fn follow_cloudflared(self: Arc<Self>, mut log: cloudflared::Log, generation: u64) {
        let mut last_error = None;
        while let Some(line) = log.recv().await {
            match read_log_line(&line) {
                Some(LogLine::Url(url)) => self.status.send_modify(|s| {
                    if s.url.is_none() {
                        s.rev += 1;
                        s.url = Some(url);
                    }
                }),
                Some(LogLine::Connected) => self.status.send_modify(|s| {
                    s.rev += 1;
                    s.phase = Phase::Online;
                }),
                Some(LogLine::Error(e)) => last_error = Some(e),
                None => {}
            }
        }
        // The log ends when the process does. If it was stopped on purpose, or replaced, a
        // different entry (or none) is there by now.
        let mut running = self.running.lock().await;
        if matches!(&*running, Some(Running::Cloudflared { generation: g, .. }) if *g == generation) {
            *running = None;
            let mode = self.status.borrow().mode;
            let exited = || Error::new("cloudflared_exited", "cloudflared stopped");
            self.fail(mode, last_error.unwrap_or_else(exited));
        }
    }

    pub async fn stop(&self) {
        let previous = self.running.lock().await.take();
        match previous {
            Some(Running::Cloudflared { mut child, .. }) => {
                let _ = child.kill().await;
            }
            Some(Running::Tailscale) => {
                if let Err(e) = tailscale::unserve(self.port).await {
                    return self.fail(AccessMode::Tailscale, e);
                }
            }
            None => {}
        }
        if self.status.borrow().phase != Phase::Stopped {
            self.set(Status::default());
        }
    }
}
