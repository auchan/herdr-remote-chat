//! `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl`

use super::tool::describe;
use super::{ChatMessage, MAX_TEXT, MAX_THINKING, Role, Transcript, clip_text, opt_string, str_at};
use serde_json::{Map, Value};

pub fn apply(out: &mut Transcript, id: u64, record: &Value) {
    let timestamp = opt_string(record, "created_at");
    let content = str_at(record, "content");
    match str_at(record, "type") {
        "USER_INPUT" => {
            let text = user_request(content);
            if text.starts_with("The following is a <SYSTEM_MESSAGE>") {
                return;
            }
            let mut message = ChatMessage::new(id, Role::User, timestamp);
            message.text = clip_text(text, MAX_TEXT);
            out.push(message);
        }
        "PLANNER_RESPONSE" => {
            let mut message = ChatMessage::new(id, Role::Assistant, timestamp);
            message.text = clip_text(content.trim(), MAX_TEXT);
            message.thinking = clip_text(str_at(record, "thinking").trim(), MAX_THINKING);
            message.model = opt_string(record, "model");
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
            out.finish_next_tool(body, failed);
        }
        _ => {}
    }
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
