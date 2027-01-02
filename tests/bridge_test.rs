use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use herdr_remote_chat::access::tailscale::{Mapping, root_mapping};
use herdr_remote_chat::access::{LogLine, read_log_line};
use herdr_remote_chat::app::App;
use herdr_remote_chat::auth::Pairing;
use herdr_remote_chat::config::{Config, valid_public_url};
use herdr_remote_chat::graphics::{Pictures, TakeOut};
use herdr_remote_chat::hc::{
    Applied, Snapshot, apply_event, is_valid_address, machines_from, terminal_from, terminals_of,
};
use herdr_remote_chat::launch::{agent_argv, command_of, found_in};
use herdr_remote_chat::live::{Sizing, Typed, attached, styled};
use herdr_remote_chat::parsers::Provider;
use herdr_remote_chat::pictures::Sent;
use herdr_remote_chat::server::{router, same_origin, shows};
use herdr_remote_chat::sessions::SessionBinding;
use herdr_remote_chat::spaces::{Documents, Node, branch_of, spaces_of};
use herdr_remote_chat::sync::{Position, View, earlier_messages, wait_for_update};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tempfile::{TempDir, tempdir};
use tower::ServiceExt;

const TOKEN: &str = "test-token-0123456789";

fn app() -> (TempDir, Arc<App>) {
    let dir = tempdir().unwrap();
    let app = App::new(TOKEN.into(), 1, dir.path().into(), dir.path(), Config::default());
    (dir, app)
}

fn record(address: &str, app: &str, state: &str) -> Value {
    json!({"address":address,"state":"live","cwd":"/w","title":"T","status_ms":1,
           "foreground":{"name":app,"cwd":"/w/proj","pid":7},"status":{"app":app,"state":state}})
}

