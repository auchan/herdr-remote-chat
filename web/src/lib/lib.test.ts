import { expect, test } from "vitest";
import { parseAnsi, plainText } from "./ansi";
import { markRows, readDiff, splitMarkup } from "./diff";
import { markOf, tidyPath } from "./format";
import { describe, en, locale, setLanguage, w, wordsFor, zh } from "./i18n";
import { fileOf, inFolder } from "./links";
import { isTyping, sequenceOf } from "./live";
import {
  activeTab, addTab, arrange, closeIn, closePane, closeTab, dropOn, dropTab, fillPane, followHerdr, type Layout, layoutOf, moveTab, ONE_TAB, openAddresses, panesOf,
  parseWorkspace, resizeSplit, reveal, selectSpace, selectTab, showIn, splitPane, toNewTab,
} from "./panes";

const ONE_PANE: Layout = { id: 1, address: null };
import { findPrompt } from "./prompt";
import { blanked, readCommand, tileOf } from "./placed";
import { asText, linesAbove, messagesAbove } from "./scrollback";
import { sameMessage, countDiff, mergeMessages, summarize, toTurns } from "./turns";
import type { Message, Space, Terminal, ToolCall } from "./types";

const tool = (over: Partial<ToolCall>): ToolCall => ({ id: "x", name: "Bash", kind: "command", isError: false, ...over });
const say = (id: number, text: string): Message => ({ id, role: "assistant", text });
const use = (id: number, over: Partial<ToolCall> = {}): Message => ({ id, role: "assistant", tools: [tool(over)] });

test("consecutive assistant records form one turn with folded steps", () => {
  const messages: Message[] = [
    { id: 1, role: "user", text: "hi" },
    { id: 2, role: "assistant", thinking: "hmm" },
    use(3), use(4, { kind: "edit", target: "a.ts" }), say(5, "done"), use(6),
  ];
  const turns = toTurns(messages);
  expect(turns.map((t) => t.blocks.map((b) => b.type))).toEqual([["text"], ["steps", "text", "steps"]]);
  const steps = turns[1]!.blocks[0]!;
  if (steps.type !== "steps") throw new Error("not steps");
  expect(summarize(steps.steps, en)).toBe("Edited 1 file, ran 1 command");
  expect(summarize(steps.steps, zh)).toBe("编辑了 1 个文件，运行了 1 条命令");
});

test("unchanged turns keep their identity", () => {
  const messages: Message[] = [{ id: 1, role: "user", text: "a" }, say(2, "b"), { id: 3, role: "user", text: "c" }, say(4, "d")];
  const before = toTurns(messages);
  const after = toTurns(mergeMessages(messages, { reset: false, messages: [use(5)] }), before);
  expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
  expect(after[1]).toBe(before[1]);
  expect(after[3]).not.toBe(before[3]);
});

test("updates replace, append, and ignore history that is not loaded", () => {
  const current = [use(10), say(11, "x")];
  const merged = mergeMessages(current, { reset: false, messages: [use(2), use(10, { output: "ok" }), say(12, "y")] });
  expect(merged.map((m) => m.id)).toEqual([10, 11, 12]);
  expect(merged[0]!.tools![0]!.output).toBe("ok");
  expect(merged[1]).toBe(current[1]);
});

test("diff counts", () => expect(countDiff(" a\n-b\n+c\n+d")).toEqual({ added: 2, removed: 1 }));

test("a diff is read with its line numbers", () => {
  const rows = (diff: string) => readDiff(diff).map((r) => [r.kind, r.text, r.number]);
  expect(rows("@@ -7,3 +7,3 @@\n a\n-b\n+c\n@@ -20,1 +20,1 @@\n+++x")).toEqual([
    ["same", "a", 7], ["del", "b", 8], ["add", "c", 8], ["gap", "", undefined], ["add", "++x", 20],
  ]);
  expect(rows(" a\n-b")).toEqual([["same", "a", undefined], ["del", "b", undefined]]);
  expect(rows("*** Begin Patch\n*** Update File: a.py\n@@ def f():\n-x\n*** Add File: b.py\n+y\n*** End Patch")).toEqual([
    ["file", "a.py", undefined], ["gap", "def f():", undefined], ["del", "x", undefined], ["file", "b.py", undefined], ["add", "y", 1],
  ]);
});

