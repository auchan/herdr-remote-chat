import { SquareTerminal } from "lucide-react";
import antigravity from "../assets/icons/antigravity.svg";
import claude from "../assets/icons/claude.svg";
import codex from "../assets/icons/codex.svg";

const ICONS: Record<string, string> = { "claude-code": claude, codex, antigravity };

/** The same icons as in Herdr; see public/icon-licenses.txt. */
export function ProviderIcon({ provider, className = "size-4" }: { provider: string | null; className?: string }) {
  const icon = provider && ICONS[provider];
  return icon ?
      <img src={icon} alt="" className={`shrink-0 ${className} ${provider === "codex" ? "rounded-[0.1875rem]" : ""}`} />
    : <SquareTerminal className={`shrink-0 text-faint ${className}`} aria-hidden />;
}
