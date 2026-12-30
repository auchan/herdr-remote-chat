import { currentLook, themeOf } from "./look";

export interface DiagramImage {
  url: string;
  width: number;
  height: number;
}

const FONT = '"Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';
const drawn = new Map<string, Promise<DiagramImage>>();

/** Draws Mermaid code in the page's colours, as a picture: whatever the code says stays in there. */
export function drawDiagram(code: string): Promise<DiagramImage> {
  const theme = themeOf(currentLook());
  const key = `${theme.name}\n${code}`;
  let image = drawn.get(key);
  if (!image) {
    image = draw(code, theme);
    drawn.set(key, image);
    if (drawn.size > 60) drawn.delete(drawn.keys().next().value!);
  }
  return image;
}

async function draw(code: string, { light, colors }: ReturnType<typeof themeOf>): Promise<DiagramImage> {
  const { default: mermaid } = await import("mermaid");
  const text = light ? "#1b1b1e" : "#eeeeef";
  const { svg, width, height } = await mermaid.render("diagram", code, {
    config: {
      securityLevel: "strict",
      theme: "base",
      fontFamily: FONT,
      themeVariables: {
        darkMode: !light, fontFamily: FONT, fontSize: "14px", background: colors.side,
        primaryColor: colors.raised, primaryTextColor: text, primaryBorderColor: colors.ansi8,
        secondaryColor: colors.selection, tertiaryColor: colors.bg,
        lineColor: colors.muted, textColor: text, edgeLabelBackground: colors.side,
      },
    },
  });
  // A picture has its size from the outermost element.
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  root.style.removeProperty("max-width");
  return { url: `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`, width, height };
}
