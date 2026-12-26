use super::Error;
use crate::process;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Child;
use tokio::sync::mpsc;

pub type Log = mpsc::Receiver<String>;

pub fn spawn(port: u16, token: Option<&str>) -> Result<(Child, Log), Error> {
    let program = process::find_program(
        "cloudflared",
        &[
            r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
            r"C:\Program Files\cloudflared\cloudflared.exe",
            "/opt/homebrew/bin/cloudflared",
            "/usr/local/bin/cloudflared",
        ],
    )
    .ok_or_else(|| Error::new("cloudflared_missing", "cloudflared is not installed"))?;

    let mut cmd = process::command(program);
    cmd.args(["tunnel", "--no-autoupdate", "--protocol", "http2"]);
    match token {
        // In the environment, because any local process can read command lines.
        Some(token) => cmd.arg("run").env("TUNNEL_TOKEN", token),
        None => cmd.args(["--url", &format!("http://127.0.0.1:{port}")]),
    };
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Error::new("cloudflared", format!("cloudflared: {e}")))?;

    let (tx, rx) = mpsc::channel(64);
    forward(child.stdout.take().expect("piped"), tx.clone());
    forward(child.stderr.take().expect("piped"), tx);
    Ok((child, rx))
}

fn forward(stream: impl AsyncRead + Unpin + Send + 'static, tx: mpsc::Sender<String>) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stream).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if tx.send(line).await.is_err() {
                break;
            }
        }
    });
}

#[derive(Debug, PartialEq, Eq)]
pub enum LogLine {
    Url(String),
    Connected,
    Error(Error),
}

pub fn read_log_line(line: &str) -> Option<LogLine> {
    if line.contains("Registered tunnel connection") {
        return Some(LogLine::Connected);
    }
    if line.contains("status 429") {
        return Some(LogLine::Error(Error::new(
            "rate_limited",
            "Cloudflare is limiting temporary addresses (429). Try later, or use another connection.",
        )));
    }
    if let Some(start) = line.find("https://") {
        let url: String = line[start..].chars().take_while(|c| !c.is_whitespace() && *c != '|' && *c != '"').collect();
        // api.trycloudflare.com appears in error messages.
        if url.ends_with(".trycloudflare.com") && !url.ends_with("//api.trycloudflare.com") {
            return Some(LogLine::Url(url));
        }
    }
    if line.contains("token is not valid") {
        return Some(LogLine::Error(Error::new("bad_tunnel_token", "The tunnel token is not valid")));
    }
    let message = line.split_once(" ERR ").map(|(_, m)| m).or_else(|| line.contains("failed").then_some(line))?;
    Some(LogLine::Error(Error::new("cloudflared", message.trim())))
}
