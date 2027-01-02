//! Terminals as they are: the bytes a program writes, straight from herdr-core to the page.
//!
//! One `hc connect` in framed mode serves one viewer with two streams. The first only watches,
//! which never changes anything and says what size the terminal has. The second is for typing.
//! herdr-core gives a terminal the size of the viewer that typed last, so while another viewer,
//! such as the desktop app, has it open, the second stream keeps to the size it already has.

use crate::app::App;
use crate::graphics::TakeOut;
use crate::hc;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket};
use flate2::{Compress, Compression, FlushCompress};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, timeout};

pub(crate) const DATA: u8 = 0;
pub(crate) const CREDIT: u8 = 1;
pub(crate) const CLOSE: u8 = 2;
const RESIZE: u8 = 3;
/// Only to the page: the ids of pictures that were taken out of the output, and are there to be fetched.
const PICTURES: u8 = 4;
/// Only to the page: output as [`Packed`] makes it.
const PACKED: u8 = 5;
/// Typing that no person did: it leaves no draft to wait for, and the size alone.
const AUTOMATIC: u8 = 6;
/// Channel 0 carries the calls and their answers.
pub(crate) const CALLS: u32 = 0;
const MAX_FRAME: usize = 64 << 20;
const HELLO: Duration = Duration::from_secs(8);
/// Tunnels drop a connection that says nothing for about 100 seconds.
const PING: Duration = Duration::from_secs(30);
const HISTORY: u32 = 1000;

type Size = (u16, u16);

pub(crate) struct Frame {
    pub channel: u32,
    pub kind: u8,
    pub payload: Vec<u8>,
}

async fn read_frame(from: &mut (impl AsyncRead + Unpin)) -> Option<Frame> {
    let mut head = [0; 9];
    from.read_exact(&mut head).await.ok()?;
    let word = |at: usize| u32::from_le_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
    let length = word(5) as usize;
    if length > MAX_FRAME {
        return None;
    }
    let mut payload = vec![0; length];
    from.read_exact(&mut payload).await.ok()?;
    Some(Frame { channel: word(0), kind: head[4], payload })
}

/// A framed connection to herdr-core. It ends when dropped.
pub(crate) struct Core {
    _process: Child,
    stdin: ChildStdin,
    pub frames: mpsc::Receiver<Frame>,
}

impl Core {
    pub async fn connect() -> Result<Self, String> {
        let failed = |e: std::io::Error| format!("cannot reach herdr-core: {e}");
        let mut process = hc::command()
            .arg("connect")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(failed)?;
        let mut stdin = process.stdin.take().expect("piped");
        let mut stdout = BufReader::new(process.stdout.take().expect("piped"));
        let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {"framed": true}});
        stdin.write_all(format!("{hello}\n").as_bytes()).await.map_err(failed)?;
        let mut line = String::new();
        timeout(HELLO, stdout.read_line(&mut line))
            .await
            .map_err(|_| "herdr-core does not respond")?
            .map_err(failed)?;
        let answer: Value = serde_json::from_str(&line).unwrap_or_default();
        if !answer["result"].is_object() {
            return Err("herdr-core refused the connection".into());
        }
        // Reading a frame must not be interrupted halfway, so it has its own task.
        let (tx, frames) = mpsc::channel(64);
        tokio::spawn(async move {
            while let Some(frame) = read_frame(&mut stdout).await {
                if tx.send(frame).await.is_err() {
                    break;
                }
            }
        });
        Ok(Self { _process: process, stdin, frames })
    }

    pub async fn send(&mut self, channel: u32, kind: u8, payload: &[u8]) -> Result<(), String> {
        let mut frame = channel.to_le_bytes().to_vec();
        frame.push(kind);
        frame.extend((payload.len() as u32).to_le_bytes());
        frame.extend(payload);
        self.stdin.write_all(&frame).await.map_err(|_| "lost herdr-core".into())
    }

    pub async fn attach(&mut self, id: u64, mut params: Value, address: &str) -> Result<(), String> {
        params["terminal"] = address.into();
        let call = json!({"jsonrpc": "2.0", "id": id, "method": "terminal.attach", "params": params});
        self.send(CALLS, DATA, call.to_string().as_bytes()).await
    }

    /// The result of the call just made.
    async fn answer(&mut self) -> Result<Value, String> {
        let next = async {
            while let Some(frame) = self.frames.recv().await {
                if frame.channel == CALLS {
                    let mut answer: Value = serde_json::from_slice(&frame.payload).unwrap_or_default();
                    return match answer["error"]["message"].as_str() {
                        Some(message) => Err(message.to_string()),
                        None => Ok(answer["result"].take()),
                    };
                }
            }
            Err("lost herdr-core".to_string())
        };
        timeout(HELLO, next).await.map_err(|_| "herdr-core does not respond".to_string())?
    }

    async fn watch(&mut self, address: &str, history: u32) -> Result<(), String> {
        let params = json!({"cols": 0, "rows": 0, "history": history, "observe": true, "resize_notifications": true});
        self.attach(WATCH, params, address).await
    }
}

