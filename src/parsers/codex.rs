//! `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`

use super::tool::describe;
use super::{ChatMessage, MAX_TEXT, MAX_THINKING, Role, Transcript, clip_text, opt_string, str_at};
use crate::controls::Settings;
use crate::pictures::Picture;
use serde_json::Value;

pub fn apply(out: &mut Transcript, id: u64, record: &Value) {
    note_settings(&mut out.settings, record);
    if str_at(record, "type") != "response_item" {
        return;
    }
    let Some(item) = record.get("payload") else {
        return;
    };
    let timestamp = opt_string(record, "timestamp");
    let call_id = || match str_at(item, "call_id") {
        "" => str_at(item, "id"),
        call_id => call_id,
    };
    let images = || (0..pictures(record).len()).map(|n| out.picture(id, n)).collect::<Vec<_>>();
    match str_at(item, "type") {
        "message" => {
            let role = match str_at(item, "role") {
                "user" => Role::User,
                "assistant" => Role::Assistant,
                _ => return,
            };
            let blocks = item.get("content").and_then(Value::as_array);
            let mut message = ChatMessage::new(id, role, timestamp);
            message.images = images();
            let mut texts = Vec::new();
            for block in blocks.into_iter().flatten() {
                match str_at(block, "type") {
                    "input_text" | "output_text" | "text" => {
                        let text = str_at(block, "text");
                        if role == Role::Assistant {
                            texts.push(text);
                        } else if !is_injected(text) {
                            texts.push(without_attachments(text));
                        }
                    }
                    _ => {}
                }
            }
            message.text = clip_text(texts.join("\n").trim(), MAX_TEXT);
            out.push(message);
        }
        "reasoning" => {
            let summary = item.get("summary").and_then(Value::as_array);
            let parts: Vec<&str> = summary.into_iter().flatten().map(|s| str_at(s, "text")).collect();
            let mut message = ChatMessage::new(id, Role::Assistant, timestamp);
            message.thinking = clip_text(parts.join("\n\n").trim(), MAX_THINKING);
            out.push(message);
        }
        "function_call" | "custom_tool_call" => {
            let input = item.get("arguments").or_else(|| item.get("input")).unwrap_or(&Value::Null);
            let mut message = ChatMessage::new(id, Role::Assistant, timestamp);
            message.tools.push(describe(call_id(), str_at(item, "name"), input));
            out.push(message);
        }
        "function_call_output" | "custom_tool_call_output" => {
            let (text, is_error) = output_text(item.get("output"));
            let images = images();
            out.finish_tool(call_id(), &text, images, is_error);
        }
        _ => {}
    }
}

/// Every picture in a record.
pub fn pictures(record: &Value) -> Vec<Picture<'_>> {
    let content = record.pointer("/payload/content").or_else(|| record.pointer("/payload/output"));
    let blocks = content.and_then(Value::as_array).into_iter().flatten();
    blocks
        .filter(|b| str_at(b, "type") == "input_image")
        .map(|b| match str_at(b, "image_url").split_once(";base64,") {
            Some((head, data)) if head.starts_with("data:") => Picture::Base64(data),
            _ => Picture::Elsewhere,
        })
        .collect()
}

/// Codex lists attached files ahead of what the person wrote.
fn without_attachments(text: &str) -> &str {
    if !text.trim_start().starts_with("# Files mentioned by the user:") {
        return text;
    }
    let request = text.split_once("\n## My request").and_then(|(_, rest)| rest.split_once(":\n"));
    request.map_or(text, |(_, request)| request)
}

fn is_injected(text: &str) -> bool {
    const INJECTED: [&str; 11] = [
        "<environment_context",
        "<permissions",
        "<agents",
        "<skills_instructions",
        "<user_instructions",
        "<turn_aborted",
        "<subagent_notification",
        "# AGENTS.md instructions",
        "<recommended_plugins",
        // Around each picture.
        "<image name=",
        "</image>",
    ];
    let text = text.trim_start();
    INJECTED.iter().any(|p| text.get(..p.len()).is_some_and(|head| head.eq_ignore_ascii_case(p)))
}

fn output_text(output: Option<&Value>) -> (String, bool) {
    let joined = match output {
        Some(Value::String(s)) => match serde_json::from_str::<Value>(s) {
            Ok(v) if v.get("output").is_some_and(Value::is_string) => {
                let code = v.pointer("/metadata/exit_code").and_then(Value::as_i64).unwrap_or(0);
                return (str_at(&v, "output").to_string(), code != 0);
            }
            _ => s.clone(),
        },
        Some(Value::Array(items)) => {
            items.iter().map(|i| str_at(i, "text")).filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n")
        }
        Some(other) => other.to_string(),
        None => String::new(),
    };
    let is_error = joined.starts_with("Script failed");
    // Codex reports run time first; the program's own output follows.
    let body = match joined.split_once("Output:\n") {
        Some((head, rest)) if head.starts_with("Script ") => rest.trim_start().to_string(),
        _ => joined,
    };
    (body, is_error)
}

fn note_settings(now: &mut Settings, record: &Value) {
    let Some(payload) = record.get("payload") else { return };
    let settings = match (str_at(record, "type"), str_at(payload, "type")) {
        ("turn_context", _) => payload,
        ("event_msg", "thread_settings_applied") => payload.get("thread_settings").unwrap_or(&Value::Null),
        ("event_msg", "token_count") => {
            let count = |path: &str| payload.pointer(path).and_then(Value::as_u64);
            now.used = count("/info/last_token_usage/total_tokens").or(now.used);
            now.window = count("/info/model_context_window").or(now.window);
            return;
        }
        _ => return,
    };
    now.model = opt_string(settings, "model").or(now.model.take());
    let effort = opt_string(settings, "effort").or_else(|| opt_string(settings, "reasoning_effort"));
    now.effort = effort.or(now.effort.take());
    let mode = match settings.pointer("/active_permission_profile/id").and_then(Value::as_str) {
        Some(":danger-full-access" | ":full-access") => "full",
        Some(":read-only") => "read",
        Some(":workspace") if str_at(settings, "approvals_reviewer") == "user" => "ask",
        Some(":workspace") => "auto",
        _ => return,
    };
    now.mode = Some(mode.into());
}
