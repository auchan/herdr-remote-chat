//! Session log parsing.
//!
//! Every provider appends JSON lines to a log. A [`SessionReader`] parses the tail once and
//! afterwards only the bytes appended since, so following a 500 MB log stays cheap.

pub mod antigravity;
pub mod claude;
pub mod codex;
pub mod pi;
pub mod tool;

use crate::controls::Settings;
use crate::pictures;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File};
use std::hash::{DefaultHasher, Hasher};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Tail windows tried in turn until enough messages are found. Logs with inlined images can
/// hold only a handful of messages per megabyte.
const TAIL_WINDOWS: [u64; 3] = [1 << 20, 4 << 20, 16 << 20];
pub const ENOUGH_MESSAGES: usize = 80;
const MAX_MESSAGES: usize = 400;
/// Appended data larger than this is cheaper to handle by re-reading the tail.
const MAX_APPEND: u64 = 16 << 20;
/// How much of a log is compared to tell whether it is still the same.
const TAIL: usize = 512;

pub const MAX_TEXT: usize = 20_000;
pub const MAX_THINKING: usize = 6_000;
pub const MAX_OUTPUT: usize = 4_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Provider {
    #[serde(rename = "claude-code")]
    Claude,
    #[serde(rename = "codex")]
    Codex,
    #[serde(rename = "antigravity")]
    Antigravity,
    #[serde(rename = "pi")]
    Pi,
}

impl Provider {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "claude-code" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "antigravity" => Some(Self::Antigravity),
            "pi" => Some(Self::Pi),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    /// command, read, edit, search, web, agent, plan or other.
    pub kind: &'static str,
    /// What it acts on: the command line, file path or query.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub target: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub input: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diff: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// Ids of the pictures in its result, see [`crate::pictures`].
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
    pub is_error: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

/// One log record. The client groups consecutive assistant messages into a turn.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ChatMessage {
    /// Byte offset of the record in its log: unique and stable.
    pub id: u64,
    /// Transcript revision that last touched this message.
    #[serde(skip)]
    pub rev: u64,
    pub role: Role,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub thinking: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<ToolCall>,
    /// Ids, as in [`ToolCall::images`].
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<String>,
}

impl ChatMessage {
    pub fn new(id: u64, role: Role, timestamp: Option<String>) -> Self {
        Self {
            id,
            rev: 0,
            role,
            text: String::new(),
            thinking: String::new(),
            tools: Vec::new(),
            images: Vec::new(),
            model: None,
            timestamp,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty() && self.thinking.is_empty() && self.tools.is_empty() && self.images.is_empty()
    }
}

#[derive(Debug, Default)]
pub struct Transcript {
    /// What the agent last ran with.
    pub settings: Settings,
    messages: Vec<ChatMessage>,
    /// Goes into the ids of its pictures.
    log: String,
    rev: u64,
    trimmed: bool,
}

impl Transcript {
    pub fn messages(&self) -> &[ChatMessage] {
        &self.messages
    }

    pub fn rev(&self) -> u64 {
        self.rev
    }

    /// The id of the `n`th picture in a record.
    pub fn picture(&self, record: u64, n: usize) -> String {
        pictures::id_of(&self.log, record, n)
    }

    pub fn push(&mut self, mut message: ChatMessage) {
        if message.role == Role::User
            && let Some(text) = without_hc_tag(&message.text)
        {
            message.text = text.to_string();
        }
        if message.is_empty() {
            return;
        }
        self.rev += 1;
        message.rev = self.rev;
        self.messages.push(message);
        // Trim in batches so a long session doesn't shift the vector on every record.
        if self.messages.len() > MAX_MESSAGES + 100 {
            let excess = self.messages.len() - MAX_MESSAGES;
            self.messages.drain(..excess);
            self.trimmed = true;
        }
    }

    /// Record the result of the tool call with this id, however many messages ago it was made.
    pub fn finish_tool(&mut self, id: &str, output: &str, images: Vec<String>, is_error: bool) {
        if id.is_empty() {
            return;
        }
        let found =
            self.messages.iter_mut().rev().find_map(|m| m.tools.iter().position(|t| t.id == id).map(|i| (m, i)));
        if let Some((message, i)) = found {
            self.rev += 1;
            message.rev = self.rev;
            message.tools[i].output = Some(clip_text(output, MAX_OUTPUT));
            message.tools[i].images = images;
            message.tools[i].is_error = is_error;
        }
    }

    /// A better account of what an edit changed than the call itself gave.
    pub fn note_diff(&mut self, id: &str, diff: String) {
        let tools = self.messages.iter_mut().rev().flat_map(|m| m.tools.iter_mut());
        if let Some(tool) = tools.into_iter().find(|t| t.id == id && t.kind == "edit") {
            tool.diff = Some(diff);
        }
    }