const WATCH: u64 = 1;
const TYPE: u64 = 2;

fn size_bytes((cols, rows): Size) -> [u8; 4] {
    let ([a, b], [c, d]) = (cols.to_le_bytes(), rows.to_le_bytes());
    [a, b, c, d]
}

fn size_of(payload: &[u8]) -> Option<Size> {
    let [a, b, c, d] = payload.try_into().ok()?;
    Some((u16::from_le_bytes([a, b]), u16::from_le_bytes([c, d])))
}

/// What the page says besides typing.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Say {
    /// So much was drawn; more may come.
    Ack(u32),
    /// What fits the page's window.
    Size(u16, u16),
    /// Give the terminal that size, whoever else has it open. Before any size: from the start.
    Fit,
}

/// What was typed while something else was being entered. Keys that come late would answer what the
/// person hasn't seen, so after a while they are thrown away, and with them all until it is over:
/// the rest alone would mean something else.
#[derive(Debug, Default)]
pub struct Typed {
    bytes: Vec<u8>,
    since: Option<Instant>,
    lost: bool,
}

impl Typed {
    pub const LONGEST: Duration = Duration::from_secs(3);
    /// More than any sensible paste.
    pub const MOST: usize = 4 << 20;

    /// True if that was too much, and all of it is lost.
    pub fn add(&mut self, bytes: &[u8], now: Instant) -> bool {
        self.since.get_or_insert(now);
        if self.lost {
            return false;
        }
        if self.bytes.len() + bytes.len() > Self::MOST {
            return self.lose();
        }
        self.bytes.extend(bytes);
        false
    }

    pub fn waits(&self) -> bool {
        self.since.is_some()
    }

    /// When it will have waited too long.
    pub fn until(&self) -> Option<Instant> {
        self.since.filter(|_| !self.lost).map(|at| at + Self::LONGEST)
    }

    pub fn lose(&mut self) -> bool {
        self.bytes = Vec::new();
        self.lost = true;
        true
    }

    /// Its turn has come: what is left to type. None if it is late even so, the time having run out just now.
    pub fn take(&mut self, now: Instant) -> Option<Vec<u8>> {
        let late = self.until().is_some_and(|until| now >= until);
        let typed = std::mem::take(self);
        (!late).then_some(typed.bytes)
    }
}

/// The size to tell herdr-core for our typing stream.
#[derive(Debug, Default)]
pub struct Sizing {
    /// The terminal's.
    pub now: Option<Size>,
    /// What fits the page.
    pub fits: Option<Size>,
    /// What we last asked for.
    pub told: Option<Size>,
    /// The terminal follows us: nobody else has it open, or the person asked for it.
    pub ours: bool,
    /// The person asked for the page's size, and the terminal doesn't have it yet.
    pub fitting: bool,
}

