use crate::app::App;
use crate::auth::{self, PAIRING_TTL, constant_time_eq};
use crate::config::{AccessMode, Config, valid_public_url};
use crate::controls::{self, Choice, Hand, Settings, Trouble};
use crate::hc::{self, Terminal, is_valid_address};
use crate::live::Pasted;
use crate::parsers::Provider;
use crate::pictures::Stored;
use crate::process::Failure;
use crate::remote::{self, Found};
use crate::sessions::{self, SessionBinding};
use crate::sync::{self, HOLD, Position};
use crate::{access, assets, files, launch, live, pictures, spaces};
use axum::body::Bytes;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;
use tower_http::compression::CompressionLayer;

type Shared = State<Arc<App>>;
type Reply = Result<Json<Value>, ApiError>;

pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into() }
    }

    fn bad_request(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, code, message)
    }
}

impl From<Failure> for ApiError {
    fn from(failure: Failure) -> Self {
        if failure.code == Some(hc::EXIT_BLOCKED) {
            return Self::new(StatusCode::CONFLICT, "blocked", "The agent is waiting for an answer. Answer it first.");
        }
        Self::new(StatusCode::BAD_GATEWAY, "hc", failure.message)
    }
}

impl From<std::io::Error> for ApiError {
    fn from(error: std::io::Error) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "io", error.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message, "code": self.code }))).into_response()
    }
}

pub fn router(app: Arc<App>) -> Router {
    let private = Router::new()
        .route("/api/sync", post(sync_updates))
        .route("/api/status", get(status))
        .route("/api/history", get(history))
        .route("/api/image", get(picture))
        .route("/api/image/file", get(named_picture))
        .route("/api/open", post(open_file))
        .route("/api/download", get(download))
        .route("/api/pictures", post(put_picture).layer(DefaultBodyLimit::max(pictures::MAX_SENT)))
        .route("/api/files", post(put_file).layer(DefaultBodyLimit::max(pictures::MAX_SENT)))
        .route("/api/sessions", get(list_sessions))
        .route("/api/bind", post(bind))
        .route("/api/send", post(send))
        .route("/api/keys", post(keys))
        .route("/api/terminal", get(live_terminal))
        .route("/api/terminal/picture", get(terminal_picture))
        .route("/api/terminal/history", get(terminal_history))
        .route("/api/interrupt", post(interrupt))
        .route("/api/end", post(end))
        .route("/api/seen", post(seen))
        .route("/api/controls", get(controls_of).post(set_control))
        .route("/api/suggestion", get(suggestion))
        .route("/api/controls/choices", get(choices))
        .route("/api/controls/window", post(learn_window))
        .route("/api/agents", get(agents))
        .route("/api/folders", get(folders))
        .route("/api/terminals", post(start_terminal))
        .route("/api/access", get(access_settings).put(change_access))
        .route("/api/access/start", post(start_access))
        .route("/api/access/stop", post(stop_access))
        .route("/api/pair", post(pair))
        .route("/api/logout", post(logout))
        .route("/api/shutdown", post(shutdown))
        .route_layer(middleware::from_fn_with_state(app.clone(), require_auth));
    Router::new()
        .route("/api/health", get(health))
        .route("/api/auth", post(login))
        .route("/view/{secret}/{*path}", get(page_file))
        .merge(private)
        .layer(middleware::map_response(no_store))
        .fallback(assets::serve)
        .layer(CompressionLayer::new())
        .with_state(app)
}

async fn require_auth(State(app): Shared, request: Request, next: Next) -> Response {
    if [&app.token, &app.key].iter().any(|secret| auth::is_authorized(request.headers(), secret)) {
        next.run(request).await
    } else {
        ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized", "Sign in first").into_response()
    }
}

async fn no_store(mut response: Response) -> Response {
    response.headers_mut().entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    response
}

/// Public, so it says nothing about how the bridge is reachable.
async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "version": env!("CARGO_PKG_VERSION") }))
}

#[derive(Deserialize)]
struct Login {
    token: Option<String>,
    code: Option<String>,
}

async fn login(State(app): Shared, headers: HeaderMap, Json(body): Json<Login>) -> Response {
    let by_token = body.token.is_some_and(|token| constant_time_eq(token.trim(), &app.token));
    if !by_token && !body.code.is_some_and(|code| app.pairing.redeem(&code)) {
        tokio::time::sleep(Duration::from_millis(500)).await;
        return ApiError::new(StatusCode::UNAUTHORIZED, "bad_secret", "The pairing code or token is not valid")
            .into_response();
    }
    let https = headers.get("x-forwarded-proto").is_some_and(|proto| proto == "https");
    ([(header::SET_COOKIE, auth::auth_cookie(&app.token, https))], Json(json!({ "ok": true }))).into_response()
}

async fn logout() -> impl IntoResponse {
    let expired = format!("{}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0", auth::COOKIE_NAME);
    ([(header::SET_COOKIE, expired)], Json(json!({ "ok": true })))
}

async fn sync_updates(State(app): Shared, Json(position): Json<Position>) -> Json<sync::Update> {
    Json(sync::wait_for_update(&app, &position, HOLD).await)
}

