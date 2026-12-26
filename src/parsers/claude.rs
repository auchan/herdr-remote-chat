//! `~/.claude/projects/<project>/<session>.jsonl`

use super::tool::describe;
use super::{ChatMessage, MAX_TEXT, MAX_THINKING, Role, Transcript, clip_text, opt_string, str_at};
use serde_json::Value;

pub fn apply(out: &mut Transcript, id: u64, record: &Value) {
    let flag = |key: &str| record.get(key).and_then(Value::as_bool).unwrap_or(false);
    if flag("isMeta") || flag("isSidechain") || flag("isCompactSummary") {
        return;
    }
    let Some(content) = record.pointer("/message/content") else {
        return;
    };
    let timestamp = opt_string(record, "timestamp");
    match str_at(record, "type") {
        "user" => apply_user(out, ChatMessage::new(id, Role::User, timestamp), content),
        "assistant" => {
            let mut message = ChatMessage::new(id, Role::Assistant, timestamp);
            message.model = record
                .pointer("/message/model")
                .and_then(Value::as_str)
                .filter(|m| !m.starts_with('<'))
                .map(str::to_string);
            apply_assistant(out, message, content);
        }
        _ => {}
    }
}

fn apply_user(out: &mut Transcript, mut message: ChatMessage, content: &Value) {
    let mut texts = Vec::new();
    if let Some(text) = content.as_str() {
        texts.extend(clean_user_text(text));
    }
    for block in content.as_array().into_iter().flatten() {
        match str_at(block, "type") {
            "text" => texts.extend(clean_user_text(str_at(block, "text"))),
            "image" => message.images += 1,
            "tool_result" => {
                let is_error = block.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                out.finish_tool(str_at(block, "tool_use_id"), &result_text(block.get("content")), is_error);
            }
            _ => {}
        }
    }
    message.text = clip_text(texts.join("\n").trim(), MAX_TEXT);
    out.push(message);
}

fn apply_assistant(out: &mut Transcript, mut message: ChatMessage, content: &Value) {
    let mut texts = Vec::new();
    let mut thoughts = Vec::new();
    for block in content.as_array().into_iter().flatten() {
        match str_at(block, "type") {
            "text" => texts.push(str_at(block, "text")),
            "thinking" => thoughts.push(str_at(block, "thinking")),
            "tool_use" => message.tools.push(describe(
                str_at(block, "id"),
                str_at(block, "name"),
                block.get("input").unwrap_or(&Value::Null),
            )),
            _ => {}
        }
    }
    message.text = clip_text(texts.join("\n").trim(), MAX_TEXT);
    message.thinking = clip_text(thoughts.join("\n").trim(), MAX_THINKING);
    out.push(message);
}

fn result_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| match str_at(item, "type") {
                "image" => "[image]",
                _ => str_at(item, "text"),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// What the person typed, without the context Claude Code wraps around it.
pub fn clean_user_text(raw: &str) -> Option<String> {
    let mut text = raw.to_string();
    while let Some(start) = text.find("<system-reminder") {
        let end =
            text[start..].find("</system-reminder>").map_or(text.len(), |i| start + i + "</system-reminder>".len());
        text.replace_range(start..end, "");
    }
    let text = text.trim();

    if let Some(command) = between(text, "<command-name>", "</command-name>") {
        let args = between(text, "<command-args>", "</command-args>").unwrap_or("");
        return Some(format!("{} {}", command.trim(), args.trim()).trim().to_string());
    }
    if let Some(command) = between(text, "<bash-input>", "</bash-input>") {
        return Some(format!("! {}", command.trim()));
    }
    const INJECTED: [&str; 7] = [
        "<local-command",
        "<task-notification",
        "<bash-stdout",
        "<bash-stderr",
        "<agent-message",
        "[SYSTEM NOTIFICATION",
        "Another Claude session sent a message",
    ];
    if text.is_empty() || INJECTED.iter().any(|p| text.starts_with(p)) {
        return None;
    }
    Some(text.to_string())
}

fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let rest = text.strip_prefix(open).or_else(|| {
        // Only near the start: a message may legitimately quote these tags later on.
        text.find(open).filter(|i| *i < 200 && text.starts_with('<')).map(|i| &text[i + open.len()..])
    })?;
    rest.find(close).map(|end| &rest[..end])
}