impl Sizing {
    /// The terminal has a new size.
    pub fn changed(&mut self, size: Size) {
        self.now = Some(size);
        self.ours = self.told == Some(size) && self.fits == Some(size);
        self.fitting &= self.told != Some(size);
    }

    /// Before typing, which makes ours the size that counts.
    pub fn before_typing(&mut self) -> Option<Size> {
        let keep = if self.ours || self.fitting { self.fits } else { self.now };
        self.tell(keep)
    }

    /// The page's window changed, perhaps before there was a stream to tell it to.
    pub fn follow_window(&mut self) -> Option<Size> {
        if self.ours || self.fitting { self.tell(self.fits) } else { None }
    }

    fn tell(&mut self, size: Option<Size>) -> Option<Size> {
        let size = size.filter(|s| self.told != Some(*s))?;
        self.told = Some(size);
        Some(size)
    }
}

/// Output for a page that can unpack it. Full-screen programs write much the same again and again,
/// so each part is packed with what came before in mind, and can be unpacked as soon as it is there.
pub struct Packed(Compress);

impl Default for Packed {
    fn default() -> Self {
        Self(Compress::new(Compression::default(), false))
    }
}

impl Packed {
    pub fn pack(&mut self, output: &[u8]) -> Vec<u8> {
        let mut packed = Vec::with_capacity(output.len() / 2 + 64);
        let before = self.0.total_in();
        loop {
            let done = (self.0.total_in() - before) as usize;
            // It only fails where there is nothing left to do.
            let _ = self.0.compress_vec(&output[done..], &mut packed, FlushCompress::Sync);
            let all = (self.0.total_in() - before) as usize == output.len();
            if all && packed.len() < packed.capacity() {
                return packed;
            }
            packed.reserve(output.len() / 2 + 64);
        }
    }
}

/// Serves one viewer until either side goes away.
pub async fn serve(
    socket: WebSocket,
    app: Arc<App>,
    address: String,
    packed: bool,
    mut shutdown: watch::Receiver<bool>,
) {
    let (mut sink, mut page) = socket.split();
    // What waits here is limited by the credit herdr-core has, which the page renews.
    let (out, mut waiting) = mpsc::unbounded_channel::<Message>();
    let sender = tokio::spawn(async move {
        while let Some(message) = waiting.recv().await {
            if sink.send(message).await.is_err() {
                return;
            }
        }
        let _ = sink.close().await;
    });
    let work = follow(&app, &address, packed, &out, &mut page);
    let ended = tokio::select! {
        ended = work => ended,
        _ = shutdown.wait_for(|stop| *stop) => Ok(()),
    };
    if let Err(message) = ended {
        let _ = out.send(Message::Text(json!({ "error": message }).to_string().into()));
    }
    drop(out);
    // A connection that no longer takes anything must not hold on to us.
    let abort = sender.abort_handle();
    if timeout(Duration::from_secs(5), sender).await.is_err() {
        abort.abort();
    }
}