    /// For logs without call ids: results come in call order, so this one belongs to the
    /// earliest unfinished call of the latest message that has tools.
    pub fn finish_next_tool(&mut self, output: &str, images: Vec<String>, is_error: bool) {
        let Some(message) = self.messages.iter_mut().rev().find(|m| !m.tools.is_empty()) else {
            return;
        };
        let Some(tool) = message.tools.iter_mut().find(|t| t.output.is_none()) else {
            return;
        };
        tool.output = Some(clip_text(output, MAX_OUTPUT));
        tool.images = images;
        tool.is_error = is_error;
        self.rev += 1;
        message.rev = self.rev;
    }
}

/// Herdr wraps messages between terminals: `<hc from="t3">text</hc>`.
fn without_hc_tag(text: &str) -> Option<&str> {
    let (attributes, body) = text.strip_prefix("<hc")?.strip_suffix("</hc>")?.split_once('>')?;
    (attributes.is_empty() || attributes.starts_with(' ')).then_some(body.trim())
}

pub struct SessionReader {
    provider: Provider,
    path: PathBuf,
    /// Changes whenever message ids and revisions start over.
    epoch: String,
    /// Everything before this offset is parsed.
    offset: u64,
    /// Where parsing began, and a hash of everything from there to `offset`.
    start: u64,
    hash: DefaultHasher,
    /// The bytes just before `offset`, and when the file was last found to still have them.
    tail: Vec<u8>,
    modified: Option<SystemTime>,
    truncated: bool,
    transcript: Transcript,
}

impl SessionReader {
    pub fn open(provider: Provider, path: &Path) -> io::Result<Self> {
        let mut reader = Self {
            provider,
            path: path.to_path_buf(),
            epoch: String::new(),
            offset: 0,
            start: 0,
            hash: DefaultHasher::new(),
            tail: Vec::new(),
            modified: None,
            truncated: false,
            transcript: Transcript::default(),
        };
        reader.reload()?;
        Ok(reader)
    }

