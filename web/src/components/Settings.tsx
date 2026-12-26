import { useEffect, useState } from "react";
import { renderSVG } from "uqr";
import { api } from "../lib/api";
import { describe, w } from "../lib/i18n";
import { logOut, useStore } from "../lib/store";
import { applyTheme, savedTheme, type Theme } from "../lib/theme";
import type { AccessMode, AccessSettings, AccessStatus } from "../lib/types";
import { CopyButton } from "./Markdown";
import { Button, Sheet } from "./ui";

const MODES: AccessMode[] = ["off", "named", "tailscale", "quick"];

const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
const input = "mt-1 w-full rounded-lg border border-line bg-bg px-3 py-2 text-base outline-none focus:border-accent sm:text-sm";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-line py-5 first:border-0 first:pt-0 last:pb-0">
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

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

  const origin = access?.phase === "online" && access.url ? access.url : isLocal ? null : location.origin;
  if (!origin) return <p className="text-sm text-muted">{w.phoneFirst}</p>;
  if (!pairing) {
    return (
      <>
        <p className="mb-3 text-sm text-muted">{w.phoneAbout}</p>
        <Button variant="primary" onClick={() => void issue()}>{w.createQr}</Button>
        {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
      </>
    );
  }
  const link = `${origin}/#pair=${pairing.code}`;
  return (
    <div className="flex flex-col items-center gap-3">
      <img
        alt={w.qr}
        className="size-52 rounded-xl border border-line bg-white p-2"
        src={`data:image/svg+xml,${encodeURIComponent(renderSVG(link, { border: 1 }))}`}
      />
      <p className="text-sm text-muted">{w.orType(origin)}</p>
      <p className="flex items-center gap-1 pl-8 font-mono text-lg tracking-widest">{pairing.code}<CopyButton text={link} /></p>
    </div>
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
  if (!draft || !saved) return <p className="text-sm text-faint">{error ?? w.loading}</p>;

  const dirty = !saved.saved || JSON.stringify(saved) !== JSON.stringify(draft) || token.trim() !== "";
  const viaThis = !isLocal && access?.url === location.origin;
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

  return (
    <div className="space-y-4">
      <fieldset className="space-y-1">
        <legend className="sr-only">{w.connection}</legend>
        {MODES.map((mode) => (
          <label key={mode} className="-mx-2.5 flex cursor-pointer items-start gap-3 rounded-xl px-2.5 py-2 hover:bg-fill">
            <input type="radio" name="mode" className="mt-1 size-4 accent-(--accent)" checked={draft.mode === mode} onChange={() => setDraft({ ...draft, mode })} />
            <span>
              <span className="block text-sm font-medium">{w.modes[mode][0]}</span>
              <span className="block text-[13px] text-muted">{w.modes[mode][1]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {draft.mode === "named" && (
        <div className="space-y-3">
          <label className="block text-sm">
            {w.publicUrl}
            <input className={input} inputMode="url" placeholder="https://chat.example.com" value={draft.tunnelUrl} onChange={(e) => setDraft({ ...draft, tunnelUrl: e.target.value })} />
          </label>
          <label className="block text-sm">
            {w.tunnelToken}
            <input
              className={input}
              type="password"
              autoComplete="off"
              placeholder={draft.hasTunnelToken ? w.tokenSaved : w.tokenNeeded}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
        </div>
      )}
      {draft.mode !== "off" && (
        <label className="flex cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" className="size-4 accent-(--accent)" checked={draft.autoStart} onChange={(e) => setDraft({ ...draft, autoStart: e.target.checked })} />
          {w.autoConnect}
        </label>
      )}
      {access && access.phase !== "stopped" && (
        <div className="rounded-xl bg-fill px-3.5 py-2.5 text-sm">
          <p className={access.phase === "failed" ? "text-bad" : ""}>{w.phases[access.phase]}{access.url && ` · ${access.url}`}</p>
          {access.error && <p className="mt-1 break-words text-muted">{describe(access.errorCode, access.error)}</p>}
          {access.actionUrl && <a className="mt-1 block text-accent" href={access.actionUrl} target="_blank" rel="noreferrer">{w.finishTailscale}</a>}
        </div>
      )}
      {!saved.saved && <p className="text-[13px] text-warn">{w.notSaved}</p>}
      {viaThis && <p className="text-[13px] text-warn">{w.viaThis}</p>}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || (!dirty && (access?.phase === "online" || draft.mode === "off"))} onClick={() => void apply()}>
          {busy ? w.wait : draft.mode === "off" ? w.save : w.saveAndConnect}
        </Button>
        {access && (access.phase === "online" || access.phase === "starting") && (
          <Button disabled={busy} onClick={() => void run(api.stopAccess)}>{w.disconnect}</Button>
        )}
      </div>
    </div>
  );
}

export function Settings({ onClose }: { onClose: () => void }) {
  const access = useStore((s) => s.access);
  const [theme, setTheme] = useState(savedTheme);
  const choose = (next: Theme) => {
    setTheme(next);
    applyTheme(next);
  };
  return (
    <Sheet title={w.settings} onClose={onClose}>
      <Section title={w.phone}><PairPhone access={access} /></Section>
      <Section title={w.connection}><Connection access={access} /></Section>
      <Section title={w.appearance}>
        <div role="group" aria-label={w.appearance} className="flex gap-1 rounded-xl bg-fill p-1">
          {(["system", "light", "dark"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={theme === value}
              onClick={() => choose(value)}
              className={`min-h-8 flex-1 rounded-lg text-sm touch:min-h-10 ${theme === value ? "bg-raised font-medium shadow-sm" : "text-muted"}`}
            >
              {w.themes[value]}
            </button>
          ))}
        </div>
      </Section>
      <Section title={w.thisDevice}><Button onClick={() => void logOut()}>{w.signOut}</Button></Section>
    </Sheet>
  );
}
