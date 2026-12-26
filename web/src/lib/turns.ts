import { w } from "./i18n";
import type { ChatUpdate, Message, ToolCall } from "./types";

export type Step = { type: "tool"; key: string; tool: ToolCall } | { type: "thinking"; key: string; text: string };

export type Block =
  | { type: "text"; key: string; text: string }
  | { type: "steps"; key: string; steps: Step[] };

export interface Turn {
  key: string;
  role: "user" | "assistant";
  blocks: Block[];
  images: string[];
  timestamp?: string;
  messages: Message[];
}

/** Joins consecutive assistant records into turns, with runs of tool calls and thinking folded together. */
export function toTurns(messages: Message[], previous: Turn[] = []): Turn[] {
  const groups: Message[][] = [];
  for (const message of messages) {
    const last = groups.at(-1);
    if (last && message.role === "assistant" && last[0]!.role === "assistant") last.push(message);
    else groups.push([message]);
  }
  // Unchanged turns keep their identity, so React can skip them.
  const known = new Map(previous.map((turn) => [turn.key, turn]));
  return groups.map((group) => {
    const old = known.get(String(group[0]!.id));
    const same = old && old.messages.length === group.length && old.messages.every((m, i) => m === group[i]);
    return same ? old : buildTurn(group);
  });
}

function buildTurn(messages: Message[]): Turn {
  const first = messages[0]!;
  const blocks: Block[] = [];
  const addStep = (step: Step) => {
    const last = blocks.at(-1);
    if (last?.type === "steps") last.steps.push(step);
    else blocks.push({ type: "steps", key: step.key, steps: [step] });
  };
  for (const m of messages) {
    if (m.thinking) addStep({ type: "thinking", key: `${m.id}-think`, text: m.thinking });
    if (m.text) blocks.push({ type: "text", key: `${m.id}-text`, text: m.text });
    m.tools?.forEach((tool, i) => addStep({ type: "tool", key: `${m.id}-${i}`, tool }));
  }
  return {
    key: String(first.id),
    role: first.role,
    blocks,
    images: messages.flatMap((m) => m.images ?? []),
    timestamp: messages.at(-1)!.timestamp,
    messages,
  };
}

export function mergeMessages(current: Message[], update: Pick<ChatUpdate, "reset" | "messages">): Message[] {
  if (update.reset) return update.messages;
  const changed = new Map(update.messages.map((m) => [m.id, m]));
  const merged = current.map((m) => changed.get(m.id) ?? m);
  // Ids grow with position in the log. Ones before our first belong to history not loaded yet.
  const lastId = current.at(-1)?.id ?? -1;
  return merged.concat(update.messages.filter((m) => m.id > lastId));
}

export function countDiff(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

export function summarize(steps: Step[], words = w): string {
  const tools = steps.flatMap((s) => (s.type === "tool" ? [s.tool] : []));
  // Editing one file five times is still one file.
  const files = new Set(tools.filter((t) => t.kind === "edit").map((t) => t.target ?? t));
  const kinds = ["edit", "command", "read", "search", "web", "agent", "plan", "other"] as const;
  const parts = kinds.flatMap((kind) => {
    const n = kind === "edit" ? files.size : tools.filter((t) => t.kind === kind).length;
    return n ? [words.summary[kind](n)] : [];
  });
  return parts.length ? words.summaryOf(parts) : words.thinking;
}

/** Whether a message in the log is the one that was sent from here. Agents may reflow the text. */
export function sameMessage(logged: Pick<Message, "text" | "images">, sent: { text: string; pictures: unknown[] }): boolean {
  const plain = (text: string) => text.replace(/\s+/g, "");
  const text = logged.text ?? "";
  if (!sent.pictures.length) return plain(text) === plain(sent.text);
  // They write "[Image #1]" where a picture was pasted.
  const bare = text.replace(/\[Image #\d+\]/g, "");
  return plain(bare) === plain(sent.text) && (sent.text !== "" || bare !== text || !!logged.images?.length);
}
