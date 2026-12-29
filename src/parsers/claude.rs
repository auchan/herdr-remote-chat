//! `~/.claude/projects/<project>/<session>.jsonl`

use super::tool::{describe, noted_diff};
use super::{ChatMessage, MAX_TEXT, MAX_THINKING, Role, Transcript, clip_text, opt_string, str_at};
use crate::controls::{Settings, mode_id};
use crate::pictures::Picture;
use serde_json::Value;

pub fn apply(out: &mut Transcript, id: u64, record: &Value) {
    let flag = |key: &str| record.get(key).and_then(Value::as_bool).unwrap_or(false);
    if flag("isMeta") || flag("isSidechain") || flag("isCompactSummary") {
        return;
    }
    note_settings(&mut out.settings, record);
    let timestamp = opt_string(record, "timestamp");
    // Written while the agent was working; other programs' messages come this way too.
    if let Some(queued) = record.get("attachment").filter(|a| str_at(a, "type") == "queued_command") {
        if queued.pointer("/origin/kind").is_some_and(|kind| kind == "human") {
            let prompt = queued.get("prompt").unwrap_or(&Value::Null);
            apply_user(out, ChatMessage::new(id, Role::User, timestamp), prompt);
        }
        return;
    }
    let Some(content) = record.pointer("/message/content") else {
        return;
    };
    match str_at(record, "type") {
        "user" => {
            // Before the result, which marks the message as changed.
            if let Some(diff) = record.get("toolUseResult").and_then(noted_diff) {
                let edit = content.as_array().into_iter().flatten().find(|b| str_at(b, "type") == "tool_result");
                out.note_diff(edit.map_or("", |b| str_at(b, "tool_use_id")), diff);
            }
            apply_user(out, ChatMessage::new(id, Role::User, timestamp), content);
        }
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

fn note_settings(now: &mut Settings, record: &Value) {
    if let Some(mode) = record.get("permissionMode").and_then(Value::as_str) {
        now.mode = Some(mode_id(mode).into());
    }
    if str_at(record, "subtype") == "compact_boundary" {
        now.used = None;
    }
    // What a command says is a message of its own or not, depending on the command.
    let message = record.get("message").unwrap_or(record);
    if str_at(record, "type") == "assistant" {
        let model = str_at(message, "model");
        if model.is_empty() || model.starts_with('<') {
            return;
        }
        now.model = Some(model.into());
        now.effort = opt_string(record, "effort").or(now.effort.take());
        if let Some(usage) = message.get("usage") {
            let count = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
            let used = count("input_tokens") + count("cache_read_input_tokens") + count("cache_creation_input_tokens");
            now.used = Some(used).filter(|n| *n > 0).or(now.used);
        }
        return;
    }
    // "Set model to `Sonnet 5.6` for this session only", "Set effort level to high (…"
    let said = str_at(message, "content").strip_prefix("<local-command-stdout>").unwrap_or("");
    if let Some(rest) = said.strip_prefix("Set model to ") {
        let name = rest.split(" for ").next().and_then(|r| r.split(" and ").next()).unwrap_or(rest);
        let name = name.split(['(', '<']).next().unwrap_or(name).trim().trim_matches('`');
        now.model = Some(name.into());
    }
    if let Some(level) = said.strip_prefix("Set effort level to ").and_then(|r| r.split_whitespace().next()) {
        now.effort = Some(level.trim_end_matches([':', '.']).into());
    }
}

/// Every picture in a record, in the order [`apply_user`] counts them.
pub fn pictures(record: &Value) -> Vec<Picture<'_>> {
    let content = record.pointer("/message/content").or_else(|| record.pointer("/attachment/prompt"));
    let blocks = content.and_then(Value::as_array).into_iter().flatten();
    blocks
        .flat_map(images_of)
        .map(|image| match image.pointer("/source/data").and_then(Value::as_str) {
            Some(data) if image.pointer("/source/type").is_some_and(|t| t == "base64") => Picture::Base64(data),
            _ => Picture::Elsewhere,
        })
        .collect()
}

/// A block that is an image, or the images in a tool's result.
fn images_of(block: &Value) -> Vec<&Value> {
    let is_image = |b: &&Value| str_at(b, "type") == "image";
    match str_at(block, "type") {
        "image" => vec![block],
        "tool_result" => {
            block.get("content").and_then(Value::as_array).into_iter().flatten().filter(is_image).collect()
        }
        _ => Vec::new(),
    }
}

fn apply_user(out: &mut Transcript, mut message: ChatMessage, content: &Value) {
    let mut texts = Vec::new();
    if let Some(text) = content.as_str() {
        texts.extend(clean_user_text(text));
    }
    let mut seen = 0;
    for block in content.as_array().into_iter().flatten() {
        let first = seen;
        seen += images_of(block).len();
        let images = (first..seen).map(|n| out.picture(message.id, n)).collect();
        match str_at(block, "type") {
            "text" => texts.extend(clean_user_text(str_at(block, "text"))),
            "image" => message.images.extend::<Vec<_>>(images),
            "tool_result" => {
                let is_error = block.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                out.finish_tool(str_at(block, "tool_use_id"), &result_text(block.get("content")), images, is_error);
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
        Some(Value::Array(items)) => {
            items.iter().map(|item| str_at(item, "text")).filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n")
        }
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
        // Settings, which show in the message box; most come from there.
        if args.trim().is_empty() && ["/model", "/effort", "/context"].contains(&command.trim()) {
            return None;
        }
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
