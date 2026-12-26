import { expect, test } from "vitest";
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
  expect(steps.type === "steps" && summarize(steps.steps)).toBe("编辑了 1 个文件，运行了 1 条命令");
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
