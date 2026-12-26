import { Minus, Plus } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { w } from "../lib/i18n";
import { changeLook, DEFAULT_LOOK, installedFonts, type Look as Settings, STEPS, useLook } from "../lib/look";
import { useStore } from "../lib/store";
import { type Theme, THEMES } from "../lib/themes";
import { Button, Group, SettingText, settingRow } from "./ui";

// Herdr's Settings > Look, as far as it applies to a page.

const MONO = ["JetBrains Mono", "Cascadia Code", "Cascadia Mono", "Fira Code", "Source Code Pro", "IBM Plex Mono", "Hack", "Consolas", "SF Mono", "Menlo", "Monaco", "DejaVu Sans Mono", "Ubuntu Mono", "Courier New"];
const SANS = ["Inter", "Segoe UI", "SF Pro Text", "Helvetica Neue", "Arial", "Roboto", "Noto Sans", "Ubuntu", "Cantarell", "Verdana", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC"];

export function Segmented<T extends string | number>({ label, options, value, onChange }: {
  label: string;
  options: [T, string][];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-0.5 rounded-lg border border-line bg-bg p-0.5">
      {options.map(([option, name]) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          onClick={() => onChange(option)}
          className={`rounded-md border px-3 py-0.5 text-[0.8125rem] touch:min-h-10 ${option === value ? "border-line bg-raised" : "border-transparent text-muted hover:text-fg"}`}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

function Stepper({ name, field, unit = "" }: { name: string; field: keyof typeof STEPS; unit?: string }) {
  const value = useLook()[field];
  const [min, max, step] = STEPS[field];
  const button = (label: string, by: number, icon: ReactNode) => (
    <button
      type="button"
      aria-label={`${name}: ${label}`}
      disabled={value + by < min || value + by > max}
      onClick={() => changeLook({ [field]: value + by })}
      className="grid size-7 place-items-center rounded-md text-muted enabled:hover:bg-fill enabled:hover:text-fg disabled:opacity-40 touch:size-10"
    >
      {icon}
    </button>
  );
  return (
    <div className="flex items-center rounded-lg border border-line bg-raised p-0.5">
      {button(w.less, -step, <Minus size="0.8125rem" />)}
      <output className="min-w-12 text-center text-[0.8125rem] tabular-nums">{value}{unit}</output>
      {button(w.more, step, <Plus size="0.8125rem" />)}
    </div>
  );
}

function ThemeTile({ theme: { label, colors: c }, on, onPick }: { theme: Theme; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={`w-[5.625rem] rounded-lg border-2 p-[3px] hover:bg-fill ${on ? "border-accent" : "border-transparent"}`}
    >
      <span className="flex h-[1.875rem] flex-col justify-end gap-[3px] rounded-md border border-line p-[0.3125rem]" style={{ background: c.bg }}>
        <span className="h-[3px] w-9 rounded-full" style={{ background: c.screen }} />
        <span className="flex gap-1">
          {[c.accent, c.ansi1, c.ansi2, c.ansi3, c.ansi5].map((color, i) => <span key={i} className="size-1.5 rounded-full" style={{ background: color }} />)}
        </span>
      </span>
      <span className={`mt-1 block truncate text-center text-[0.6875rem] ${on ? "" : "text-muted"}`}>{label}</span>
    </button>
  );
}

function FontPicker({ name, field, fonts }: { name: string; field: "font" | "monoFont"; fonts: string[] }) {
  const value = useLook()[field];
  const have = useMemo(() => installedFonts(fonts), [fonts]);
  return (
    <select
      aria-label={name}
      value={value}
      onChange={(e) => changeLook({ [field]: e.target.value })}
      style={{ fontFamily: `var(--${field === "font" ? "ui" : "code"}-font)` }}
      className="h-8 w-44 max-w-full rounded-[0.4375rem] border border-line bg-raised px-2.5 text-[0.84375rem] outline-none focus:border-accent touch:h-11 touch:text-base"
    >
      <option value="">{w.defaultFont}</option>
      {[...new Set([...(value ? [value] : []), ...have])].map((font) => <option key={font} value={font}>{font}</option>)}
    </select>
  );
}

export function Look() {
  const look = useLook();
  const wide = useStore((s) => s.wide);
  const row = (title: string, about: string | null, control: ReactNode) => (
    <div className={`${settingRow} flex-wrap`}><SettingText title={title} about={about} />{control}</div>
  );
  const themes = (field: "dark" | "light") => (
    <div className={`${settingRow} flex-wrap`}>
      <span className="w-16 shrink-0 text-sm">{w.themes[field]}</span>
      <div role="group" aria-label={w.themes[field]} className="flex min-w-0 flex-1 flex-wrap gap-1.5 sm:justify-end">
        {THEMES.filter((t) => t.light === (field === "light")).map((t) => (
          <ThemeTile key={t.name} theme={t} on={look[field] === t.name} onPick={() => changeLook({ [field]: t.name })} />
        ))}
      </div>
    </div>
  );
  const choice = <K extends keyof Settings>(title: string, about: string, field: K, options: [Settings[K] & (string | number), string][]) =>
    row(title, about, <Segmented label={title} options={options} value={look[field] as Settings[K] & (string | number)} onChange={(v) => changeLook({ [field]: v })} />);
  return (
    <div className="space-y-6">
      <Group title={w.language}>
        {choice(w.language, w.languageOther, "language", [["system", w.languageSystem], ["en", "English"], ["zh", "中文"]])}
      </Group>
      <Group title={w.theme} about={w.lookAbout}>
        {choice(w.appearance, w.appearanceAbout, "appearance", [["system", w.themes.system], ["light", w.themes.light], ["dark", w.themes.dark]])}
        {themes("dark")}
        {themes("light")}
      </Group>
      <Group title={w.sizeAndFonts}>
        {row(w.zoomSize, w.zoomAbout, (
          <div className="flex items-center gap-2">
            <Stepper name={w.zoomSize} field="zoom" unit="%" />
            <Button className="min-h-8! px-3! text-[0.8125rem]!" disabled={look.zoom === DEFAULT_LOOK.zoom} onClick={() => changeLook({ zoom: DEFAULT_LOOK.zoom })}>{w.reset}</Button>
          </div>
        ))}
        {choice(w.terminalMode, w.terminalModeAbout, "terminal", [["live", w.terminalLive], ["text", w.terminalText]])}
        {row(w.terminalFont, null, (
          <div className="flex flex-wrap items-center gap-2">
            <FontPicker name={w.terminalFont} field="monoFont" fonts={MONO} />
            <Stepper name={w.terminalFont} field="monoSize" />
          </div>
        ))}
        {row(w.terminalWeight, null, <Stepper name={w.terminalWeight} field="monoWeight" />)}
        {row(w.terminalLine, null, <Stepper name={w.terminalLine} field="lineHeight" unit="%" />)}
        {row(w.interfaceFont, null, <FontPicker name={w.interfaceFont} field="font" fonts={SANS} />)}
      </Group>
      {wide && (
        <Group title={w.layout}>
          {choice(w.paneGaps, w.paneGapsAbout, "gaps", [[0, w.off], [4, "4"], [8, "8"], [12, "12"]])}
          {choice(w.sidebarButton, w.sidebarButtonAbout, "sidebar", [["rail", w.foldToRail], ["hide", w.hide]])}
          {choice(w.spaceMarks, w.spaceMarksAbout, "marks", [["color", w.color], ["letter", w.letter]])}
        </Group>
      )}
    </div>
  );
}
