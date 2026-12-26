export type Theme = "system" | "light" | "dark";

export const savedTheme = (): Theme => {
  const theme = localStorage.getItem("theme");
  return theme === "light" || theme === "dark" ? theme : "system";
};

const system = matchMedia("(prefers-color-scheme: dark)");

export function applyTheme(theme: Theme) {
  if (theme === "system") localStorage.removeItem("theme");
  else localStorage.setItem("theme", theme);
  const dark = theme === "dark" || (theme === "system" && system.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = dark ? "#17191d" : "#ffffff";
  }
}

system.addEventListener("change", () => applyTheme(savedTheme()));
