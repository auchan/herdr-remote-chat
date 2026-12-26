use herdr_remote_chat::parsers::{ChatMessage, Provider, Role, SessionReader, claude::clean_user_text, clip_text};
use serde_json::json;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use tempfile::{TempDir, tempdir};

fn log(records: &[serde_json::Value]) -> (TempDir, PathBuf) {
    let dir = tempdir().unwrap();
    let path = dir.path().join("log.jsonl");
    fs::write(&path, records.iter().map(|r| format!("{r}\n")).collect::<String>()).unwrap();
    (dir, path)
}

fn parse(provider: Provider, records: &[serde_json::Value]) -> Vec<ChatMessage> {
    let (_dir, path) = log(records);
    SessionReader::open(provider, &path).unwrap().transcript().messages().to_vec()
}

fn append(path: &PathBuf, text: &str) {
    OpenOptions::new().append(true).open(path).unwrap().write_all(text.as_bytes()).unwrap();
}

fn claude_tool(id: &str, name: &str, input: serde_json::Value) -> serde_json::Value {
    json!({"type":"assistant","message":{"model":"claude-x","content":[{"type":"tool_use","id":id,"name":name,"input":input}]}})
}

fn claude_result(id: &str, content: &str, is_error: bool) -> serde_json::Value {
    json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":id,"content":content,"is_error":is_error}]}})
}

#[test]
fn claude_parallel_tool_results_all_reach_their_calls() {
    let messages = parse(
        Provider::Claude,
        &[
            json!({"type":"user","isMeta":true,"message":{"content":"hidden"}}),
            json!({"type":"user","message":{"content":"检查状态"}}),
            json!({"type":"assistant","message":{"content":[{"type":"thinking","thinking":"先看 git"}]}}),
            claude_tool("a", "Bash", json!({"command":"git status"})),
            claude_tool("b", "Read", json!({"file_path":"src/main.rs"})),
            claude_result("a", "clean", false),
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"干净。"}]}}),
            // Late, together with text the user typed meanwhile.
            json!({"type":"user","message":{"content":[
                {"type":"tool_result","tool_use_id":"b","content":[{"type":"text","text":"not found"}],"is_error":true},
                {"type":"text","text":"继续"}]}}),
        ],
    );
    let texts: Vec<&str> = messages.iter().map(|m| m.text.as_str()).collect();
    assert_eq!(texts, ["检查状态", "", "", "", "干净。", "继续"]);
    assert_eq!(messages[1].thinking, "先看 git");
    let (a, b) = (&messages[2].tools[0], &messages[3].tools[0]);
    assert_eq!(
        (a.kind, a.target.as_str(), a.output.as_deref(), a.is_error),
        ("command", "git status", Some("clean"), false)
    );
    assert_eq!(
        (b.kind, b.target.as_str(), b.output.as_deref(), b.is_error),
        ("read", "src/main.rs", Some("not found"), true)
    );
}

#[test]
fn claude_user_text_drops_injected_context() {
    assert_eq!(clean_user_text("<system-reminder>\nx\n</system-reminder>\n你好").as_deref(), Some("你好"));
    assert_eq!(clean_user_text("<system-reminder>only</system-reminder>"), None);
    assert_eq!(clean_user_text("<task-notification>done</task-notification>"), None);
    assert_eq!(
        clean_user_text("<command-name>/model</command-name>\n<command-args>opus</command-args>").as_deref(),
        Some("/model opus")
    );
    assert_eq!(
        clean_user_text("说说 <command-name>x</command-name>").as_deref(),
        Some("说说 <command-name>x</command-name>")
    );
}

#[test]
fn claude_edits_become_diffs() {
    let edit = json!({"file_path":"a.rs","old_string":"fn a() {\n  1\n}","new_string":"fn a() {\n  2\n}"});
    let messages = parse(Provider::Claude, &[claude_tool("e", "Edit", edit)]);
    let tool = &messages[0].tools[0];
    assert_eq!((tool.kind, tool.target.as_str()), ("edit", "a.rs"));
    assert_eq!(tool.diff.as_deref(), Some(" fn a() {\n-  1\n+  2\n }"));
}

#[test]
fn codex_pairs_results_and_hides_injected_context() {
    let item = |payload: serde_json::Value| json!({"type":"response_item","payload":payload});
    let messages = parse(
        Provider::Codex,
        &[
            item(
                json!({"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>x</environment_context>"}]}),
            ),
            item(json!({"type":"message","role":"user","content":[{"type":"input_text","text":"修复构建"}]})),
            item(json!({"type":"function_call","call_id":"1","name":"shell","arguments":"{\"cmd\":\"cargo check\"}"})),
            item(
                json!({"type":"custom_tool_call","call_id":"2","name":"exec","input":"await eval(load('c'))(`rg -n foo src`)"}),
            ),
            item(
                json!({"type":"custom_tool_call","call_id":"3","name":"exec","input":"apply(\"*** Begin Patch\\n*** Update File: a.py\\n-x\\n+y\\n*** End Patch\")"}),
            ),
            item(json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"好了"}]})),
            item(
                json!({"type":"function_call_output","call_id":"1","output":"{\"output\":\"error\",\"metadata\":{\"exit_code\":101}}"}),
            ),
            item(
                json!({"type":"custom_tool_call_output","call_id":"2","output":[{"type":"input_text","text":"Script completed\nWall time 0.4 seconds\nOutput:\n"},{"type":"input_text","text":"src/a.rs:1"}]}),
            ),
        ],
    );
    assert_eq!(messages[0].text, "修复构建");
    let tool = |i: usize| &messages[i].tools[0];
    assert_eq!(
        (tool(1).target.as_str(), tool(1).output.as_deref(), tool(1).is_error),
        ("cargo check", Some("error"), true)
    );
    assert_eq!((tool(2).target.as_str(), tool(2).output.as_deref()), ("rg -n foo src", Some("src/a.rs:1")));
    assert_eq!((tool(3).kind, tool(3).target.as_str()), ("edit", "a.py"));
    assert_eq!(messages[4].text, "好了");
}

