import { Globe, type LucideIcon, Palette, Settings2, Smartphone } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { renderSVG } from "uqr";
import { api } from "../lib/api";
import { describe, w } from "../lib/i18n";
import { changeLook, useLook } from "../lib/look";
import { logOut, useStore } from "../lib/store";
import type { AccessMode, AccessSettings, AccessStatus } from "../lib/types";
import { CopyButton } from "./Markdown";
import { Look, Segmented } from "./Look";
import { Button, Group, Sheet, SettingText, settingRow } from "./ui";

const MODES: AccessMode[] = ["off", "named", "tailscale", "quick"];

/** How phones connect is set up only on the computer itself: from afar, a change could cut you off. */
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);

const input =
  "w-full rounded-lg border border-line bg-raised px-2.5 py-1.5 text-base outline-none focus:border-accent sm:w-70 sm:text-[0.8125rem]";

function PairPhone({ access }: { access: AccessStatus | null }) {
  const [pairing, setPairing] = useState<{ code: string; until: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => setPairing(null), pairing.until - Date.now());
    return () => clearTimeout(timer);
  }, [pairing]);
  const issue = () =>
    api.pair().then(
      (p) => (setPairing({ code: p.code, until: Date.now() + p.expiresIn * 1000 }), setError(null)),
      (e: Error) => setError(e.message),
    );

  const origin = access?.phase === "online" ? access.url : null;
  const link = `${origin}/#pair=${pairing?.code}`;
  return (
    <Group title={w.phone}>
      {!origin ?
        <div className={settingRow}><SettingText title={w.phoneUnreachable} about={w.phoneFirst} /></div>
      : !pairing ?
        <div className={settingRow}>
          <SettingText title={w.qr} about={error ?? w.worksOnce} bad={error !== null} />
          <Button variant="primary" onClick={() => void issue()}>{w.create}</Button>
        </div>
      : <div className="flex flex-col items-center gap-5 p-4 sm:flex-row">
          <img
            alt={w.qr}
            className="size-48 shrink-0 rounded-lg border border-line bg-white p-1.5"
            src={`data:image/svg+xml,${encodeURIComponent(renderSVG(link, { border: 1 }))}`}
          />
          <div className="min-w-0 space-y-3">
            <SettingText title={w.scan} about={w.worksOnce} />
            <SettingText title={w.orType} about={w.typeAt(origin.replace("https://", ""))} />
            <p className="flex items-center gap-1 font-mono text-lg">{pairing.code}<CopyButton text={link} /></p>
            <Button onClick={() => void issue()}>{w.newCode}</Button>
          </div>
        </div>}
    </Group>
  );
}

