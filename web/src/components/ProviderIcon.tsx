import { SquareTerminal } from "lucide-react";
import antigravity from "../assets/icons/antigravity.svg";
import claude from "../assets/icons/claude.svg";
import codex from "../assets/icons/codex.svg";
import pi from "../assets/icons/pi.svg";

const ICONS: Record<string, string> = { "claude-code": claude, codex, antigravity, pi };
/** Pi's is white. */
const STYLES: Record<string, string> = { codex: "rounded-[0.1875rem]", pi: "invert dark:invert-0" };

/** The same icons as in Herdr; see public/icon-licenses.txt. */
export function ProviderIcon({ provider, className = "size-4" }: { provider: string | null; className?: string }) {
  const icon = provider && ICONS[provider];
  return icon ?
      <img src={icon} alt="" className={`shrink-0 ${className} ${STYLES[provider!] ?? ""}`} />
    : <SquareTerminal className={`shrink-0 text-faint ${className}`} aria-hidden />;
}
