//! `~/.pi/agent/sessions/--<folder>--/<time>_<session>.jsonl`

use super::tool::describe;
use super::{ChatMessage, MAX_TEXT, MAX_THINKING, Role, Transcript, clip_text, opt_string, str_at};
use crate::pictures::Picture;
use serde_json::Value;

pub fn apply(out: &mut Transcript, id: u64, record: &Value) {
    match str_at(record, "type") {
        "model_change" => {
            out.settings.model = Some(format!("{}/{}", str_at(record, "provider"), str_at(record, "modelId")));
        }
        "thinking_level_change" => out.settings.effort = opt_string(record, "thinkingLevel"),
        // How much is left is only known after the next answer.
        "compaction" => out.settings.used = None,
        "message" => apply_message(out, id, opt_string(record, "timestamp"), &record["message"]),
        _ => {}
    }
}

fn apply_message(out: &mut Transcript, id: u64, timestamp: Option<String>, message: &Value) {
    let content = &message["content"];
    let images = |out: &Transcript| (0..images_of(content).count()).map(|n| out.picture(id, n)).collect::<Vec<_>>();
    match str_at(message, "role") {
        "user" => {
            let mut said = ChatMessage::new(id, Role::User, timestamp);
            said.text = clip_text(&as_typed(&texts(content, "text")), MAX_TEXT);
            said.images = images(out);
            out.push(said);
        }
        "bashExecution" => {
            let mut said = ChatMessage::new(id, Role::User, timestamp);
            said.text = format!("! {}", str_at(message, "command"));
            out.push(said);
        }
        "assistant" => {
            let mut said = ChatMessage::new(id, Role::Assistant, timestamp);
            said.model = opt_string(message, "model");
            said.text = clip_text(&texts(content, "text"), MAX_TEXT);
            said.thinking = clip_text(&texts(content, "thinking"), MAX_THINKING);
            let calls = blocks(content).filter(|b| str_at(b, "type") == "toolCall");
            said.tools = calls.map(|b| describe(str_at(b, "id"), str_at(b, "name"), &b["arguments"])).collect();
            let failed = str_at(message, "stopReason") == "error";
            if failed && said.text.is_empty() {
                said.text = format!("Error: {}", clip_text(str_at(message, "errorMessage"), MAX_TEXT));
            }
            let used = message.pointer("/usage/totalTokens").and_then(Value::as_u64);
            out.settings.used = used.filter(|n| *n > 0).or(out.settings.used);
            out.push(said);
        }
        "toolResult" => {
            let is_error = message["isError"].as_bool().unwrap_or(false);
            out.finish_tool(str_at(message, "toolCallId"), &texts(content, "text"), images(out), is_error);
        }
        _ => {}
    }
}

fn blocks(content: &Value) -> impl Iterator<Item = &Value> {
    content.as_array().into_iter().flatten()
}

fn images_of(content: &Value) -> impl Iterator<Item = &Value> {
    blocks(content).filter(|b| str_at(b, "type") == "image")
}

fn texts(content: &Value, kind: &str) -> String {
    if let Some(text) = content.as_str() {
        return text.trim().to_string();
    }
    let parts = blocks(content).filter(|b| str_at(b, "type") == kind).map(|b| str_at(b, kind));
    parts.collect::<Vec<_>>().join("\n").trim().to_string()
}

/// Pi writes a skill's whole text in place of "/skill:name what to do".
fn as_typed(text: &str) -> String {
    let skill = text.strip_prefix("<skill name=\"").and_then(|rest| {
        let (name, rest) = rest.split_once('"')?;
        let (_, asked) = rest.split_once("\n</skill>")?;
        Some(format!("/skill:{name} {}", asked.trim()).trim().to_string())
    });
    skill.unwrap_or_else(|| text.to_string())
}

/// What a session is called: its latest name, or else its first message.
pub fn title(records: impl Iterator<Item = Value>) -> (Option<String>, Option<String>) {
    let (mut name, mut first) = (None, None);
    for record in records {
        match str_at(&record, "type") {
            "session_info" => name = opt_string(&record, "name").filter(|n| !n.trim().is_empty()),
            "message" if first.is_none() && record["message"]["role"] == "user" => {
                first = Some(as_typed(&texts(&record["message"]["content"], "text")));
            }
            _ => {}
        }
    }
    (name, first)
}

/// Every picture in a record, in the order [`apply_message`] counts them.
pub fn pictures(record: &Value) -> Vec<Picture<'_>> {
    images_of(&record["message"]["content"])
        .map(|image| image["data"].as_str().map_or(Picture::Elsewhere, Picture::Base64))
        .collect()
}
