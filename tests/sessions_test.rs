use herdr_remote_chat::parsers::Provider;
use herdr_remote_chat::sessions::{
    MatchKind, TerminalFacts, find_session, folder_of, id_of, is_session_log, is_unwritten, list_sessions,
};
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tempfile::tempdir;

fn write(home: &Path, path: &str, text: &str, age_secs: u64) -> PathBuf {
    let path = home.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, text).unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(age_secs))
        .unwrap();
    path
}

fn facts<'a>(provider: Provider, pid: u32, cwd: &'a str, title: &'a str) -> TerminalFacts<'a> {
    TerminalFacts { provider, pid: Some(pid), cwd, title, since: None }
}

#[test]
fn claude_uses_the_process_session_over_newer_ones() {
    let home = tempdir().unwrap();
    let home = home.path();
    let mine = write(home, ".claude/projects/F--work/mine.jsonl", "", 100);
    let newer = write(home, ".claude/projects/F--work/other.jsonl", "", 1);
    write(home, ".claude/sessions/42.json", r#"{"pid":42,"sessionId":"mine"}"#, 0);
    write(home, ".claude/sessions/43.json", r#"{"pid":43,"sessionId":"not-written-yet"}"#, 0);

    let found = find_session(home, &facts(Provider::Claude, 42, r"F:\work", "")).unwrap();
    assert_eq!((found.path, found.kind), (mine, MatchKind::Exact));
    assert_eq!(find_session(home, &facts(Provider::Claude, 43, r"F:\work", "")), None);

    let unwritten = |pid| is_unwritten(home, &facts(Provider::Claude, pid, r"F:\work", ""));
    assert!(unwritten(43) && !unwritten(42) && !unwritten(99));

    let guess = find_session(home, &facts(Provider::Claude, 99, r"F:\work", "")).unwrap();
    assert_eq!((guess.path, guess.kind), (newer, MatchKind::Directory));
    assert_eq!(find_session(home, &facts(Provider::Claude, 99, r"F:\elsewhere", "")), None);
}

#[test]
fn codex_matches_thread_name_then_directory() {
    let home = tempdir().unwrap();
    let home = home.path();
    // Real first records exceed 8 KB because they carry the base instructions.
    let meta = |cwd: &str| format!("{{\"payload\":{{\"cwd\":\"{cwd}\",\"base\":\"{}\"}}}}\n", "x".repeat(20_000));
    let named = write(home, ".codex/sessions/2026/12/16/rollout-aaa.jsonl", &meta("F:/lab"), 100);
    let newest = write(home, ".codex/sessions/2026/12/20/rollout-bbb.jsonl", &meta("F:/lab"), 1);
    write(
        home,
        ".codex/session_index.jsonl",
        "{\"id\":\"aaa\",\"thread_name\":\"旧名\"}\n{\"id\":\"aaa\",\"thread_name\":\"大教堂\"}\n",
        0,
    );

    let find = |cwd, title| find_session(home, &facts(Provider::Codex, 1, cwd, title));
    let found = find("F:/lab", "⠋ 大教堂 | lab").unwrap();
    assert_eq!((found.path, found.kind), (named, MatchKind::Exact));
    let guess = find("F:/lab", "旧名 | lab").unwrap();
    assert_eq!((guess.path, guess.kind), (newest, MatchKind::Directory));
    assert_eq!(find("F:/other", "大教堂 | other"), None);
}

#[test]
fn codex_helpers_are_not_the_conversation() {
    let home = tempdir().unwrap();
    let home = home.path();
    let mine = write(home, ".codex/sessions/a.jsonl", "{\"payload\":{\"cwd\":\"F:/lab\",\"source\":\"cli\"}}\n", 100);
    let helper = "{\"payload\":{\"cwd\":\"F:/lab\",\"source\":{\"subagent\":{\"other\":\"guardian\"}}}}\n";
    let helper = write(home, ".codex/sessions/b.jsonl", helper, 1);

    let find = |pid| find_session(home, &facts(Provider::Codex, pid, "F:/lab", "")).unwrap();
    assert_eq!((find(4).path, find(4).kind), (mine.clone(), MatchKind::Directory));
    // One process has both open.
    let _held = (File::open(&mine).unwrap(), File::open(&helper).unwrap());
    let found = find(std::process::id());
    assert_eq!((found.path, found.kind), (mine.clone(), MatchKind::Exact));
    let listed: Vec<_> = list_sessions(home, Provider::Codex, None, 9).into_iter().map(|s| s.file_path).collect();
    assert_eq!(listed, [mine]);
}

#[test]
fn antigravity_follows_the_lock_the_process_holds() {
    let home = tempdir().unwrap();
    let home = home.path();
    let log = |id: &str, age| {
        write(home, &format!(".gemini/antigravity-cli/brain/{id}/.system_generated/logs/transcript.jsonl"), "", age)
    };
    let mine = log("mine", 100);
    log("newer", 1);
    let lock = write(home, ".gemini/antigravity-cli/presence/mine.lock", "", 0);
    write(home, ".gemini/antigravity-cli/presence/newer.lock", "", 0);

    let _held = File::open(lock).unwrap();
    let me = std::process::id();
    let found = find_session(home, &facts(Provider::Antigravity, me, "", "")).unwrap();
    assert_eq!((found.path, found.kind), (mine, MatchKind::Exact));
    assert_eq!(find_session(home, &facts(Provider::Antigravity, 4, "", "")), None);
}

#[test]
fn only_session_logs_can_be_bound() {
    let home = tempdir().unwrap();
    let home = home.path();
    let log = write(home, ".claude/projects/p/a.jsonl", "", 0);
    let secret = write(home, ".claude/secret.jsonl", "", 0);
    assert!(is_session_log(home, Provider::Claude, &log));
    assert!(!is_session_log(home, Provider::Claude, &secret));
    assert!(!is_session_log(home, Provider::Claude, &home.join(".claude/projects/../secret.jsonl")));
    assert!(!is_session_log(home, Provider::Codex, &log));
}

#[test]
fn sessions_are_listed_by_folder() {
    let home = tempdir().unwrap();
    let home = home.path();
    let list =
        |provider, cwd| -> Vec<_> { list_sessions(home, provider, cwd, 9).into_iter().map(|s| s.file_path).collect() };
    let said = r#"{"type":"user","cwd":"F:\\lab","message":{"content":"hello"}}"#;
    let here = write(home, ".claude/projects/F--lab/a.jsonl", said, 9);
    let first = list_sessions(home, Provider::Claude, Some(r"F:\lab"), 9).remove(0);
    assert_eq!((first.title.as_deref(), first.folder.as_deref()), (Some("hello"), Some(r"F:\lab")));
    let there = write(home, ".claude/projects/F--other/b.jsonl", "", 1);
    assert_eq!(list(Provider::Claude, Some(r"F:\lab")), std::slice::from_ref(&here));
    assert_eq!(list(Provider::Claude, None), [there, here]);

    let codex = |name: &str, cwd: &str, age| {
        write(home, &format!(".codex/sessions/{name}.jsonl"), &format!("{{\"payload\":{{\"cwd\":\"{cwd}\"}}}}\n"), age)
    };
    let (here, there) = (codex("a", "F:/lab", 9), codex("b", "F:/other", 1));
    assert_eq!(list(Provider::Codex, Some("F:/lab/")), std::slice::from_ref(&here));
    assert_eq!(list(Provider::Codex, None), [there, here]);
}

#[test]
fn pi_is_known_by_its_title_or_by_what_it_wrote() {
    let home = tempdir().unwrap();
    let home = home.path();
    let session = |id: &str, name: &str, age| {
        let text = format!(
            "{{\"type\":\"session\",\"id\":\"{id}\",\"cwd\":\"/work/lab\"}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"hello\"}}}}\n{{\"type\":\"session_info\",\"name\":\"{name}\"}}\n"
        );
        write(home, &format!(".pi/agent/sessions/--work-lab--/2026_{id}.jsonl"), &text, age)
    };
    let (old, named, newest) = (session("a", "", 500), session("b", "Fix it", 100), session("c", "", 10));
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as u64;
    let find = |title, age: u64| {
        let since = Some(now - age * 1000);
        find_session(home, &TerminalFacts { provider: Provider::Pi, pid: None, cwd: "/work/lab", title, since })
            .map(|found| (found.path, found.kind))
    };
    assert_eq!(find("π - Fix it - lab", 900), Some((named, MatchKind::Exact)));
    assert_eq!(find("π - lab", 900), Some((newest.clone(), MatchKind::Directory)));
    // The only one written to since the terminal was opened.
    assert_eq!(find("π - lab", 50), Some((newest.clone(), MatchKind::Exact)));
    assert_eq!(find("π - lab", 5), None);

    let listed = list_sessions(home, Provider::Pi, Some("/work/lab"), 9);
    let listed: Vec<_> = listed.iter().map(|s| (s.id.as_str(), s.title.as_deref(), s.folder.as_deref())).collect();
    let here = Some("/work/lab");
    assert_eq!(listed, [("c", Some("hello"), here), ("b", Some("Fix it"), here), ("a", Some("hello"), here)]);
    assert!(is_session_log(home, Provider::Pi, &old));
    if cfg!(windows) {
        let log = write(home, ".pi/agent/sessions/--F--Work bench--/1_d.jsonl", "", 1);
        assert_eq!(list_sessions(home, Provider::Pi, Some(r"F:\Work bench\"), 9)[0].file_path, log);
    }
}

#[test]
fn sessions_are_gone_on_with_by_id_in_their_folder() {
    let uuid = "01a2bb63-19d2-7ce0-af77-fcf9daefd49f";
    let id = |provider, path: String| id_of(provider, Path::new(&path));
    assert_eq!(id(Provider::Claude, format!("/h/.claude/projects/-w/{uuid}.jsonl")).as_deref(), Some(uuid));
    assert_eq!(id(Provider::Codex, format!("/h/rollout-2026-12-28T14-42-43-{uuid}.jsonl")).as_deref(), Some(uuid));
    let brain = format!("/h/brain/{uuid}/.system_generated/logs/transcript.jsonl");
    assert_eq!(id(Provider::Antigravity, brain).as_deref(), Some(uuid));
    assert_eq!(id(Provider::Pi, format!("/h/2026-12-28T06-42-44-197Z_{uuid}.jsonl")).as_deref(), Some(uuid));
    // Nothing that a shell would take for more, or a program for an option.
    for odd in ["a b", "a;b", "$(a)", "-a", ""] {
        assert_eq!(id(Provider::Claude, format!("/h/.claude/projects/-w/{odd}.jsonl")), None, "{odd}");
    }

    let log = Path::new("/h/.claude/projects/-w-proj/a.jsonl");
    assert_eq!(folder_of(Provider::Claude, log, "/w/proj/web/src", "/x"), "/w/proj");
    assert_eq!(folder_of(Provider::Claude, log, "", "/w/proj"), "/w/proj");
    assert_eq!(folder_of(Provider::Codex, log, "/w/proj/web", "/x"), "/w/proj/web");
}