async fn follow(
    app: &App,
    address: &str,
    packed: bool,
    out: &mpsc::UnboundedSender<Message>,
    page: &mut (impl StreamExt<Item = Result<Message, axum::Error>> + Unpin),
) -> Result<(), String> {
    let mut core = Core::connect().await?;
    core.watch(address, HISTORY).await?;
    let (mut watching, mut typing) = (None, None);
    let mut sizing = Sizing::default();
    let mut asked_to_type = false;
    let mut typed = Typed::default();
    let mut pictures = TakeOut::default();
    let mut packed = packed.then(Packed::default);
    let mut ping = tokio::time::interval(PING);
    let tell = |kind: u8, payload: &[u8]| {
        let mut message = Vec::with_capacity(payload.len() + 1);
        message.push(kind);
        message.extend(payload);
        out.send(Message::Binary(Bytes::from(message))).map_err(|_| "the page went away".to_string())
    };

    let tell_lost = || {
        let _ = out.send(Message::Text(json!({ "lost": true }).to_string().into()));
    };

    loop {
        let until = typed.until();
        tokio::select! {
            frame = core.frames.recv() => {
                let Some(Frame { channel, kind, payload }) = frame else { return Err("lost herdr-core".into()) };
                if channel == CALLS {
                    let answer: Value = serde_json::from_slice(&payload).unwrap_or_default();
                    let Some(opened) = answer["result"]["channel"].as_u64() else {
                        return Err(answer["error"]["message"].as_str().unwrap_or("cannot open the terminal").into());
                    };
                    if answer["id"] == WATCH {
                        watching = Some(opened as u32);
                    } else {
                        typing = Some(opened as u32);
                        // It may have had our size already, and then won't say so again.
                        if let Some(size) = sizing.now {
                            sizing.changed(size);
                        }
                        if let Some(size) = sizing.follow_window() {
                            core.send(opened as u32, RESIZE, &size_bytes(size)).await?;
                        }
                    }
                } else if typing == Some(channel) {
                    // The same output again.
                    match kind {
                        DATA => core.send(channel, CREDIT, &(payload.len() as u32).to_le_bytes()).await?,
                        CLOSE => typing = None,
                        _ => {}
                    }
                } else if watching == Some(channel) {
                    match kind {
                        DATA => {
                            let (output, done, left_out) = pictures.read(&payload, app.graphics.keeps(address));
                            if !done.is_empty() {
                                tell(PICTURES, &done.iter().flat_map(|id| id.to_le_bytes()).collect::<Vec<_>>())?;
                            }
                            if !output.is_empty() {
                                match &mut packed {
                                    Some(packed) => tell(PACKED, &packed.pack(&output))?,
                                    None => tell(DATA, &output)?,
                                }
                            }
                            // The page only answers for what it gets.
                            if left_out > 0 {
                                core.send(channel, CREDIT, &(left_out as u32).to_le_bytes()).await?;
                            }
                        }
                        RESIZE => if let Some(size) = size_of(&payload) {
                            sizing.changed(size);
                            tell(RESIZE, &payload)?;
                        },
                        CLOSE => {
                            let why: Value = serde_json::from_slice(&payload).unwrap_or_default();
                            let _ = out.send(Message::Text(json!({ "closed": why["reason"] }).to_string().into()));
                            return Ok(());
                        }
                        _ => {}
                    }
                }
            }
            said = page.next() => match said {
                Some(Ok(Message::Binary(bytes))) => if typed.add(&bytes, Instant::now()) {
                    tell_lost();
                },
                Some(Ok(Message::Text(text))) => match serde_json::from_str(&text) {
                    Ok(Say::Ack(count)) => if let Some(channel) = watching {
                        core.send(channel, CREDIT, &count.to_le_bytes()).await?;
                    },
                    Ok(Say::Size(cols, rows)) if cols > 0 && rows > 0 => {
                        sizing.fits = Some((cols, rows));
                        if let Some(channel) = typing
                            && let Some(size) = sizing.follow_window()
                        {
                            core.send(channel, RESIZE, &size_bytes(size)).await?;
                        }
                        if !asked_to_type {
                            asked_to_type = true;
                            sizing.told = sizing.fits;
                            // `resumed` leaves the size to the viewers there are.
                            core.attach(TYPE, json!({"cols": cols, "rows": rows, "resumed": !sizing.fitting}), address).await?;
                        }
                    }
                    Ok(Say::Fit) => {
                        sizing.fitting = true;
                        if let (Some((cols, rows)), Some(channel)) = (sizing.fits, typing.take()) {
                            core.send(channel, CLOSE, &[]).await?;
                            sizing.told = sizing.fits;
                            core.attach(TYPE, json!({"cols": cols, "rows": rows}), address).await?;
                        }
                    }
                    _ => {}
                },
                Some(Ok(Message::Close(_)) | Err(_)) | None => return Ok(()),
                Some(Ok(_)) => {}
            },
            // Output goes on while a message from elsewhere is being put together.
            _turn = app.hold_typing(address), if typed.waits() && typing.is_some() => {
                let channel = typing.expect("checked");
                let Some(bytes) = typed.take(Instant::now()) else {
                    tell_lost();
                    continue;
                };
                if bytes.is_empty() {
                    continue;
                }
                if let Some(size) = sizing.before_typing() {
                    core.send(channel, RESIZE, &size_bytes(size)).await?;
                }
                core.send(channel, DATA, &bytes).await?;
            }
            _ = tokio::time::sleep_until(until.unwrap_or_else(Instant::now)), if until.is_some() => {
                typed.lose();
                tell_lost();
            }
            _ = ping.tick() => {
                let _ = out.send(Message::Ping(Bytes::new()));
            }
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Pasted {
    Taken,
    /// The agent's screen never told of one of the pictures.
    Unconfirmed,
    /// This herdr-core can't.
    Unsupported,
}

/// Pastes pictures by their paths, then text, and leaves it all unsent. Agents take a path for the
/// picture only when it is pasted alone.
pub async fn paste(address: &str, pictures: &[String], text: &str) -> Result<Pasted, String> {
    /// For the program to take in one paste before what comes next.
    const PAUSE: Duration = Duration::from_millis(300);
    /// Reading a large picture takes an agent seconds. What comes before it's done goes ahead of it.
    const LONGEST: Duration = Duration::from_secs(8);

    let mut core = Core::connect().await?;
    core.attach(WATCH, json!({"cols": 0, "rows": 0, "observe": true}), address).await?;
    let seen = core.answer().await?;
    let terminal = &seen["terminal"];
    let size = json!({"cols": terminal["cols"], "rows": terminal["rows"], "resumed": true});
    core.attach(TYPE, size, address).await?;
    let typing = core.answer().await?;
    let Some(channel) = typing["channel"].as_u64().filter(|_| typing["automatic_input"] == true) else {
        return Ok(Pasted::Unsupported);
    };
    let screen = async || hc::read_screen(address).await.map(|s| attached(&s)).map_err(|e| e.message);
    let pasted = |text: &str| format!("\x1b[200~{text}\x1b[201~").into_bytes();
    let mut all = Pasted::Taken;
    for picture in pictures {
        let before = screen().await?;
        core.send(channel as u32, AUTOMATIC, &pasted(picture)).await?;
        let start = Instant::now();
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if screen().await? != before {
                break;
            }
            if start.elapsed() > LONGEST {
                all = Pasted::Unconfirmed;
                break;
            }
        }
        tokio::time::sleep(PAUSE).await;
    }
    if !text.is_empty() {
        core.send(channel as u32, AUTOMATIC, &pasted(text)).await?;
        tokio::time::sleep(PAUSE).await;
    }
    Ok(all)
}

/// What an agent's screen says about pictures, which changes once it has taken one in.
pub fn attached(screen: &str) -> Vec<String> {
    // Across lines too, for a narrow terminal wraps between the two.
    let words: Vec<&str> = screen.split_whitespace().filter(|w| !matches!(*w, "│" | "┃" | "|")).collect();
    let pairs = words.windows(2).map(|pair| (pair[0], pair[1]));
    // Claude Code and Codex: "[Image #1]"; Antigravity: "1 media attached".
    pairs.filter(|(a, b)| a.ends_with("[Image") || *b == "media").map(|(a, b)| format!("{a} {b}")).collect()
}

/// What a terminal shows, as lines of text with their colors (SGR codes) and nothing else.
pub struct Styled {
    pub text: String,
    /// The program has the whole screen and keeps what was before to itself.
    pub full: bool,
    /// There may be more history than was asked for.
    pub more: bool,
}

/// The screen and up to `history` lines above it.
pub async fn read_styled(address: &str, history: u32) -> Result<Styled, String> {
    /// herdr-core sends a paint in parts of this size, and a last one that is smaller.
    const PART: usize = 16 << 10;
    /// For a paint that fills its last part.
    const NO_MORE: Duration = Duration::from_millis(500);

    let mut core = Core::connect().await?;
    core.watch(address, history).await?;
    let mut paint = Vec::new();
    let whole = async {
        loop {
            let frame = match timeout(if paint.is_empty() { HELLO } else { NO_MORE }, core.frames.recv()).await {
                Ok(frame) => frame.ok_or("lost herdr-core")?,
                Err(_) if !paint.is_empty() => return Ok(()),
                Err(_) => return Err("herdr-core does not respond".to_string()),
            };
            if frame.channel == CALLS {
                let answer: Value = serde_json::from_slice(&frame.payload).unwrap_or_default();
                if let Some(message) = answer["error"]["message"].as_str() {
                    return Err(message.to_string());
                }
            } else if frame.kind == DATA {
                paint.extend(&frame.payload);
                if frame.payload.len() < PART {
                    return Ok(());
                }
                core.send(frame.channel, CREDIT, &(PART as u32).to_le_bytes()).await?;
            }
        }
    };
    timeout(HELLO, whole).await.map_err(|_| "herdr-core does not respond".to_string())??;
    Ok(styled(&String::from_utf8_lossy(&paint), history))
}

/// A paint is the history, as many empty lines as the screen is high, and then the screen.
pub fn styled(paint: &str, history: u32) -> Styled {
    const CLEAR: &str = "\x1b[2J";
    if let Some((_, screen)) = paint.rsplit_once("\x1b[?1049h") {
        return Styled { text: styled_lines(screen), full: true, more: false };
    }
    let mut parts = paint.rsplitn(3, CLEAR);
    let screen = parts.next().unwrap_or_default();
    let before = parts.next().filter(|_| parts.next().is_some()).unwrap_or_default();
    let rows = screen.matches('\n').count() + 1;
    let lines = before.matches('\n').count().saturating_sub(rows);
    let mut text = styled_lines(&before.split_inclusive('\n').take(lines).collect::<String>());
    if lines > 0 {
        text.push_str("\x1b[0m\n");
    }
    text.push_str(&styled_lines(screen));
    Styled { text, full: false, more: history > 0 && lines >= history as usize }
}

/// Drops every control code but the colors, and empty lines at the end.
fn styled_lines(paint: &str) -> String {
    let mut out = String::with_capacity(paint.len());
    let mut chars = paint.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\x1b' => match chars.next() {
                Some('[') => {
                    let mut code = String::new();
                    let end = loop {
                        match chars.next() {
                            Some(c @ '@'..='~') => break c,
                            Some(c) => code.push(c),
                            None => break ' ',
                        }
                    };
                    if end == 'm' && code.chars().all(|c| c.is_ascii_digit() || c == ';' || c == ':') {
                        out.push_str(&format!("\x1b[{code}m"));
                    }
                }
                // Titles, images and the like run up to BEL or ESC \.
                Some(']' | 'P' | '_' | '^' | 'X') => {
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' {
                            chars.next_if_eq(&'\\');
                            break;
                        }
                    }
                }
                Some(' '..='/') => drop(chars.next()),
                _ => {}
            },
            '\n' => {
                out.truncate(out.trim_end_matches(' ').len());
                out.push('\n');
            }
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    // The end may hold color codes between the empty lines.
    let mut kept = 0;
    let mut in_code = false;
    for (at, c) in out.char_indices() {
        match c {
            '\x1b' => in_code = true,
            'm' if in_code => in_code = false,
            c if !in_code && !c.is_whitespace() => kept = at + c.len_utf8(),
            _ => {}
        }
    }
    out.truncate(kept);
    out
}
