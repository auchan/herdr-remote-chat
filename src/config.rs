//! Settings that outlive the process, in `<data dir>/config.json`.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccessMode {
    #[default]
    Off,
    Quick,
    Named,
    Tailscale,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub access_mode: AccessMode,
    /// Bring the connection up when the bridge starts.
    pub auto_start: bool,
    pub tunnel_url: String,
    /// Secret: never sent to a client.
    pub tunnel_token: String,
}

impl Config {
    /// What is on disk, without the environment's overrides.
    pub fn saved(data_dir: &Path) -> Option<Self> {
        serde_json::from_slice(&fs::read(path(data_dir)).ok()?).ok()
    }

    pub fn load(data_dir: &Path) -> Self {
        let mut config = Self::saved(data_dir).unwrap_or_default();
        let env = |key: &str| std::env::var(key).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        if let Some(token) = env("CF_TUNNEL_TOKEN") {
            config.tunnel_token = token;
            config.access_mode = AccessMode::Named;
        }
        if let Some(url) = env("CF_TUNNEL_URL") {
            config.tunnel_url = url;
        }
        if env("AUTO_TUNNEL").as_deref() == Some("1") {
            config.auto_start = true;
            if config.access_mode == AccessMode::Off {
                config.access_mode = AccessMode::Quick;
            }
        }
        config
    }

    pub fn save(&self, data_dir: &Path) -> io::Result<()> {
        write_private(&path(data_dir), &serde_json::to_vec_pretty(self)?)
    }
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join("config.json")
}

/// Replaces the file in one step and, on Unix, keeps other users out.
pub fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    io::Write::write_all(&mut options.open(&tmp)?, data)?;
    fs::rename(tmp, path)
}

pub fn valid_public_url(url: &str) -> bool {
    url.strip_prefix("https://").is_some_and(|host| {
        host.contains('.') && host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.'))
    })
}
