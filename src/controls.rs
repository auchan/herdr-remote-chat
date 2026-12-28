//! An agent's model, reasoning effort, permissions and context. They are read from its log and the
//! foot of its screen, and changed the way a person would: through its own menus, for this session
//! only where the agent offers that.

use crate::hc;
use crate::launch;
use crate::parsers::Provider;
use crate::process::Failure;
use serde::Serialize;
use std::time::Duration;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Settings {
    pub model: Option<String>,
    pub effort: Option<String>,
    /// ask, edits, auto, plan, full or read.
    pub mode: Option<String>,
    /// Tokens in the context after the last answer.
    pub used: Option<u64>,
    pub window: Option<u64>,
    pub percent: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Choice {
    pub name: String,
    pub about: String,
    #[serde(skip)]
    pub cursor: bool,
}

const EFFORTS: [&str; 9] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

pub fn effort_id(name: &str) -> String {
    match name.trim().to_lowercase().as_str() {
        "extra high" => "xhigh".into(),
        other => other.into(),
    }
}

/// Whether an agent shows that it has what was asked for. Pi leaves out the provider where there is no room.
pub fn confirms(shown: &str, asked: &str) -> bool {
    same(shown, asked) || asked.strip_suffix(shown).is_some_and(|provider| provider.ends_with('/'))
}

/// For comparing "gpt-6.3-astra" with "GPT-6.3 Astra".
pub fn same(a: &str, b: &str) -> bool {
    let plain = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect::<String>();
    plain(a) == plain(b)
}

/// "claude-opus-5-6" as people write it: "Opus 5.6". Others keep their id.
pub fn model_name(id: &str) -> String {
    let Some(rest) = id.strip_prefix("claude-") else { return id.to_string() };
    let rest = rest.split('[').next().unwrap_or(rest);
    let (mut words, mut numbers) = (Vec::new(), Vec::new());
    for part in rest.split('-') {
        if part.chars().all(|c| c.is_ascii_digit()) {
            // Eight digits are a date.
            if part.len() < 8 {
                numbers.push(part);
            }
        } else {
            let mut chars = part.chars();
            words.extend(chars.next().map(|c| c.to_uppercase().chain(chars).collect::<String>()));
        }
    }
    [words.join(" "), numbers.join(".")].join(" ").trim().to_string()
}

pub fn mode_id(name: &str) -> &str {
    match name {
        "default" | "manual" => "ask",
        "acceptEdits" | "accept edits" | "accept-edits" => "edits",
        "bypassPermissions" | "bypass permissions" => "full",
        other => other,
    }
}

/// What the foot of the screen says.
pub fn on_screen(provider: Provider, screen: &str) -> Settings {
    let lines: Vec<&str> = screen.lines().filter(|l| !l.trim().is_empty()).collect();
    let foot = &lines[lines.len().saturating_sub(6)..];
    let mut found = Settings::default();
    match provider {
        Provider::Claude => {
            const MODES: [&str; 5] = ["manual", "accept edits", "auto", "plan", "bypass permissions"];
            for line in foot {
                let line = line.trim_start_matches(|c: char| !c.is_alphabetic());
                let mode = MODES.iter().find(|m| {
                    let rest = line.strip_prefix(*m).unwrap_or("");
                    rest.starts_with(" mode on") || rest.starts_with(" on")
                });
                if let Some(mode) = mode {
                    found.mode = Some(mode_id(mode).into());
                }
                found.percent = found.percent.or_else(|| context_percent(line));
            }
            // The banner of a new session: "Opus 5.6 with medium effort · Claude Max".
            for line in &lines {
                let said = line.trim_start_matches(|c: char| !c.is_ascii_alphanumeric());
                if let Some((model, effort)) = said.split_once(" with ")
                    && let Some((effort, _)) = effort.split_once(" effort ·")
                    && EFFORTS.contains(&effort)
                    && !line.starts_with(['●', '❯'])
                {
                    found.model = Some(model.trim().into());
                    found.effort = Some(effort.into());
                }
            }
        }
        Provider::Codex => {
            for line in foot {
                // It leaves out what is always there, so its number is not ours.
                found.percent = found.percent.or_else(|| context_percent(line));
                let Some((first, _)) = line.trim().split_once(" · ") else { continue };
                if let Some((model, effort)) = first.rsplit_once(' ')
                    && EFFORTS.contains(&effort)
                {
                    found.model = Some(model.trim().into());
                    found.effort = Some(effort.into());
                }
            }
        }
        Provider::Antigravity => {
            for line in foot {
                let right = line.trim_end().rsplit("   ").next().unwrap_or("").trim();
                let parts: Vec<&str> = right.split(" · ").collect();
                let (mode, rest) = match parts.first() {
                    Some(first) if ["accept-edits", "plan", "auto"].contains(first) => (mode_id(first), &parts[1..]),
                    _ => ("ask", &parts[..]),
                };
                if let [model, effort] = rest
                    && EFFORTS.contains(effort)
                {
                    found.mode = Some(mode.into());
                    found.model = Some(model.to_string());
                    found.effort = Some(effort.to_string());
                }
            }
        }
        Provider::Pi => {
            // "↑12k $0.031 4.5%/272k (auto)        (openai-codex) gpt-6-astra • low"
            for line in foot {
                let (left, right) = line.trim().split_once("  ").unwrap_or((line.trim(), ""));
                let gauge = left.split_whitespace().find_map(|word| {
                    let (share, window) = word.split_once('/')?;
                    let percent = share.strip_suffix('%').and_then(|n| n.parse::<f64>().ok());
                    (percent.is_some() || share == "?").then_some((percent, tokens(window)?))
                });
                let Some((percent, window)) = gauge else { continue };
                found.percent = percent.map(|p| (p.round() as u64).min(100));
                found.window = Some(window);
                // Behind an arrow is where a virtual model sent the last message.
                let right = right.split(" → ").next().unwrap_or("").trim();
                let (model, effort) = right.split_once(" • ").map_or((right, None), |(m, e)| (m, Some(e)));
                let model = match model.strip_prefix('(').and_then(|m| m.split_once(") ")) {
                    Some((provider, model)) => format!("{provider}/{model}"),
                    None => model.to_string(),
                };
                found.model = Some(model).filter(|m| !m.is_empty() && m != "no-model");
                found.effort = effort.map(|e| e.trim_start_matches("thinking ").to_string());
            }
        }
    }
    found
}

/// The reply Claude Code proposes in its empty input, from a screen with its colors: there it is faint, while
/// what a person has typed is not.
pub fn suggestion(screen: &str) -> Option<String> {
    let lines: Vec<&str> = screen.lines().collect();
    let at = lines.iter().rposition(|l| plain_text(l).starts_with("❯\u{a0}"))?;
    let mut said = String::new();
    let mut faint = false;
    for (i, line) in lines[at..].iter().enumerate() {
        let plain = plain_text(line);
        if plain.starts_with('─') {
            break;
        }
        let mut row = String::new();
        // The cursor may stand on the first letter, which then isn't faint.
        let mut bright = 0;
        let mut rest = *line;
        while let Some(c) = rest.chars().next() {
            if let Some((code, after)) = rest.strip_prefix("\x1b[").and_then(|r| r.split_once('m')) {
                let codes: Vec<&str> = code.split(';').collect();
                // In a color, 2 means something else.
                match codes[..] {
                    [.., "38" | "48", "2", _, _, _] | [.., "38" | "48", "5", _] => {}
                    _ if codes.contains(&"2") => faint = true,
                    _ if codes.iter().any(|c| matches!(*c, "" | "0" | "22")) => faint = false,
                    _ => {}
                }
                rest = after;
                continue;
            }
            bright += usize::from(!faint && !c.is_whitespace() && c != '❯');
            row.push(c);
            rest = &rest[c.len_utf8()..];
        }
        if bright > usize::from(i == 0) {
            return None;
        }
        let row = row.trim_start_matches('❯').trim();
        // Only words that have spaces between them lost one where the line broke.
        if said.ends_with(|c: char| c.is_ascii()) && row.starts_with(|c: char| c.is_ascii()) {
            said.push(' ');
        }
        said.push_str(row);
    }
    // One letter could be typed. "Try …" is what a new session shows.
    (said.chars().count() > 1 && !said.starts_with("Try \"")).then_some(said)
}

fn plain_text(line: &str) -> String {
    let mut parts = line.split("\x1b[");
    let first = parts.next().unwrap_or("").to_string();
    parts.fold(first, |text, part| text + part.split_once('m').map_or("", |(_, after)| after))
}

/// Status lines are people's own; many name the context and give a percentage.
fn context_percent(line: &str) -> Option<u64> {
    let lower = line.to_lowercase();
    let at = lower.find("ctx").or_else(|| lower.find("context"))?;
    let part = lower[at..].split(['|', '│', '·']).next()?;
    let (before, after) = part.split_once('%')?;
    let digits = before.rsplit(|c: char| !c.is_ascii_digit() && c != '.').next()?;
    let number = (digits.parse::<f64>().ok()?.round() as u64).min(100);
    let left = after.trim_start().starts_with("left") || after.trim_start().starts_with("remaining");
    Some(if left { 100 - number } else { number })
}

/// From the log, corrected by the screen, which is there first after a change.
pub fn merged(provider: Provider, log: Settings, screen: Settings) -> Settings {
    // Claude's banner is older than its log; the others' footers are always current.
    let (model, effort) = match provider {
        Provider::Claude => (log.model.or(screen.model), log.effort.or(screen.effort)),
        _ => (screen.model.or(log.model), screen.effort.or(log.effort)),
    };
    let share = |used: u64, window: u64| (used * 100 + window / 2) / window.max(1);
    let percent = screen.percent.or_else(|| Some(share(log.used?, log.window?).min(100)));
    Settings {
        model: model.map(|m| model_name(&m)),
        effort,
        mode: screen.mode.or(log.mode),
        used: log.used,
        window: screen.window.or(log.window),
        percent,
    }
}

// Menus.

const CURSORS: [char; 3] = ['❯', '›', '>'];

/// The part of the screen from a menu's title on, while the menu is open.
pub fn menu<'a>(screen: &'a str, title: &str) -> Option<&'a str> {
    let mut at = None;
    let mut offset = 0;
    for line in screen.split_inclusive('\n') {
        let text = line.trim();
        if text == title || (title.ends_with(" for") && text.starts_with(title)) {
            at = Some(offset);
        }
        offset += line.len();
    }
    let part = &screen[at?..];
    // Every menu ends with its keys; a conversation about menus doesn't.
    let last = part.lines().rev().filter(|l| !l.trim().is_empty()).take(4).any(|l| l.contains("esc "));
    last.then_some(part)
}

