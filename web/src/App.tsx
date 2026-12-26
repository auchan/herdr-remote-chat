import { useEffect, useState } from "react";
import { AgentList } from "./components/AgentList";
import { ChatView } from "./components/ChatView";
import { Login } from "./components/Login";
import { Settings } from "./components/Settings";
import { Button } from "./components/ui";
import { w } from "./lib/i18n";
import { closeTerminal, useStore } from "./lib/store";

export function App() {
  const connection = useStore((s) => s.connection);
  const terminals = useStore((s) => s.terminals);
  const selected = useStore((s) => s.selected);
  const [settings, setSettings] = useState(false);
  const terminal = terminals?.find((t) => t.address === selected);
  const waiting = terminals?.filter((t) => t.status === "blocked").length ?? 0;
  useEffect(() => {
    document.title = `${waiting ? `(${waiting}) ` : ""}${terminal?.title ?? "Herdr"}`;
  }, [waiting, terminal?.title]);

  if (connection === "login") return <Login />;
  return (
    <div className="flex h-dvh flex-col">
      {connection === "offline" && (
        <p role="status" className="bg-fill px-4 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5 text-center text-[13px] text-muted">{w.offline}</p>
      )}
      {connection === "gateway" && (
        <div role="alert" className="flex items-center justify-center gap-3 bg-warn-fill px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 text-sm text-warn">
          {w.signInExpired}
          <Button onClick={() => location.reload()}>{w.signInAgain}</Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className={`w-full shrink-0 bg-side md:block md:w-72 md:border-r md:border-line lg:w-80 ${selected ? "hidden" : ""}`}>
          <AgentList selected={selected} onSettings={() => setSettings(true)} />
        </aside>
        <main className={`min-w-0 flex-1 md:block ${selected ? "" : "hidden"}`}>
          {terminal ? <ChatView terminal={terminal} />
          : selected && terminals ?
            <div className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center text-muted">
              <p>{w.terminalGone}</p>
              <Button onClick={closeTerminal}>{w.backToList}</Button>
            </div>
          : <p className="grid h-full place-content-center p-6 text-sm text-faint">{selected ? w.connecting : w.chooseAgent}</p>}
        </main>
      </div>
      {settings && <Settings onClose={() => setSettings(false)} />}
    </div>
  );
}
