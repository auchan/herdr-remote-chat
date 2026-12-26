//! One bridge per data folder, and where it is. The desktop panel reads `runtime.json` to find it.

use crate::config::write_private;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, TryLockError};
use std::io::{self, ErrorKind};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::net::TcpListener;

pub const DEFAULT_PORT: u16 = 8787;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Runtime {
    /// Empty while it isn't running.
    pub url: String,
    pub pid: u32,
    /// Lets the panel in, for as long as this bridge runs. Should it end without a word and another
    /// program get its port, that one learns nothing that is still good for anything.
    pub key: String,
    /// Why it could not start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn read(data_dir: &Path) -> Option<Runtime> {
    serde_json::from_slice(&fs::read(path(data_dir)).ok()?).ok()
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join("runtime.json")
}

/// The data folder is ours until this is dropped, or the process ends in whatever way.
pub struct Hold {
    data_dir: PathBuf,
    _lock: File,
}

impl Hold {
    /// None if another bridge has the folder. One that is just stopping is waited for.
    pub async fn take(data_dir: &Path) -> io::Result<Option<Self>> {
        let lock = File::options().write(true).create(true).truncate(false).open(data_dir.join("lock"))?;
        for _ in 0..40 {
            match lock.try_lock() {
                Ok(()) => {
                    let hold = Self { data_dir: data_dir.to_path_buf(), _lock: lock };
                    hold.clear(); // of one that crashed
                    return Ok(Some(hold));
                }
                Err(TryLockError::WouldBlock) if read(data_dir).is_some_and(|r| !r.url.is_empty()) => return Ok(None),
                Err(TryLockError::WouldBlock) => tokio::time::sleep(Duration::from_millis(250)).await,
                Err(TryLockError::Error(e)) => return Err(e),
            }
        }
        Ok(None)
    }

    pub fn write(&self, runtime: &Runtime) -> io::Result<()> {
        write_private(&path(&self.data_dir), &serde_json::to_vec(runtime)?)
    }

    /// Nobody should look for us any more.
    pub fn clear(&self) {
        let _ = fs::remove_file(path(&self.data_dir));
    }
}

/// How to reach what listens at `address` from this computer.
pub fn url_of(mut address: SocketAddr) -> String {
    if address.ip().is_unspecified() {
        address.set_ip(if address.is_ipv4() { Ipv4Addr::LOCALHOST.into() } else { Ipv6Addr::LOCALHOST.into() });
    }
    format!("http://{address}")
}

/// Listens on `port` or, unless it has to be that one, on any that is free.
pub async fn listen(host: &str, port: u16, fixed: bool) -> io::Result<TcpListener> {
    match TcpListener::bind((host, port)).await {
        Err(e) if !fixed && is_taken(&e) => TcpListener::bind((host, 0)).await,
        result => result,
    }
}

/// Windows also keeps ranges of ports for itself, and then denies the permission.
pub fn is_taken(error: &io::Error) -> bool {
    matches!(error.kind(), ErrorKind::AddrInUse | ErrorKind::PermissionDenied)
}