#[test]
fn antigravity_results_follow_call_order() {
    let messages = parse(
        Provider::Antigravity,
        &[
            json!({"type":"USER_INPUT","content":"<USER_REQUEST>\n用 rust 实现\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>"}),
            json!({"type":"PLANNER_RESPONSE","tool_calls":[
                {"name":"edit_file","args":{"Path":"\"a.rs\"","Target":"\"old\"","Replacement":"\"new\""}},
                {"name":"run_command","args":{"CommandLine":"\"cargo test\""}}]}),
            json!({"type":"GENERIC","status":"DONE","content":"Created At: 1\nCompleted At: 2\nMade 1 replacement"}),
            json!({"type":"SYSTEM_MESSAGE","content":"x"}),
            json!({"type":"GENERIC","status":"DONE","content":"Created At: 1\nCompleted At: 2\nCommand exited with code 101.\n\nCommand output:\nfailed"}),
            json!({"type":"USER_INPUT","content":"The following is a <SYSTEM_MESSAGE> not sent by the user."}),
        ],
    );
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0].text, "用 rust 实现");
    let [edit, run] = &messages[1].tools[..] else { panic!("two tools") };
    assert_eq!(
        (edit.target.as_str(), edit.diff.as_deref(), edit.output.as_deref()),
        ("a.rs", Some("-old\n+new"), Some("Made 1 replacement"))
    );
    assert_eq!((run.target.as_str(), run.is_error), ("cargo test", true));
}

#[test]
fn reader_follows_appends_and_survives_partial_lines() {
    let user = |text: &str| json!({"type":"user","message":{"content":text}}).to_string();
    let (_dir, path) = log(&[claude_tool("a", "Bash", json!({"command":"ls"}))]);
    let mut reader = SessionReader::open(Provider::Claude, &path).unwrap();
    let (epoch, rev) = (reader.epoch().to_string(), reader.transcript().rev());

    let line = user("第二条");
    // Cut inside a multi-byte character.
    let cut = line.find('第').unwrap() + 1;
    let mut file = OpenOptions::new().append(true).open(&path).unwrap();
    file.write_all(&line.as_bytes()[..cut]).unwrap();
    reader.poll().unwrap();
    assert_eq!(reader.transcript().rev(), rev);

    file.write_all(&line.as_bytes()[cut..]).unwrap();
    append(&path, &format!("\n{}\n", claude_result("a", "ok", false)));
    reader.poll().unwrap();
    let messages = reader.transcript().messages();
    assert_eq!(messages[1].text, "第二条");
    assert_eq!(messages[0].tools[0].output.as_deref(), Some("ok"));
    assert!(messages.iter().all(|m| m.rev > rev), "both the new and the updated message are newer");
    assert_eq!(reader.epoch(), epoch);

    fs::write(&path, format!("{}\n", user("重写"))).unwrap();
    reader.poll().unwrap();
    assert_ne!(reader.epoch(), epoch);
    assert_eq!(reader.transcript().messages().len(), 1);
}

#[test]
fn reader_widens_its_window_past_huge_records() {
    let blob = "x".repeat(1_500_000);
    let mut records = vec![json!({"type":"user","message":{"content":"很早的消息"}})];
    records.push(json!({"type":"attachment","data":blob}));
    records.push(json!({"type":"user","message":{"content":"最新的消息"}}));
    let messages = parse(Provider::Claude, &records);
    assert_eq!(messages.len(), 2);
}

#[test]
fn messages_have_stable_ids_and_roles() {
    let (_dir, path) = log(&[json!({"type":"user","message":{"content":"a"}}), claude_tool("t", "Bash", json!({}))]);
    let ids = || -> Vec<(u64, Role)> {
        let reader = SessionReader::open(Provider::Claude, &path).unwrap();
        reader.transcript().messages().iter().map(|m| (m.id, m.role)).collect()
    };
    assert_eq!(ids(), ids());
    assert_eq!(ids()[0], (0, Role::User));
}

#[test]
fn herdr_message_tags_are_removed() {
    let user = |text: &str| json!({"type":"user","message":{"content":text}});
    let messages = parse(Provider::Claude, &[user("<hc from=\"t3\">做完了</hc>"), user("<hcx>a</hc>")]);
    assert_eq!(messages[0].text, "做完了");
    assert_eq!(messages[1].text, "<hcx>a</hc>");
}

#[test]
fn clipping_respects_characters() {
    assert_eq!(clip_text("你好", 4), "你好");
    assert!(clip_text("你好世界和平", 4).starts_with("你好世界\n"));
}