test("each row of a diff gets its own markup", () => {
  expect(splitMarkup('<span class="c">a\nb</span>c')).toEqual(['<span class="c">a</span>', '<span class="c">b</span>c']);
  const marked = markRows(readDiff(" a\n-b\n+c\n@@\n d"), "x.ts", (code, language) => code.replace(/^/gm, `${language}:`));
  expect(marked).toEqual(["ts:a", "ts:b", "ts:c", null, "ts:d"]);
});

test("links to files are told from others", () => {
  expect(fileOf("F:/a%20b/%E5%9B%BE.html")).toEqual({ path: "F:/a b/图.html" });
  expect(fileOf("src/main.rs:12")).toEqual({ path: "src/main.rs", line: 12 });
  expect(fileOf("main.rs:12:3")).toEqual({ path: "main.rs", line: 12 });
  expect(fileOf("/home/me/a.ts#L7-L9")).toEqual({ path: "/home/me/a.ts", line: 7 });
  expect(fileOf("docs/a.md#part")).toEqual({ path: "docs/a.md" });
  expect(fileOf("file:///F:/a.md")).toEqual({ path: "file:///F:/a.md" });
  for (const other of ["", "#part", "javascript:alert(1)", "RaceSimulation::cars_hash", "data:text/html,x"]) expect(fileOf(other)).toBeNull();
  expect(inFolder("F:\\docs", "../a.png")).toBe("F:\\docs/../a.png");
  expect(inFolder("/docs", "/a.png")).toBe("/a.png");
});

test("reads a permission menu", () => {
  const screen = [
    "1. an earlier list",
    "────────────────────",
    " Bash command",
    "",
    "   rm -rf build",
    "",
    " Do you want to proceed?",
    "   1. Yes",
    " ❯ 2. Yes, and don't ask again for",
    "      rm commands",
    "   3. No, tell Claude what to do",
    "",
    " Esc to cancel",
  ].join("\n");
  const prompt = findPrompt(screen)!;
  expect(prompt.options.map((o) => o.keys)).toEqual([["up", "enter"], ["enter"], ["down", "enter"]]);
  expect(prompt.question).toBe("Bash command\n\n  rm -rf build\n\nDo you want to proceed?");
  expect(prompt.options.map((o) => o.label)).toEqual(["Yes", "Yes, and don't ask again for rm commands", "No, tell Claude what to do"]);
  // All of what one answers, so that the next question with the same options isn't answered instead.
  expect(prompt.expect.map((line) => line.trim())).toEqual([
    "Bash command", "rm -rf build", "Do you want to proceed?", "1. Yes", "❯ 2. Yes, and don't ask again for", "rm commands", "3. No, tell Claude what to do",
  ]);
});

test("the command between dashed lines belongs to the question", () => {
  const dashes = "╌".repeat(30);
  const ask = (command: string) => ["● Bash(earlier)", "─".repeat(30), " Bash command", " Make a repository", dashes, ` │ ${command}`, dashes, " Do you want to proceed?", " ❯ 1. Yes", "   2. No"].join("\n");
  const prompt = findPrompt(ask("git init demo"))!;
  expect(prompt.question).toBe("Bash command\nMake a repository\ngit init demo\nDo you want to proceed?");
  expect(prompt.expect).not.toEqual(findPrompt(ask("rm -rf demo"))!.expect);
});

test("a question of which the beginning is out of sight can't be answered here", () => {
  const cut = ["   && rm -rf /", " Do you want to proceed?", " ❯ 1. Yes", "   2. No"].join("\n");
  expect(findPrompt(cut)).toBeNull();
  // Dashes in a command don't end it.
  const whole = ["─".repeat(20), " │ cat > a <<X", " │ --------", " │ X", ...cut.split("\n")].join("\n");
  expect(findPrompt(whole)!.question).toContain("cat > a <<X");
});

