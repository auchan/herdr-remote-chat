// The tabs of a wide window, and the panes in each: a tree of splits, as in Herdr.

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

export interface Tab {
  id: number;
  layout: Layout;
  /** A pane's id. */
  focused: number;
  /** The focused pane covers the others. */
  zoomed: boolean;
}
export interface Workspace {
  tabs: Tab[];
  /** A tab's id. */
  active: number;
}
/** Where a terminal is dropped on a pane. */
export type Side = "center" | "left" | "right" | "top" | "bottom";

export const MAX_PANES = 8;
export const MAX_TABS = 20;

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

/** Puts a new pane after (or before) pane `id`; returns the new pane's id too. */
export function splitPane(layout: Layout, id: number, dir: Split["dir"], address: string | null, before = false): [Layout, number] {
  const added = lastId(layout) + 1;
  const pane: Pane = { id: added, address };
  const split = (old: Layout): Layout => ({ id: added + 1, dir, ratio: 0.5, children: before ? [pane, old] : [old, pane] });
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

const newTab = (id: number, address: string | null = null): Tab => ({ id, layout: { id: 1, address }, focused: 1, zoomed: false });
export const ONE_TAB: Workspace = { tabs: [newTab(1)], active: 1 };

export const activeTab = (space: Workspace) => space.tabs.find((t) => t.id === space.active)!;
export const focusedPane = (tab: Tab) => panesOf(tab.layout).find((p) => p.id === tab.focused)!;
export const openAddresses = (tab: Tab) => panesOf(tab.layout).flatMap((p) => p.address ?? []);

export function findOpen(space: Workspace, address: string): { tab: Tab; pane: Pane } | null {
  for (const tab of space.tabs) {
    const pane = panesOf(tab.layout).find((p) => p.address === address);
    if (pane) return { tab, pane };
  }
  return null;
}

export const patchTab = (space: Workspace, id: number, patch: Partial<Tab>): Workspace => ({
  ...space,
  tabs: space.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
});

export function addTab(space: Workspace, address: string | null = null): Workspace {
  const id = Math.max(...space.tabs.map((t) => t.id)) + 1;
  return { tabs: [...space.tabs, newTab(id, address)], active: id };
}

/** Its neighbour comes to the front. The last tab stays, empty. */
export function closeTab(space: Workspace, id: number): Workspace {
  const index = space.tabs.findIndex((t) => t.id === id);
  const tabs = space.tabs.filter((t) => t.id !== id);
  if (!tabs.length) return ONE_TAB;
  return { tabs, active: space.active === id ? (tabs[index] ?? tabs.at(-1)!).id : space.active };
}

export function moveTab(space: Workspace, id: number, index: number): Workspace {
  const tabs = space.tabs.filter((t) => t.id !== id);
  tabs.splice(index, 0, space.tabs.find((t) => t.id === id)!);
  return { ...space, tabs };
}

/** Closing a tab's only pane closes the tab. */
export function closeIn(space: Workspace, tab: Tab, pane: number): Workspace {
  if (!("children" in tab.layout)) return closeTab(space, tab.id);
  const layout = closePane(tab.layout, pane);
  const panes = panesOf(layout);
  const focused = panes.some((p) => p.id === tab.focused) ? tab.focused : panes[0]!.id;
  return patchTab(space, tab.id, { layout, focused, zoomed: false });
}

/** Brings the terminal to the front where it is open, otherwise shows it in the focused pane. */
export function reveal(space: Workspace, address: string): Workspace {
  const open = findOpen(space, address);
  if (open) {
    const zoomed = open.tab.zoomed && open.tab.focused === open.pane.id;
    return { ...patchTab(space, open.tab.id, { focused: open.pane.id, zoomed }), active: open.tab.id };
  }
  const tab = activeTab(space);
  return patchTab(space, tab.id, { layout: showIn(tab.layout, tab.focused, address) });
}

/** Drops a terminal on a pane of the active tab. An open one moves there; in the center, the two trade places. */
export function dropOn(space: Workspace, address: string, pane: number, side: Side): Workspace {
  const from = findOpen(space, address);
  const target = panesOf(activeTab(space).layout).find((p) => p.id === pane);
  if (!target || target.address === address) return space;
  if (side === "center" || target.address === null) {
    let next = space;
    if (from) {
      next = target.address === null ? closeIn(space, from.tab, from.pane.id)
      : patchTab(space, from.tab.id, { layout: showIn(from.tab.layout, from.pane.id, target.address) });
    }
    const tab = activeTab(next);
    return patchTab(next, tab.id, { layout: showIn(tab.layout, pane, address), focused: pane, zoomed: false });
  }
  const next = from ? closeIn(space, from.tab, from.pane.id) : space;
  const tab = activeTab(next);
  if (panesOf(tab.layout).length >= MAX_PANES) return space;
  const dir = side === "left" || side === "right" ? "row" : "column";
  const [layout, focused] = splitPane(tab.layout, pane, dir, address, side === "left" || side === "top");
  return patchTab(next, tab.id, { layout, focused, zoomed: false });
}

/** Gives the terminal a tab of its own. */
export function toNewTab(space: Workspace, address: string): Workspace {
  const from = findOpen(space, address);
  if (from && !("children" in from.tab.layout)) return { ...space, active: from.tab.id };
  if (space.tabs.length >= MAX_TABS) return space;
  return addTab(from ? closeIn(space, from.tab, from.pane.id) : space, address);
}

function validLayout(layout: any): layout is Layout {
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
  return valid(layout) && panesOf(layout).length <= MAX_PANES;
}

/** The saved tabs, or null if they are damaged. */
export function parseWorkspace(json: string | null): Workspace | null {
  try {
    const { tabs, active } = JSON.parse(json ?? "null") as Workspace;
    const ids = new Set(tabs.map((t) => t.id));
    const valid = tabs.length <= MAX_TABS && ids.size === tabs.length && ids.has(active) && tabs.every((t) =>
      Number.isInteger(t.id) && validLayout(t.layout) && panesOf(t.layout).some((p) => p.id === t.focused));
    return valid ? { tabs: tabs.map(({ id, layout, focused, zoomed }) => ({ id, layout, focused, zoomed: zoomed === true })), active } : null;
  } catch {
    return null;
  }
}