/// The rows of a menu: "❯ 2. Name  About it", or without numbers in Antigravity's.
pub fn rows(menu: &str) -> Vec<Choice> {
    let numbered = !menu.starts_with("Switch Model") && !menu.trim_start().starts_with("Switch Model");
    let mut searching = numbered;
    let mut rows = Vec::new();
    for line in menu.lines().skip(1) {
        let mut text = line.trim();
        if !numbered {
            if text.starts_with("Search:") {
                searching = true;
                continue;
            }
            if text.starts_with("Effort") || text.starts_with("Keyboard:") {
                break;
            }
            if !searching || text.starts_with(['─', '↑', '↓']) || text.is_empty() {
                continue;
            }
        }
        let cursor = text.starts_with(CURSORS);
        text = text.trim_start_matches(CURSORS).trim_start();
        if numbered {
            let Some((number, rest)) = text.split_once('.') else { continue };
            if number.is_empty() || !number.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            text = rest.trim_start();
        }
        let (name, about) = text.split_once("  ").unwrap_or((text, ""));
        let mut name = name.to_string();
        for mark in ["✔", "(current)", "(default)", "(recommended)"] {
            name = name.replace(mark, "");
        }
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        let about = about.trim().trim_start_matches("(current)").trim().to_string();
        if !name.is_empty() {
            rows.push(Choice { name, about, cursor });
        }
    }
    rows
}