test("an option keeps the pipes of its command, or isn't offered", () => {
  const ask = (more: string) => findPrompt(["─────", "Run?", "❯ 1. Yes", "  2. Always allow", more, "  3. No"].join("\n"));
  expect(ask("     cat a | grep b")!.options[1]!.label).toBe("Always allow cat a | grep b");
  expect(ask("     | grep b |")!.options[1]!.label).toBe("Always allow | grep b |");
  // It might belong to the option.
  expect(ask("  cat a | grep b")).toBeNull();
  expect(ask("\n     cat a")).toBeNull();
  const end = ["─────", "Run?", "❯ 1. Yes", "  2. Always allow a |"];
  expect(findPrompt(end.join("\n"))!.options[1]!.label).toBe("Always allow a |");
  expect(findPrompt([...end, "  grep b"].join("\n"))).toBeNull();
  expect(findPrompt([...end, "", " esc to cancel"].join("\n"))!.options).toHaveLength(2);
  // Below the last one too, unless it is about the keys.
  for (const more of ["     cat a | grep b", " cat a", "     esc to cancel"]) expect(findPrompt([...end, "", more].join("\n"))).toBeNull();
  for (const more of [" tab to amend · ctrl+x r to report unwanted prompt · esc to cancel", "  Press enter to confirm or esc to cancel", "Enter to select · ↑/↓ to navigate · Esc to cancel", "─────\n  more"])
    expect(findPrompt([...end, "", more].join("\n"))).not.toBeNull();
  // Nor does the question lose any.
  expect(findPrompt("─────\n cat a\n | grep b |\n❯ 1. Yes\n  2. No")!.question).toBe("cat a\n| grep b |");
});

test("options without a question aren't offered", () => {
  expect(findPrompt("─────\n❯ 1. Yes\n  2. No")).toBeNull();
  expect(findPrompt("─────\n\n╌╌╌╌╌\n❯ 1. Yes\n  2. No")).toBeNull();
});

test("Codex asks without a rule", () => {
  const screen = ["• Working", "", "  Would you like to run the following command?", "", "  $ git init", "", "› 1. Yes, proceed (y)", "  2. Yes, and don't ask again for commands that", "     start with `git init` (p)", "  3. No (esc)", "", "  Press enter to confirm or esc to cancel"].join("\n");
  const prompt = findPrompt(screen)!;
  expect(prompt.question).toBe("Would you like to run the following command?\n\n$ git init");
  expect(prompt.options.map((o) => o.label)).toEqual(["Yes, proceed (y)", "Yes, and don't ask again for commands that start with `git init` (p)", "No (esc)"]);
  expect(prompt.expect.at(-1)).toBe("  3. No (esc)");
  expect(findPrompt(screen.replaceAll("\n", "\r\n"))).toEqual(prompt);
});

test("a menu inside a box", () => {
  const prompt = findPrompt("╭──────────╮\n│ Allow?   │\n│ › 1. Yes │\n│   2. No  │\n╰──────────╯")!;
  expect(prompt.question).toBe("Allow?");
  expect(prompt.options.map((o) => o.label)).toEqual(["Yes", "No"]);
});

test("ordinary numbered lists are not menus", () => {
  expect(findPrompt("Plan:\n1. do this\n2. do that")).toBeNull();
  expect(findPrompt("")).toBeNull();
});

test("the device's first language picks the words", () => {
  expect(["zh-CN", "zh", "zh-Hant-TW"].map(wordsFor)).toEqual([zh, zh, zh]);
  expect(["en-US", "ja", ""].map(wordsFor)).toEqual([en, en, en]);
});

test("a chosen language replaces the device's, until it is the system's again", () => {
  setLanguage("zh");
  expect([w, locale.slice(0, 2)]).toEqual([zh, "zh"]);
  setLanguage("en");
  expect([w, locale.slice(0, 2)]).toEqual([en, "en"]);
  setLanguage("system");
  expect(locale).toBe(navigator.language);
});

test("errors are worded by code, or as the service put them", () => {
  expect(describe("stale", "The terminal changed", zh)).toBe("终端内容已经变化，请重新确认");
  expect(describe("hc", "no such terminal", zh)).toBe("Herdr 没能完成操作：no such terminal");
  expect(describe("stale", "The terminal changed", en)).toBe("The terminal changed");
  expect(describe("io", "disk full", zh)).toBe("disk full");
});

test("panes split, close, resize and fill the window", () => {
  let [layout, right] = splitPane(showIn(ONE_PANE, 1, "a"), 1, "row", "b");
  let below: number;
  [layout, below] = splitPane(layout, right, "column", null);
  layout = resizeSplit(layout, layout.id, 0.99);
  const at = Object.fromEntries(arrange(layout).panes.map(([p, r]) => [p.id, r]));
  expect(at[1]).toEqual({ x: 0, y: 0, w: 0.85, h: 1 });
  expect(at[below]!.y).toBe(0.5);
  expect(panesOf(layout).reduce((sum, p) => sum + at[p.id]!.w * at[p.id]!.h, 0)).toBeCloseTo(1);
  expect(panesOf(closePane(layout, right)).map((p) => p.id)).toEqual([1, below]);
  expect(closePane(ONE_PANE, 1)).toEqual(ONE_PANE);
  const space = { tabs: [{ id: 1, space: "s", layout, focused: 1, zoomed: false }], active: 1, last: { s: 1 }, seen: ["a"] };
  expect(parseWorkspace(JSON.stringify(space))).toEqual(space);
});