async fn status(State(app): Shared) -> Json<Value> {
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "pid": std::process::id(),
        "localUrl": format!("http://127.0.0.1:{}", app.port),
        "clients": app.clients.load(Ordering::Relaxed),
        "access": app.access.status(),
    }))
}

fn terminal(app: &App, address: &str) -> Result<Terminal, ApiError> {
    app.terminal(address)
        .filter(|_| is_valid_address(address))
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "not_found", "This terminal is gone"))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", e.to_string()))
}

#[derive(Deserialize)]
struct HistoryQuery {
    address: String,
    before: u64,
    /// Of the chat that the page has. Pages from before this was asked for don't say.
    epoch: Option<String>,
}

async fn history(State(app): Shared, Query(q): Query<HistoryQuery>) -> Reply {
    let terminal = terminal(&app, &q.address)?;
    loop {
        let (app, terminal, epoch) = (app.clone(), terminal.clone(), q.epoch.clone());
        let fetched = remote::fetch_earlier(&app, &terminal.address, q.before).await?;
        let read = blocking(move || sync::earlier_messages(&app, &terminal, q.before, epoch.as_deref())).await?;
        // What was fetched may be the middle of one large record.
        if !read.0.is_empty() || !fetched {
            return Ok(Json(json!({ "messages": read.0, "more": read.1 })));
        }
    }
}

#[derive(Deserialize)]
struct PictureQuery {
    address: String,
    id: String,
    #[serde(default)]
    small: bool,
}

async fn picture(State(app): Shared, Query(q): Query<PictureQuery>) -> Result<Response, ApiError> {
    /// A long chat asks for many at once, and an unpacked picture takes tens of megabytes.
    static SHRINKING: Semaphore = Semaphore::const_new(3);

    let terminal = terminal(&app, &q.address)?;
    let _turn = if q.small { SHRINKING.acquire().await.ok() } else { None };
    // One that lies in a file on another machine.
    let mut fetched = None;
    if let Found::Log(session, log) = app.remote.found(&q.address) {
        let id = q.id.clone();
        let stored = blocking(move || pictures::find(session.provider, &session.path, &id)).await?;
        if let Some(Stored::File(path)) = stored {
            fetched = remote::file_beside(machine_of(&q.address), &log, &path).await;
        }
    }
    let found = blocking(move || {
        let load = || {
            let session = app.session_of(&terminal)?;
            pictures::load(session.provider, &session.path, &q.id)
        };
        let data = fetched.or_else(load)?;
        let data = if q.small { pictures::thumbnail(data) } else { data };
        Some((pictures::mime_of(&data)?, data))
    });
    let (mime, data) =
        found.await?.ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "not_found", "This picture is gone"))?;
    let headers = [
        (header::CONTENT_TYPE, mime),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        // What an id stands for never changes.
        (header::CACHE_CONTROL, "private, max-age=604800, immutable"),
    ];
    Ok((headers, data).into_response())
}

#[derive(Deserialize)]
struct NamedPictureQuery {
    address: String,
    path: String,
}

/// A picture that an answer names by its file, on the terminal's machine.
async fn named_picture(State(app): Shared, Query(q): Query<NamedPictureQuery>) -> Result<Response, ApiError> {
    let gone = || ApiError::new(StatusCode::NOT_FOUND, "not_found", "This picture is gone");
    let terminal = terminal(&app, &q.address)?;
    let windows = cfg!(windows) && !terminal.remote;
    let path = pictures::place_of(&terminal.cwd, &q.path, windows).ok_or_else(gone)?;
    let data = if terminal.remote {
        remote::read_file(machine_of(&terminal.address), "", &path).await
    } else {
        blocking(move || files::read(path.as_ref())).await?
    };
    let data = data.ok_or_else(gone)?;
    let mime = pictures::mime_of(&data).ok_or_else(gone)?;
    let headers = [
        (header::CONTENT_TYPE, mime),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        // Agents write new pictures over old ones.
        (header::CACHE_CONTROL, "private, max-age=60"),
    ];
    Ok((headers, data).into_response())
}

#[derive(Deserialize)]
struct FileQuery {
    address: String,
    path: String,
}

struct Linked {
    address: String,
    path: String,
    folder: String,
    name: String,
    data: Vec<u8>,
}

/// A file that an answer links to, on the terminal's machine.
async fn linked_file(app: &App, q: &FileQuery) -> Result<Linked, ApiError> {
    let gone = || ApiError::new(StatusCode::NOT_FOUND, "file_gone", "This file is gone, or too large to open");
    let terminal = terminal(app, &q.address)?;
    let windows = cfg!(windows) && !terminal.remote;
    let path = files::place_of(&terminal.cwd, &q.path, windows).ok_or_else(gone)?;
    let (folder, name) = files::split(&path, windows).ok_or_else(gone)?;
    if files::is_secret(name) {
        let message = "Files with passwords or keys are not opened here";
        return Err(ApiError::new(StatusCode::FORBIDDEN, "file_secret", message));
    }
    let data = if terminal.remote {
        remote::read_file(machine_of(&terminal.address), "", &path).await
    } else {
        let path = PathBuf::from(&path);
        blocking(move || files::read(&path)).await?
    };
    let data = data.ok_or_else(gone)?;
    // Of a drive the root needs its separator.
    let folder = if folder.is_empty() || folder.ends_with(':') { &path[..=folder.len()] } else { folder };
    Ok(Linked { address: terminal.address, folder: folder.into(), name: name.into(), path: path.clone(), data })
}

