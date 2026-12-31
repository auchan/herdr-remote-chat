//! Pictures in session logs. Messages carry only their ids; a picture is read from its record
//! when a page asks for it.

use crate::parsers::{Provider, antigravity, claude, codex, pi};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, ImageFormat, ImageReader, Limits};
use serde_json::Value;
use std::fs::File;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{BufRead, BufReader, Cursor, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};

const MAX_RECORD: u64 = 64 << 20;
const MAX_FILE: u64 = 32 << 20;
/// Thumbnails fit a square of this many pixels.
const THUMBNAIL: u32 = 480;
/// Smaller ones are sent as they are.
const SMALL: usize = 40_000;

#[derive(Debug, PartialEq, Eq)]
pub enum Picture<'a> {
    Base64(&'a str),
    File(PathBuf),
    /// Only mentioned, for example by a web address.
    Elsewhere,
}

/// Sets the ids of one log apart from those of another, as browsers keep pictures by id.
pub fn log_key(path: &Path) -> String {
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    format!("{:x}", hasher.finish())
}

pub fn id_of(log: &str, record: u64, n: usize) -> String {
    format!("{log}-{record}-{n}")
}

pub fn load(provider: Provider, log: &Path, id: &str) -> Option<Vec<u8>> {
    match find(provider, log, id)? {
        Stored::Here(data) => Some(data),
        Stored::File(path) => read_beside(log, &path),
    }
}

pub enum Stored {
    /// In the log itself.
    Here(Vec<u8>),
    /// In a file, as the log says.
    File(PathBuf),
}

pub fn find(provider: Provider, log: &Path, id: &str) -> Option<Stored> {
    let (record, n) = id.strip_prefix(&log_key(log))?.strip_prefix('-')?.split_once('-')?;
    let mut file = File::open(log).ok()?;
    file.seek(SeekFrom::Start(record.parse().ok()?)).ok()?;
    let mut line = Vec::new();
    BufReader::new(file.take(MAX_RECORD)).read_until(b'\n', &mut line).ok()?;
    let record: Value = serde_json::from_slice(&line).ok()?;
    let mut pictures = match provider {
        Provider::Claude => claude::pictures(&record),
        Provider::Codex => codex::pictures(&record),
        Provider::Antigravity => antigravity::pictures(&record),
        Provider::Pi => pi::pictures(&record),
    };
    let n: usize = n.parse().ok()?;
    if n >= pictures.len() {
        return None;
    }
    match pictures.swap_remove(n) {
        Picture::Base64(data) => STANDARD.decode(data).ok().map(Stored::Here),
        Picture::File(path) => Some(Stored::File(path)),
        Picture::Elsewhere => None,
    }
}

/// Antigravity keeps pictures in the conversation's folder, `brain/<conversation>`. A log can say
/// anything, so nothing outside is read; on Windows even looking at `\\host\file` would sign in there.
fn read_beside(log: &Path, path: &Path) -> Option<Vec<u8>> {
    let conversation = log.ancestors().nth(3)?;
    let inside = path.starts_with(conversation) && !path.components().any(|c| c == Component::ParentDir);
    if !inside {
        return None;
    }
    read_file(path)
}

pub fn read_file(path: &Path) -> Option<Vec<u8>> {
    if !path.metadata().ok()?.is_file() {
        return None;
    }
    let mut data = Vec::new();
    File::open(path).ok()?.take(MAX_FILE).read_to_end(&mut data).ok()?;
    Some(data)
}

/// The full path of a picture that an answer names, seen from the terminal's folder. An answer can
/// repeat what someone else wrote, so nothing on another computer: on Windows even looking at
/// `\\host\file` would sign in there.
pub fn place_of(cwd: &str, name: &str, windows: bool) -> Option<String> {
    let name = name.strip_prefix("file://").unwrap_or(name);
    let extension = name.rsplit_once('.')?.1.to_ascii_lowercase();
    if !["png", "jpg", "jpeg", "gif", "webp"].contains(&extension.as_str()) || name.contains(char::is_control) {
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

/// herdr-core passes on files of at most 8 MB.
pub const MAX_SENT: usize = 8 << 20;

/// A file of its own with a picture that was sent here, removed when dropped. The agents go by the
/// extension.
pub struct Sent {
    path: PathBuf,
    /// Its own folder, if it has one.
    folder: Option<PathBuf>,
}

impl Sent {
    pub fn new(data: &[u8]) -> std::io::Result<Option<Self>> {
        let Some(kind) = mime_of(data).and_then(|mime| mime.strip_prefix("image/")) else { return Ok(None) };
        let kind = if kind == "jpeg" { "jpg" } else { kind };
        let path = std::env::temp_dir().join(format!("picture-{:016x}.{kind}", rand::random::<u64>()));
        crate::config::write_private(&path, data)?;
        Ok(Some(Self { path, folder: None }))
    }

    /// Any file, keeping its name as far as every system can.
    pub fn named(name: &str, data: &[u8]) -> std::io::Result<Self> {
        let folder = std::env::temp_dir().join(format!("file-{:016x}", rand::random::<u64>()));
        std::fs::create_dir(&folder)?;
        let sent = Self { path: folder.join(safe_name(name)), folder: Some(folder) };
        crate::config::write_private(&sent.path, data)?;
        Ok(sent)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for Sent {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        if let Some(folder) = &self.folder {
            let _ = std::fs::remove_dir(folder);
        }
    }
}

/// The last part of a name without what Windows, a shell or a paste would trip over.
pub fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let plain = |c: char| if c.is_control() || r#"<>:"|?*`$%&;'!"#.contains(c) { '_' } else { c };
    let kept: Vec<char> = last.chars().map(plain).collect();
    // Of a long name the end matters, for its extension.
    let kept: String = kept[kept.len().saturating_sub(100)..].iter().collect();
    let kept = kept.trim_matches(['.', ' ', '-']);
    let stem = kept.split('.').next().unwrap_or("").to_ascii_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")));
    if kept.is_empty() || device { format!("file-{kept}") } else { kept.to_string() }
}

/// Goes by the content: only formats that cannot carry scripts.
pub fn mime_of(data: &[u8]) -> Option<&'static str> {
    match image::guess_format(data).ok()? {
        f @ (ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::Gif | ImageFormat::WebP) => Some(f.to_mime_type()),
        _ => None,
    }
}

/// A smaller version, unless the picture is small already or cannot be read.
pub fn thumbnail(data: Vec<u8>) -> Vec<u8> {
    if data.len() <= SMALL { data } else { shrink(&data).filter(|small| small.len() < data.len()).unwrap_or(data) }
}

fn shrink(data: &[u8]) -> Option<Vec<u8>> {
    let mut reader = ImageReader::new(Cursor::new(data)).with_guessed_format().ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(20_000);
    limits.max_image_height = Some(20_000);
    limits.max_alloc = Some(256 << 20);
    reader.limits(limits);
    let picture = reader.decode().ok()?;
    let small = if picture.width().max(picture.height()) > THUMBNAIL {
        picture.thumbnail(THUMBNAIL, THUMBNAIL)
    } else {
        picture
    };
    let mut out = Vec::new();
    let rgba = small.to_rgba8();
    if rgba.pixels().any(|p| p.0[3] < 255) {
        DynamicImage::from(rgba).write_to(&mut Cursor::new(&mut out), ImageFormat::Png).ok()?;
    } else {
        JpegEncoder::new_with_quality(&mut out, 82).encode_image(&small.to_rgb8()).ok()?;
    }
    Some(out)
}