function Connection({ access }: { access: AccessStatus | null }) {
  const [saved, setSaved] = useState<AccessSettings | null>(null);
  const [draft, setDraft] = useState<AccessSettings | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    api.accessSettings().then((s) => (setSaved(s), setDraft(s)), fail);
  }, []);
  if (!draft || !saved || !access) return <p className="text-sm text-faint">{error ?? w.loading}</p>;

  const dirty = !saved.saved || JSON.stringify(saved) !== JSON.stringify(draft) || token.trim() !== "";
  const on = access.phase === "online" || access.phase === "starting";
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const apply = () =>
    run(async () => {
      const { hasTunnelToken: _token, saved: _saved, ...settings } = draft;
      const next = await api.saveAccess({ ...settings, tunnelToken: token || undefined });
      setSaved(next);
      setDraft(next);
      setToken("");
      await api.startAccess();
    });
  const undo = () => {
    setDraft(saved);
    setToken("");
    setError(null);
  };

  return (
    <div className="space-y-6">
      {saved.mode !== "off" && (
        <Group title={w.status}>
          <div className={settingRow}>
            <SettingText
              title={w.phases[access.phase]}
              about={access.error ? describe(access.errorCode, access.error) : access.url}
              bad={access.phase === "failed"}
            />
            <Button disabled={busy} onClick={() => void run(on ? api.stopAccess : api.startAccess)}>{on ? w.disconnect : w.connect}</Button>
          </div>
          {access.actionUrl && (
            <a className={`${settingRow} text-sm text-accent`} href={access.actionUrl} target="_blank" rel="noreferrer">{w.finishTailscale}</a>
          )}
        </Group>
      )}
      <Group title={w.connection}>
        {MODES.map((mode) => (
          <label key={mode} className={`${settingRow} cursor-pointer`}>
            <SettingText title={w.modes[mode][0]} about={w.modes[mode][1]} />
            <input type="radio" name="mode" className="size-4 accent-(--accent)" checked={draft.mode === mode} onChange={() => setDraft({ ...draft, mode })} />
          </label>
        ))}
      </Group>
      {draft.mode !== "off" && (
        <Group title={w.options}>
          {draft.mode === "named" && (
            <>
              <label className={`${settingRow} flex-wrap sm:flex-nowrap`}>
                <SettingText title={w.publicUrl} />
                <input className={input} inputMode="url" placeholder="https://chat.example.com" value={draft.tunnelUrl} onChange={(e) => setDraft({ ...draft, tunnelUrl: e.target.value })} />
              </label>
              <label className={`${settingRow} flex-wrap sm:flex-nowrap`}>
                <SettingText title={w.tunnelToken} about={draft.hasTunnelToken ? w.tokenSaved : w.tokenNeeded} />
                <input className={input} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
              </label>
            </>
          )}
          <label className={`${settingRow} cursor-pointer`}>
            <SettingText title={w.autoConnect} />
            <input
              type="checkbox"
              role="switch"
              checked={draft.autoStart}
              onChange={(e) => setDraft({ ...draft, autoStart: e.target.checked })}
              className="h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-fill-strong p-0.5 transition-colors before:block before:size-4 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-accent checked:before:translate-x-4"
            />
          </label>
        </Group>
      )}
      {error && !dirty && <p role="alert" className="text-[0.8125rem] text-bad">{error}</p>}
      {dirty && (
        <div className="sticky -bottom-5 -mx-5 flex items-center gap-2 border-t border-line bg-raised px-5 py-3 md:-mx-7 md:px-7">
          <p role={error ? "alert" : undefined} className={`min-w-0 flex-1 text-[0.78125rem] leading-snug ${error ? "text-bad" : "text-muted"}`}>
            {error ?? (saved.saved ? w.saveAbout : w.notSaved)}
          </p>
          <Button disabled={busy} onClick={undo}>{w.undo}</Button>
          <Button variant="primary" disabled={busy} onClick={() => void apply()}>
            {busy ? w.wait : draft.mode === "off" ? w.save : w.saveAndConnect}
          </Button>
        </div>
      )}
    </div>
  );
}

function General() {
  const { view } = useLook();
  return (
    <Group title={w.general}>
      <div className={`${settingRow} flex-wrap`}>
        <SettingText title={w.showAgents} about={w.showAgentsAbout} />
        <Segmented label={w.showAgents} options={[["chat", w.conversation], ["terminal", w.terminal]]} value={view} onChange={(to) => changeLook({ view: to })} />
      </div>
      <div className={settingRow}>
        <SettingText title={w.thisDevice} about={w.signOutAbout} />
        <Button onClick={() => void logOut()}>{w.signOut}</Button>
      </div>
    </Group>
  );
}

type SectionId = "look" | "phone" | "connection" | "general";
const SECTIONS: { id: SectionId; icon: LucideIcon; name: () => string }[] = [
  { id: "look", icon: Palette, name: () => w.look },
  ...(isLocal ? [
    { id: "phone", icon: Smartphone, name: () => w.phone } as const,
    { id: "connection", icon: Globe, name: () => w.connection } as const,
  ] : []),
  { id: "general", icon: Settings2, name: () => w.general },
];

export function Settings({ onClose }: { onClose: () => void }) {
  const access = useStore((s) => s.access);
  const [section, setSection] = useState<SectionId>("look");

  const nav = SECTIONS.map(({ id, icon: Icon, name }) => (
    <button
      key={id}
      type="button"
      aria-current={section === id || undefined}
      onClick={() => setSection(id)}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-fill ${section === id ? "bg-fill" : "text-muted"}`}
    >
      <Icon size="0.9375rem" className={section === id ? "text-accent" : "text-faint"} />
      {name()}
    </button>
  ));
  // One section at a time beside the list; on narrow screens there is no list, so all of them.
  const page = (id: SectionId, content: ReactNode) => <div className={section === id ? "" : "md:hidden"}>{content}</div>;
  return (
    <Sheet title={w.settings} nav={nav} onClose={onClose}>
      <div className="space-y-6 md:space-y-0">
        {page("look", <Look />)}
        {isLocal && page("phone", <PairPhone access={access} />)}
        {isLocal && page("connection", <Connection access={access} />)}
        {page("general", <General />)}
      </div>
    </Sheet>
  );
}