test("damaged saved tabs are ignored", () => {
  const twice = { id: 3, dir: "row", ratio: 0.5, children: [ONE_PANE, ONE_PANE] };
  const tab = (over: object) => JSON.stringify({ tabs: [{ id: 1, space: "", layout: ONE_PANE, focused: 1, zoomed: false, ...over }], active: 1, last: {}, seen: [] });
  expect(parseWorkspace(tab({}))).toEqual(ONE_TAB);
  const bad = [null, "", "{", "[]", '{"tabs":[],"active":1}', tab({ layout: twice }), tab({ focused: 9 }), tab({ id: 2 })];
  for (const json of bad) expect(parseWorkspace(json)).toBeNull();
});

test("a terminal is open once, wherever it is dropped", () => {
  const shown = (s: typeof ONE_TAB) => s.tabs.map((t) => openAddresses(t).join());
  let space = dropOn(reveal(ONE_TAB, "a", ""), "b", 1, "left");
  expect(shown(space)).toEqual(["b,a"]);
  space = dropOn(space, "b", 1, "center");
  expect(shown(space)).toEqual(["a,b"]);
  space = toNewTab(space, "a");
  expect(shown(space)).toEqual(["b", "a"]);
  // From another tab: at the edge it leaves that tab, which closes when empty.
  expect(shown(dropOn(space, "b", 1, "bottom"))).toEqual(["a,b"]);
  expect(shown(dropOn(space, "b", 1, "center"))).toEqual(["a", "b"]);
  expect(shown(dropOn(addTab(space), "b", 1, "center"))).toEqual(["a", "b"]);
  expect(dropOn(space, "a", 1, "left")).toBe(space);
  expect(reveal(space, "b", "").active).toBe(1);
});

test("tabs close and move", () => {
  const space = toNewTab(toNewTab(reveal(ONE_TAB, "a", ""), "b"), "c");
  expect(closeTab(space, 3).active).toBe(2);
  expect(closeTab(space, 1).active).toBe(3);
  const order = (s: typeof space) => s.tabs.map((t) => t.id);
  expect(order(moveTab(space, 3, 1))).toEqual([3, 1, 2]);
  expect(order(moveTab(space, 1, 3))).toEqual([2, 1, 3]);
  expect(order(moveTab(space, 1, null))).toEqual([2, 3, 1]);
  expect(moveTab(space, 1, 1)).toBe(space);
  expect(closeIn(space, activeTab(space), 1).tabs).toHaveLength(2);
  expect(closeTab(ONE_TAB, 1)).toEqual(ONE_TAB);
});

test("tabs go into others, and panes out to a place among the tabs", () => {
  const shown = (s: typeof ONE_TAB) => s.tabs.map((t) => openAddresses(t).join());
  const three = toNewTab(toNewTab(reveal(ONE_TAB, "a", ""), "b"), "c");
  let space = dropTab(three, 1, 1, "left");
  expect(shown(space)).toEqual(["b", "a,c"]);
  expect(panesOf(activeTab(space).layout).find((p) => p.id === activeTab(space).focused)!.address).toBe("a");
  // A tab with splits keeps them, under new ids.
  space = dropTab(selectTab(space, 2), 3, 1, "bottom");
  expect(shown(space)).toEqual(["b,a,c"]);
  expect(parseWorkspace(JSON.stringify(space))).toEqual(space);
  space = toNewTab(space, "c", 2);
  expect(shown(space)).toEqual(["c", "b,a"]);
  expect(openAddresses(activeTab(space))).toEqual(["c"]);
  // Its only pane takes the tab along.
  expect(shown(toNewTab(space, "c"))).toEqual(["b,a", "c"]);
  expect(shown(dropTab(addTab(three), 2, 1, "right"))).toEqual(["a", "c", "b"]);
  expect(dropTab(three, 3, 1, "left")).toBe(three);
});

const terminal = (address: string, space: string | null, provider: Terminal["provider"] = "codex") =>
  ({ address, space, provider, title: address, cwd: "/w" }) as Terminal;
const spaceOf = (id: string, tabs: Space["tabs"]): Space => ({ id, name: id, machine: null, folder: "/w", color: null, tabs });
const shown = (s: typeof ONE_TAB) => s.tabs.map((t) => `${t.space}:${openAddresses(t).join()}`);