/// Adds those of another part of the same list, in their places.
pub fn add_rows(all: &mut Vec<Choice>, part: Vec<Choice>) {
    let mut at = all.len();
    for row in part.into_iter().rev() {
        match all.iter().position(|known| known.name == row.name) {
            Some(known) => at = known,
            None => all.insert(at, row),
        }
    }
}

/// A scale such as "low  medium  high" with a mark above it: its steps and where the mark is.
pub fn scale(menu: &str) -> Option<(Vec<String>, usize)> {
    let lines: Vec<&str> = menu.lines().collect();
    let column = |line: &str, byte: usize| line[..byte].chars().count();
    for (i, line) in lines.iter().enumerate().rev() {
        let mut steps: Vec<(String, usize)> = Vec::new();
        for word in line.split_whitespace() {
            if !EFFORTS.contains(&word) {
                break;
            }
            let from = steps.last().map_or(0, |(_, end)| *end);
            let at = from + line[from..].find(word)?;
            steps.push((word.to_string(), at + word.len()));
        }
        if steps.len() < 2 {
            continue;
        }
        let marked = lines[i.saturating_sub(2)..i].iter().rev();
        let mark = marked.filter_map(|l| Some(column(l, l.find(['▲', '◉'])?))).next()?;
        let middle = |(word, end): &(String, usize)| column(line, *end) as i64 - word.len() as i64 / 2;
        let nearest = (0..steps.len()).min_by_key(|n| (middle(&steps[*n]) - mark as i64).abs())?;
        return Some((steps.into_iter().map(|(word, _)| word).collect(), nearest));
    }
    None
}