async fn call(app: &Arc<App>, request: Request<Body>) -> (StatusCode, Option<String>, Value) {
    let response = router(app.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let cookie = response.headers().get(header::SET_COOKIE).map(|v| v.to_str().unwrap().to_string());
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, cookie, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn post(path: &str) -> axum::http::request::Builder {
    Request::post(path).header(header::CONTENT_TYPE, "application/json")
}

#[tokio::test]
async fn linked_pages_open_apart_from_everything_else() {
    let (dir, app) = app();
    let work = dir.path().join("work");
    fs::create_dir_all(work.join("site/pics")).unwrap();
    fs::write(work.join("site/a b.html"), "<!doctype html><title>x</title>").unwrap();
    fs::write(work.join("site/pics/图.json"), "{}").unwrap();
    for hidden in ["site/.env", "site/key.pem", "outside.txt"] {
        fs::write(work.join(hidden), "secret").unwrap();
    }
    let mut terminal = terminal_from(&record("t1", "codex", "idle")).unwrap();
    terminal.cwd = work.to_str().unwrap().into();
    app.terminals.send_modify(|now| now.terminals = vec![terminal]);
    let open = |path: &str, token: &str| {
        let body = json!({"address":"t1","path":path}).to_string();
        post("/api/open").header(header::AUTHORIZATION, format!("Bearer {token}")).body(Body::from(body)).unwrap()
    };
    assert_eq!(call(&app, open("site/a b.html", "wrong")).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(call(&app, open("site/.env", TOKEN)).await.0, StatusCode::FORBIDDEN);
    assert_eq!(call(&app, open("site", TOKEN)).await.0, StatusCode::NOT_FOUND);
    let (status, _, opened) = call(&app, open("site/a b.html", TOKEN)).await;
    assert_eq!((status, opened["name"].as_str()), (StatusCode::OK, Some("a b.html")));
    let secret = opened["page"].as_str().unwrap();

    let view = |path: &str| Request::get(format!("/view/{path}")).body(Body::empty()).unwrap();
    let page = router(app.clone()).oneshot(view(&format!("{secret}/a%20b.html"))).await.unwrap();
    let policy = page.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap().to_string();
    assert!(policy.starts_with("sandbox allow-scripts") && !policy.contains("allow-same-origin"));
    let body = page.into_body().collect().await.unwrap().to_bytes();
    assert!(body.starts_with(b"<!doctype html><script>") && body.ends_with(b"<title>x</title>"));
    assert_eq!(call(&app, view(&format!("{secret}/pics/%E5%9B%BE.json"))).await, (StatusCode::OK, None, json!({})));
    let kept =
        [".env", "key.pem", "../outside.txt", "..%2Foutside.txt", "..%5Coutside.txt", "pics/../../outside.txt", "pics"];
    for path in kept {
        assert_ne!(call(&app, view(&format!("{secret}/{path}"))).await.0, StatusCode::OK, "{path}");
    }
    assert_eq!(call(&app, view("wrong/a%20b.html")).await.0, StatusCode::NOT_FOUND);
}

#[test]
fn events_update_terminals() {
    let mut records = Default::default();
    let snapshot = json!({"seq":1,"terminals":[
        record("t1", "codex", "idle"),
        record("m/t2", "claude-code", "working"),
        {"address":"t3","state":"live","title":"C:\\pwsh.exe","foreground":{"name":"pwsh.exe","cwd":"C:\\x"}},
        {"address":"t4","state":"finished"}]});
    assert_eq!(apply_event(&mut records, &snapshot), Applied::Changed);
    let list = terminals_of(&records);
    let brief: Vec<_> = list.iter().map(|t| (t.address.as_str(), t.status.as_str(), t.remote)).collect();
    assert_eq!(brief, [("m/t2", "working", true), ("t1", "idle", false), ("t3", "shell", false)]);
    assert_eq!((list[2].title.as_str(), list[2].provider.as_deref()), ("pwsh.exe", None));

    let event = |kind: &str, terminal: &str, data: Value| json!({"method":"event","params":{"type":kind,"terminal":terminal,"data":data}});
    let blocked =
        event("status", "t1", json!({"status":{"app":"codex","state":"blocked","kind":"permission"},"status_ms":9}));
    assert_eq!(apply_event(&mut records, &blocked), Applied::Changed);
    let first = &terminals_of(&records)[0];
    assert_eq!((first.address.as_str(), first.status_kind.as_deref()), ("t1", Some("permission")));

    // The end of a turn is not the end of its terminal.
    apply_event(&mut records, &event("turn", "t1", json!({"state":"done","turn":1})));
    assert!(terminals_of(&records).iter().any(|t| t.address == "t1"));

    assert_eq!(apply_event(&mut records, &json!({"method":"heartbeat"})), Applied::Nothing);
    assert_eq!(apply_event(&mut records, &event("created", "t9", json!({}))), Applied::NeedsSnapshot);
    assert_eq!(apply_event(&mut records, &event("status", "t9", json!({}))), Applied::NeedsSnapshot);
}

#[test]
fn a_machine_is_listed_without_terminals_but_not_an_agents_sandbox() {
    let list = json!({"machines":[
        {"name":"vps","state":"connected","temporary":false},
        {"name":"box","state":"connected","temporary":true},
        {"name":"old","state":"unreachable"},
    ]});
    let names: Vec<_> = machines_from(&list).unwrap().into_iter().map(|m| (m.name, m.state)).collect();
    assert_eq!(names, [("vps".into(), "connected".into()), ("old".into(), "unreachable".to_string())]);
    assert!(machines_from(&json!({"error":{}})).is_none());
}

#[test]
fn a_program_in_a_plain_terminal_is_told_from_its_shell() {
    let busy = |name: &str| {
        let shell = json!({"address":"t1","state":"live","cwd":"/w","foreground":{"name":name,"cwd":"/w"}});
        terminal_from(&shell).unwrap().busy
    };
    assert!(busy("node.exe") && !busy("powershell.exe") && !busy("zsh"));
    assert!(!terminal_from(&record("t1", "codex", "working")).unwrap().busy);
}

#[test]
fn done_means_nobody_has_looked_yet() {
    let status = |state: &str, turn: u64, seen: Option<&str>| {
        let mut record = record("t1", "codex", state);
        record["turn"] = turn.into();
        if let Some(seen) = seen {
            record["labels"] = json!({"herdr.seen": seen});
        }
        let t = terminal_from(&record).unwrap();
        (t.status, t.unseen)
    };
    assert_eq!(status("done", 3, Some("3")), ("idle".into(), false));
    assert_eq!(status("idle", 3, Some("2")), ("done".into(), true));
    assert_eq!(status("working", 3, Some("3")), ("working".into(), false));
    assert_eq!(status("blocked", 3, Some("2")), ("blocked".into(), true));
    // Started elsewhere: go by what the agent says until somebody looks.
    assert_eq!(status("done", 3, None), ("done".into(), true));
}

#[test]
fn agents_show_when_they_have_a_picture() {
    let one = "\u{276f} [Image #1]\n Opus | 5h 1% (4h38m)";
    assert_eq!(attached(one), attached("\u{276f} [Image #1]\n Opus | 5h 2% (4h37m)"));
    assert_ne!(attached(one), attached("\u{276f} [Image #1] [Image #2]"));
    assert_ne!(attached(one), attached("\u{276f} [Image #1] [Image\n #2]"), "wrapped");
    assert_ne!(attached("> 1 media attached (file)"), attached("> 2 media attached (file)"));
    assert!(attached("no pictures here").is_empty());
}

#[tokio::test]
async fn only_pictures_are_taken_in() {
    let (_dir, app) = app();
    let upload = |mime: &str, data: &'static [u8]| {
        Request::post("/api/pictures?address=t1")
            .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
            .header(header::CONTENT_TYPE, mime)
            .body(Body::from(data))
            .unwrap()
    };
    // A form or text needs no permission to come from another page.
    let (status, _, body) = call(&app, upload("text/plain", b"\x89PNG\r\n\x1a\n")).await;
    assert_eq!((status, body["code"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_picture")));
    let (status, ..) = call(&app, upload("image/png", b"\x89PNG\r\n\x1a\n")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let anonymous = Request::post("/api/pictures?address=t1").header(header::CONTENT_TYPE, "image/png");
    assert_eq!(call(&app, anonymous.body(Body::empty()).unwrap()).await.0, StatusCode::UNAUTHORIZED);

    assert!(Sent::new(b"<svg onload=alert(1)>").unwrap().is_none());
    let sent = Sent::new(b"\xff\xd8\xff\xe0 jpeg").unwrap().unwrap();
    let path = sent.path().to_path_buf();
    assert!(path.extension().is_some_and(|e| e == "jpg") && path.is_file());
    drop(sent);
    assert!(!path.exists());
}

#[test]
fn addresses_cannot_smuggle_options() {
    assert!(["t1", "vps/t1", "my.box/t1b"].iter().all(|a| is_valid_address(a)));
    assert!(["", "--force", "a/--x", "a/b/c", "t1 x", "/t1"].iter().all(|a| !is_valid_address(a)));
}

#[test]
fn cloudflared_log_lines() {
    let url = read_log_line("INF |  https://cool-cat-123.trycloudflare.com  |");
    assert_eq!(url, Some(LogLine::Url("https://cool-cat-123.trycloudflare.com".into())));
    assert_eq!(read_log_line("INF Registered tunnel connection connIndex=0"), Some(LogLine::Connected));
    assert!(
        matches!(read_log_line("quick tunnel provisioning failed with status 429"), Some(LogLine::Error(m)) if m.code == "rate_limited")
    );
    assert_eq!(read_log_line("INF Requesting new quick Tunnel on trycloudflare.com..."), None);
}

#[test]
fn tailscale_never_touches_foreign_mappings() {
    let status = |proxy: &str| json!({"TCP":{"443":{"HTTPS":true}},"Web":{"pc.x.ts.net:443":{"Handlers":{"/":{"Proxy":proxy}}}}});
    let check = |s: &Value| root_mapping(s, "pc.x.ts.net", 8787);
    assert_eq!(check(&Value::Null), Mapping::Free);
    assert_eq!(check(&status("http://127.0.0.1:8787")), Mapping::Ours);
    assert_eq!(check(&status("http://127.0.0.1:3000")), Mapping::Taken("http://127.0.0.1:3000".into()));
    assert!(matches!(check(&json!({"TCP":{"443":{"TCPForward":"x"}}})), Mapping::Taken(_)));
}

#[test]
fn small_validators() {
    assert!(valid_public_url("https://a.example.com"));
    assert!(!valid_public_url("http://a.example.com") && !valid_public_url("https://a.example.com/x?y"));
    let screen = "  Do you want to proceed?\n ❯ 1. Yes\n   2. No";
    let asked = |lines: &[&str]| shows(screen, &lines.iter().map(|l| l.to_string()).collect::<Vec<_>>());
    assert!(asked(&["Do you  want to proceed?", "", "❯ 1. Yes", "2. No"]));
    assert!(!asked(&["Delete it all?", "❯ 1. Yes", "2. No"]), "the same options for something else");
    assert!(!asked(&["Do you want to proceed?", "2. No"]), "something came in between");
    assert!(!asked(&["3. Maybe"]) && !asked(&[]));
    let lines = |text: &str| text.lines().map(str::to_string).collect::<Vec<_>>();
    let below = |more: &str| shows(&format!("{screen}\n\n{more}"), &lines(screen));
    assert!(below(" esc to cancel\n 5h 1% (2h16m)"));
    assert!(!below(" Another question?\n ❯ 1. Yes\n   2. No") && !below("❯ "), "it was answered already");

    let pairing = Pairing::default();
    let (old, code) = (pairing.issue(), pairing.issue());
    assert!(!pairing.redeem(&old), "a new code replaces the old one");
    assert!(pairing.redeem(&code.to_lowercase()));
    assert!(!pairing.redeem(&code), "single use");
}

#[tokio::test]
async fn login_and_authorization() {
    let (_dir, app) = app();
    let get = |cookie: Option<&str>| {
        let request = Request::get("/api/status");
        cookie.iter().fold(request, |r, c| r.header(header::COOKIE, *c)).body(Body::empty()).unwrap()
    };
    assert_eq!(call(&app, get(None)).await.0, StatusCode::UNAUTHORIZED);
    let by_query = Request::get(format!("/api/status?token={TOKEN}")).body(Body::empty()).unwrap();
    assert_eq!(call(&app, by_query).await.0, StatusCode::UNAUTHORIZED);

    let login = |body: Value, https: bool| {
        let request = post("/api/auth");
        let request = if https { request.header("x-forwarded-proto", "https") } else { request };
        request.body(Body::from(body.to_string())).unwrap()
    };
    assert_eq!(call(&app, login(json!({"token":"wrong"}), false)).await.0, StatusCode::UNAUTHORIZED);
    let (status, cookie, _) = call(&app, login(json!({"code": app.pairing.issue()}), true)).await;
    let cookie = cookie.unwrap();
    assert_eq!(status, StatusCode::OK);
    assert!(cookie.contains("; Secure") && cookie.contains("; HttpOnly"));
    let pair = cookie.split(';').next().unwrap();
    assert_eq!(call(&app, get(Some(pair))).await.0, StatusCode::OK);

    let health = Request::get("/api/health").body(Body::empty()).unwrap();
    let (_, _, body) = call(&app, health).await;
    assert_eq!(body.as_object().unwrap().keys().collect::<Vec<_>>(), ["ok", "version"]);
}

#[tokio::test]
async fn settings_keep_the_tunnel_token_secret() {
    let (dir, app) = app();
    let put = |body: Value| {
        Request::put("/api/access")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    let named = json!({"mode":"named","autoStart":true,"tunnelUrl":"https://a.example.com/","tunnelToken":"s3cret"});
    let (status, _, body) = call(&app, put(named)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({"mode":"named","autoStart":true,"tunnelUrl":"https://a.example.com","hasTunnelToken":true,"saved":true})
    );

    // Settings from the environment are in effect but not on disk.
    app.config.lock().unwrap().auto_start = false;
    let get = Request::get("/api/access").header(header::AUTHORIZATION, format!("Bearer {TOKEN}"));
    assert_eq!(call(&app, get.body(Body::empty()).unwrap()).await.2["saved"], json!(false));

    // Leaving the token out keeps it.
    call(&app, put(json!({"mode":"off","autoStart":false}))).await;
    let saved: Config = serde_json::from_slice(&fs::read(dir.path().join("config.json")).unwrap()).unwrap();
    assert_eq!(saved.tunnel_token, "s3cret");
    let bad = put(json!({"mode":"named","autoStart":true,"tunnelUrl":"javascript:alert(1)"}));
    assert_eq!(call(&app, bad).await.0, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn sync_sends_only_what_changed() {
    let (dir, app) = app();
    let project = dir.path().join(".claude/projects/-w-proj");
    fs::create_dir_all(&project).unwrap();
    let log = project.join("s.jsonl");
    let line = |text: &str| format!("{}\n", json!({"type":"user","message":{"content":text}}));
    fs::write(&log, line("一")).unwrap();
    let after = |turn: u64| {
        let mut records = Default::default();
        let mut agent = record("t1", "claude-code", "idle");
        agent["turn"] = turn.into();
        apply_event(&mut records, &json!({ "terminals": [agent] }));
        app.terminals.send_replace(Snapshot { rev: 5, terminals: terminals_of(&records), ..Snapshot::default() });
    };
    let short = Duration::from_millis(50);
    let mut at = Position { views: vec![View { address: "t1".into(), ..View::default() }], ..Position::default() };
    // Nothing was said to it yet, so the log in its folder is another's.
    after(0);
    let new = wait_for_update(&app, &at, short).await;
    assert!(new.screens.is_empty());
    assert_eq!((new.chats[0].epoch.as_str(), new.chats[0].kind), ("new", None));
    after(1);
    let first = wait_for_update(&app, &at, short).await;
    assert!(first.access.is_some() && first.screens.is_empty());
    let chat = first.chats.into_iter().next().unwrap();
    assert!(chat.reset);
    assert_eq!(chat.messages.len(), 1);
    let terminal = app.terminal("t1").unwrap();
    let earlier = |epoch| earlier_messages(&app, &terminal, u64::MAX, epoch);
    assert_eq!((earlier(Some(&chat.epoch)).0.len(), earlier(None).0.len()), (1, 1));
    let (messages, more) = earlier(Some("another chat"));
    assert!(messages.is_empty() && more);

    at.agents = first.agents.unwrap().rev;
    at.access = first.access.unwrap().rev;
    (at.views[0].epoch, at.views[0].rev) = (chat.epoch, chat.rev);
    let idle = wait_for_update(&app, &at, short).await;
    assert!(idle.agents.is_none() && idle.access.is_none() && idle.chats.is_empty());

    // An append is noticed while the request is already waiting.
    let started = Instant::now();
    let writer = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        OpenOptions::new().append(true).open(&log).unwrap().write_all(line("二").as_bytes()).unwrap();
    });
    let update = wait_for_update(&app, &at, Duration::from_secs(5)).await;
    writer.await.unwrap();
    assert!(started.elapsed() < Duration::from_secs(2));
    let chat = update.chats.into_iter().next().unwrap();
    assert!(!chat.reset);
    assert_eq!(chat.messages.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["二"]);
}

#[test]
fn spaces_come_from_the_document_and_the_labels() {
    let mut records = Default::default();
    let labelled = |address: &str, space: &str, place: &str| {
        let mut r = record(address, "codex", "idle");
        r["labels"] = json!({"herdr.space": space, "where": place});
        r
    };
    apply_event(
        &mut records,
        &json!({"terminals":[
        labelled("t1", "a", "api / fix / 1"), labelled("t2", "new", ""), labelled("vps/t1", "a", "far / 1")]}),
    );
    let leaf = |t: &str, weight: f64| json!({"type":"block","content":{"terminal":t},"size":{"weight":weight}});
    let document = json!({"spaces":[
        {"id":"b","name":"Named","folder":"/b","tabs":[{"root":{"type":"column","children":[leaf("t8", 0.25), leaf("t9", 0.75)]}}]},
        {"id":"a","name":"","folder":"/old","tabs":[{"root":{"type":"row","children":[leaf("t1", 1.0), {"type":"block","content":{"mod":"files"}}]}}]}]});
    let documents = Documents::from([(String::new(), document)]);
    let colors = json!({"a":"ansi4"}).as_object().unwrap().clone();
    let spaces = spaces_of(&documents, &records, &colors);
    let brief: Vec<_> = spaces.iter().map(|s| (s.id.as_str(), s.name.as_str(), s.folder.as_str())).collect();
    assert_eq!(
        brief,
        [("b", "Named", "/b"), ("a", "api / fix", "/w/proj"), ("new", "proj", "/w/proj"), ("vps/a", "far", "/w/proj")]
    );
    let split = Node::Split {
        row: false,
        children: vec![Node::Terminal("t8".into()), Node::Terminal("t9".into())],
        weights: vec![0.25, 0.75],
    };
    assert_eq!(spaces[0].tabs, [split]);
    assert_eq!(
        (spaces[1].tabs.as_slice(), spaces[1].color.as_deref()),
        (&[Node::Terminal("t1".into())][..], Some("ansi4"))
    );
    assert_eq!(terminals_of(&records).iter().find(|t| t.remote).unwrap().space.as_deref(), Some("vps/a"));
}

#[test]
fn branches_are_read_in_checkouts_and_worktrees() {
    let dir = tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = dir.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    write("repo/.git/HEAD", "ref: refs/heads/feat/x\n");
    write("repo/src/a.rs", "");
    write("repo/.git/worktrees/w/HEAD", "0123456789abcdef\n");
    write("w/.git", "gitdir: ../repo/.git/worktrees/w\n");
    assert_eq!(branch_of(&dir.path().join("repo/src")).as_deref(), Some("feat/x"));
    assert_eq!(branch_of(&dir.path().join("w")).as_deref(), Some("0123456"));
}

#[test]
fn agents_start_in_a_shell_that_stays() {
    let remote = agent_argv(command_of("codex").unwrap(), Some("vps"));
    assert_eq!(remote[0], "sh");
    assert!(remote.ends_with(&["codex".into(), "--no-daemon".into()]));
    assert!(command_of("rm").is_none());
    assert_eq!(
        found_in("Welcome\nagent-found:agy\r\n\u{1b}[0magent-found:claude\nagent-found:x"),
        ["claude-code", "antigravity"]
    );
}

#[tokio::test]
async fn starting_needs_a_real_place_and_a_known_agent() {
    let (_dir, app) = app();
    let start = |body: Value| {
        post("/api/terminals")
            .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    for (body, code) in [
        (json!({"folder":"relative","agent":"codex"}), "bad_folder"),
        (json!({"folder":"/no/such/folder"}), "bad_folder"),
        (json!({"space":"gone"}), "no_space"),
        (json!({"folder":"/","agent":"rm -rf"}), "bad_agent"),
    ] {
        assert_eq!(call(&app, start(body)).await.2["code"], code);
    }
}

#[test]
fn a_terminal_keeps_its_size_while_someone_else_has_it_open() {
    let opened = || Sizing { fits: Some((50, 30)), told: Some((50, 30)), ..Sizing::default() };
    // Open on the desktop: neither watching, typing nor turning the phone changes it.
    let mut shared = opened();
    shared.changed((109, 56));
    shared.fits = Some((90, 20));
    assert_eq!(shared.follow_window(), None);
    assert_eq!(shared.before_typing(), Some((109, 56)));
    assert_eq!(shared.before_typing(), None);
    shared.changed((120, 56));
    assert_eq!(shared.before_typing(), Some((120, 56)));
    // Open nowhere else: it follows the page's window.
    let mut alone = opened();
    alone.changed((50, 30));
    assert_eq!(alone.before_typing(), None);
    alone.fits = Some((90, 20));
    assert_eq!(alone.follow_window(), Some((90, 20)));
    alone.changed((90, 20));
    assert!(alone.ours);
    // Fitted on opening: a window measured again meanwhile still counts.
    let mut fitted = Sizing { fitting: true, ..opened() };
    fitted.changed((109, 56));
    fitted.fits = Some((51, 30));
    assert_eq!(fitted.follow_window(), Some((51, 30)));
    fitted.changed((50, 30));
    fitted.changed((51, 30));
    assert!(fitted.ours && !fitted.fitting);
    // Until someone types on the desktop.
    fitted.changed((109, 56));
    fitted.fits = Some((60, 30));
    assert_eq!(fitted.follow_window(), None);
}

#[test]
fn only_text_and_colors_are_left_of_a_painted_screen() {
    let paint = "\x18\x1b[!p\x1b[?1004lold\x1b[H\x1b[2J\x1b[9G\x1bH\x1b]0;title\x07\x1b_Gimage\x1b\\\x1b[1;31mred\x1b[0m  \r\n\x1b(Bplain m\r\n\x1b[0m   \r\n\x1b[5;3H";
    assert_eq!(styled(paint, 0).text, "\x1b[1;31mred\x1b[0m\nplain m");
}

#[test]
fn a_painted_screen_keeps_the_history_above_it() {
    // Two lines of history, then room for a screen of three rows, then that screen.
    let history = "\x1b[?1049l\x1b[H\x1b[2Jone\r\n\x1b[32mtwo\x1b[0m\r\n\r\n\r\n\r\n";
    let screen = "\x1b[H\x1b[2J\x1b[9G\x1bHthree\r\n\r\nfive\x1b[3;5H";
    let read = styled(&format!("{history}{screen}"), 2);
    assert_eq!(read.text, "one\n\x1b[32mtwo\x1b[0m\nthree\n\nfive");
    assert!(read.more && !read.full);
    assert!(!styled(&format!("{history}{screen}"), 3).more);
    // What the terminal kept from before a full-screen program isn't that program's.
    let read = styled(&format!("{history}{screen}\x1b[?1049h\x1b[Hagent\r\n"), 2);
    assert_eq!((read.text.as_str(), read.full, read.more), ("agent", true, false));
}

#[test]
fn terminals_open_only_for_our_own_page() {
    let from = |origin: Option<&str>| {
        let mut headers = header::HeaderMap::new();
        headers.insert(header::HOST, "127.0.0.1:8787".parse().unwrap());
        origin.map(|o| headers.insert(header::ORIGIN, o.parse().unwrap()));
        same_origin(&headers)
    };
    assert!(from(None) && from(Some("http://127.0.0.1:8787")));
    assert!(!from(Some("http://127.0.0.1:3000")) && !from(Some("https://evil.example")) && !from(Some("null")));
}

#[test]
fn settings_come_from_the_foot_of_the_screen() {
    use herdr_remote_chat::controls::{estimated_window, merged, on_screen, same, window_size};
    use herdr_remote_chat::parsers::Provider;

    let claude = "● plan mode on\n────\n❯ \n────\n  Opus 5.6 | effort: medium | ctx ●○○○○ 11% | 5h ○ 2% (4h)\n  ⏵⏵ accept edits on (shift+tab to cycle)";
    let seen = on_screen(Provider::Claude, claude);
    assert_eq!((seen.mode.as_deref(), seen.percent), (Some("edits"), Some(11)));
    let log = herdr_remote_chat::controls::Settings { model: Some("claude-opus-5-6".into()), ..Default::default() };
    assert_eq!(merged(Provider::Claude, log, seen).model.as_deref(), Some("Opus 5.6"));

    let codex = "› Ask Codex to do anything\n\n  GPT-6.3-Astra xhigh · main · Context 47% left · weekly 100% left";
    let seen = on_screen(Provider::Codex, codex);
    assert_eq!((seen.model.as_deref(), seen.effort.as_deref()), (Some("GPT-6.3-Astra"), Some("xhigh")));
    assert_eq!(seen.percent, Some(53));

    let agy = ">\n? for shortcuts          accept-edits · Gemini Helium · medium\n5h ●●●●● 96%";
    let seen = on_screen(Provider::Antigravity, agy);
    assert_eq!((seen.model.as_deref(), seen.mode.as_deref()), (Some("Gemini Helium"), Some("edits")));

    assert!(same("gpt-6.1-terra", "GPT-6.1 Terra") && !same("GPT-6-Sol", "GPT-6.1-Sol"));
    assert_eq!(window_size("Gemini Helium (Medium) · 0/512.0k tokens (0.0%)"), Some(512_000));
    assert_eq!(estimated_window(42_292, 11), Some(400_000));
    assert_eq!(estimated_window(243_355, 61), Some(400_000));
    assert_eq!(estimated_window(19_300, 2), Some(1_000_000));
    assert_eq!(estimated_window(19_300, 0), None);
    assert_eq!(window_size("it read 3/4 files, 12 tokens"), None);
}

#[test]
fn menus_of_agents_are_read() {
    use herdr_remote_chat::controls::{add_rows, menu, rows, scale};

    let claude = "  Select model\n  Your pick is the default.\n    1.  Default (recommended)    Opus 5.6 · For work\n    2.  Opus 5.6                 For complex work\n  ❯ 4.  Sonnet 5.6 ✔             Most efficient\n    ▸   More models\n  enter to save · esc to cancel";
    let list = rows(menu(claude, "Select model").unwrap());
    let names: Vec<_> = list.iter().map(|r| (r.name.as_str(), r.cursor)).collect();
    assert_eq!(names, [("Default", false), ("Opus 5.6", false), ("Sonnet 5.6", true)]);
    assert_eq!(list[2].about, "Most efficient");
    // A conversation about it.
    assert!(menu("Select model\n1. This\n\n❯ \n  auto mode on", "Select model").is_none());

    let agy = "Switch Model\n  Search:\n          ──────\n  Gemini Neon\n> Gemini Helium     (current)\n  Effort  ◂      ●━━━━━◉─────○      ▸\n                low  medium  high\nKeyboard: enter Select  esc Go Back";
    let list = rows(menu(agy, "Switch Model").unwrap());
    let names: Vec<_> = list.iter().map(|r| (r.name.as_str(), r.cursor)).collect();
    assert_eq!(names, [("Gemini Neon", false), ("Gemini Helium", true)]);

    // A long list opened at its end, then moved up and down.
    let part = |from: usize, to: usize| {
        let lines: Vec<_> = (from..=to).map(|n| format!("  {n}. GPT-{n}  About it.")).collect();
        rows(
            menu(&format!("  Select Model\n↑\n{}\n  enter select · esc back", lines.join("\n")), "Select Model")
                .unwrap(),
        )
    };
    let mut all = part(3, 5);
    for next in [part(2, 4), part(1, 3), part(4, 6)] {
        add_rows(&mut all, next);
    }
    let names: Vec<_> = all.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, ["GPT-1", "GPT-2", "GPT-3", "GPT-4", "GPT-5", "GPT-6"]);

    let effort = "Effort\n     ──────────▲───────────────────────────────      Ultracode  off\n     low     medium     high     xhigh      max      tab to toggle\n  esc to cancel";
    let (steps, at) = scale(menu(effort, "Effort").unwrap()).unwrap();
    assert_eq!((steps.join(" ").as_str(), at), ("low medium high xhigh max", 1));
}

#[test]
fn files_keep_harmless_names() {
    use herdr_remote_chat::pictures::safe_name;
    assert_eq!(safe_name("报告 v2.pdf"), "报告 v2.pdf");
    assert_eq!(safe_name("../../etc/passwd"), "passwd");
    assert_eq!(safe_name(r"C:\x\a`$(b).txt"), "a__(b).txt");
    assert_eq!(safe_name("nul.txt"), "file-nul.txt");
    assert_eq!(safe_name(".."), "file-");
}

#[test]
fn typing_that_waited_too_long_is_thrown_away() {
    let now = tokio::time::Instant::now();
    let late = now + Typed::LONGEST;
    let mut typed = Typed::default();
    typed.add(b"a", now);
    typed.add(b"b", now);
    assert_eq!(typed.take(now), Some(b"ab".to_vec()));
    assert!(!typed.waits() && typed.until().is_none());

    typed.add(b"rm", now);
    assert_eq!(typed.until(), Some(late));
    typed.lose();
    typed.add(b"\r", late); // alone it would mean something else
    assert!(typed.waits() && typed.until().is_none());
    assert_eq!(typed.take(late), Some(Vec::new()));
    typed.add(b"c", late);
    assert_eq!(typed.take(late), Some(b"c".to_vec()), "it is over");

    typed.add(b"\r", now);
    assert_eq!(typed.take(late), None);
    assert!(!typed.add(&vec![0; Typed::MOST], now) && typed.add(b"x", now));
}

#[test]
fn pi_is_read_from_its_foot_and_lists() {
    use herdr_remote_chat::controls::{confirms, on_screen, pi_levels};
    use herdr_remote_chat::launch::pi_models_in;
    use herdr_remote_chat::parsers::Provider;

    let foot = |line: &str| on_screen(Provider::Pi, &format!("─────\n\n─────\n~/work (main)\n{line}"));
    let seen = foot("↑12k ↓1.2k $0.031 (sub) 4.5%/272k (auto)          (openai-codex) gpt-6-astra • low");
    assert_eq!((seen.model.as_deref(), seen.effort.as_deref()), (Some("openai-codex/gpt-6-astra"), Some("low")));
    assert_eq!((seen.percent, seen.window, seen.mode), (Some(5), Some(272_000), None));
    let seen = foot("?/1.0M (auto)   some/auto • thinking off → deepseek-v4 • high");
    assert_eq!((seen.model.as_deref(), seen.effort.as_deref()), (Some("some/auto"), Some("off")));
    assert_eq!((seen.percent, seen.window), (None, Some(1_000_000)));

    assert!(confirms("gpt-6-astra", "openai-codex/gpt-6-astra") && !confirms("astra", "openai-codex/gpt-6-astra"));

    let list = "Thinking Level\n\n>\n\n    minimal   Very brief reasoning\n→ ✓ high      Deep reasoning · default\n\n  Enter to select · Escape/Ctrl+C to cancel\n─────\n~\n0.0%/1.0M (auto)";
    let levels: Vec<_> = pi_levels(list).unwrap().into_iter().map(|c| c.name).collect();
    assert_eq!(levels, ["minimal", "high"]);
    assert!(pi_levels("Thinking Level: high\n─────\n~").is_none());

    let table = "Welcome\nprovider  model  context  max-out  thinking  images\r\ndeepseek  deepseek-v4-flash  1M  384K  yes  no\r\n";
    let models: Vec<_> = pi_models_in(table).into_iter().map(|c| (c.name, c.about)).collect();
    assert_eq!(models, [("deepseek/deepseek-v4-flash".to_string(), "1M".to_string())]);
}

#[test]
fn an_agent_that_left_something_running_is_free() {
    use herdr_remote_chat::hc::terminal_from;
    let busy = |state: &str, msg: &str| {
        let mut record = record("t1", "claude-code", state);
        record["status"]["msg"] = json!(msg);
        terminal_from(&record).unwrap().is_busy()
    };
    assert!(!busy("working", "1 shell still running") && !busy("working", "2 shells, 1 agent still running"));
    assert!(busy("working", "Running npm test") && busy("working", "Checking 3/4: is it still running"));
    assert!(busy("blocked", "1 shell still running") && !busy("idle", ""));
}

#[test]
fn pictures_in_the_output_are_kept() {
    let first = "\x1b_Ga=T,U=1,i=7,m=1;AAAA\x1b\\\x1b_Gm=0;BB==\x1b\\\x1b_Ga=p,U=1,i=7,c=2,r=1\x1b\\";
    let output = format!("text{first}more\x1b[0m");
    // However the output is cut.
    for size in 1..output.len() {
        let mut pictures = Pictures::default();
        output.as_bytes().chunks(size).for_each(|part| pictures.read(part));
        assert_eq!(String::from_utf8(pictures.all()).unwrap(), first, "in parts of {size}");
    }
    let mut pictures = Pictures::default();
    pictures.read(output.as_bytes());
    let again = "\x1b_Ga=T,U=1,i=7;CCCC\x1b\\";
    let other = "\x1b_Ga=T,U=1,i=8;DDDD\x1b\\";
    pictures.read(format!("{again}{other}").as_bytes());
    assert_eq!(pictures.all(), format!("{again}{other}").into_bytes());
    pictures.read(b"\x1b_Ga=d,d=I,i=7\x1b\\");
    assert_eq!(pictures.all(), other.as_bytes());
}

#[test]
fn a_message_goes_back_to_the_agents_own_session() {
    let (dir, app) = app();
    let project = dir.path().join(".claude/projects/-w-proj");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(dir.path().join(".claude/sessions")).unwrap();
    for id in ["old", "own"] {
        fs::write(project.join(format!("{id}.jsonl")), "").unwrap();
    }
    let mut records = Default::default();
    apply_event(&mut records, &json!({"seq":1,"terminals":[record("t1", "claude-code", "idle")]}));
    let terminal = terminals_of(&records).remove(0);
    let shown = || app.session_of(&terminal).unwrap().path.file_stem().unwrap().to_owned();
    let old = SessionBinding { provider: Provider::Claude, file_path: project.join("old.jsonl") };
    app.bind("t1", Some(old)).unwrap();

    // Not known for certain: the choice stays.
    app.follow_own(&terminal).unwrap();
    assert_eq!(shown(), "old");
    fs::write(dir.path().join(".claude/sessions/7.json"), r#"{"sessionId":"own"}"#).unwrap();
    assert_eq!(shown(), "old");
    app.follow_own(&terminal).unwrap();
    assert_eq!(shown(), "own");
}

#[test]
fn claudes_suggested_reply_is_read_from_its_input() {
    use herdr_remote_chat::controls::suggestion;
    let rule = "\x1b[0m\x1b[38;2;136;136;136m──────\x1b[0m";
    let sent = "\x1b[38;2;168;168;168m❯ \x1b[0mhello";
    let screen = |input: &str| format!("{sent}\n\n{rule}\n❯\u{a0}{input}\n{rule}\n  \x1b[2mctx 11%\x1b[0m");
    let read = |input: &str| suggestion(&screen(input));
    assert_eq!(read("\x1b[0m\x1b[2myes, save it\x1b[0m").as_deref(), Some("yes, save it"));
    assert_eq!(read("\x1b[7m试\x1b[0m\x1b[2m过没问题\x1b[0m").as_deref(), Some("试过没问题"));
    assert_eq!(read("\x1b[2mrun the\x1b[0m\n  \x1b[2mtests\x1b[0m").as_deref(), Some("run the tests"));
    assert_eq!(read("\x1b[2m先提\x1b[0m\n  \x1b[2m交\x1b[0m").as_deref(), Some("先提交"));
    assert_eq!(read("\x1b[0m\x1b[2mTry \"edit <filepath> to…\"\x1b[0m"), None);
    for typed in ["", "hi", "h", "\x1b[38;2;1;2;3mhi\x1b[0m"] {
        assert_eq!(read(typed), None, "{typed:?}");
    }
}

#[test]
fn placed_pictures_are_taken_out_of_the_output() {
    let placed = "\x1b_Ga=T,U=1,i=7,f=100,c=4,r=2,m=1;AAAA\x1b\\\x1b_Gm=1;BBBB\x1b\\\x1b_Gm=0;CC\x1b\\";
    let other = "\x1b_Ga=T,i=8,f=100;DDDD\x1b\\";
    let output = format!("one\x1b[1m{placed}two{other}\x1b_Ga=d,d=I,i=3\x1b\\three\x1b[0m");
    let rest = output.replace(placed, "");
    for size in [1, 2, 3, 7, 50, 1000] {
        let mut pictures = TakeOut::default();
        let (mut out, mut done, mut left_out) = (Vec::new(), Vec::new(), 0);
        for part in output.as_bytes().chunks(size) {
            let (more, ids, bytes) = pictures.read(part, true);
            out.extend(more);
            done.extend(ids);
            left_out += bytes;
        }
        assert_eq!(String::from_utf8(out).unwrap(), rest, "in parts of {size}");
        assert_eq!((done, left_out), (vec![7], placed.len()), "in parts of {size}");
    }
    // Where nobody keeps them, they stay.
    assert_eq!(TakeOut::default().read(output.as_bytes(), false), (output.into_bytes(), vec![], 0));
}

#[test]
fn packed_output_can_be_unpacked_part_by_part() {
    use flate2::{Decompress, FlushDecompress};
    let mut packed = herdr_remote_chat::live::Packed::default();
    let mut unpack = Decompress::new(false);
    let noise = |n: u32| (0..n).map(|i| (i.wrapping_mul(2654435761) >> 13) as u8).collect::<Vec<u8>>();
    let screen = "\x1b[3;1H\x1b[38;5;20msome words of a screen 终端".repeat(200).into_bytes();
    let mut sizes = Vec::new();
    for part in [b"x".to_vec(), screen.clone(), noise(70_000), screen.clone(), screen, noise(1), noise(300)] {
        let sent = packed.pack(&part);
        let mut got = Vec::with_capacity(part.len() + 1);
        unpack.decompress_vec(&sent, &mut got, FlushDecompress::Sync).unwrap();
        assert!(got == part, "a part of {}", part.len());
        sizes.push(sent.len());
    }
    assert!(sizes[4] < 200, "the same again takes {}", sizes[4]);
}
