//! `tailscale serve`: HTTPS inside the tailnet, with a stable host name.

use super::Error;
use crate::process::{self, Failure};
use serde_json::Value;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(15);

impl From<Failure> for Error {
    fn from(failure: Failure) -> Self {
        let message = format!("Tailscale: {}", failure.message);
        Self { action_url: login_url(&failure.message), ..Self::new("tailscale", message) }
    }
}

async fn tailscale(args: &[&str]) -> Result<String, Error> {
    let program = process::find_program(
        "tailscale",
        &[r"C:\Program Files\Tailscale\tailscale.exe", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"],
    )
    .ok_or_else(|| Error::new("tailscale_missing", "Tailscale is not installed"))?;
    let mut cmd = process::command(program);
    cmd.args(args);
    Ok(process::run(cmd, TIMEOUT).await?)
}

async fn json(args: &[&str]) -> Result<Value, Error> {
    let raw = tailscale(args).await?;
    // With nothing configured, some versions print nothing at all.
    Ok(serde_json::from_str(&raw).unwrap_or(Value::Null))
}

#[derive(Debug, PartialEq, Eq)]
pub enum Mapping {
    Free,
    Ours,
    Taken(String),
}

/// Who owns `https://<host>/` in `tailscale serve status --json`.
pub fn root_mapping(status: &Value, host: &str, port: u16) -> Mapping {
    if status.pointer("/TCP/443/TCPForward").is_some() {
        return Mapping::Taken("TCP 443".into());
    }
    let handler = &status["Web"][format!("{host}:443")]["Handlers"]["/"];
    if handler.is_null() {
        return Mapping::Free;
    }
    let proxy = handler["Proxy"].as_str().unwrap_or("");
    let ours = [format!("http://127.0.0.1:{port}"), format!("http://localhost:{port}")];
    if ours.iter().any(|o| o == proxy.trim_end_matches('/')) {
        Mapping::Ours
    } else {
        Mapping::Taken(if proxy.is_empty() { "something else".into() } else { proxy.into() })
    }
}

async fn host_name() -> Result<String, Error> {
    let status = json(&["status", "--json"]).await?;
    if status["BackendState"] != "Running" {
        let url = status["AuthURL"].as_str().filter(|u| !u.is_empty()).map(str::to_string);
        return Err(Error {
            action_url: url,
            ..Error::new("tailscale_offline", "Tailscale is signed out or not running")
        });
    }
    match status.pointer("/Self/DNSName").and_then(Value::as_str) {
        Some(name) if !name.is_empty() => Ok(name.trim_end_matches('.').to_string()),
        _ => Err(Error::new(
            "tailscale_no_name",
            "Tailscale gave this computer no name. Turn on MagicDNS in its admin console.",
        )),
    }
}

pub async fn serve(port: u16) -> Result<String, Error> {
    let host = host_name().await?;
    let status = json(&["serve", "status", "--json"]).await?;
    match root_mapping(&status, &host, port) {
        Mapping::Ours => {}
        Mapping::Taken(by) => {
            return Err(Error::new(
                "tailscale_taken",
                format!("https://{host} already points to {by}, so it was left alone"),
            ));
        }
        Mapping::Free => {
            tailscale(&["serve", "--bg", "--https=443", &format!("http://127.0.0.1:{port}")]).await?;
        }
    }
    Ok(format!("https://{host}"))
}

/// Removes our own mapping only; `serve reset` would drop everything the user set up.
pub async fn unserve(port: u16) -> Result<(), Error> {
    let host = host_name().await?;
    let status = json(&["serve", "status", "--json"]).await?;
    if root_mapping(&status, &host, port) == Mapping::Ours {
        tailscale(&["serve", "--https=443", "--set-path=/", "off"]).await?;
    }
    Ok(())
}

fn login_url(text: &str) -> Option<String> {
    text.split_whitespace().find(|word| word.starts_with("https://login.tailscale.com/")).map(str::to_string)
}
