import { Terminal } from "lucide-react";

/** Our own simple marks, not the vendors' logos. */
export function ProviderIcon({ provider }: { provider: string | null }) {
  const tile = "grid size-8 shrink-0 place-items-center rounded-lg";
  const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (provider) {
    case "claude-code":
      return (
        <span className={`${tile} bg-[#d97757]/15 text-[#c15f3c] dark:text-[#e59a7f]`}>
          <svg viewBox="0 0 24 24" className="size-4.5" {...stroke} aria-hidden><path d="M12 4v16M4 12h16M6.3 6.3l11.4 11.4M17.7 6.3 6.3 17.7" /></svg>
        </span>
      );
    case "codex":
      return (
        <span className={`${tile} bg-fill-strong text-fg`}>
          <svg viewBox="0 0 24 24" className="size-4.5" {...stroke} aria-hidden><path d="m7 8 4 4-4 4M13.5 16H18" /></svg>
        </span>
      );
    case "antigravity":
      return (
        <span className={`${tile} bg-[#4285f4]/15 text-[#2f6feb] dark:text-[#8ab4f8]`}>
          <svg viewBox="0 0 24 24" className="size-4.5" {...stroke} aria-hidden><path d="M5 19c3.5 0 4.5-13 7-13s3.5 13 7 13" /></svg>
        </span>
      );
    default:
      return <span className={`${tile} bg-fill text-muted`}><Terminal size={16} /></span>;
  }
}