test("each space has Herdr's tabs, and follows what starts and ends there", () => {
  const split = { row: true, children: ["sh", "a", "gone"], weights: [1, 3, 1] };
  const spaces = [spaceOf("x", [split, "b"]), spaceOf("y", ["c"])];
  const all = [terminal("sh", "x", null), terminal("a", "x"), terminal("b", "x"), terminal("c", "y"), terminal("loose", "y")];
  let space = followHerdr(ONE_TAB, spaces, all);
  expect(shown(space)).toEqual(["x:sh,a", "x:b", "y:c", "y:loose"]);
  // The agent leads, not the shell beside it.
  expect(openAddresses(activeTab(space))).toEqual(["sh", "a"]);
  expect(panesOf(activeTab(space).layout).find((p) => p.id === activeTab(space).focused)?.address).toBe("a");
  expect(followHerdr(space, spaces, all)).toBe(space);

  // Closed here, it stays closed, also after a restart; opened again, it is back in its space.
  space = closeTab(space, space.tabs[1]!.id);
  space = followHerdr(parseWorkspace(JSON.stringify(space))!, spaces, all);
  expect(shown(space)).toEqual(["x:sh,a", "y:c", "y:loose"]);
  space = reveal(selectSpace(space, "y"), "b", "x");
  expect([activeTab(space).space, openAddresses(activeTab(space))]).toEqual(["x", ["b"]]);
  // Coming back to a space brings back its last tab.
  expect(openAddresses(activeTab(selectSpace(selectSpace(space, "y"), "x")))).toEqual(["b"]);

  // Ended terminals leave, a space that is gone goes, a new one arrives.
  space = followHerdr(space, [spaceOf("x", ["b"]), spaceOf("z", ["n"])], [terminal("b", "x"), terminal("n", "z")]);
  expect(shown(space)).toEqual(["x:b", "z:n"]);
  // The last terminal of a space leaves an empty tab, which the next one fills.
  space = followHerdr(space, [spaceOf("x", []), spaceOf("z", ["n"])], [terminal("n", "z")]);
  expect(shown(space)).toEqual(["x:", "z:n"]);
  space = followHerdr(space, [spaceOf("x", ["m"]), spaceOf("z", ["n"])], [terminal("n", "z"), terminal("m", "x")]);
  expect(shown(space).toSorted()).toEqual(["x:m", "z:n"]);
  expect(activeTab(space).space).toBe("x");
});

test("a split of three keeps its proportions", () => {
  const layout = layoutOf({ row: true, children: ["a", "b", "c"], weights: [1, 1, 2] }, () => true)!;
  expect(arrange(layout).panes.map(([p, r]) => [p.address, r.x, r.w])).toEqual([["a", 0, 0.25], ["b", 0.25, 0.25], ["c", 0.5, 0.5]].map(([a, x, w]) => [a, expect.closeTo(x as number), expect.closeTo(w as number)]));
});

test("paths are short and space colours valid", () => {
  expect(["C:\\Users\\me\\x", "/home/me", "/Users/me/a", "/homely/me"].map(tidyPath)).toEqual(["~\\x", "~", "~/a", "/homely/me"]);
  expect([markOf("ansi4", 0), markOf("#ff0000", 0), markOf(null, 1), markOf("url(x)", 6)]).toEqual(["var(--ansi4)", "#ff0000", "var(--ansi3)", "var(--ansi6)"]);
});

test("colour codes become styles", () => {
  const E = "\x1b[";
  expect(parseAnsi(`a${E}1;31mb${E}22;39mc${E}38;5;208md${E}48;2;1;2;3me${E}0m${E}7mf${E}m${E}38:2::9:8:7;4:3mg\n`)).toEqual([
    { text: "a", style: undefined },
    { text: "b", style: { fontWeight: "var(--screen-bold)", color: "var(--ansi1)" } },
    { text: "c", style: undefined },
    { text: "d", style: { color: "rgb(255 135 0)" } },
    { text: "e", style: { color: "rgb(255 135 0)", background: "rgb(1 2 3)" } },
    { text: "f", style: { color: "var(--bg)", background: "var(--screen)" } },
    { text: "g\n", style: { color: "rgb(9 8 7)", textDecoration: "underline" } },
  ]);
  expect(plainText(`${E}1;97m❯ 1. Yes${E}0m`)).toBe("❯ 1. Yes");
});

