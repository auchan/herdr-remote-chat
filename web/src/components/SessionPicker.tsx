import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { timeAgo } from "../lib/format";
import type { ChatUpdate, SessionSummary, Terminal } from "../lib/types";
import { Button, Sheet } from "./ui";

export function SessionPicker({ terminal, match, onClose }: { terminal: Terminal; match: ChatUpdate["match"]; onClose: () => void }) {
  const [data, setData] = useState<{ sessions: SessionSummary[]; current: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    api.sessions(terminal.address).then(setData, fail);
  }, [terminal.address]);
  const choose = (filePath: string | null) => api.bind(terminal.address, filePath).then(onClose, fail);

  return (
    <Sheet title="选择会话" onClose={onClose}>
      <p className="text-sm text-muted">
        {match === "exact" ? "已自动找到这个终端正在使用的会话，一般不用改。"
        : match === "manual" ? "现在显示的是你手动选的会话。"
        : "没能确定这个终端在用哪个会话，可以在这里指定。"}
      </p>
      {match === "manual" && <Button className="mt-3" onClick={() => void choose(null)}>改回自动匹配</Button>}
      {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
      {!data && !error && <p className="mt-4 text-sm text-faint">正在加载</p>}
      <ul className="-mx-2.5 mt-3">
        {data?.sessions.map((s) => (
          <li key={s.filePath}>
            <button
              type="button"
              onClick={() => void choose(s.filePath)}
              className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left hover:bg-fill"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{s.title ?? "未命名会话"}</span>
                <span className="block truncate text-xs text-faint">{timeAgo(s.mtimeMs)} · {s.id.slice(0, 8)}</span>
              </span>
              {s.filePath === data.current && <Check size={16} aria-label="正在显示" />}
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