/// The window that makes `used` this many percent: the roundest that does, as windows are round.
pub fn estimated_window(used: u64, percent: u64) -> Option<u64> {
    if used == 0 || percent == 0 {
        return None;
    }
    let (least, most) = (used * 200 / (2 * percent + 1), used * 200 / (2 * percent - 1));
    let steps = [1_000_000, 500_000, 200_000, 100_000, 50_000];
    steps.into_iter().map(|step| most / step * step).find(|size| *size > 0 && *size >= least)
}

/// "512.0k" or "1M"
fn tokens(text: &str) -> Option<u64> {
    let text = text.trim().to_lowercase();
    let (digits, by) = match text.chars().last()? {
        'k' => (&text[..text.len() - 1], 1e3),
        'm' => (&text[..text.len() - 1], 1e6),
        _ => (text.as_str(), 1.0),
    };
    Some((digits.replace(',', "").parse::<f64>().ok()? * by) as u64)
}

/// "0/512.0k tokens" in what `/context` shows.
pub fn window_size(screen: &str) -> Option<u64> {
    screen.lines().rev().find_map(|line| {
        let (before, _) = line.split_once(" tokens")?;
        let (used, window) = before.rsplit_once('/')?;
        tokens(used.split_whitespace().last()?)?;
        tokens(window).filter(|n| *n >= 1000)
    })
}

#[derive(Debug)]
pub enum Trouble {
    /// The agent's menu didn't come up or isn't as expected.
    Menu,
    /// The menu has no such entry.
    Unavailable,
    Hc(Failure),
}

impl From<Failure> for Trouble {
    fn from(failure: Failure) -> Self {
        Self::Hc(failure)
    }
}

/// Claude Code asks whether to go on when it will read the whole conversation again, with the
/// cursor on "Yes".
fn asks(screen: &str) -> bool {
    screen.trim_end().lines().last().is_some_and(|l| l.contains("enter to confirm"))
}

/// The foot of pi's lists.
fn is_pi_list(screen: &str) -> bool {
    let foot = screen.lines().rev().filter(|l| !l.trim().is_empty()).take(8);
    foot.into_iter().any(|l| l.contains(" to select") && l.contains(" to cancel"))
}