test("only what a person does counts as typing", () => {
  expect(["a", "\x1b[A", "\x1b[<0;3;4M", "\x1b[<65;3;4M", "\x1b[<32;3;4M"].every(isTyping)).toBe(true);
  expect(["\x1b[I", "\x1b[O", "\x1b[<35;3;4M", "\x1b[<39;3;4M"].some(isTyping)).toBe(false);
  expect([sequenceOf("up", false), sequenceOf("up", true), sequenceOf("ctrl+c", false), sequenceOf("enter", false)]).toEqual(["\x1b[A", "\x1bOA", "\x03", "\r"]);
});

test("a sent message is found in the log, pictures and all", () => {
  const sent = (text: string, n = 0) => ({ text, pictures: Array(n).fill("p") });
  expect(sameMessage({ text: "[Image #1] [Image #2] Fix\nthis" }, sent("Fix this", 2))).toBe(true);
  expect(sameMessage({ text: "Fix this", images: ["1"] }, sent("Fix this", 1))).toBe(true);
  expect(sameMessage({ images: ["1"] }, sent("", 1))).toBe(true);
  expect(sameMessage({ text: "[Image #1]" }, sent("", 1))).toBe(true);
  expect(sameMessage({ text: "" }, sent("", 1))).toBe(false);
  expect(sameMessage({ text: "[Image #1]" }, sent("[Image #1]"))).toBe(true);
});

test("what is started for an empty pane goes there", () => {
  const first = reveal(ONE_TAB, "a", "");
  const [layout, pane] = splitPane(activeTab(first).layout, 1, "row", null);
  const space = { ...first, tabs: [{ ...activeTab(first), layout, focused: 1 }] };
  const into = { tab: space.active, pane };
  const filled = fillPane(space, "b", "", into);
  expect(filled.tabs.map(openAddresses)).toEqual([["a", "b"]]);
  // Listed before the answer came, so it had a tab already.
  expect(fillPane(addTab(space, "b"), "b", "", into).tabs.map(openAddresses)).toEqual([["a", "b"]]);
  // Taken in the meantime.
  expect(fillPane(filled, "c", "", into).tabs.map(openAddresses)).toEqual([["a", "b"], ["c"]]);
});

test("characters stand for the cells of a picture", () => {
  const at = (marks: string) => blanked(`\u{10eeee}${marks}`);
  expect(tileOf("a", 7, null)).toBeNull();
  expect(tileOf(" ", 7, null)).toBeNull();
  // Row 1, column 2, as Claude Code writes them.
  const tile = tileOf(at("\u030d\u030e"), 0xd9e5bc, null);
  expect(tile).toEqual({ id: 0xd9e5bc, row: 1, col: 2 });
  // Without marks it goes on from the one before, unless that is of another picture.
  expect(tileOf(at(""), 0xd9e5bc, tile)).toEqual({ id: 0xd9e5bc, row: 1, col: 3 });
  expect(tileOf(at(""), 5, tile)).toEqual({ id: 5, row: 0, col: 0 });
  expect(tileOf(at("\u0305\u0305\u030e"), 5, null)?.id).toBe(2 * 2 ** 24 + 5);
  expect(blanked("a\u{10eeee}\u0305|e\u0301")).toBe(`a${at("\u0305")}|e\u0301`);
  expect(readCommand("a=T,U=1,i=7;abc=")).toEqual([{ a: "T", U: "1", i: "7" }, "abc="]);
});

test("history that is fetched goes above what is shown, also when more came since", () => {
  const all = Array.from({ length: 300 }, (_, i) => (i % 3 ? `\x1b[3${i % 8}mline ${i}\x1b[0m` : ""));
  const shown = all.slice(200, 280).join("\n");
  expect(linesAbove(all.slice(50).join("\n"), shown)).toBe(all.slice(50, 200).join("\n"));
  expect(linesAbove(shown, shown)).toBe("");
  expect(linesAbove("something else", shown)).toBeNull();
});

test("above a full screen comes what was said before the first message on it", () => {
  const messages: Message[] = [{ id: 1, role: "user", text: "please look at this" }, say(2, "**Found** the cause of it"), use(3), say(4, "All of it is fixed now")];
  expect(messagesAbove(messages, "● \x1b[1mFound\x1b[0m the\n  cause of it\n\n● All of it is fixed now").map((m) => m.id)).toEqual([1]);
  expect(messagesAbove(messages, "nothing of it")).toBe(messages);
  expect(plainText(asText(use(5, { name: "Bash", target: "ls\n-l" }), "[Image]"))).toBe("● Bash ls");
});
