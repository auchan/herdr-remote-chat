// Herdr's themes, in the colors its app gives them.

export interface ThemeColors {
  bg: string; side: string; raised: string; accent: string; muted: string; screen: string; warn: string; blocked: string; done: string;
  selection: string;
  /** The terminal's 16 colours. */
  ansi0: string; ansi1: string; ansi2: string; ansi3: string; ansi4: string; ansi5: string; ansi6: string; ansi7: string;
  ansi8: string; ansi9: string; ansi10: string; ansi11: string; ansi12: string; ansi13: string; ansi14: string; ansi15: string;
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
    selection: "#394454",
    ansi0: "#45484f", ansi1: "#dc8c95", ansi2: "#a6bd91", ansi3: "#d8be87", ansi4: "#96b2d7", ansi5: "#b5a2ce", ansi6: "#8cbdc3", ansi7: "#d2d4d9",
    ansi8: "#818793", ansi9: "#f0a5ad", ansi10: "#bad5a2", ansi11: "#ead2a1", ansi12: "#b0cbef", ansi13: "#cbb7e6", ansi14: "#a4d5db", ansi15: "#f0f0f2",
  } },
  { name: "ink", label: "Ink", light: false, colors: {
    bg: "#111720", side: "#0c1016", raised: "#1f252d", accent: "#91b6ee", muted: "#96989c", screen: "#cdd6e4", warn: "#e5c07b", blocked: "#f0705f", done: "#76a8ff",
    selection: "#344861",
    ansi0: "#414b5a", ansi1: "#e58c9a", ansi2: "#89c5aa", ansi3: "#d9be82", ansi4: "#91b6ee", ansi5: "#b9a0e2", ansi6: "#85c4d0", ansi7: "#cdd6e4",
    ansi8: "#7f91a7", ansi9: "#f5a5b2", ansi10: "#a5dec3", ansi11: "#edd39c", ansi12: "#accbfa", ansi13: "#d0b7f4", ansi14: "#a0dce5", ansi15: "#f0f5fc",
  } },
  { name: "moss", label: "Moss", light: false, colors: {
    bg: "#151c19", side: "#0e1311", raised: "#232a27", accent: "#99b9cd", muted: "#979a99", screen: "#cdd7ce", warn: "#e5c07b", blocked: "#f0705f", done: "#76a8ff",
    selection: "#354a40",
    ansi0: "#435248", ansi1: "#df978d", ansi2: "#a0c4a2", ansi3: "#d4bc8b", ansi4: "#99b9cd", ansi5: "#bba4c8", ansi6: "#8bbdb5", ansi7: "#cdd7ce",
    ansi8: "#82968a", ansi9: "#f1afa3", ansi10: "#b8dab9", ansi11: "#e9d2a5", ansi12: "#b1d0e2", ansi13: "#d1bddc", ansi14: "#a4d6ca", ansi15: "#eff5ee",
  } },
  { name: "atom-one-dark", label: "Atom One Dark", light: false, colors: {
    bg: "#21252b", side: "#16191d", raised: "#2e3238", accent: "#61afef", muted: "#9c9ea1", screen: "#abb2bf", warn: "#e5c07b", blocked: "#e06c75", done: "#61afef",
    selection: "#323844",
    ansi0: "#454c59", ansi1: "#e06c75", ansi2: "#98c379", ansi3: "#e5c07b", ansi4: "#61afef", ansi5: "#c678dd", ansi6: "#56b6c2", ansi7: "#abb2bf",
    ansi8: "#767676", ansi9: "#e06c75", ansi10: "#98c379", ansi11: "#e5c07b", ansi12: "#61afef", ansi13: "#c678dd", ansi14: "#56b6c2", ansi15: "#abb2bf",
  } },
  { name: "paper", label: "Paper", light: true, colors: {
    bg: "#ffffff", side: "#f1f1ee", raised: "#ffffff", accent: "#1f62d0", muted: "#69696b", screen: "#25272c", warn: "#9a6700", blocked: "#c93c2c", done: "#2f6fe4",
    selection: "#cfdcf5",
    ansi0: "#25272c", ansi1: "#c62a2a", ansi2: "#1a7f37", ansi3: "#8f5d00", ansi4: "#1f62d0", ansi5: "#7a45c8", ansi6: "#0f6f74", ansi7: "#5f6068",
    ansi8: "#7b7e87", ansi9: "#d1242f", ansi10: "#1f883d", ansi11: "#9a6700", ansi12: "#0969da", ansi13: "#8250df", ansi14: "#1b7c83", ansi15: "#111214",
  } },
];