async fn open_file(State(app): Shared, Json(q): Json<FileQuery>) -> Reply {
    let file = linked_file(&app, &q).await?;
    let (text, cut) = files::text_of(&file.data).map_or((None, false), |(text, cut)| (Some(text), cut));
    let page = files::is_page(&file.name)
        .then(|| app.pages.open(files::Opened { address: file.address.clone(), folder: file.folder.clone() }));
    Ok(Json(json!({
        "name": file.name, "path": file.path, "folder": file.folder, "size": file.data.len(),
        "text": text, "cut": cut, "page": page,
    })))
}

async fn download(State(app): Shared, Query(q): Query<FileQuery>) -> Result<Response, ApiError> {
    let file = linked_file(&app, &q).await?;
    // The page names it; anything else in a header would need an encoding of its own.
    let headers = [
        (header::CONTENT_TYPE, "application/octet-stream"),
        (header::CONTENT_DISPOSITION, "attachment"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ];
    Ok((headers, file.data).into_response())
}

/// An opened web page and what it loads from its folder. The secret in the address is its permission.
async fn page_file(State(app): Shared, Path((secret, path)): Path<(String, String)>) -> Result<Response, ApiError> {
    let gone = || ApiError::new(StatusCode::NOT_FOUND, "file_gone", "This file is gone");
    let page = app.pages.find(&secret).filter(|_| files::may_load(&path)).ok_or_else(gone)?;
    let name = path.clone();
    let data = if page.address.contains('/') {
        let file = format!("{}/{path}", page.folder.trim_end_matches('/'));
        remote::read_file(machine_of(&page.address), &page.folder, &file).await
    } else {
        blocking(move || files::read_inside(&page.folder, &path)).await?
    };
    let (data, mime) = match (data.ok_or_else(gone)?, files::mime_of(&name)) {
        (data, "text/html") => files::page(data),
        other => other,
    };
    let headers = [
        (header::CONTENT_TYPE, mime),
        (header::CONTENT_SECURITY_POLICY, files::PAGE_POLICY),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        // To its own scripts the page is a stranger here.
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        (header::CACHE_CONTROL, "private, max-age=60"),
    ];
    Ok((headers, data).into_response())
}

/// Puts a picture where the terminal's program can open it, and answers with its path there.
async fn put_picture(State(app): Shared, Query(q): Query<Target>, headers: HeaderMap, data: Bytes) -> Reply {
    // Any page may send a form or plain text here with our cookie; a picture it would have to ask for.
    let named = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok());
    let unusable = || ApiError::bad_request("bad_picture", "Only PNG, JPEG, GIF and WebP pictures can be sent");
    if !named.is_some_and(|mime| mime.starts_with("image/")) {
        return Err(unusable());
    }
    let address = terminal(&app, &q.address)?.address;
    let file = blocking(move || pictures::Sent::new(&data)).await??.ok_or_else(unusable)?;
    Ok(Json(json!({ "path": hc::put(&address, file.path()).await? })))
}

#[derive(Deserialize)]
struct Named {
    address: String,
    name: String,
}

/// Any other file, under its own name.
async fn put_file(State(app): Shared, Query(q): Query<Named>, headers: HeaderMap, data: Bytes) -> Reply {
    // Like a picture's, not a type that other pages could send here.
    if headers.get(header::CONTENT_TYPE).is_none_or(|v| v != "application/octet-stream") {
        return Err(ApiError::bad_request("bad_file", "This file cannot be sent"));
    }
    let address = terminal(&app, &q.address)?.address;
    let file = blocking(move || pictures::Sent::named(&q.name, &data)).await??;
    Ok(Json(json!({ "path": hc::put(&address, file.path()).await? })))
}

#[derive(Deserialize)]
struct Target {
    address: String,
}

/// Browsers let any page open a WebSocket, and pages on other ports of this computer even send
/// our cookie along.
pub fn same_origin(headers: &HeaderMap) -> bool {
    let text = |name| headers.get(name).and_then(|v: &HeaderValue| v.to_str().ok());
    let Some(origin) = text(header::ORIGIN) else { return true };
    let site = origin.split_once("://").map(|(_, site)| site);
    site.is_some() && site == text(header::HOST)
}

#[derive(Deserialize)]
struct Live {
    address: String,
    /// The page can unpack the output. One from before an update can't.
    #[serde(default)]
    packed: bool,
}

async fn live_terminal(
    State(app): Shared,
    Query(q): Query<Live>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    if !same_origin(&headers) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "origin", "This page may not open terminals"));
    }
    let address = terminal(&app, &q.address)?.address;
    let shutdown = app.shutdown.subscribe();
    Ok(upgrade
        .max_message_size(4 << 20)
        .on_upgrade(move |socket| live::serve(socket, app, address, q.packed, shutdown)))
}

#[derive(Deserialize)]
struct Placed {
    address: String,
    id: u32,
}