    pub fn provider(&self) -> Provider {
        self.provider
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn epoch(&self) -> &str {
        &self.epoch
    }

    pub fn truncated(&self) -> bool {
        self.truncated || self.transcript.trimmed
    }

    pub fn transcript(&self) -> &Transcript {
        &self.transcript
    }

    fn reload(&mut self) -> io::Result<()> {
        let mut file = File::open(&self.path)?;
        let meta = file.metadata()?;
        let size = meta.len();
        self.modified = meta.modified().ok();
        for (i, window) in TAIL_WINDOWS.iter().enumerate() {
            let start = size.saturating_sub(*window);
            self.transcript = Transcript { log: pictures::log_key(&self.path), ..Transcript::default() };
            self.offset = start;
            self.start = start;
            self.hash = DefaultHasher::new();
            self.tail.clear();
            self.truncated = start > 0;
            self.read_from(&mut file, size, start > 0)?;
            let enough = self.transcript.messages.len() >= ENOUGH_MESSAGES;
            if start == 0 || enough || i + 1 == TAIL_WINDOWS.len() {
                break;
            }
        }
        self.epoch = next_epoch();
        Ok(())
    }

    /// Parse whatever was appended since the last call.
    pub fn poll(&mut self) -> io::Result<()> {
        let meta = fs::metadata(&self.path)?;
        let (size, modified) = (meta.len(), meta.modified().ok());
        if size == self.offset && modified == self.modified {
            return Ok(());
        }
        if size < self.offset || size - self.offset > MAX_APPEND {
            return self.reload();
        }
        let mut file = File::open(&self.path)?;
        // Windows may tell the time of an append late, so a new time alone means nothing.
        let same = if size == self.offset { self.still_has_all(&mut file)? } else { self.still_has_tail(&mut file)? };
        if !same {
            return self.reload();
        }
        self.modified = modified;
        self.read_from(&mut file, size, false)
    }

    /// Written anew, a log can be as long as before or longer. Its last record then differs, if only in its time.
    fn still_has_tail(&self, file: &mut File) -> io::Result<bool> {
        file.seek(SeekFrom::Start(self.offset - self.tail.len() as u64))?;
        let mut now = Vec::with_capacity(self.tail.len());
        file.take(self.tail.len() as u64).read_to_end(&mut now)?;
        Ok(now == self.tail)
    }

    fn still_has_all(&self, file: &mut File) -> io::Result<bool> {
        file.seek(SeekFrom::Start(self.start))?;
        let mut left = file.take(self.offset - self.start);
        let (mut hash, mut buf) = (DefaultHasher::new(), vec![0; 64 << 10]);
        loop {
            match left.read(&mut buf)? {
                0 => return Ok(hash.finish() == self.hash.finish()),
                n => hash.write(&buf[..n]),
            }
        }
    }

    fn read_from(&mut self, file: &mut File, size: u64, skip_partial_line: bool) -> io::Result<()> {
        file.seek(SeekFrom::Start(self.offset))?;
        let mut buf = Vec::with_capacity((size - self.offset) as usize);
        file.take(size - self.offset).read_to_end(&mut buf)?;

        let mut pos = 0;
        if skip_partial_line {
            pos = buf.iter().position(|b| *b == b'\n').map_or(buf.len(), |i| i + 1);
        }
        while pos < buf.len() {
            let newline = buf[pos..].iter().position(|b| *b == b'\n').map(|i| pos + i);
            let line = &buf[pos..newline.unwrap_or(buf.len())];
            let id = self.offset + pos as u64;
            match serde_json::from_slice::<Value>(line) {
                Ok(record) => apply(self.provider, &mut self.transcript, id, &record),
                // The writer is midway through this line; pick it up next time.
                Err(_) if newline.is_none() => break,
                Err(_) => {}
            }
            pos = newline.map_or(buf.len(), |i| i + 1);
        }
        self.offset += pos as u64;
        self.hash.write(&buf[..pos]);
        self.tail.extend_from_slice(&buf[pos.saturating_sub(TAIL)..pos]);
        self.tail.drain(..self.tail.len().saturating_sub(TAIL));
        Ok(())
    }
}

fn apply(provider: Provider, transcript: &mut Transcript, id: u64, record: &Value) {
    match provider {
        Provider::Claude => claude::apply(transcript, id, record),
        Provider::Codex => codex::apply(transcript, id, record),
        Provider::Antigravity => antigravity::apply(transcript, id, record),
        Provider::Pi => pi::apply(transcript, id, record),
    }
}

/// The messages just before the record at `before`, at most `count`, for what a [`SessionReader`] no longer
/// holds, and whether there are more. Of the log, only what is after `floor` is here.
pub fn read_earlier(
    provider: Provider,
    path: &Path,
    before: u64,
    floor: u64,
    count: usize,
) -> io::Result<(Vec<ChatMessage>, bool)> {
    let mut file = File::open(path)?;
    let before = before.min(file.metadata()?.len());
    let mut window = TAIL_WINDOWS[1];
    loop {
        let start = before.saturating_sub(window).max(floor);
        let mut transcript = Transcript { log: pictures::log_key(path), ..Transcript::default() };
        file.seek(SeekFrom::Start(start))?;
        let mut lines = BufReader::new(&mut file);
        let (mut at, mut line) = (start, Vec::new());
        // Goes on past `before` for the results of the last calls.
        while at < before
            || at < before + TAIL_WINDOWS[1]
                && transcript.messages.iter().any(|m| m.id < before && m.tools.iter().any(|t| t.output.is_none()))
        {
            line.clear();
            let length = lines.read_until(b'\n', &mut line)?;
            if length == 0 {
                break;
            }
            // The first may be the end of one, which isn't JSON.
            if let Ok(record) = serde_json::from_slice(&line) {
                apply(provider, &mut transcript, at, &record);
            }
            at += length as u64;
        }
        let trimmed = transcript.trimmed;
        let mut messages = transcript.messages;
        messages.retain(|m| m.id < before);
        let enough = messages.len() >= ENOUGH_MESSAGES || !messages.is_empty() && window >= TAIL_WINDOWS[2];
        if enough || start == floor {
            let excess = messages.len().saturating_sub(count);
            messages.drain(..excess);
            return Ok((messages, start > 0 || trimmed || excess > 0));
        }
        window *= 4;
    }
}

/// Unique across restarts, so a client never mistakes a new reader for the one it was following.
fn next_epoch() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    format!("{now:x}-{:x}", COUNTER.fetch_add(1, Ordering::Relaxed))
}

pub fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

/// First line of a file as JSON, giving up after 4 MiB.
pub fn read_first_record(path: &Path) -> Option<Value> {
    let mut line = Vec::new();
    BufReader::new(File::open(path).ok()?.take(4 << 20)).read_until(b'\n', &mut line).ok()?;
    serde_json::from_slice(&line).ok()
}

pub fn clip_text(input: &str, max_chars: usize) -> String {
    match input.char_indices().nth(max_chars) {
        Some((idx, _)) => format!("{}\n… (cut off here)", &input[..idx]),
        None => input.to_string(),
    }
}

pub(crate) fn str_at<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

pub(crate) fn opt_string(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}
