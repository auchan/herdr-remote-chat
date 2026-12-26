import { Globe, type LucideIcon, Settings2, Smartphone } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { renderSVG } from "uqr";
import { api } from "../lib/api";
import { describe, w } from "../lib/i18n";
import { logOut, useStore } from "../lib/store";
import { applyTheme, savedTheme, type Theme } from "../lib/theme";
import type { AccessMode, AccessSettings, AccessStatus } from "../lib/types";
import { CopyButton } from "./Markdown";
import { Button, Sheet } from "./ui";

// Laid out like Herdr's own Settings, as is the desktop panel (mods/remote-chat).

const MODES: AccessMode[] = ["off", "named", "tailscale", "quick"];

/** How phones connect is set up only on the computer itself: from afar, a change could cut you off. */
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="px-0.5 pb-2 text-[13px] font-semibold">{title}</h3>
      <div className="divide-y divide-line rounded-xl border border-line bg-bg">{children}</div>
    </section>
  );
}

function Text({ title, about, bad }: { title: string; about?: string | null; bad?: boolean }) {
  return (
    <span className="block min-w-0 flex-1">
      <span className="block text-sm leading-snug">{title}</span>
      {about && <span className={`mt-0.5 block text-[12.5px] leading-snug break-words ${bad ? "text-bad" : "text-muted"}`}>{about}</span>}
    </span>
  );
}

const row = "flex min-h-13 w-full items-center gap-x-3 gap-y-2 px-4 py-3";
const input =
  "w-full rounded-lg border border-line bg-raised px-2.5 py-1.5 text-base outline-none focus:border-accent sm:w-70 sm:text-[13px]";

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
        <div className={row}><Text title={w.phoneUnreachable} about={w.phoneFirst} /></div>
      : !pairing ?
        <div className={row}>
          <Text title={w.qr} about={error ?? w.worksOnce} bad={error !== null} />
          <Button variant="primary" onClick={() => void issue()}>{w.create}</Button>
        </div>
      : <div className="flex flex-col items-center gap-5 p-4 sm:flex-row">
          <img
            alt={w.qr}
            className="size-48 shrink-0 rounded-lg border border-line bg-white p-1.5"
            src={`data:image/svg+xml,${encodeURIComponent(renderSVG(link, { border: 1 }))}`}
          />
          <div className="min-w-0 space-y-3">
            <Text title={w.scan} about={w.worksOnce} />
            <Text title={w.orType} about={w.typeAt(origin.replace("https://", ""))} />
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
          <div className={row}>
            <Text
              title={w.phases[access.phase]}
              about={access.error ? describe(access.errorCode, access.error) : access.url}
              bad={access.phase === "failed"}
            />
            <Button disabled={busy} onClick={() => void run(on ? api.stopAccess : api.startAccess)}>{on ? w.disconnect : w.connect}</Button>
          </div>
          {access.actionUrl && (
            <a className={`${row} text-sm text-accent`} href={access.actionUrl} target="_blank" rel="noreferrer">{w.finishTailscale}</a>
          )}
        </Group>
      )}
      <Group title={w.connection}>
        {MODES.map((mode) => (
          <label key={mode} className={`${row} cursor-pointer`}>
            <Text title={w.modes[mode][0]} about={w.modes[mode][1]} />
            <input type="radio" name="mode" className="size-4 accent-(--accent)" checked={draft.mode === mode} onChange={() => setDraft({ ...draft, mode })} />
          </label>
        ))}
      </Group>
      {draft.mode !== "off" && (
        <Group title={w.options}>
          {draft.mode === "named" && (
            <>
              <label className={`${row} flex-wrap sm:flex-nowrap`}>
                <Text title={w.publicUrl} />
                <input className={input} inputMode="url" placeholder="https://chat.example.com" value={draft.tunnelUrl} onChange={(e) => setDraft({ ...draft, tunnelUrl: e.target.value })} />
              </label>
              <label className={`${row} flex-wrap sm:flex-nowrap`}>
                <Text title={w.tunnelToken} about={draft.hasTunnelToken ? w.tokenSaved : w.tokenNeeded} />
                <input className={input} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
              </label>
            </>
          )}
          <label className={`${row} cursor-pointer`}>
            <Text title={w.autoConnect} />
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
      {error && !dirty && <p role="alert" className="text-[13px] text-bad">{error}</p>}
      {dirty && (
        <div className="sticky -bottom-5 -mx-5 flex items-center gap-2 border-t border-line bg-raised px-5 py-3 md:-mx-7 md:px-7">
          <p role={error ? "alert" : undefined} className={`min-w-0 flex-1 text-[12.5px] leading-snug ${error ? "text-bad" : "text-muted"}`}>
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
  const [theme, setTheme] = useState(savedTheme);
  const choose = (next: Theme) => {
    setTheme(next);
    applyTheme(next);
  };
  return (
    <Group title={w.general}>
      <div className={`${row} flex-wrap`}>
        <Text title={w.appearance} />
        <div role="group" aria-label={w.appearance} className="flex gap-0.5 rounded-lg bg-fill p-0.5">
          {(["system", "light", "dark"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={theme === value}
              onClick={() => choose(value)}
              className={`min-h-7 rounded-md px-3 text-[13px] touch:min-h-10 ${theme === value ? "bg-raised font-medium shadow-sm dark:bg-fill-strong" : "text-muted hover:text-fg"}`}
            >
              {w.themes[value]}
            </button>
          ))}
        </div>
      </div>
      <div className={row}>
        <Text title={w.thisDevice} about={w.signOutAbout} />
        <Button onClick={() => void logOut()}>{w.signOut}</Button>
      </div>
    </Group>
  );
}

type SectionId = "phone" | "connection" | "general";
const SECTIONS: { id: SectionId; icon: LucideIcon; name: string }[] = [
  { id: "phone", icon: Smartphone, name: w.phone },
  { id: "connection", icon: Globe, name: w.connection },
  { id: "general", icon: Settings2, name: w.general },
];

export function Settings({ onClose }: { onClose: () => void }) {
  const access = useStore((s) => s.access);
  const [section, setSection] = useState<SectionId>("phone");
  if (!isLocal) return <Sheet title={w.settings} onClose={onClose}><General /></Sheet>;

  const nav = SECTIONS.map(({ id, icon: Icon, name }) => (
    <button
      key={id}
      type="button"
      aria-current={section === id || undefined}
      onClick={() => setSection(id)}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-fill ${section === id ? "bg-fill" : "text-muted"}`}
    >
      <Icon size={15} className={section === id ? "text-accent" : "text-faint"} />
      {name}
    </button>
  ));
  // One section at a time beside the list; on narrow screens there is no list, so all of them.
  const page = (id: SectionId, content: ReactNode) => <div className={section === id ? "" : "md:hidden"}>{content}</div>;
  return (
    <Sheet title={w.settings} nav={nav} onClose={onClose}>
      <div className="space-y-6 md:space-y-0">
        {page("phone", <PairPhone access={access} />)}
        {page("connection", <Connection access={access} />)}
        {page("general", <General />)}
      </div>
    </Sheet>
  );
}
