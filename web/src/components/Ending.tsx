import { projectOf, providerName } from "../lib/format";
import { w } from "../lib/i18n";
import { dropEnding, endNow, useStore } from "../lib/store";
import { StatusMark } from "./AgentList";
import { ProviderIcon } from "./ProviderIcon";
import { Button, Sheet } from "./ui";

/** Before closing stops something at work, and when it couldn't. */
export function Ending() {
  const ending = useStore((s) => s.ending);
  if (!ending) return null;
  const { terminals, hide, error } = ending;
  return (
    <Sheet title={error === undefined ? w.endTitle : w.endFailed} onClose={dropEnding}>
      <p className={`text-sm ${error === undefined ? "text-muted" : "text-bad"}`}>{error ?? w.endAbout}</p>
      <ul className="my-4 divide-y divide-line rounded-xl border border-line bg-bg">
        {terminals.map((t) => (
          <li key={t.address} className="flex min-h-11 items-center gap-2.5 px-3.5 text-[0.8125rem]">
            <ProviderIcon provider={t.provider} className="size-4" />
            <span className="min-w-0 flex-1 truncate">{t.provider ? providerName(t.provider) : t.title} <span className="text-faint">· {t.provider ? t.title : projectOf(t)}</span></span>
            <StatusMark terminal={t} />
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <Button onClick={dropEnding}>{w.cancel}</Button>
        <Button variant="primary" onClick={() => void endNow(terminals, hide)}>{error === undefined ? w.end : w.retry}</Button>
      </div>
    </Sheet>
  );
}
