import { useEffect, useState } from "react";
import { AgentList, AgentRail } from "./components/AgentList";
import { ChatView } from "./components/ChatView";
import { Drawer } from "./components/Drawer";
import { Ending } from "./components/Ending";
import { FilePanel } from "./components/FilePanel";
import { Login } from "./components/Login";
import { NewSpace } from "./components/NewSession";
import { Panes } from "./components/Panes";
import { Settings } from "./components/Settings";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { Button } from "./components/ui";
import { w } from "./lib/i18n";
import { useLook } from "./lib/look";
import { closeTerminal, useStore } from "./lib/store";

export function App() {
  const connection = useStore((s) => s.connection);
  const terminals = useStore((s) => s.terminals);
  const selected = useStore((s) => s.selected);
  const wide = useStore((s) => s.wide);
  const [settings, setSettings] = useState(false);
  const [newSpace, setNewSpace] = useState<{ machine: string | null } | null>(null);
  const { sidebar } = useLook();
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
  const hidden = collapsed && sidebar === "hide";
  const list = <AgentList onSettings={() => setSettings(true)} onCollapse={() => collapse(true)} onNewSpace={(machine) => setNewSpace({ machine })} />;
  return (
    <div className="flex h-dvh flex-col bg-side">
      {connection === "offline" && (
        <p role="status" className="bg-fill px-4 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5 text-center text-[0.8125rem] text-muted">{w.offline}</p>
      )}
      {connection === "gateway" && (
        <div role="alert" className="flex items-center justify-center gap-3 bg-warn-fill px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 text-sm text-warn">
          {w.signInExpired}
          <Button onClick={() => location.reload()}>{w.signInAgain}</Button>
        </div>
      )}
      {wide ?
        <div className="flex min-h-0 flex-1">
          {!hidden && (
            <Sidebar collapsed={collapsed} collapse={collapse} foldable={sidebar !== "hide"}>
              {collapsed ? <AgentRail onSettings={() => setSettings(true)} onExpand={() => collapse(false)} /> : list}
            </Sidebar>
          )}
          <main className={`flex min-w-0 flex-1 flex-col pr-2 pb-2 ${hidden ? "pl-2" : ""}`}>
            <TabBar onNewSpace={() => setNewSpace({ machine: null })} onShowList={hidden ? () => collapse(false) : undefined} />
            <Panes />
          </main>
          <FilePanel />
        </div>
      : !selected ?
        <aside className="min-h-0 flex-1">{list}</aside>
      : <Drawer list={list} current={selected}>
          {(show) => terminal ? <ChatView terminal={terminal} onShowList={show} />
          : terminals ?
            <div className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center text-muted">
              <p>{w.terminalGone}</p>
              <Button onClick={closeTerminal}>{w.backToList}</Button>
            </div>
          : <p className="grid h-full place-content-center p-6 text-sm text-faint">{w.connecting}</p>}
        </Drawer>}
      {newSpace && <NewSpace machine={newSpace.machine} onClose={() => setNewSpace(null)} />}
      {!wide && <FilePanel />}
      <Ending />
      {settings && <Settings onClose={() => setSettings(false)} />}
    </div>
  );
}
