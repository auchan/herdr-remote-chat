use serde::{Deserialize, Serialize};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{broadcast, Mutex};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TunnelState {
    pub running: bool,
    pub url: Option<String>,
    pub error: Option<String>,
    pub pid: Option<u32>,
    pub mode: Option<String>,
}

pub struct TunnelManager {
    state: Arc<Mutex<TunnelState>>,
    child: Arc<Mutex<Option<Child>>>,
}

impl TunnelManager {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(TunnelState::default())),
            child: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn status(&self) -> TunnelState {
        self.state.lock().await.clone()
    }

    pub async fn start(
        &self,
        local_url: String,
        tx: broadcast::Sender<(String, String)>,
    ) -> TunnelState {
        {
            let guard = self.child.lock().await;
            if guard.is_some() {
                return self.state.lock().await.clone();
            }
        }

        let named_token = std::env::var("CF_TUNNEL_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let mut cmd = Command::new("cloudflared");
        if let Some(ref tok) = named_token {
            cmd.args(["tunnel", "--protocol", "http2", "run", "--token", tok]);
        } else {
            cmd.args(["tunnel", "--protocol", "http2", "--url", &local_url]);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        match cmd.spawn() {
            Ok(mut proc) => {
                let pid = proc.id();
                let stderr = proc.stderr.take();
                let stdout = proc.stdout.take();
                let mode = if named_token.is_some() { "named" } else { "quick" }.to_string();
                let initial_url = if named_token.is_some() {
                    Some(
                        std::env::var("CF_TUNNEL_URL")
                            .ok()
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or_else(|| "(named tunnel active)".to_string()),
                    )
                } else {
                    None
                };

                {
                    let mut st = self.state.lock().await;
                    *st = TunnelState {
                        running: true,
                        url: initial_url,
                        error: None,
                        pid,
                        mode: Some(mode),
                    };
                }
                {
                    let mut guard = self.child.lock().await;
                    *guard = Some(proc);
                }

                // Watch stderr & stdout for trycloudflare.com URL
                for stream in [stderr.map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>), stdout.map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>)] {
                    if let Some(reader_stream) = stream {
                        let st_arc = Arc::clone(&self.state);
                        let tx_clone = tx.clone();
                        tokio::spawn(async move {
                            let mut lines = BufReader::new(reader_stream).lines();
                            while let Ok(Some(line)) = lines.next_line().await {
                                if let Some(found) = extract_trycloudflare_url(&line) {
                                    let mut st = st_arc.lock().await;
                                    if st.url.is_none() {
                                        st.url = Some(found);
                                        if let Ok(json) = serde_json::to_string(&*st) {
                                            let _ = tx_clone.send(("tunnel".to_string(), json));
                                        }
                                    }
                                }
                            }
                        });
                    }
                }

                // Monitor child exit
                let st_arc = Arc::clone(&self.state);
                let child_arc = Arc::clone(&self.child);
                let tx_exit = tx.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                        let mut guard = child_arc.lock().await;
                        match guard.as_mut() {
                            Some(c) => match c.try_wait() {
                                Ok(Some(status)) => {
                                    *guard = None;
                                    let mut st = st_arc.lock().await;
                                    *st = TunnelState {
                                        running: false,
                                        url: None,
                                        error: if status.success() {
                                            None
                                        } else {
                                            Some(format!("cloudflared exited with {status}"))
                                        },
                                        pid: None,
                                        mode: None,
                                    };
                                    if let Ok(json) = serde_json::to_string(&*st) {
                                        let _ = tx_exit.send(("tunnel".to_string(), json));
                                    }
                                    break;
                                }
                                Ok(None) => {}
                                Err(e) => {
                                    *guard = None;
                                    let mut st = st_arc.lock().await;
                                    *st = TunnelState {
                                        running: false,
                                        url: None,
                                        error: Some(e.to_string()),
                                        pid: None,
                                        mode: None,
                                    };
                                    break;
                                }
                            },
                            None => break,
                        }
                    }
                });

                self.state.lock().await.clone()
            }
            Err(e) => {
                let mut st = self.state.lock().await;
                *st = TunnelState {
                    running: false,
                    url: None,
                    error: Some(format!("failed to start cloudflared: {e}")),
                    pid: None,
                    mode: None,
                };
                st.clone()
            }
        }
    }

    pub async fn stop(&self, tx: &broadcast::Sender<(String, String)>) -> TunnelState {
        if let Some(mut proc) = self.child.lock().await.take() {
            let _ = proc.kill().await;
            let _ = proc.wait().await;
        }
        let mut st = self.state.lock().await;
        *st = TunnelState::default();
        if let Ok(json) = serde_json::to_string(&*st) {
            let _ = tx.send(("tunnel".to_string(), json));
        }
        st.clone()
    }
}

pub fn extract_trycloudflare_url(line: &str) -> Option<String> {
    let start = line.find("https://")?;
    let rest = &line[start..];
    let end = rest
        .find(|c: char| c.is_whitespace() || matches!(c, '|' | '"' | '\'' | ')' | ']'))
        .unwrap_or(rest.len());
    let candidate = &rest[..end];
    if candidate.contains(".trycloudflare.com") {
        Some(candidate.to_string())
    } else {
        None
    }
}
