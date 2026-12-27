import { Check, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { tidyPath, timeAgo } from "../lib/format";
import { w } from "../lib/i18n";
import type { ChatUpdate, SessionSummary, Terminal } from "../lib/types";
import { Segmented } from "./Look";
import { Button, Sheet } from "./ui";

export function SessionPicker({ terminal, match, onClose }: { terminal: Terminal; match: ChatUpdate["match"]; onClose: () => void }) {
  const [data, setData] = useState<{ sessions: SessionSummary[]; current: string | null; byFolder?: boolean } | null>(null);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    let wanted = true;
    api.sessions(terminal.address, all).then((found) => wanted && setData(found), fail);
    return () => void (wanted = false);
  }, [terminal.address, all]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = data?.sessions.filter((s) => {
    const text = `${s.title ?? w.untitled} ${s.id} ${(all && s.folder) || ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const choose = (filePath: string | null) => api.bind(terminal.address, filePath).then(onClose, fail);

  return (
    <Sheet title={w.chooseSession} onClose={onClose}>
      <p className="text-sm text-muted">
        {match === "exact" ? w.sessionExact
        : match === "manual" ? w.sessionManual
        : w.sessionUnknown}
      </p>
      {match === "manual" && <Button className="mt-3" onClick={() => void choose(null)}>{w.matchAgain}</Button>}
      {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
      {!data && !error && <p className="mt-4 text-sm text-faint">{w.loading}</p>}
      {data && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label className="flex h-8 min-w-40 flex-1 items-center gap-2 rounded-lg bg-fill px-2.5 text-faint focus-within:ring-1 focus-within:ring-accent touch:h-11">
            <Search size="0.8125rem" className="shrink-0" />
            <input
              type="search"
              aria-label={w.search}
              placeholder={w.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-fg outline-none placeholder:text-faint touch:text-base"
            />
          </label>
          {data.byFolder && <Segmented label={w.sessionsOf} options={[["here", w.thisFolder], ["all", w.allFolders]]} value={all ? "all" : "here"} onChange={(to) => setAll(to === "all")} />}
        </div>
      )}
      {data && !shown?.length && <p className="mt-4 text-sm text-faint">{w.noSessions}</p>}
      <ul className="-mx-2.5 mt-3">
        {shown?.map((s) => (
          <li key={s.filePath}>
            <button
              type="button"
              onClick={() => void choose(s.filePath)}
              className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left hover:bg-fill"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{s.title ?? w.untitled}</span>
                <span className="block truncate text-xs text-faint">{timeAgo(s.mtimeMs)} · {s.id.slice(0, 8)}{all && s.folder && ` · ${tidyPath(s.folder)}`}</span>
              </span>
              {s.filePath === data?.current && <Check size="1rem" aria-label={w.showing} />}
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
