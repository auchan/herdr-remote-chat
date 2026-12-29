//! Turns each provider's tool arguments into something a person can read at a glance.

use super::{ToolCall, clip_text};
use serde_json::Value;

const MAX_INPUT: usize = 3_000;
const MAX_DIFF_LINES: usize = 240;
const CONTEXT_LINES: usize = 2;

pub fn describe(id: &str, name: &str, input: &Value) -> ToolCall {
    // Codex passes function arguments as JSON text and code-mode calls as plain source.
    let parsed = input.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok());
    let args = parsed.as_ref().filter(|v| v.is_object()).unwrap_or(input);

    let diff = diff_of(args);
    let kind = if diff.is_some() { "edit" } else { kind_of(name) };
    let target = target_of(args, diff.as_deref());
    let input = match args {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    };
    ToolCall {
        id: id.to_string(),
        name: if name.is_empty() { "tool".into() } else { name.to_string() },
        kind,
        target: clip_text(&target, 600),
        input: clip_text(&input, MAX_INPUT),
        diff: diff.map(|d| clip_lines(&d)),
        output: None,
        images: Vec::new(),
        is_error: false,
    }
}

fn kind_of(name: &str) -> &'static str {
    match name.to_ascii_lowercase().as_str() {
        "bash" | "powershell" | "shell" | "exec" | "exec_command" | "run_command" | "local_shell" => "command",
        "read" | "read_file" | "view_file" | "view_image" | "notebookread" => "read",
        "edit" | "multiedit" | "write" | "notebookedit" | "edit_file" | "write_file" | "apply_patch" => "edit",
        "grep" | "glob" | "ls" | "list_dir" | "grep_search" | "find" | "find_by_name" | "toolsearch" => "search",
        "websearch" | "webfetch" | "search_web" | "web_search" | "read_url_content" => "web",
        "agent" | "task" | "spawn_agent" => "agent",
        "todowrite" | "update_plan" | "update_steps" | "taskcreate" | "taskupdate" => "plan",
        _ => "other",
    }
}

fn target_of(args: &Value, diff: Option<&str>) -> String {
    const KEYS: [&str; 19] = [
        "command",
        "CommandLine",
        "cmd",
        "file_path",
        "notebook_path",
        "Path",
        "AbsolutePath",
        "TargetFile",
        "path",
        "pattern",
        "Pattern",
        "query",
        "Query",
        "url",
        "Url",
        "skill",
        "description",
        "message",
        "prompt",
    ];
    if let Some(source) = args.as_str() {
        return match diff.and_then(patched_file) {
            Some(file) => file.to_string(),
            None => longest_literal(source).unwrap_or(source).trim().to_string(),
        };
    }
    for key in KEYS {
        match args.get(key) {
            Some(Value::String(s)) if !s.trim().is_empty() => return s.trim().to_string(),
            Some(Value::Array(parts)) if !parts.is_empty() => {
                return parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ");
            }
            _ => {}
        }
    }
    String::new()
}

fn diff_of(args: &Value) -> Option<String> {
    if let Some(source) = args.as_str() {
        return embedded_patch(source);
    }
    let text = |keys: [&str; 3]| keys.iter().find_map(|k| args.get(k).and_then(Value::as_str));

    if let Some(patch) =
        ["patch", "input"].iter().find_map(|k| args.get(k).and_then(Value::as_str)).and_then(embedded_patch)
    {
        return Some(patch);
    }
    if let (Some(old), Some(new)) =
        (text(["old_string", "Target", "oldText"]), text(["new_string", "Replacement", "newText"]))
    {
        return Some(replace_diff(old, new));
    }
    if let Some(edits) = args.get("edits").or_else(|| args.get("Edits")).and_then(Value::as_array) {
        let hunks: Vec<String> = edits
            .iter()
            .filter_map(|e| {
                let get = |keys: [&str; 3]| keys.iter().find_map(|k| e.get(k).and_then(Value::as_str));
                Some(replace_diff(
                    get(["old_string", "Target", "oldText"])?,
                    get(["new_string", "Replacement", "newText"])?,
                ))
            })
            .collect();
        return (!hunks.is_empty()).then(|| hunks.join("\n@@\n"));
    }
    if text(["file_path", "Path", "path"]).is_some() {
        return args.get("content").or(args.get("Content")).and_then(Value::as_str).map(|c| {
            let lines = c.lines().count();
            format!("@@ -0,0 +1,{lines} @@\n{}", prefixed("+", c.lines()))
        });
    }
    None
}