/// The levels in pi's list: "→ ✓ high      Deep reasoning · default".
pub fn pi_levels(screen: &str) -> Option<Vec<Choice>> {
    let (_, list) = screen.rsplit_once("Thinking Level").filter(|_| is_pi_list(screen))?;
    let row = |line: &str| {
        let line = line.trim().trim_start_matches(['→', '✓', ' ']);
        let name = line.split_whitespace().next()?;
        (name == "off" || EFFORTS.contains(&name)).then(|| Choice {
            name: name.into(),
            about: String::new(),
            cursor: false,
        })
    };
    Some(list.lines().filter_map(row).collect::<Vec<_>>()).filter(|levels| !levels.is_empty())
}

const BEAT: Duration = Duration::from_millis(120);

/// Works an agent's menus. It must be waiting for a message.
pub struct Hand<'a> {
    pub provider: Provider,
    pub address: &'a str,
}

impl Hand<'_> {
    async fn screen(&self) -> Result<String, Trouble> {
        Ok(hc::read_screen(self.address, 0).await?)
    }

    async fn press(&self, key: &str, times: usize) -> Result<(), Trouble> {
        Ok(hc::send_keys(self.address, &vec![key.to_string(); times.clamp(1, 20)]).await?)
    }

    async fn until<T>(&self, longest: Duration, look: impl Fn(&str) -> Option<T>) -> Result<T, Trouble> {
        let start = tokio::time::Instant::now();
        loop {
            if let Some(found) = look(&self.screen().await?) {
                return Ok(found);
            }
            if start.elapsed() > longest {
                return Err(Trouble::Menu);
            }
            tokio::time::sleep(BEAT).await;
        }
    }

    /// Waits for a person's unfinished draft in the terminal, and gives up rather than mix with it.
    async fn open(&self, command: &str, title: &str) -> Result<String, Trouble> {
        self.type_until(command, |s| menu(s, title).map(str::to_string)).await
    }

    /// `hc send` waits seconds for a turn to begin, which these commands don't.
    async fn type_until<T>(&self, command: &str, look: impl Fn(&str) -> Option<T>) -> Result<T, Trouble> {
        self.leave().await;
        let mut sending = std::pin::pin!(hc::send_text(self.address, command));
        tokio::select! {
            sent = &mut sending => drop(sent?),
            found = self.until(Duration::from_secs(20), &look) => return found,
        }
        self.until(Duration::from_secs(3), look).await
    }

    /// Leaves whichever of these menus is open, ours or a person's: what is typed next would work it.
    pub async fn leave(&self) {
        const TITLES: [&str; 9] = [
            "Select model",
            "Effort",
            "Select Model and Effort",
            "Select Reasoning Level for",
            "Advanced Reasoning",
            "Update Model Permissions",
            "Enable full access?",
            "Switch Model",
            "Set Effort",
        ];
        for _ in 0..4 {
            match self.screen().await {
                Ok(screen) if self.is_open(&screen) || TITLES.iter().any(|t| menu(&screen, t).is_some()) => {
                    let _ = self.press("esc", 1).await;
                    tokio::time::sleep(BEAT * 3).await;
                }
                _ => return,
            }
        }
    }

    fn is_open(&self, screen: &str) -> bool {
        if self.provider == Provider::Pi { is_pi_list(screen) } else { asks(screen) }
    }

    async fn go_to(&self, title: &str, wanted: &str) -> Result<(), Trouble> {
        for _ in 0..30 {
            let list = self.until(Duration::from_secs(2), |s| menu(s, title).map(rows)).await?;
            let cursor = list.iter().position(|r| r.cursor).ok_or(Trouble::Menu)?;
            match list.iter().position(|r| same(&r.name, wanted)) {
                Some(at) if at == cursor => return Ok(()),
                Some(at) if at < cursor => self.press("up", cursor - at).await?,
                Some(at) => self.press("down", at - cursor).await?,
                None => self.press("down", 1).await?,
            }
            tokio::time::sleep(BEAT).await;
        }
        Err(Trouble::Unavailable)
    }

    async fn slide_to(&self, title: &str, wanted: &str) -> Result<(), Trouble> {
        for _ in 0..12 {
            let (steps, at) = self.until(Duration::from_secs(2), |s| menu(s, title).and_then(scale)).await?;
            let to = steps.iter().position(|s| s == wanted).ok_or(Trouble::Unavailable)?;
            if to == at {
                return Ok(());
            }
            self.press(if to < at { "left" } else { "right" }, 1).await?;
            tokio::time::sleep(BEAT).await;
        }
        Err(Trouble::Menu)
    }

    fn model_title(&self) -> &'static str {
        match self.provider {
            Provider::Claude => "Select model",
            Provider::Codex => "Select Model and Effort",
            Provider::Antigravity => "Switch Model",
            Provider::Pi => "",
        }
    }

    pub async fn models(&self) -> Result<Vec<Choice>, Trouble> {
        if self.provider == Provider::Pi {
            let all = launch::pi_models(self.address.split_once('/').map(|(machine, _)| machine)).await?;
            return if all.is_empty() { Err(Trouble::Menu) } else { Ok(all) };
        }
        let found = self.read_models().await;
        self.leave().await;
        found
    }

    async fn read_models(&self) -> Result<Vec<Choice>, Trouble> {
        let title = self.model_title();
        let first = self.open("/model", title).await?;
        let mut all = rows(&first);
        let mut part = first;
        // It opens at the current model, which may leave others out at either end.
        for (arrow, key) in [("↑", "up"), ("↓", "down")] {
            for _ in 0..20 {
                if !part.lines().any(|l| l.trim() == arrow) {
                    break;
                }
                let shown = rows(&part);
                let cursor = shown.iter().position(|r| r.cursor).ok_or(Trouble::Menu)?;
                // Just past the edge, where there is one more.
                self.press(key, if key == "up" { cursor + 1 } else { shown.len() - cursor }).await?;
                tokio::time::sleep(BEAT).await;
                part = self.until(Duration::from_secs(2), |s| menu(s, title).map(str::to_string)).await?;
                add_rows(&mut all, rows(&part));
            }
        }
        // It stands for one of the others.
        all.retain(|row| row.name != "Default");
        if all.is_empty() { Err(Trouble::Menu) } else { Ok(all) }
    }

    pub async fn efforts(&self) -> Result<Vec<Choice>, Trouble> {
        let found = self.read_efforts().await;
        self.leave().await;
        found
    }

    async fn read_efforts(&self) -> Result<Vec<Choice>, Trouble> {
        if self.provider == Provider::Pi {
            return self.type_until("/thinking", pi_levels).await;
        }
        if self.provider == Provider::Codex {
            self.open("/model", self.model_title()).await?;
            // The cursor is on the current model.
            self.press("enter", 1).await?;
            let levels = "Select Reasoning Level for";
            let mut list = self.until(Duration::from_secs(3), |s| menu(s, levels).map(rows)).await?;
            list.retain(|row| EFFORTS.contains(&effort_id(&row.name).as_str()));
            for row in &mut list {
                row.name = effort_id(&row.name);
            }
            return Ok(list);
        }
        let menu = self.open("/effort", self.effort_title()).await?;
        let (steps, _) = scale(&menu).ok_or(Trouble::Menu)?;
        Ok(steps.into_iter().map(|name| Choice { name, about: String::new(), cursor: false }).collect())
    }

    fn effort_title(&self) -> &'static str {
        if self.provider == Provider::Claude { "Effort" } else { "Set Effort" }
    }

    /// `now` is what the agent has, so that Codex, which asks for both, keeps the other one.
    pub async fn set(&self, what: &str, to: &str, now: &Settings) -> Result<(), Trouble> {
        if self.provider == Provider::Pi {
            return self.tell_pi(what, to).await;
        }
        let done = match what {
            "model" => self.set_model(to, now).await,
            "effort" => self.set_effort(to).await,
            _ => self.set_mode(to).await,
        };
        self.leave().await;
        done
    }

    /// Its commands take the value, and keep it for this session.
    async fn tell_pi(&self, what: &str, to: &str) -> Result<(), Trouble> {
        let command = match what {
            "model" => "/model",
            "effort" => "/thinking",
            _ => return Err(Trouble::Unavailable),
        };
        let shows = |s: &str| {
            let now = on_screen(Provider::Pi, s);
            let value = if what == "model" { now.model } else { now.effort };
            value.is_some_and(|v| confirms(&v, to)).then_some(())
        };
        let done = self.type_until(&format!("{command} {to}"), shows).await;
        // It lists the models instead if it doesn't have this one.
        self.leave().await;
        done
    }

    async fn set_model(&self, to: &str, now: &Settings) -> Result<(), Trouble> {
        let title = self.model_title();
        self.open("/model", title).await?;
        self.go_to(title, to).await?;
        match self.provider {
            Provider::Claude => self.for_this_session(title).await,
            Provider::Antigravity | Provider::Pi => self.press("enter", 1).await,
            Provider::Codex => {
                self.press("enter", 1).await?;
                self.codex_effort(now.effort.as_deref().unwrap_or(""), false).await
            }
        }
    }

    async fn for_this_session(&self, title: &str) -> Result<(), Trouble> {
        self.press("s", 1).await?;
        let closed = |s: &str| (asks(s) || menu(s, title).is_none()).then(|| asks(s));
        let mut asked = self.until(Duration::from_secs(3), closed).await?;
        if !asked {
            // Between the two the menu may be gone already.
            tokio::time::sleep(BEAT * 2).await;
            asked = asks(&self.screen().await?);
        }
        if asked { self.press("enter", 1).await } else { Ok(()) }
    }

    async fn codex_effort(&self, wanted: &str, must: bool) -> Result<(), Trouble> {
        let title = "Select Reasoning Level for";
        let list = self.until(Duration::from_secs(3), |s| menu(s, title).map(rows)).await?;
        match list.iter().find(|row| effort_id(&row.name) == wanted) {
            Some(row) => self.go_to(title, &row.name).await?,
            None if must => return Err(Trouble::Unavailable),
            None => {}
        }
        self.press("s", 1).await
    }

    async fn set_effort(&self, to: &str) -> Result<(), Trouble> {
        if self.provider == Provider::Codex {
            self.open("/model", self.model_title()).await?;
            self.press("enter", 1).await?;
            return self.codex_effort(to, true).await;
        }
        let title = self.effort_title();
        self.open("/effort", title).await?;
        self.slide_to(title, to).await?;
        if self.provider == Provider::Claude {
            return self.for_this_session(title).await;
        }
        self.press("enter", 1).await
    }

    async fn set_mode(&self, to: &str) -> Result<(), Trouble> {
        if self.provider == Provider::Codex {
            let title = "Update Model Permissions";
            let name = match to {
                "ask" => "Ask for approval",
                "auto" => "Approve for me",
                "full" => "Full Access",
                "read" => "Read Only",
                _ => return Err(Trouble::Unavailable),
            };
            self.open("/permissions", title).await?;
            self.go_to(title, name).await?;
            self.press("enter", 1).await?;
            if to == "full" {
                let sure = "Enable full access?";
                if self.until(Duration::from_secs(2), |s| menu(s, sure).map(drop)).await.is_ok() {
                    self.go_to(sure, "Yes, continue anyway").await?;
                    self.press("enter", 1).await?;
                }
            }
            return Ok(());
        }
        let provider = self.provider;
        let mode = |s: &str| on_screen(provider, s).mode;
        let start = self.until(Duration::from_secs(2), mode).await?;
        let mut now = start.clone();
        for _ in 0..8 {
            if now == to {
                return Ok(());
            }
            self.press("shift+tab", 1).await?;
            now = self.until(Duration::from_secs(2), |s| mode(s).filter(|m| *m != now)).await?;
            if now == start {
                break;
            }
        }
        if now == to { Ok(()) } else { Err(Trouble::Unavailable) }
    }

    /// Has the agent say how large its context window is.
    pub async fn window(&self) -> Result<u64, Trouble> {
        if self.provider == Provider::Pi {
            return on_screen(self.provider, &self.screen().await?).window.ok_or(Trouble::Unavailable);
        }
        let size = self.type_until("/context", window_size).await;
        if self.provider == Provider::Antigravity {
            let _ = self.press("esc", 1).await;
        }
        size
    }
}
