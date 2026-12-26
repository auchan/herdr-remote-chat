import { useState } from "react";
import { logIn } from "../lib/store";
import { Button } from "./ui";

export function Login() {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="mx-auto flex h-full max-w-sm flex-col justify-center px-6">
      <h1 className="text-2xl font-semibold">登录</h1>
      <p className="mt-2 text-muted">在电脑上打开 Herdr Remote 的设置，生成二维码后用手机扫描，或者在这里输入配对码。</p>
      <form
        className="mt-6"
        onSubmit={async (e) => {
          e.preventDefault();
          const secret = value.trim();
          setBusy(true);
          setError(null);
          try {
            await logIn(secret.length > 10 ? { token: secret } : { code: secret });
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setBusy(false);
          }
        }}
      >
        <label className="block text-sm font-medium" htmlFor="secret">配对码或 token</label>
        <input
          id="secret"
          autoFocus
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="mt-1.5 w-full rounded-xl border border-line bg-raised px-3.5 py-2.5 font-mono text-base outline-none focus:border-accent"
        />
        {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
        <Button type="submit" variant="primary" disabled={busy || !value.trim()} className="mt-4 w-full">登录</Button>
      </form>
    </main>
  );
}
