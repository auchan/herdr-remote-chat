import { expect, test } from "vitest";
import { describe, en, wordsFor, zh } from "./i18n";
import {
  activeTab, addTab, arrange, closeIn, closePane, closeTab, dropOn, type Layout, moveTab, ONE_TAB, openAddresses, panesOf,
  parseWorkspace, resizeSplit, reveal, showIn, splitPane, toNewTab,
} from "./panes";

const ONE_PANE: Layout = { id: 1, address: null };
import { findPrompt } from "./prompt";
import { countDiff, mergeMessages, summarize, toTurns } from "./turns";
import type { Message, ToolCall } from "./types";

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
  expect(prompt.expect).toHaveLength(3);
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
  const space = { tabs: [{ id: 1, layout, focused: 1, zoomed: false }], active: 1 };
  expect(parseWorkspace(JSON.stringify(space))).toEqual(space);
});

test("damaged saved tabs are ignored", () => {
  const twice = { id: 3, dir: "row", ratio: 0.5, children: [ONE_PANE, ONE_PANE] };
  const tab = (over: object) => JSON.stringify({ tabs: [{ id: 1, layout: ONE_PANE, focused: 1, zoomed: false, ...over }], active: 1 });
  expect(parseWorkspace(tab({}))).toEqual(ONE_TAB);
  const bad = [null, "", "{", "[]", '{"tabs":[],"active":1}', tab({ layout: twice }), tab({ focused: 9 }), tab({ id: 2 })];
  for (const json of bad) expect(parseWorkspace(json)).toBeNull();
});

test("a terminal is open once, wherever it is dropped", () => {
  const shown = (s: typeof ONE_TAB) => s.tabs.map((t) => openAddresses(t).join());
  let space = dropOn(reveal(ONE_TAB, "a"), "b", 1, "left");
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
  expect(reveal(space, "b").active).toBe(1);
});

test("tabs close and move", () => {
  const space = toNewTab(toNewTab(reveal(ONE_TAB, "a"), "b"), "c");
  expect(closeTab(space, 3).active).toBe(2);
  expect(closeTab(space, 1).active).toBe(3);
  expect(moveTab(space, 3, 0).tabs.map((t) => t.id)).toEqual([3, 1, 2]);
  expect(closeIn(space, activeTab(space), 1).tabs).toHaveLength(2);
  expect(closeTab(ONE_TAB, 1)).toEqual(ONE_TAB);
});
