import { useEffect, useState } from "react";
import { renderSVG } from "uqr";
import { api } from "../lib/api";
import { logOut, useStore } from "../lib/store";
import { applyTheme, savedTheme, type Theme } from "../lib/theme";
import type { AccessMode, AccessSettings, AccessStatus } from "../lib/types";
import { CopyButton } from "./Markdown";
import { Button, Sheet } from "./ui";

const MODES: { mode: AccessMode; name: string; about: string }[] = [
  { mode: "off", name: "仅本机", about: "只能在这台电脑上打开" },
  { mode: "named", name: "Cloudflare 固定域名", about: "用你自己的域名，适合长期使用" },
  { mode: "tailscale", name: "Tailscale", about: "只有你的 Tailscale 设备能打开" },
  { mode: "quick", name: "Cloudflare 临时地址", about: "不用配置，但每次启动地址都会变" },
];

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
  if (!origin) return <p className="text-sm text-muted">先在下面选一种连接方式并启动，再用手机扫码。</p>;
  if (!pairing) {
    return (
      <>
        <p className="mb-3 text-sm text-muted">生成一个二维码，用手机扫一下就能登录。二维码 5 分钟内有效，只能用一次。</p>
        <Button variant="primary" onClick={() => void issue()}>生成二维码</Button>
        {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
      </>
    );
  }
  const link = `${origin}/#pair=${pairing.code}`;
  return (
    <div className="flex flex-col items-center gap-3">
      <img
        alt="手机登录二维码"
        className="size-52 rounded-xl border border-line bg-white p-2"
        src={`data:image/svg+xml,${encodeURIComponent(renderSVG(link, { border: 1 }))}`}
      />
      <p className="text-sm text-muted">也可以打开 {origin}，输入配对码</p>
      <p className="flex items-center gap-1 pl-8 font-mono text-lg tracking-widest">{pairing.code}<CopyButton text={link} /></p>
    </div>
  );
}

const PHASES = { stopped: "未启动", starting: "正在连接", online: "已连接", failed: "连接失败" };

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
  if (!draft || !saved) return <p className="text-sm text-faint">{error ?? "正在加载"}</p>;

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
        <legend className="sr-only">连接方式</legend>
        {MODES.map(({ mode, name, about }) => (
          <label key={mode} className="-mx-2.5 flex cursor-pointer items-start gap-3 rounded-xl px-2.5 py-2 hover:bg-fill">
            <input type="radio" name="mode" className="mt-1 size-4 accent-(--accent)" checked={draft.mode === mode} onChange={() => setDraft({ ...draft, mode })} />
            <span>
              <span className="block text-sm font-medium">{name}</span>
              <span className="block text-[13px] text-muted">{about}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {draft.mode === "named" && (
        <div className="space-y-3">
          <label className="block text-sm">
            公网地址
            <input className={input} inputMode="url" placeholder="https://chat.example.com" value={draft.tunnelUrl} onChange={(e) => setDraft({ ...draft, tunnelUrl: e.target.value })} />
          </label>
          <label className="block text-sm">
            隧道 token
            <input
              className={input}
              type="password"
              autoComplete="off"
              placeholder={draft.hasTunnelToken ? "已保存，留空则不变" : "从 Cloudflare 后台复制"}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
        </div>
      )}
      {draft.mode !== "off" && (
        <label className="flex cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" className="size-4 accent-(--accent)" checked={draft.autoStart} onChange={(e) => setDraft({ ...draft, autoStart: e.target.checked })} />
          启动时自动连接
        </label>
      )}
      {access && access.phase !== "stopped" && (
        <div className="rounded-xl bg-fill px-3.5 py-2.5 text-sm">
          <p className={access.phase === "failed" ? "text-bad" : ""}>{PHASES[access.phase]}{access.url && ` · ${access.url}`}</p>
          {access.error && <p className="mt-1 break-words text-muted">{access.error}</p>}
          {access.actionUrl && <a className="mt-1 block text-accent" href={access.actionUrl} target="_blank" rel="noreferrer">打开 Tailscale 完成设置</a>}
        </div>
      )}
      {!saved.saved && <p className="text-[13px] text-warn">这些设置还没有保存，下次启动会失效。</p>}
      {viaThis && <p className="text-[13px] text-warn">你正通过这个连接访问，更改后可能会断开。</p>}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || (!dirty && (access?.phase === "online" || draft.mode === "off"))} onClick={() => void apply()}>
          {busy ? "请稍候" : draft.mode === "off" ? "保存" : "保存并连接"}
        </Button>
        {access && (access.phase === "online" || access.phase === "starting") && (
          <Button disabled={busy} onClick={() => void run(api.stopAccess)}>断开</Button>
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
    <Sheet title="设置" onClose={onClose}>
      <Section title="登录手机"><PairPhone access={access} /></Section>
      <Section title="连接方式"><Connection access={access} /></Section>
      <Section title="外观">
        <div role="group" aria-label="外观" className="flex gap-1 rounded-xl bg-fill p-1">
          {([["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]] as const).map(([value, name]) => (
            <button
              key={value}
              type="button"
              aria-pressed={theme === value}
              onClick={() => choose(value)}
              className={`min-h-8 flex-1 rounded-lg text-sm touch:min-h-10 ${theme === value ? "bg-raised font-medium shadow-sm" : "text-muted"}`}
            >
              {name}
            </button>
          ))}
        </div>
      </Section>
      <Section title="这台设备"><Button onClick={() => void logOut()}>退出登录</Button></Section>
    </Sheet>
  );
}
