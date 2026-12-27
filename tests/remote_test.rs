use herdr_remote_chat::parsers::Provider;
use herdr_remote_chat::remote::{is_session_log, parse_answer, thread_name};

#[test]
fn an_answer_is_taken_apart() {
    let (kind, start, log, bytes) = parse_answer(b"exact\t12\t/home/me/a b.jsonl\n{\"a\":1}\n\xff").unwrap();
    assert_eq!((kind, start, log, bytes), ("exact", 12, "/home/me/a b.jsonl", &b"{\"a\":1}\n\xff"[..]));
    assert_eq!(parse_answer(b"new\t0\t\n").unwrap().0, "new");
    assert!(parse_answer(b"").is_none() && parse_answer(b"sh: not found\n").is_none());
}

#[test]
fn titles_give_the_name_of_a_session() {
    let name = |provider, title| thread_name(provider, title, "/home/me/web");
    assert_eq!(name(Provider::Codex, "\u{280b} Fix \"it\" | web"), r#"Fix \"it\""#);
    assert_eq!(name(Provider::Codex, "[ ! ] Action Required | Fix it | web"), "Fix it");
    assert_eq!(name(Provider::Pi, "π - My - task - web"), "My - task");
    assert_eq!(name(Provider::Pi, "π - web"), "");
    assert_eq!(name(Provider::Claude, "✳ Something"), "");
}

#[test]
fn only_session_logs_are_opened_over_there() {
    assert!(is_session_log(Provider::Claude, "/home/me/.claude/projects/-home-me/a.jsonl"));
    assert!(!is_session_log(Provider::Claude, "/home/me/.claude/projects/../../secret.jsonl"));
    assert!(!is_session_log(Provider::Claude, "/home/me/.claude/projects/-home-me/a.json"));
    assert!(!is_session_log(Provider::Codex, "/home/me/.claude/projects/-home-me/a.jsonl"));
}

/// The script itself, in a home folder of its own.
#[cfg(unix)]
mod script {
    use super::*;
    use std::fs;
    use std::path::Path;
    use std::process::Command;

    fn follow(home: &Path, args: [&str; 13]) -> (String, u64, String, String) {
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg(include_str!("../src/follow.sh")).arg("sh").args(args).env("HOME", home);
        let out = cmd.output().unwrap().stdout;
        let (kind, start, log, bytes) = parse_answer(&out).unwrap();
        (kind.into(), start, log.into(), String::from_utf8(bytes.to_vec()).unwrap())
    }

    #[test]
    fn it_finds_the_log_and_sends_what_is_new() {
        let home = tempfile::tempdir().unwrap();
        let (sessions, project) = (home.path().join(".claude/sessions"), home.path().join(".claude/projects/-w"));
        fs::create_dir_all(&sessions).unwrap();
        fs::create_dir_all(&project).unwrap();
        fs::write(sessions.join("77.json"), r#"{"pid":77,"sessionId":"abc"}"#).unwrap();
        let log = project.join("abc.jsonl");
        let path = log.to_str().unwrap();
        let ask = |kind, had_log, had, window| {
            follow(home.path(), ["claude-code", "77", "-w", "/w", "", "0", "1", "", kind, had_log, had, window, "0"])
        };
        assert_eq!(ask("", "", "0", "100").0, "new");
        fs::write(&log, "one\ntwo\n").unwrap();
        let all = ("exact".into(), 0, path.to_string(), "one\ntwo\n".into());
        assert_eq!(ask("new", "", "0", "100"), all);
        assert_eq!(ask("exact", path, "4", "100"), ("exact".into(), 4, path.into(), "two\n".into()));
        assert_eq!(ask("exact", path, "8", "100").3, "");
        // Written anew, or too much to send.
        assert_eq!(ask("exact", path, "50", "100"), all);
        assert_eq!(ask("", "", "0", "4"), ("exact".into(), 4, path.into(), "two\n".into()));
    }

    #[test]
    fn a_folder_is_only_a_guess() {
        let home = tempfile::tempdir().unwrap();
        let day = home.path().join(".codex/sessions/2026/01/02");
        fs::create_dir_all(&day).unwrap();
        let write = |name: &str, source: &str, cwd: &str| {
            let first = format!("{{\"payload\":{{\"cwd\":\"{cwd}\",\"source\":{source}}}}}\n");
            fs::write(day.join(name), first).unwrap();
        };
        write("mine.jsonl", "\"cli\"", "/w");
        write("other.jsonl", "\"cli\"", "/elsewhere");
        write("side.jsonl", "{\"subagent\":\"review\"}", "/w");
        let ask = |turn| follow(home.path(), ["codex", "", "", "/w", "", "0", turn, "", "", "", "0", "1000", "0"]);
        let (kind, _, log, _) = ask("1");
        assert!(kind == "directory" && log.ends_with("/mine.jsonl"), "{kind} {log}");
        assert_eq!(ask("0").0, "new");
    }
}
