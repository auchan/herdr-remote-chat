import type { ChatUpdate, Message, ToolCall } from "./types";

export type Step = { type: "tool"; key: string; tool: ToolCall } | { type: "thinking"; key: string; text: string };

export type Block =
  | { type: "text"; key: string; text: string }
  | { type: "steps"; key: string; steps: Step[] };

export interface Turn {
  key: string;
  role: "user" | "assistant";
  blocks: Block[];
  images: number;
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
    images: messages.reduce((n, m) => n + (m.images ?? 0), 0),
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

export function summarize(steps: Step[]): string {
  const count = (kind: ToolCall["kind"]) => steps.filter((s) => s.type === "tool" && s.tool.kind === kind).length;
  const files = new Set(steps.flatMap((s) => (s.type === "tool" && s.tool.kind === "edit" ? [s.tool.target ?? s.key] : [])));
  const parts = [
    files.size && `编辑了 ${files.size} 个文件`,
    count("command") && `运行了 ${count("command")} 条命令`,
    count("read") && `读取了 ${count("read")} 个文件`,
    count("search") && `搜索了 ${count("search")} 次`,
    count("web") && `查了 ${count("web")} 次网页`,
    count("agent") && `派出了 ${count("agent")} 个子 Agent`,
    count("plan") && "更新了计划",
    count("other") && `调用了 ${count("other")} 个工具`,
  ].filter(Boolean);
  return parts.length ? parts.join("，") : "思考过程";
}