/// A picture in a terminal, as the sequences that brought it.
async fn terminal_picture(State(app): Shared, Query(q): Query<Placed>) -> Result<Response, ApiError> {
    let address = terminal(&app, &q.address)?.address;
    let picture = app.graphics.one(&address, q.id);
    let picture =
        picture.ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "file_gone", "This picture isn't there"))?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream"), (header::CACHE_CONTROL, "no-store")], picture)
        .into_response())
}

#[derive(Deserialize)]
struct Lines {
    address: String,
    lines: u32,
}

/// The screen with this much history above it, for the view as text.
async fn terminal_history(State(app): Shared, Query(q): Query<Lines>) -> Reply {
    let address = terminal(&app, &q.address)?.address;
    let read = live::read_styled(&address, q.lines.min(20_000)).await;
    let screen = read.map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, "hc", e))?;
    Ok(Json(json!({ "text": screen.text, "more": screen.more })))
}

#[derive(Deserialize)]
struct Listing {
    address: String,
    /// Of every folder, not only the terminal's.
    #[serde(default)]
    all: bool,
}

async fn list_sessions(State(app): Shared, Query(q): Query<Listing>) -> Reply {
    let terminal = terminal(&app, &q.address)?;
    let Some(provider) = terminal.provider.as_deref().and_then(Provider::parse) else {
        return Ok(Json(json!({ "sessions": [], "current": null })));
    };
    let by_folder = provider != Provider::Antigravity;
    if terminal.remote {
        let folder = (by_folder && !q.all).then(|| terminal.cwd.clone());
        let scratch = remote::folder(&app.data_dir);
        let sessions = remote::list_sessions(machine_of(&q.address), provider, folder, &scratch).await?;
        let current = if let Found::Log(_, log) = app.remote.found(&q.address) { Some(log) } else { None };
        let goes_on = app.knows_session(&terminal);
        return Ok(Json(json!({ "sessions": sessions, "current": current, "byFolder": by_folder, "goesOn": goes_on })));
    }
    let (sessions, current, goes_on) = blocking(move || {
        let folder = (by_folder && !q.all).then_some(terminal.cwd.as_str());
        let sessions = sessions::list_sessions(&app.home, provider, folder, 200);
        (sessions, app.session_of(&terminal).map(|s| s.path), app.knows_session(&terminal))
    })
    .await?;
    Ok(Json(json!({ "sessions": sessions, "current": current, "byFolder": by_folder, "goesOn": goes_on })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bind {
    address: String,
    /// None goes back to automatic matching.
    file_path: Option<PathBuf>,
    /// Where that session was, as the list says.
    folder: Option<String>,
}

/// Goes on with the session that was chosen, and answers in which terminal.
async fn bind(State(app): Shared, Json(body): Json<Bind>) -> Reply {
    let terminal = terminal(&app, &body.address)?;
    let Some(log) = body.file_path else {
        app.bind(&body.address, None)?;
        return Ok(Json(json!({ "address": body.address })));
    };
    let provider = terminal.provider.as_deref().and_then(Provider::parse);
    let is_log = |p| match log.to_str() {
        Some(path) if terminal.remote => remote::is_session_log(p, path),
        _ => sessions::is_session_log(&app.home, p, &log),
    };
    let provider = provider
        .filter(|p| is_log(*p))
        .ok_or_else(|| ApiError::bad_request("not_a_session", "This is not one of the agent's session files"))?;
    // A page that goes away must not stop it halfway.
    let task = tokio::spawn(async move {
        let _hands = app.hand(&terminal.address).await;
        let address = go_on(&app, &terminal, provider, log, body.folder.unwrap_or_default()).await?;
        Ok(Json(json!({ "address": address })))
    });
    task.await.map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "failed", e.to_string()))?
}

async fn go_on(
    app: &Arc<App>,
    terminal: &Terminal,
    provider: Provider,
    log: PathBuf,
    folder: String,
) -> Result<String, ApiError> {
    let address = &terminal.address;
    let (known, open) = {
        let (app, terminal, log) = (app.clone(), terminal.clone(), log.clone());
        blocking(move || (app.knows_session(&terminal), app.terminal_with(provider, &log, &terminal))).await?
    };
    if !known {
        // Which one this is could only be guessed, and now we are told.
        app.bind(address, Some(SessionBinding { provider, file_path: log }))?;
        return Ok(address.clone());
    }
    if let Some(open) = open {
        app.bind(&open, None)?;
        return Ok(open);
    }
    let id = sessions::id_of(provider, &log)
        .ok_or_else(|| ApiError::bad_request("not_a_session", "This is not one of the agent's session files"))?;
    let folder = sessions::folder_of(provider, &log, &folder, &terminal.cwd);
    let here = sessions::normalize_path(&folder) == sessions::normalize_path(&terminal.cwd);
    if provider == Provider::Claude && !terminal.remote && here && free(app, address).is_ok() {
        resume_here(app, address, &id).await?;
        return Ok(address.clone());
    }
    // Others only have lists to choose from by title, which many sessions share.
    let machine = terminal.remote.then(|| machine_of(address).to_string());
    can_open(machine.as_deref(), &folder).await?;
    let space = terminal.space.as_deref().map(|space| bare_space(space, machine.as_deref()));
    let argv = launch::agent_argv(&launch::resume_command(provider, &id), machine.as_deref());
    let started = start_in(&argv, machine.as_deref(), &folder, &space.unwrap_or_else(new_space)).await?;
    // Until something is said there, these can't be matched.
    if provider == Provider::Pi || provider == Provider::Codex && terminal.remote {
        app.bind(&started, Some(SessionBinding { provider, file_path: log }))?;
    }
    Ok(started)
}

/// Has the Claude in a terminal change to another session of its folder.
async fn resume_here(app: &App, address: &str, id: &str) -> Result<(), ApiError> {
    let _typing = app.hold_typing(address).await;
    Hand { provider: Provider::Claude, address }.leave().await;
    hc::send_text(address, &format!("/resume {id}")).await?;
    let started = Instant::now();
    let session = |t: Terminal| t.pid.and_then(|pid| sessions::claude_session_id(&app.home, pid));
    while session(terminal(app, address)?).as_deref() != Some(id) {
        if started.elapsed() > Duration::from_secs(15) {
            let message = "The agent has not switched to this session. Check its terminal: it may be asking something.";
            return Err(ApiError::new(StatusCode::BAD_GATEWAY, "not_resumed", message));
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    Ok(app.bind(address, None)?)
}

#[derive(Deserialize)]
struct Outgoing {
    address: String,
    text: String,
    /// Paths of pictures from `/api/pictures`, to go ahead of the text.
    #[serde(default)]
    pictures: Vec<String>,
}

async fn send(State(app): Shared, Json(body): Json<Outgoing>) -> Reply {
    /// Windows limits a command line to 32767 UTF-16 units.
    const MAX_UNITS: usize = 30_000;

    terminal(&app, &body.address)?;
    let mut text = body.text.trim().to_string();
    if body.pictures.len() > 20 || body.pictures.iter().any(|p| p.is_empty() || p.contains(char::is_control)) {
        return Err(ApiError::bad_request("bad_picture", "These pictures cannot be sent"));
    }
    if text.is_empty() && body.pictures.is_empty() {
        return Err(ApiError::bad_request("empty", "There is nothing to send"));
    }
    if text.encode_utf16().count() > MAX_UNITS || text.contains('\0') {
        return Err(ApiError::bad_request("too_long", "The text is too long"));
    }
    // To the end, so that nothing from another device gets in between.
    let _hands = app.hand(&body.address).await;
    let typing = app.hold_typing(&body.address).await;
    let terminal = terminal(&app, &body.address)?;
    let (own, of) = (app.clone(), terminal.clone());
    let _ = tokio::task::spawn_blocking(move || own.follow_own(&of)).await;
    // A menu left open takes the message for its keys. While a person is asked something, `hc` refuses.
    let provider = terminal.provider.as_deref().and_then(Provider::parse);
    if let Some(provider) = provider
        && !terminal.is_busy()
    {
        Hand { provider, address: &body.address }.leave().await;
    }
    // For seconds after a longer paste, Codex takes an Enter for part of it, and the message stays in
    // its input. Another one, after a pause, sends it. With nothing there it does nothing, and while
    // the agent asks something, herdr-core refuses it.
    let swallows = provider == Some(Provider::Codex) && text.len() > 100;
    const PAUSE: Duration = Duration::from_secs(3);
    // Pi leaves a path as it is, and opens the picture itself.
    if provider == Some(Provider::Pi) {
        text = with_paths(&text, &body.pictures);
    } else if !body.pictures.is_empty() {
        if terminal.status == "blocked" {
            return Err(Failure { code: Some(hc::EXIT_BLOCKED), message: String::new() }.into());
        }
        // An escape code could end the paste early.
        let typed = text.replace('\x1b', "");
        match live::paste(&body.address, &body.pictures, &typed).await.map_err(Failure::from)? {
            Pasted::Unconfirmed if provider.is_some() => {
                let message =
                    "The agent did not show the picture. The message waits unsent in its terminal: check it there.";
                return Err(ApiError::new(StatusCode::BAD_GATEWAY, "picture", message));
            }
            // Other programs have no words for pictures that we know.
            Pasted::Taken | Pasted::Unconfirmed => {
                hc::send_keys(&body.address, &["enter".to_string()]).await?;
                drop(typing);
                if swallows {
                    tokio::time::sleep(PAUSE).await;
                    let _ = hc::send_text(&body.address, " ").await;
                }
                return Ok(Json(json!({ "ok": true })));
            }
            Pasted::Unsupported => {}
        }
        text = with_paths(&text, &body.pictures);
    }
    drop(typing);
    let began = hc::send_text(&body.address, &text).await?;
    if swallows && !began {
        // `hc send` has waited for the agent to begin, unless it was at work.
        if terminal.status == "working" {
            tokio::time::sleep(PAUSE).await;
        }
        let _ = hc::send_text(&body.address, " ").await;
    }
    Ok(Json(json!({ "ok": true })))
}

fn with_paths(text: &str, pictures: &[String]) -> String {
    [&[text.to_string()], pictures].concat().join("\n").trim().to_string()
}

#[derive(Deserialize)]
struct Keys {
    address: String,
    keys: Vec<String>,
    /// The question and options the user was looking at when answering a prompt. If they are no
    /// longer on the screen like that, the keys would answer something else.
    #[serde(default)]
    expect: Vec<String>,
}

async fn keys(State(app): Shared, Json(body): Json<Keys>) -> Reply {
    terminal(&app, &body.address)?;
    let _hands = app.hand(&body.address).await;
    let _typing = app.hold_typing(&body.address).await;
    let valid = |key: &String| {
        !key.starts_with('-') && (1..=16).contains(&key.len()) && key.chars().all(|c| c.is_ascii_graphic())
    };
    if body.keys.is_empty() || body.keys.len() > 20 || !body.keys.iter().all(valid) {
        return Err(ApiError::bad_request("bad_key", "This key cannot be sent"));
    }
    if !body.expect.is_empty() {
        let screen = hc::read_screen(&body.address).await?;
        if !shows(&screen, &body.expect) {
            return Err(ApiError::new(StatusCode::CONFLICT, "stale", "The terminal has changed. Check it again."));
        }
    }
    hc::send_keys(&body.address, &body.keys).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Whether this menu is the one that is open: its lines are on the screen, one right after the other
/// but for empty ones, and below them is neither another option nor a place to type.
pub fn shows(screen: &str, expected: &[String]) -> bool {
    let words = |line: &str| line.split_whitespace().collect::<Vec<_>>().join(" ");
    let lines: Vec<String> = screen.lines().map(words).filter(|line| !line.is_empty()).collect();
    let expected: Vec<String> = expected.iter().map(|e| words(e)).filter(|line| !line.is_empty()).collect();
    let is_menu = |line: &String| {
        let text = line.trim_start_matches(['│', '┃', '|', ' ']);
        let number = text.trim_start_matches(|c: char| c.is_ascii_digit());
        text.starts_with(['❯', '›', '▶', '➤', '>'])
            || (number.len() < text.len() && (number.starts_with(". ") || number.starts_with(") ")))
    };
    let at = lines.windows(expected.len().max(1)).rposition(|part| part == expected);
    at.is_some_and(|at| !lines[at + expected.len()..].iter().any(is_menu))
}

async fn interrupt(State(app): Shared, Json(body): Json<Target>) -> Reply {
    terminal(&app, &body.address)?;
    hc::interrupt(&body.address).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn end(State(app): Shared, Json(body): Json<Target>) -> Reply {
    terminal(&app, &body.address)?;
    hc::end(&body.address).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Seen {
    address: String,
    /// The one that was on the screen; another may have ended since.
    turn: u64,
}

/// A person is looking at an agent.
async fn seen(State(app): Shared, Json(body): Json<Seen>) -> Reply {
    let terminal = terminal(&app, &body.address)?;
    // Only ever raised: another client may have seen more.
    if terminal.unseen && body.turn == terminal.turn {
        hc::mark_seen(&body.address, body.turn).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

fn agent(app: &App, address: &str) -> Result<(Terminal, Provider), ApiError> {
    let terminal = terminal(app, address)?;
    let provider = terminal.provider.as_deref().and_then(Provider::parse);
    let provider = provider.ok_or_else(|| ApiError::bad_request("no_agent", "There is no agent in this terminal"))?;
    Ok((terminal, provider))
}

async fn settings_of(app: &Arc<App>, terminal: Terminal, provider: Provider) -> Result<Settings, ApiError> {
    let screen = hc::read_screen(&terminal.address).await?;
    let app = app.clone();
    blocking(move || app.settings_of(&terminal, provider, &screen)).await
}

async fn controls_of(State(app): Shared, Query(q): Query<Target>) -> Result<Json<Settings>, ApiError> {
    let (terminal, provider) = agent(&app, &q.address)?;
    Ok(Json(settings_of(&app, terminal, provider).await?))
}

/// The reply the agent proposes, if any.
async fn suggestion(State(app): Shared, Query(q): Query<Target>) -> Reply {
    let (terminal, provider) = agent(&app, &q.address)?;
    let mut found = None;
    if provider == Provider::Claude && !terminal.is_busy() {
        found =
            live::read_styled(&terminal.address, 0).await.ok().and_then(|screen| controls::suggestion(&screen.text));
    }
    Ok(Json(json!({ "text": found })))
}

/// Menus only open while an agent waits for a message.
fn free(app: &App, address: &str) -> Result<(), ApiError> {
    if terminal(app, address)?.is_busy() {
        return Err(ApiError::new(StatusCode::CONFLICT, "busy", "The agent is busy. Try again when it is done."));
    }
    Ok(())
}

impl From<Trouble> for ApiError {
    fn from(trouble: Trouble) -> Self {
        match trouble {
            Trouble::Hc(failure) => failure.into(),
            Trouble::Menu => {
                Self::new(StatusCode::BAD_GATEWAY, "menu", "The agent's menu did not open. Use its terminal.")
            }
            Trouble::Unavailable => {
                Self::new(StatusCode::CONFLICT, "unavailable", "The agent does not offer this here.")
            }
        }
    }
}

#[derive(Deserialize)]
struct Choices {
    address: String,
    of: String,
}

async fn choices(State(app): Shared, Query(q): Query<Choices>) -> Result<Json<Vec<Choice>>, ApiError> {
    /// Asking shows on the person's screen, so not each time.
    const FRESH: Duration = Duration::from_secs(1800);

    let (terminal, provider) = agent(&app, &q.address)?;
    let model = settings_of(&app, terminal, provider).await?.model.unwrap_or_default();
    let machine = machine_of(&q.address);
    let of_model = q.of == "model";
    let key = format!("{machine}/{provider:?}/{}", if of_model { "" } else { &model });
    let known = || app.choices.lock().unwrap().get(&key).filter(|(at, _)| at.elapsed() < FRESH).map(|c| c.1.clone());
    if let Some(list) = known() {
        return Ok(Json(list));
    }
    let _hands = app.hand(&q.address).await;
    let _typing = app.hold_typing(&q.address).await;
    if let Some(list) = known() {
        return Ok(Json(list));
    }
    free(&app, &q.address)?;
    let hand = Hand { provider, address: &q.address };
    let list = if of_model { hand.models().await? } else { hand.efforts().await? };
    app.choices.lock().unwrap().insert(key, (Instant::now(), list.clone()));
    Ok(Json(list))
}

#[derive(Deserialize)]
struct Control {
    address: String,
    /// model, effort or mode.
    set: String,
    to: String,
}

async fn set_control(State(app): Shared, Json(body): Json<Control>) -> Result<Json<Settings>, ApiError> {
    let (terminal, provider) = agent(&app, &body.address)?;
    // It may become part of a command.
    if !["model", "effort", "mode"].contains(&body.set.as_str()) || body.to.contains(char::is_control) {
        return Err(ApiError::bad_request("bad_control", "There is no such setting"));
    }
    // A page that goes away must not leave a menu open.
    let task = tokio::spawn(async move {
        let _hands = app.hand(&body.address).await;
        let _typing = app.hold_typing(&body.address).await;
        free(&app, &body.address)?;
        let now = settings_of(&app, terminal.clone(), provider).await?;
        Hand { provider, address: &body.address }.set(&body.set, &body.to, &now).await?;
        let started = Instant::now();
        loop {
            let now = settings_of(&app, terminal.clone(), provider).await?;
            let value = match body.set.as_str() {
                "model" => &now.model,
                "effort" => &now.effort,
                _ => &now.mode,
            };
            if value.as_deref().is_some_and(|v| controls::confirms(v, &body.to)) {
                return Ok(Json(now));
            }
            if started.elapsed() > Duration::from_secs(4) {
                return Err(ApiError::new(StatusCode::BAD_GATEWAY, "unconfirmed", "The agent did not confirm this."));
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    });
    task.await.map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "failed", e.to_string()))?
}

async fn learn_window(State(app): Shared, Json(body): Json<Target>) -> Result<Json<Settings>, ApiError> {
    let (terminal, provider) = agent(&app, &body.address)?;
    let _hands = app.hand(&body.address).await;
    let _typing = app.hold_typing(&body.address).await;
    free(&app, &body.address)?;
    let size = Hand { provider, address: &body.address }.window().await?;
    if let Some(model) = settings_of(&app, terminal.clone(), provider).await?.model {
        app.learn_window(&model, size)?;
    }
    Ok(Json(settings_of(&app, terminal, provider).await?))
}

#[derive(Deserialize)]
struct Machine {
    machine: Option<String>,
}

/// Empty for this one.
fn machine_of(address: &str) -> &str {
    address.split_once('/').map_or("", |(machine, _)| machine)
}

/// The name goes on a command line.
fn valid_machine(machine: Option<&str>) -> Result<(), ApiError> {
    match machine {
        Some(m) if !hc::is_valid_address(m) || m.contains('/') => {
            Err(ApiError::bad_request("bad_machine", "There is no such machine"))
        }
        _ => Ok(()),
    }
}

async fn agents(Query(q): Query<Machine>) -> Reply {
    valid_machine(q.machine.as_deref())?;
    Ok(Json(json!({ "installed": launch::installed(q.machine.as_deref()).await? })))
}

#[derive(Deserialize)]
struct Folder {
    #[serde(default)]
    path: String,
    /// None for this computer.
    machine: Option<String>,
}

#[cfg(windows)]
fn is_hidden(entry: &std::fs::DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    entry.metadata().is_ok_and(|m| m.file_attributes() & 2 != 0)
}

#[cfg(not(windows))]
fn is_hidden(_: &std::fs::DirEntry) -> bool {
    false // by their names
}

/// The folders in a folder, to choose where to start.
async fn folders(State(app): Shared, Query(q): Query<Folder>) -> Reply {
    let bad_folder = || ApiError::bad_request("bad_folder", "This folder cannot be opened");
    if let Some(machine) = &q.machine {
        valid_machine(Some(machine))?;
        let (path, mut names) = launch::folders(machine, q.path.trim()).await?.ok_or_else(bad_folder)?;
        names.sort_by_key(|name| name.to_lowercase());
        let parent = path.rsplit_once('/').filter(|_| path != "/").map(|(up, _)| if up.is_empty() { "/" } else { up });
        return Ok(Json(json!({ "path": path, "parent": parent, "folders": names })));
    }
    let path = if q.path.trim().is_empty() { app.home.clone() } else { PathBuf::from(q.path.trim()) };
    let list = blocking(move || {
        let mut names: Vec<String> = std::fs::read_dir(&path)?
            .flatten()
            .filter(|entry| entry.path().is_dir() && !is_hidden(entry))
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| !name.starts_with(['.', '$']))
            .collect();
        names.sort_by_key(|name| name.to_lowercase());
        let parent = path.parent().map(|p| p.to_string_lossy().into_owned());
        Ok::<_, std::io::Error>(json!({ "path": path.to_string_lossy(), "parent": parent, "folders": names }))
    })
    .await?;
    list.map(Json).map_err(|_| bad_folder())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewTerminal {
    /// An existing space, or none for a new one in `folder`.
    space: Option<String>,
    folder: Option<String>,
    /// Where the new space goes; none for this computer.
    machine: Option<String>,
    /// None for a plain shell.
    agent: Option<String>,
}

async fn start_terminal(State(app): Shared, Json(body): Json<NewTerminal>) -> Reply {
    let command = body.agent.as_deref().map(|agent| {
        launch::command_of(agent).ok_or_else(|| ApiError::bad_request("bad_agent", "This agent cannot be started"))
    });
    let command = command.transpose()?;
    let (id, machine, folder) = match body.space {
        Some(id) => {
            let known = app.terminals.borrow().spaces.iter().find(|s| s.id == id).cloned();
            let space = known.ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "no_space", "This space is gone"))?;
            (bare_space(&id, space.machine.as_deref()), space.machine, space.folder)
        }
        None => {
            valid_machine(body.machine.as_deref())?;
            let folder = body.folder.unwrap_or_default().trim().to_string();
            can_open(body.machine.as_deref(), &folder).await?;
            (new_space(), body.machine, folder)
        }
    };
    if machine.is_none() {
        can_open(None, &folder).await?;
    }
    let argv = command.map(|c| launch::agent_argv(c, machine.as_deref())).unwrap_or_default();
    let address = start_in(&argv, machine.as_deref(), &folder, &id).await?;
    Ok(Json(json!({ "address": address })))
}

fn new_space() -> String {
    format!("sp{:032x}", rand::random::<u128>())
}

/// A space's id as its own machine has it.
fn bare_space(id: &str, machine: Option<&str>) -> String {
    machine.and_then(|m| id.strip_prefix(m)?.strip_prefix('/')).unwrap_or(id).to_string()
}

async fn can_open(machine: Option<&str>, folder: &str) -> Result<(), ApiError> {
    let path = PathBuf::from(folder);
    let fine = match machine {
        Some(_) => folder.starts_with('/'),
        None => blocking(move || path.is_absolute() && path.is_dir()).await?,
    };
    if fine { Ok(()) } else { Err(ApiError::bad_request("bad_folder", "This folder cannot be opened")) }
}

async fn start_in(argv: &[String], machine: Option<&str>, folder: &str, space: &str) -> Result<String, ApiError> {
    let address = hc::start(argv, machine, folder, space).await?;
    Ok(if address.contains('/') { address } else { spaces::qualify(&address, machine.unwrap_or("")) })
}

async fn access_settings(State(app): Shared) -> Json<Value> {
    let config = app.config.lock().unwrap();
    Json(json!({
        "mode": config.access_mode,
        "autoStart": config.auto_start,
        "tunnelUrl": config.tunnel_url,
        "hasTunnelToken": !config.tunnel_token.is_empty(),
        // False while settings come from environment variables and would be gone next time.
        "saved": Config::saved(&app.data_dir).unwrap_or_default() == *config,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccessChange {
    mode: AccessMode,
    auto_start: bool,
    #[serde(default)]
    tunnel_url: String,
    /// Left out to keep the saved one.
    tunnel_token: Option<String>,
}

async fn change_access(State(app): Shared, Json(body): Json<AccessChange>) -> Result<Json<Value>, ApiError> {
    let url = body.tunnel_url.trim().trim_end_matches('/');
    if !url.is_empty() && !valid_public_url(url) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "bad_url",
            "The address should look like https://chat.example.com",
        ));
    }
    {
        let mut config = app.config.lock().unwrap();
        let mut next = config.clone();
        next.access_mode = body.mode;
        next.auto_start = body.auto_start;
        next.tunnel_url = url.to_string();
        if let Some(token) = body.tunnel_token.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) {
            next.tunnel_token = token;
        }
        next.save(&app.data_dir)?;
        *config = next;
    }
    Ok(access_settings(State(app)).await)
}

async fn start_access(State(app): Shared) -> Json<access::Status> {
    let config = app.config.lock().unwrap().clone();
    // Restarting drops the connection this request may have come through, and with it the
    // request; the work must finish regardless.
    let task = tokio::spawn({
        let app = app.clone();
        async move { app.access.start(&config).await }
    });
    let _ = task.await;
    Json(app.access.status())
}

async fn stop_access(State(app): Shared) -> Json<access::Status> {
    let task = tokio::spawn({
        let app = app.clone();
        async move { app.access.stop().await }
    });
    let _ = task.await;
    Json(app.access.status())
}

async fn pair(State(app): Shared) -> Json<Value> {
    Json(json!({
        "code": app.pairing.issue(),
        "expiresIn": PAIRING_TTL.as_secs(),
        "url": app.access.status().url,
    }))
}

async fn shutdown(State(app): Shared) -> Json<Value> {
    app.shutdown.send_replace(true);
    Json(json!({ "ok": true }))
}
