// Herdr's themes, in the colors its app gives them.

export interface ThemeColors {
  bg: string; side: string; raised: string; accent: string; muted: string; screen: string; warn: string; blocked: string; done: string;
  ansi1: string; ansi2: string; ansi3: string; ansi4: string; ansi5: string; ansi6: string;
}
export interface Theme {
  name: string;
  label: string;
  light: boolean;
  colors: ThemeColors;
}

export const THEMES: Theme[] = [
  { name: "graphite", label: "Graphite", light: false, colors: {
    bg: "#17191d", side: "#101114", raised: "#25272b", accent: "#96b2d7", muted: "#98999b", screen: "#d2d4d9", warn: "#e5c07b", blocked: "#f0705f", done: "#76a8ff",
    ansi1: "#dc8c95", ansi2: "#a6bd91", ansi3: "#d8be87", ansi4: "#96b2d7", ansi5: "#b5a2ce", ansi6: "#8cbdc3",
  } },
  { name: "ink", label: "Ink", light: false, colors: {
    bg: "#111720", side: "#0c1016", raised: "#1f252d", accent: "#91b6ee", muted: "#96989c", screen: "#cdd6e4", warn: "#e5c07b", blocked: "#f0705f", done: "#76a8ff",
    ansi1: "#e58c9a", ansi2: "#89c5aa", ansi3: "#d9be82", ansi4: "#91b6ee", ansi5: "#b9a0e2", ansi6: "#85c4d0",
  } },
  { name: "moss", label: "Moss", light: false, colors: {
    bg: "#151c19", side: "#0e1311", raised: "#232a27", accent: "#99b9cd", muted: "#979a99", screen: "#cdd7ce", warn: "#e5c07b", blocked: "#f0705f", done: "#76a8ff",
    ansi1: "#df978d", ansi2: "#a0c4a2", ansi3: "#d4bc8b", ansi4: "#99b9cd", ansi5: "#bba4c8", ansi6: "#8bbdb5",
  } },
  { name: "atom-one-dark", label: "Atom One Dark", light: false, colors: {
    bg: "#21252b", side: "#16191d", raised: "#2e3238", accent: "#61afef", muted: "#9c9ea1", screen: "#abb2bf", warn: "#e5c07b", blocked: "#e06c75", done: "#61afef",
    ansi1: "#e06c75", ansi2: "#98c379", ansi3: "#e5c07b", ansi4: "#61afef", ansi5: "#c678dd", ansi6: "#56b6c2",
  } },
  { name: "paper", label: "Paper", light: true, colors: {
    bg: "#ffffff", side: "#f1f1ee", raised: "#ffffff", accent: "#1f62d0", muted: "#69696b", screen: "#25272c", warn: "#9a6700", blocked: "#c93c2c", done: "#2f6fe4",
    ansi1: "#c62a2a", ansi2: "#1a7f37", ansi3: "#8f5d00", ansi4: "#1f62d0", ansi5: "#7a45c8", ansi6: "#0f6f74",
  } },
];
