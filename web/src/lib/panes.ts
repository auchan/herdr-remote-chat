// The panes of a wide window: a tree of splits, as in Herdr.

export interface Pane {
  id: number;
  address: string | null;
}
export interface Split {
  id: number;
  /** `row`: side by side. `column`: one above the other. */
  dir: "row" | "column";
  /** The first child's share. */
  ratio: number;
  children: [Layout, Layout];
}
export type Layout = Pane | Split;
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const MAX_PANES = 8;
export const ONE_PANE: Layout = { id: 1, address: null };

export const panesOf = (layout: Layout): Pane[] => ("children" in layout ? layout.children.flatMap(panesOf) : [layout]);

const lastId = (layout: Layout): number =>
  "children" in layout ? Math.max(layout.id, ...layout.children.map(lastId)) : layout.id;

function change(layout: Layout, id: number, to: (node: Layout) => Layout): Layout {
  if (layout.id === id) return to(layout);
  if (!("children" in layout)) return layout;
  const [a, b] = layout.children;
  return { ...layout, children: [change(a, id, to), change(b, id, to)] };
}

export const showIn = (layout: Layout, id: number, address: string | null) => change(layout, id, () => ({ id, address }));

/** Puts a new pane after pane `id`; returns the new pane's id too. */
export function splitPane(layout: Layout, id: number, dir: Split["dir"], address: string | null): [Layout, number] {
  const added = lastId(layout) + 1;
  const split = (pane: Layout): Layout => ({ id: added + 1, dir, ratio: 0.5, children: [pane, { id: added, address }] });
  return [change(layout, id, split), added];
}

/** Its neighbour takes the room. The last pane stays, empty. */
export function closePane(layout: Layout, id: number): Layout {
  if (layout.id === id) return { id, address: null };
  if (!("children" in layout)) return layout;
  const [a, b] = layout.children;
  if (a.id === id) return b;
  if (b.id === id) return a;
  return { ...layout, children: [closePane(a, id), closePane(b, id)] };
}

export const resizeSplit = (layout: Layout, id: number, ratio: number) =>
  change(layout, id, (node) => ({ ...node, ratio: Math.min(0.85, Math.max(0.15, ratio)) }));

/** Where everything goes, in fractions of the whole. */
export function arrange(layout: Layout, rect: Rect = { x: 0, y: 0, w: 1, h: 1 }): { panes: [Pane, Rect][]; splits: [Split, Rect][] } {
  if (!("children" in layout)) return { panes: [[layout, rect]], splits: [] };
  const { dir, ratio, children } = layout;
  const { x, y, w, h } = rect;
  const a = arrange(children[0], dir === "row" ? { x, y, w: w * ratio, h } : { x, y, w, h: h * ratio });
  const b = arrange(
    children[1],
    dir === "row" ? { x: x + w * ratio, y, w: w * (1 - ratio), h } : { x, y: y + h * ratio, w, h: h * (1 - ratio) },
  );
  return { panes: [...a.panes, ...b.panes], splits: [[layout, rect], ...a.splits, ...b.splits] };
}

/** A saved layout, or null if it isn't one. */
export function parseLayout(json: string | null): Layout | null {
  const ids = new Set<number>();
  const valid = (node: any): boolean => {
    if (!Number.isInteger(node?.id) || ids.has(node.id)) return false;
    ids.add(node.id);
    if (!("children" in node)) return node.address === null || typeof node.address === "string";
    return (
      (node.dir === "row" || node.dir === "column") && node.ratio >= 0.15 && node.ratio <= 0.85 &&
      Array.isArray(node.children) && node.children.length === 2 && node.children.every(valid)
    );
  };
  try {
    const layout = JSON.parse(json ?? "null");
    return valid(layout) && panesOf(layout).length <= MAX_PANES ? layout : null;
  } catch {
    return null;
  }
}
