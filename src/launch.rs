//! Starting agents the way Herdr does: in a shell that stays when the agent exits.

use crate::controls::Choice;
use crate::hc;
use crate::parsers::Provider;
use crate::process::Failure;
use std::time::Duration;

/// The agents whose conversations we can show, and their commands in Herdr's own table.
pub const AGENTS: [(&str, &[&str]); 4] =
    [("claude-code", &["claude"]), ("codex", &["codex", "--no-daemon"]), ("antigravity", &["agy"]), ("pi", &["pi"])];

pub fn command_of(agent: &str) -> Option<&'static [&'static str]> {
    AGENTS.iter().find(|(key, _)| *key == agent).map(|(_, command)| *command)
}

/// The command that goes on with an earlier session.
pub fn resume_command(provider: Provider, id: &str) -> Vec<&str> {
    let (agent, how) = match provider {
        Provider::Claude => ("claude-code", "--resume"),
        Provider::Codex => ("codex", "resume"),
        Provider::Antigravity => ("antigravity", "--conversation"),
        Provider::Pi => ("pi", "--session"),
    };
    command_of(agent).unwrap_or_default().iter().copied().chain([how, id]).collect()
}

fn powershell() -> String {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .map(|dir| dir.join("pwsh.exe"))
        .find(|exe| exe.is_file())
        .map_or_else(|| "powershell.exe".into(), |exe| exe.to_string_lossy().into_owned())
}

/// Runs a fixed script in the person's login shell, whose profile sets up their PATH.
fn in_shell(posix: &str, fish: &str, args: &[&str]) -> Vec<String> {
    let script = format!(
        r#"shell=${{SHELL:-/bin/sh}}
case "${{shell##*/}}" in
  fish) exec "$shell" -lic '{fish}' "$shell" "$@" ;;
  sh|bash|zsh|dash|ksh) exec "$shell" -lic '{posix}' "$shell" "$@" ;;
  *) exec sh -c '{posix}' sh "$@" ;;
esac"#
    );
    ["sh", "-c", &script, "sh"].iter().chain(args).map(|s| s.to_string()).collect()
}

fn here_is_windows(machine: Option<&str>) -> bool {
    cfg!(windows) && machine.is_none()
}

pub fn agent_argv(command: &[&str], machine: Option<&str>) -> Vec<String> {
    if here_is_windows(machine) {
        // The commands are ours and hold nothing to quote, nor do the ids of sessions. `&` finds npm's .cmd files too.
        return vec![powershell(), "-NoExit".into(), "-Command".into(), format!("& {}", command.join(" "))];
    }
    in_shell(r#""$@"; exec "$0" -li"#, "command $argv[2..]; exec $argv[1] -li", command)
}

const FOUND: &str = "agent-found:";

/// The agents a machine can start.
pub async fn installed(machine: Option<&str>) -> Result<Vec<&'static str>, Failure> {
    let programs = AGENTS.map(|(_, command)| command[0]);
    let argv = if here_is_windows(machine) {
        let list = programs.map(|p| format!("'{p}'")).join(",");
        let script = format!(
            "foreach($c in @({list})){{ if(Get-Command $c -ErrorAction SilentlyContinue){{ \"{FOUND}$c\" }} }}"
        );
        vec![powershell(), "-NoLogo".into(), "-Command".into(), script]
    } else {
        let posix = format!(r#"for c; do command -v "$c" >/dev/null 2>&1 && printf "{FOUND}%s\n" "$c"; done; true"#);
        let fish =
            format!(r#"for c in $argv[2..]; command -v $c >/dev/null 2>&1; and printf "{FOUND}%s\n" $c; end; true"#);
        in_shell(&posix, &fish, &programs)
    };
    // Run by the core, which knows a PATH newer than the one we started with.
    let out = hc::exec(&argv, machine, Duration::from_secs(20)).await?;
    Ok(found_in(&out))
}

/// The models pi knows of, from its own table: "provider  model  context  max-out  thinking  images".
pub async fn pi_models(machine: Option<&str>) -> Result<Vec<Choice>, Failure> {
    let command = ["pi", "--list-models"];
    let argv = if here_is_windows(machine) {
        vec![powershell(), "-NoLogo".into(), "-Command".into(), format!("& {}", command.join(" "))]
    } else {
        in_shell(r#""$@""#, "command $argv[2..]", &command)
    };
    Ok(pi_models_in(&hc::exec(&argv, machine, Duration::from_secs(20)).await?))
}

pub fn pi_models_in(out: &str) -> Vec<Choice> {
    let row = |line: &str| {
        let parts: Vec<&str> = line.split_whitespace().collect();
        let [provider, model, window, _, "yes" | "no", "yes" | "no"] = parts[..] else { return None };
        Some(Choice { name: format!("{provider}/{model}"), about: window.to_string(), cursor: false })
    };
    out.lines().filter_map(row).collect()
}

const NO_FOLDER: &str = "no-folder";

/// A folder of another machine, its home if `path` is empty: its full path and the folders in it.
pub async fn folders(machine: &str, path: &str) -> Result<Option<(String, Vec<String>)>, Failure> {
    let script = format!(
        r#"cd -- "${{1:-$HOME}}" 2>/dev/null || {{ echo {NO_FOLDER}; exit 0; }}
pwd; for d in */; do [ -d "$d" ] && printf '%s\n' "${{d%/}}"; done; true"#
    );
    let argv = ["sh", "-c", &script, "sh", path].map(str::to_string);
    let out = hc::exec(&argv, Some(machine), Duration::from_secs(20)).await?;
    let mut lines = out.lines().map(str::to_string);
    let path = lines.next().filter(|first| first.starts_with('/'));
    Ok(path.map(|path| (path, lines.collect())))
}

/// A profile may print things of its own around the answer.
pub fn found_in(out: &str) -> Vec<&'static str> {
    let found: Vec<&str> = out.split(FOUND).skip(1).filter_map(|s| s.split_whitespace().next()).collect();
    AGENTS.iter().filter(|(_, command)| found.contains(&command[0])).map(|(key, _)| *key).collect()
}
