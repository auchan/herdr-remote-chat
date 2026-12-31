//! Files that an answer links to, shown beside the chat. A web page among them runs in the browser under
//! this service's own address, so it is kept apart: see [`PAGE_POLICY`].

use crate::auth::new_secret;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const MAX_FILE: u64 = 32 << 20;
/// More text than this isn't sent for reading.
pub const MAX_SHOWN: usize = 1 << 20;

/// `sandbox` without `allow-same-origin` gives the page an origin of its own: it can't reach the chat, the
/// login or the API. Nor can it load or send anything elsewhere, as it may hold what is private here.
/// Leaving for another address is stopped by the policy of the page around it.
pub const PAGE_POLICY: &str = "sandbox allow-scripts allow-pointer-lock; \
    default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; \
    form-action 'none'; object-src 'none'; frame-ancestors 'self'";

/// Without an origin there is no storage, and only asking for it is an error that stops many scripts.
const STORAGE: &str = "<script>for(const n of['localStorage','sessionStorage']){const m=new Map;\
    Object.defineProperty(window,n,{value:{getItem:k=>m.get(String(k))??null,setItem:(k,v)=>void m.set(String(k),String(v)),\
    removeItem:k=>void m.delete(String(k)),clear:()=>m.clear(),key:i=>[...m.keys()][i]??null,get length(){return m.size}}})}</script>";

/// The full path of something an answer names, seen from the terminal's folder. An answer can repeat
/// what someone else wrote, so nothing on another computer: on Windows even looking at `\\host\file`
/// would sign in there.
pub fn place_of(cwd: &str, name: &str, windows: bool) -> Option<String> {
    let name = name.strip_prefix("file://").unwrap_or(name);
    if name.is_empty() || name.contains(char::is_control) {
        return None;
    }
    if !windows {
        let whole = if name.starts_with('/') { name.to_string() } else { format!("{cwd}/{name}") };
        return whole.starts_with('/').then_some(whole);
    }
    let on_drive = |path: &str| {
        let bytes = path.as_bytes();
        bytes.len() > 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\'
    };
    let name = name.replace('/', "\\");
    // "/C:/a.png", as in a file: address.
    let name = name.strip_prefix('\\').filter(|rest| on_drive(rest)).unwrap_or(&name);
    let whole = if on_drive(name) {
        name.to_string()
    } else if name.starts_with('\\') {
        return None;
    } else {
        format!("{}\\{name}", cwd.replace('/', "\\").trim_end_matches('\\'))
    };
    // A second colon would name something other than a plain file.
    (on_drive(&whole) && !whole[2..].contains(':')).then_some(whole)
}

/// Splits a full path into its folder and its name.
pub fn split(path: &str, windows: bool) -> Option<(&str, &str)> {
    path.rsplit_once(|c| c == '/' || windows && c == '\\').filter(|(_, name)| !name.is_empty())
}

/// Passwords and keys, by their usual names.
pub fn is_secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    const NAMES: [&str; 6] = [".npmrc", ".netrc", ".pgpass", "credentials", "credentials.json", ".credentials.json"];
    name.starts_with(".env")
        || ["id_rsa", "id_ed25519", "id_ecdsa"].contains(&name.as_str())
        || NAMES.contains(&name.as_str())
        || [".pem", ".key", ".pfx", ".p12", ".ppk", ".kdbx"].iter().any(|end| name.ends_with(end))
}

/// Whether a page may have this file, named from the page's folder.
pub fn may_load(path: &str) -> bool {
    let plain = |part: &str| !part.is_empty() && !part.starts_with('.') && !is_secret(part);
    !path.contains(|c: char| c.is_control() || c == ':' || c == '\\') && path.split('/').all(plain)
}

/// A file inside a folder, also after following links. Blocking.
pub fn read_inside(folder: &str, path: &str) -> Option<Vec<u8>> {
    let folder = Path::new(folder).canonicalize().ok()?;
    let file = folder.join(path).canonicalize().ok()?;
    if file.starts_with(&folder) { read(&file) } else { None }
}

/// Nothing if it is gone or larger than [`MAX_FILE`]. Blocking.
pub fn read(path: &Path) -> Option<Vec<u8>> {
    let about = path.metadata().ok()?;
    if !about.is_file() || about.len() > MAX_FILE {
        return None;
    }
    let mut data = Vec::new();
    File::open(path).ok()?.take(MAX_FILE).read_to_end(&mut data).ok()?;
    Some(data)
}

/// As text, unless it is something else. Cut at a line's end when it is long.
pub fn text_of(data: &[u8]) -> Option<(String, bool)> {
    if data.iter().take(8000).any(|b| *b == 0) {
        return None;
    }
    let cut = data.len() > MAX_SHOWN;
    let shown = &data[..data.len().min(MAX_SHOWN)];
    let end = if cut { shown.iter().rposition(|b| *b == b'\n').unwrap_or(shown.len()) } else { shown.len() };
    let text = String::from_utf8_lossy(&shown[..end]);
    Some((text.strip_prefix('\u{feff}').unwrap_or(&text).to_string(), cut))
}

fn extension(name: &str) -> String {
    name.rsplit_once('.').map(|(_, end)| end.to_ascii_lowercase()).unwrap_or_default()
}

pub fn is_page(name: &str) -> bool {
    matches!(extension(name).as_str(), "html" | "htm" | "svg")
}

/// What a page's browser is told about a file.
pub fn mime_of(name: &str) -> &'static str {
    match extension(name).as_str() {
        "html" | "htm" => "text/html",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" | "geojson" => "application/json",
        "txt" | "md" | "csv" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// A web page as it is sent, with its type.
pub fn page(data: Vec<u8>) -> (Vec<u8>, &'static str) {
    // In another encoding the page says so itself.
    let Ok(text) = str::from_utf8(&data) else { return (data, "text/html") };
    let start = text.len() - text.trim_start_matches(['\u{feff}', ' ', '\t', '\r', '\n']).len();
    // Ahead of the doctype it would change how the page is laid out.
    let named = text.as_bytes()[start..].get(..9).is_some_and(|head| head.eq_ignore_ascii_case(b"<!doctype"));
    let at = if named { text[start..].find('>').map_or(0, |i| start + i + 1) } else { 0 };
    ([&text[..at], STORAGE, &text[at..]].concat().into_bytes(), "text/html; charset=utf-8")
}

/// The folder of a page that was opened. The page's own requests come without the login, so its
/// address holds a secret that stands for this folder alone.
#[derive(Clone)]
pub struct Opened {
    pub address: String,
    pub folder: String,
}

#[derive(Default)]
pub struct Pages(Mutex<Vec<(String, Opened, Instant)>>);

impl Pages {
    const LASTS: Duration = Duration::from_secs(12 * 3600);
    const MOST: usize = 100;

    pub fn open(&self, page: Opened) -> String {
        let secret = new_secret();
        let mut pages = self.0.lock().unwrap();
        pages.retain(|(_, _, at)| at.elapsed() < Self::LASTS);
        if pages.len() >= Self::MOST {
            pages.remove(0);
        }
        pages.push((secret.clone(), page, Instant::now()));
        secret
    }

    pub fn find(&self, secret: &str) -> Option<Opened> {
        let pages = self.0.lock().unwrap();
        let (_, page, _) = pages.iter().find(|(s, _, at)| s == secret && at.elapsed() < Self::LASTS)?;
        Some(page.clone())
    }
}