/// What Claude Code notes with the result of an edit: where in the file it was, with the lines around it.
pub fn noted_diff(result: &Value) -> Option<String> {
    let hunks = result.get("structuredPatch")?.as_array()?;
    let hunks: Vec<String> = hunks
        .iter()
        .filter_map(|hunk| {
            let n = |key: &str| hunk.get(key).and_then(Value::as_u64);
            let lines: Vec<&str> = hunk.get("lines")?.as_array()?.iter().filter_map(Value::as_str).collect();
            let head = format!("@@ -{},{} +{},{} @@", n("oldStart")?, n("oldLines")?, n("newStart")?, n("newLines")?);
            Some(format!("{head}\n{}", lines.join("\n")))
        })
        .collect();
    (!hunks.is_empty()).then(|| clip_lines(&hunks.join("\n")))
}

fn embedded_patch(source: &str) -> Option<String> {
    const END: &str = "*** End Patch";
    let start = source.find("*** Begin Patch")?;
    let end = source[start..].find(END).map_or(source.len(), |i| start + i + END.len());
    let patch = &source[start..end];
    // Inside a string literal the newlines are still escaped.
    Some(if patch.contains('\n') { patch.to_string() } else { patch.replace("\\n", "\n").replace("\\\"", "\"") })
}

fn patched_file(patch: &str) -> Option<&str> {
    patch.lines().find_map(|line| {
        ["*** Update File: ", "*** Add File: ", "*** Delete File: "].iter().find_map(|p| line.strip_prefix(p))
    })
}

fn prefixed<'a>(prefix: &str, lines: impl Iterator<Item = &'a str>) -> String {
    lines.map(|l| format!("{prefix}{l}")).collect::<Vec<_>>().join("\n")
}

fn replace_diff(old: &str, new: &str) -> String {
    let old: Vec<&str> = old.lines().collect();
    let new: Vec<&str> = new.lines().collect();
    let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();

    let before = &old[head.saturating_sub(CONTEXT_LINES)..head];
    let after = &old[old.len() - tail..(old.len() - tail + CONTEXT_LINES).min(old.len())];
    [
        prefixed(" ", before.iter().copied()),
        prefixed("-", old[head..old.len() - tail].iter().copied()),
        prefixed("+", new[head..new.len() - tail].iter().copied()),
        prefixed(" ", after.iter().copied()),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join("\n")
}

fn clip_lines(diff: &str) -> String {
    let total = diff.lines().count();
    if total <= MAX_DIFF_LINES {
        return clip_text(diff, 16_000);
    }
    let head: Vec<&str> = diff.lines().take(MAX_DIFF_LINES).collect();
    clip_text(&format!("{}\n… ({} more lines)", head.join("\n"), total - MAX_DIFF_LINES), 16_000)
}

/// Code-mode calls are JavaScript; the command is nearly always the longest string in it.
fn longest_literal(source: &str) -> Option<&str> {
    let bytes = source.as_bytes();
    let mut best: Option<&str> = None;
    let mut i = 0;
    while i < bytes.len() {
        let quote = bytes[i];
        if !matches!(quote, b'"' | b'\'' | b'`') {
            i += 1;
            continue;
        }
        let start = i + 1;
        let mut end = start;
        while end < bytes.len() && bytes[end] != quote {
            end += if bytes[end] == b'\\' { 2 } else { 1 };
        }
        if end >= bytes.len() {
            break;
        }
        let literal = &source[start..end];
        if literal.len() > best.map_or(7, str::len) {
            best = Some(literal);
        }
        i = end + 1;
    }
    best
}
