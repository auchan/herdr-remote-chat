import { useEffect, useState } from "react";
import { AgentList, AgentRail } from "./components/AgentList";
import { ChatView } from "./components/ChatView";
import { Login } from "./components/Login";
import { Panes } from "./components/Panes";
import { Settings } from "./components/Settings";
import { TabBar } from "./components/TabBar";
import { Button } from "./components/ui";
import { w } from "./lib/i18n";
import { closeTerminal, useStore } from "./lib/store";

export function App() {
  const connection = useStore((s) => s.connection);
  const terminals = useStore((s) => s.terminals);
  const selected = useStore((s) => s.selected);
  const wide = useStore((s) => s.wide);
  const [settings, setSettings] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("list") === "collapsed");
  const collapse = (to: boolean) => {
    localStorage.setItem("list", to ? "collapsed" : "open");
    setCollapsed(to);
  };
  const terminal = terminals?.find((t) => t.address === selected);
  const waiting = terminals?.filter((t) => t.status === "blocked").length ?? 0;
  useEffect(() => {
    document.title = `${waiting ? `(${waiting}) ` : ""}${terminal?.title ?? "Herdr"}`;
  }, [waiting, terminal?.title]);

  if (connection === "login") return <Login />;
  return (
    <div className="flex h-dvh flex-col bg-side">
      {connection === "offline" && (
        <p role="status" className="bg-fill px-4 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5 text-center text-[13px] text-muted">{w.offline}</p>
      )}
      {connection === "gateway" && (
        <div role="alert" className="flex items-center justify-center gap-3 bg-warn-fill px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 text-sm text-warn">
          {w.signInExpired}
          <Button onClick={() => location.reload()}>{w.signInAgain}</Button>
        </div>
      )}
      {wide ?
        <div className="flex min-h-0 flex-1">
          <aside className={`shrink-0 ${collapsed ? "w-12 touch:w-14" : "w-72 lg:w-76"}`}>
            {collapsed ?
              <AgentRail onSettings={() => setSettings(true)} onExpand={() => collapse(false)} />
            : <AgentList onSettings={() => setSettings(true)} onCollapse={() => collapse(true)} />}
          </aside>
          <main className="flex min-w-0 flex-1 flex-col pr-[5px] pb-[5px]">
            <TabBar />
            <Panes />
          </main>
        </div>
      : !selected ?
        <aside className="min-h-0 flex-1"><AgentList onSettings={() => setSettings(true)} onCollapse={() => collapse(true)} /></aside>
      : <main className="min-h-0 flex-1 bg-bg">
          {terminal ? <ChatView terminal={terminal} />
          : terminals ?
            <div className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center text-muted">
              <p>{w.terminalGone}</p>
              <Button onClick={closeTerminal}>{w.backToList}</Button>
            </div>
          : <p className="grid h-full place-content-center p-6 text-sm text-faint">{w.connecting}</p>}
        </main>}
      {settings && <Settings onClose={() => setSettings(false)} />}
    </div>
  );
}
