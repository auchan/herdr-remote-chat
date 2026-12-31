use herdr_remote_chat::parsers::{
    ChatMessage, Provider, Role, SessionReader, claude::clean_user_text, clip_text, read_earlier,
};
use herdr_remote_chat::pictures;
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
fn pictures_named_in_an_answer_are_found() {
    let windows = |name: &str| pictures::place_of("F:/work", name, true);
    assert_eq!(windows("F:/a b/图.png").as_deref(), Some(r"F:\a b\图.png"));
    assert_eq!(windows("file:///F:/a.PNG").as_deref(), Some(r"F:\a.PNG"));
    assert_eq!(windows("shots/a.jpg").as_deref(), Some(r"F:\work\shots\a.jpg"));
    for bad in [
        r"\\host\a.png",
        "//host/a.png",
        "file://host/a.png/../../b.txt",
        r"\\?\F:\a.png",
        r"\a.png",
        "F:a.png",
        "a.txt:b.png",
        "a.txt",
    ] {
        assert_eq!(windows(bad), None, "{bad}");
    }
    assert_eq!(pictures::place_of(r"\\host\share", "a.png", true), None);
    let unix = |name: &str| pictures::place_of("/home/me", name, false);
    assert_eq!(unix("/tmp/a.png").as_deref(), Some("/tmp/a.png"));
    assert_eq!(unix("file:///tmp/a.png").as_deref(), Some("/tmp/a.png"));
    assert_eq!(unix("a.webp").as_deref(), Some("/home/me/a.webp"));
    assert_eq!(unix("/etc/passwd"), None);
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
fn claude_edits_show_where_in_the_file_they_were() {
    let edit = json!({"file_path":"a.rs","old_string":"1","new_string":"2"});
    let mut result = claude_result("e", "updated", false);
    result["toolUseResult"] = json!({"structuredPatch":[
        {"oldStart":7,"oldLines":2,"newStart":7,"newLines":2,"lines":[" a","-1","+2"]},
        {"oldStart":20,"oldLines":1,"newStart":20,"newLines":1,"lines":["-1","+2"]}]});
    let messages = parse(Provider::Claude, &[claude_tool("e", "Edit", edit), result]);
    let tool = &messages[0].tools[0];
    assert_eq!(tool.diff.as_deref(), Some("@@ -7,2 +7,2 @@\n a\n-1\n+2\n@@ -20,1 +20,1 @@\n-1\n+2"));
    assert_eq!(tool.output.as_deref(), Some("updated"));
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
fn a_log_written_anew_is_read_anew() {
    let user = |text: &str| json!({"type":"user","message":{"content":text}});
    let (_dir, path) = log(&[user("one"), user("two")]);
    let mut reader = SessionReader::open(Provider::Claude, &path).unwrap();
    let last = |r: &SessionReader| r.transcript().messages().last().unwrap().text.clone();
    let old = fs::read_to_string(&path).unwrap();
    let write = |text: &str, later: u64| {
        fs::write(&path, text).unwrap();
        let at = std::time::SystemTime::now() + std::time::Duration::from_secs(later);
        OpenOptions::new().write(true).open(&path).unwrap().set_modified(at).unwrap();
    };

    let epoch = reader.epoch().to_string();
    write(&old, 5); // only touched
    reader.poll().unwrap();
    assert_eq!(reader.epoch(), epoch);
    append(&path, &format!("{}\n", user(&"x".repeat(2000))));
    reader.poll().unwrap();
    let long = fs::read_to_string(&path).unwrap();
    write(&long, 6);
    reader.poll().unwrap();
    assert_eq!(reader.epoch(), epoch, "read in two parts, and still the same");
    write(&long.replace("one", "1st"), 7); // its end is as before
    reader.poll().unwrap();
    assert_eq!(reader.transcript().messages()[0].text, "1st");
    write(&old, 8);
    reader.poll().unwrap();
    let epoch = reader.epoch().to_string();
    write(&old.replace("two", "new"), 10); // as long as before
    reader.poll().unwrap();
    assert_eq!(last(&reader), "new");
    assert_ne!(reader.epoch(), epoch);
    let epoch = reader.epoch().to_string();
    write(&format!("{}{}\n", old.replace("two", "six"), user("ten")), 15); // and longer
    reader.poll().unwrap();
    assert_eq!((reader.transcript().messages().len(), last(&reader)), (3, "ten".into()));
    assert_ne!(reader.epoch(), epoch);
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

#[test]
fn pictures_are_found_again_by_their_ids() {
    let png = |shade: u8, side: u32| {
        let mut data = Vec::new();
        let picture = image::RgbImage::from_fn(side, side, |x, y| image::Rgb([shade, (x * y) as u8, (x ^ y) as u8]));
        picture.write_to(&mut std::io::Cursor::new(&mut data), image::ImageFormat::Png).unwrap();
        data
    };
    let text = |data: &[u8]| base64::Engine::encode(&base64::engine::general_purpose::STANDARD, data);
    let (one, two, three) = (png(1, 8), png(2, 8), png(3, 8));

    let claude =
        |data: &[u8]| json!({"type":"image","source":{"type":"base64","media_type":"image/png","data":text(data)}});
    let (_dir, path) = log(&[
        claude_tool("a", "Read", json!({"file_path":"p0.png"})),
        json!({"type":"user","message":{"content":[
            {"type":"text","text":"看这个"}, claude(&one),
            {"type":"tool_result","tool_use_id":"a","content":[claude(&two)]}]}}),
        json!({"type":"attachment","attachment":{"type":"queued_command","origin":{"kind":"human"},"prompt":[{"type":"text","text":"还有"},claude(&three)]}}),
        json!({"type":"attachment","attachment":{"type":"queued_command","origin":{"kind":"peer"},"prompt":"not typed here"}}),
    ]);
    let reader = SessionReader::open(Provider::Claude, &path).unwrap();
    let [tool, asked, queued] = reader.transcript().messages() else { panic!("three messages") };
    let load = |id: &String| pictures::load(Provider::Claude, &path, id);
    assert_eq!((asked.text.as_str(), queued.text.as_str()), ("看这个", "还有"));
    assert_eq!(load(&asked.images[0]), Some(one.clone()));
    assert_eq!((load(&tool.tools[0].images[0]), tool.tools[0].output.as_deref()), (Some(two.clone()), Some("")));
    assert_eq!(load(&queued.images[0]), Some(three));
    // Neither another log's nor past the end.
    assert_eq!(load(&asked.images[0].replacen('-', "0-", 1)), None);
    assert_eq!(load(&format!("{}9", asked.images[0])), None);

    let url = format!("data:image/png;base64,{}", text(&one));
    let (_dir, path) = log(&[json!({"type":"response_item","payload":{"type":"message","role":"user","content":[
        {"type":"input_text","text":"\n# Files mentioned by the user:\n\n## a.png: C:/a.png\n\n## My request:\n这是什么\n"},
        {"type":"input_text","text":"<image name=[Image #1] path=\"a.png\">"},
        {"type":"input_image","image_url":url},
        {"type":"input_text","text":"</image>"}]}})]);
    let messages = SessionReader::open(Provider::Codex, &path).unwrap().transcript().messages().to_vec();
    assert_eq!(messages[0].text, "这是什么");
    assert_eq!(pictures::load(Provider::Codex, &path, &messages[0].images[0]), Some(one.clone()));
}

#[test]
fn antigravity_pictures_stay_within_the_conversation() {
    let dir = tempdir().unwrap();
    let brain = dir.path().join("brain/one");
    fs::create_dir_all(brain.join(".system_generated/logs")).unwrap();
    fs::write(brain.join("a b.png"), "inside").unwrap();
    fs::write(dir.path().join("secret.png"), "outside").unwrap();
    let path = brain.join(".system_generated/logs/transcript.jsonl");
    let slashes = |p: PathBuf| p.to_str().unwrap().replace('\\', "/");
    let inside = slashes(brain.join("a b.png"));
    let uri = format!("file:///{}", inside.trim_start_matches('/').replace(' ', "%20"));
    let media = |uri: &str| json!({"mime_type":"image/png","uri":uri});
    let records = [
        json!({"type":"USER_INPUT","content":"看","media":[media(&inside), media(&uri),
            media(&slashes(dir.path().join("secret.png"))), media(&format!("{}/../../secret.png", slashes(brain.clone())))]}),
        json!({"type":"PLANNER_RESPONSE","tool_calls":[{"name":"generate_image","args":{}}]}),
        json!({"type":"GENERIC","content":format!("Created At: 1\nGenerated image is saved at {}.", brain.join("a b.png").display())}),
    ];
    fs::write(&path, records.iter().map(|r| format!("{r}\n")).collect::<String>()).unwrap();
    let reader = SessionReader::open(Provider::Antigravity, &path).unwrap();
    let messages = reader.transcript().messages();
    let load = |id: &String| pictures::load(Provider::Antigravity, &path, id);
    let found: Vec<_> = messages[0].images.iter().map(load).collect();
    assert_eq!(found, [Some(b"inside".to_vec()), Some(b"inside".to_vec()), None, None]);
    assert_eq!(load(&messages[1].tools[0].images[0]), Some(b"inside".to_vec()));
}

#[test]
fn thumbnails_are_small_and_only_pictures_are_served() {
    let mut data = Vec::new();
    let noise =
        image::RgbImage::from_fn(1200, 600, |x, y| image::Rgb([((x * 7) ^ (y * 13)) as u8, (x * y) as u8, y as u8]));
    noise.write_to(&mut std::io::Cursor::new(&mut data), image::ImageFormat::Png).unwrap();
    let small = pictures::thumbnail(data.clone());
    assert!(small.len() < data.len());
    let shape = image::load_from_memory(&small).unwrap();
    assert_eq!((shape.width(), shape.height(), pictures::mime_of(&small)), (480, 240, Some("image/jpeg")));
    assert_eq!(pictures::mime_of(b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"), None);
    assert_eq!(pictures::mime_of(b"<html>"), None);
}

#[test]
fn pi_sessions_are_read() {
    let said =
        |role: &str, content: serde_json::Value| json!({"type":"message","message":{"role":role,"content":content}});
    let png = "iVBORw0KGgo=";
    let records = [
        json!({"type":"session","version":3,"id":"s","cwd":"/work"}),
        json!({"type":"model_change","provider":"openai-codex","modelId":"gpt-6-astra"}),
        json!({"type":"thinking_level_change","thinkingLevel":"low"}),
        said("system", json!("hidden")),
        said("user", json!([{"type":"text","text":"看图"},{"type":"image","data":png,"mimeType":"image/png"}])),
        json!({"type":"message","message":{"role":"assistant","model":"gpt-6-astra","stopReason":"toolUse","usage":{"totalTokens":1200},"content":[
            {"type":"thinking","thinking":"想一下"},
            {"type":"toolCall","id":"a","name":"edit","arguments":{"path":"a.rs","edits":[{"oldText":"one","newText":"two"}]}},
            {"type":"toolCall","id":"b","name":"write","arguments":{"path":"b.rs","content":"new"}},
            {"type":"toolCall","id":"c","name":"bash","arguments":{"command":"ls"}}]}}),
        json!({"type":"message","message":{"role":"toolResult","toolCallId":"c","isError":true,"content":[{"type":"text","text":"no"}]}}),
        json!({"type":"message","message":{"role":"assistant","stopReason":"error","errorMessage":"WebSocket error","content":[]}}),
        said("user", json!("<skill name=\"tidy\" location=\"/s\">\nlong\n</skill>\n\nsrc")),
    ];
    let (_dir, path) = log(&records);
    let reader = SessionReader::open(Provider::Pi, &path).unwrap();
    let settings = &reader.transcript().settings;
    assert_eq!(
        (settings.model.as_deref(), settings.effort.as_deref()),
        (Some("openai-codex/gpt-6-astra"), Some("low"))
    );
    assert_eq!(settings.used, Some(1200));
    let messages = reader.transcript().messages();
    let texts: Vec<&str> = messages.iter().map(|m| m.text.as_str()).collect();
    assert_eq!(texts, ["看图", "", "Error: WebSocket error", "/skill:tidy src"]);
    assert!(pictures::load(Provider::Pi, &path, &messages[0].images[0]).is_some());
    let tools: Vec<_> = messages[1].tools.iter().map(|t| (t.kind, t.target.as_str(), t.diff.as_deref())).collect();
    assert_eq!(
        tools,
        [
            ("edit", "a.rs", Some("-one\n+two")),
            ("edit", "b.rs", Some("@@ -0,0 +1,1 @@\n+new")),
            ("command", "ls", None)
        ]
    );
    assert!(messages[1].tools[2].is_error && messages[1].thinking == "想一下");
}

#[test]
fn what_a_reader_lets_go_of_is_read_from_the_log() {
    let filler = "x".repeat(60_000);
    let mut records = Vec::new();
    for n in 0..300 {
        records.push(json!({"type":"user","message":{"content":format!("{n}")}}));
        records.push(claude_tool(&format!("t{n}"), "Bash", json!({"command":"ls"})));
        let result = json!([{"type":"tool_result","tool_use_id":format!("t{n}"),"content":"done"}]);
        records.push(json!({"type":"user","message":{"content":result},"filler":filler}));
    }
    let (_dir, path) = log(&records);
    let reader = SessionReader::open(Provider::Claude, &path).unwrap();
    assert!(reader.truncated());
    let mut all = reader.transcript().messages().to_vec();
    let mut more = true;
    while more {
        // Also from between a call and its result.
        let before = all[usize::from(all.len() % 2 == 0)].id;
        all.retain(|m| m.id >= before);
        let page;
        (page, more) = read_earlier(Provider::Claude, &path, before, 0, 51).unwrap();
        assert!(!page.is_empty() && page.len() <= 51);
        all.splice(0..0, page);
    }
    let whole: Vec<_> = all.iter().filter(|m| m.role == Role::User).map(|m| m.text.clone()).collect();
    assert_eq!(whole, (0..300).map(|n| n.to_string()).collect::<Vec<_>>());
    assert_eq!(all.len(), 600);
    assert!(all.iter().flat_map(|m| &m.tools).all(|t| t.output.as_deref() == Some("done")));
}
