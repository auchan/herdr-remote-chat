//! `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl`

use super::tool::describe;
use super::{ChatMessage, MAX_TEXT, MAX_THINKING, Role, Transcript, clip_text, opt_string, str_at};
use crate::pictures::Picture;
use serde_json::{Map, Value};
use std::path::PathBuf;

pub fn apply(out: &mut Transcript, id: u64, record: &Value) {
    let timestamp = opt_string(record, "created_at");
    let content = str_at(record, "content");
    let images = || (0..pictures(record).len()).map(|n| out.picture(id, n)).collect::<Vec<_>>();
    match str_at(record, "type") {
        "USER_INPUT" => {
            let text = user_request(content);
            if text.starts_with("The following is a <SYSTEM_MESSAGE>") {
                return;
            }
            let mut message = ChatMessage::new(id, Role::User, timestamp);
            message.text = clip_text(text, MAX_TEXT);
            message.images = images();
            out.push(message);
        }
        "PLANNER_RESPONSE" => {
            let mut message = ChatMessage::new(id, Role::Assistant, timestamp);
            message.text = clip_text(content.trim(), MAX_TEXT);
            message.thinking = clip_text(str_at(record, "thinking").trim(), MAX_THINKING);
            message.model = opt_string(record, "model");
            out.settings.model = message.model.clone().or(out.settings.model.take());
            let count = |key: &str| record.get(key).and_then(Value::as_u64).unwrap_or(0);
            let used = count("input_tokens") + count("cache_read_tokens");
            out.settings.used = Some(used).filter(|n| *n > 0).or(out.settings.used);
            let calls = record.get("tool_calls").and_then(Value::as_array);
            for (i, call) in calls.into_iter().flatten().enumerate() {
                let args = call.get("arguments").or_else(|| call.get("args")).unwrap_or(&Value::Null);
                message.tools.push(describe(&format!("{id}-{i}"), str_at(call, "name"), &unquote(args)));
            }
            out.push(message);
        }
        "GENERIC" => {
            let exit_code = record.get("exit_code").and_then(Value::as_i64).unwrap_or(0);
            let body = without_times(content);
            let failed = str_at(record, "status") == "ERROR"
                || exit_code != 0
                || body.strip_prefix("Command exited with code ").is_some_and(|rest| !rest.starts_with("0."));
            let images = images();
            out.finish_next_tool(body, images, failed);
        }
        _ => {}
    }
}

/// Every picture in a record: attached, looked at, or drawn by the agent.
pub fn pictures(record: &Value) -> Vec<Picture<'_>> {
    let media = record.get("media").and_then(Value::as_array).into_iter().flatten();
    let attached: Vec<Picture> = media
        .filter(|m| str_at(m, "mime_type").starts_with("image/"))
        .map(|m| Picture::File(path_of(str_at(m, "uri"))))
        .collect();
    if !attached.is_empty() || str_at(record, "type") != "GENERIC" {
        return attached;
    }
    let drawn = str_at(record, "content").lines().filter_map(|l| l.strip_prefix("Generated image is saved at "));
    drawn.map(|path| Picture::File(path.trim().trim_end_matches('.').into())).collect()
}

/// A path as it is, or as `file:///C:/a%20b.png`.
fn path_of(uri: &str) -> PathBuf {
    let Some(path) = uri.strip_prefix("file://") else { return uri.into() };
    // Before a drive letter the slash is not part of the path.
    let path = path.strip_prefix('/').filter(|p| p.as_bytes().get(1) == Some(&b':')).unwrap_or(path);
    let mut bytes = Vec::with_capacity(path.len());
    let mut rest = path.as_bytes();
    while let [first, tail @ ..] = rest {
        let code = tail.get(..2).filter(|_| *first == b'%').and_then(|hex| std::str::from_utf8(hex).ok());
        match code.and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
            Some(byte) => {
                bytes.push(byte);
                rest = &tail[2..];
            }
            None => {
                bytes.push(*first);
                rest = tail;
            }
        }
    }
    String::from_utf8_lossy(&bytes).into_owned().into()
}

pub fn user_request(raw: &str) -> &str {
    let body = raw.split_once("<USER_REQUEST>").map_or(raw, |(_, rest)| rest);
    body.split_once("</USER_REQUEST>").map_or(body, |(text, _)| text).trim()
}

/// Drop the "Created At / Completed At" lines that open every result.
fn without_times(content: &str) -> &str {
    let mut rest = content;
    while rest.starts_with("Created At:") || rest.starts_with("Completed At:") {
        rest = rest.split_once('\n').map_or("", |(_, tail)| tail);
    }
    rest.trim_start()
}

/// Argument values are JSON encoded a second time: `{"Path": "\"a.rs\""}`.
fn unquote(args: &Value) -> Value {
    let Some(map) = args.as_object() else {
        return args.clone();
    };
    let decoded: Map<String, Value> = map
        .iter()
        .map(|(key, value)| {
            let inner = value.as_str().and_then(|s| serde_json::from_str(s).ok());
            (key.clone(), inner.unwrap_or_else(|| value.clone()))
        })
        .collect();
    Value::Object(decoded)
}
