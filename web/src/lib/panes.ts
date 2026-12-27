import type { Arrangement, Space, Terminal } from "./types";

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
  /** Herdr's space; "" for terminals outside of them. */
  space: string;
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
  /** The tab last in front in each space. */
  last: Record<string, number>;
  /** Terminals that have had their tab. One closed here isn't opened again. */
  seen: string[];
}
/** Where a pane is, by their ids. */
export interface Place {
  tab: number;
  pane: number;
}
/** Where a terminal is dropped on a pane. */
export type Side = "center" | "left" | "right" | "top" | "bottom";

export const MAX_PANES = 8;
export const MAX_TABS = 100;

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

const newTab = (id: number, space: string, address: string | null = null): Tab =>
  ({ id, space, layout: { id: 1, address }, focused: 1, zoomed: false });
const nextId = (tabs: Tab[]) => Math.max(0, ...tabs.map((t) => t.id)) + 1;
export const ONE_TAB: Workspace = { tabs: [newTab(1, "")], active: 1, last: {}, seen: [] };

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

export function selectTab(space: Workspace, id: number): Workspace {
  const tab = space.tabs.find((t) => t.id === id);
  return tab ? { ...space, active: id, last: { ...space.last, [tab.space]: id } } : space;
}

/** A new tab in front, in the space shown or the one given. */
export function addTab(space: Workspace, address: string | null = null, where = activeTab(space).space): Workspace {
  const id = nextId(space.tabs);
  return selectTab({ ...space, tabs: [...space.tabs, newTab(id, where, address)] }, id);
}

export function selectSpace(space: Workspace, id: string): Workspace {
  const tabs = space.tabs.filter((t) => t.space === id);
  const tab = tabs.find((t) => t.id === space.last[id]) ?? tabs[0];
  return tab ? selectTab(space, tab.id) : addTab(space, null, id);
}

/** Its neighbour in the space comes to the front. The last one is left empty instead. */
export function closeTab(space: Workspace, id: number): Workspace {
  const tab = space.tabs.find((t) => t.id === id)!;
  const here = space.tabs.filter((t) => t.space === tab.space);
  if (here.length === 1) return patchTab(space, id, newTab(id, tab.space));
  const index = here.indexOf(tab);
  const next = here[index + 1] ?? here[index - 1]!;
  const closed = { ...space, tabs: space.tabs.filter((t) => t.id !== id) };
  return space.active === id ? selectTab(closed, next.id) : closed;
}

/** Puts a tab before another one, or last. */
export function moveTab(space: Workspace, id: number, before: number | null): Workspace {
  const moved = space.tabs.find((t) => t.id === id);
  if (!moved || before === id) return space;
  const tabs = space.tabs.filter((t) => t.id !== id);
  const index = tabs.findIndex((t) => t.id === before);
  tabs.splice(index < 0 ? tabs.length : index, 0, moved);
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

/** Brings the terminal to the front where it is open; otherwise it fills the empty pane in focus, or gets a tab in its space. */
export function reveal(space: Workspace, address: string, home: string): Workspace {
  const open = findOpen(space, address);
  if (open) {
    const zoomed = open.tab.zoomed && open.tab.focused === open.pane.id;
    return selectTab(patchTab(space, open.tab.id, { focused: open.pane.id, zoomed }), open.tab.id);
  }
  const seen = [...space.seen, address];
  const free = [activeTab(space), ...space.tabs].find((t) => t.space === home && focusedPane(t).address === null);
  if (!free) return { ...addTab(space, address, home), seen };
  return { ...selectTab(patchTab(space, free.id, { layout: showIn(free.layout, free.focused, address) }), free.id), seen };
}

/** Shows a terminal in the empty pane it was started for, or wherever `reveal` does if that is gone or taken. */
export function fillPane(space: Workspace, address: string, home: string, into: Place): Workspace {
  const tab = space.tabs.find((t) => t.id === into.tab);
  const free = tab && panesOf(tab.layout).some((p) => p.id === into.pane && p.address === null);
  // It may have been given a tab of its own already.
  return free ? dropOn(selectTab(space, tab.id), address, into.pane, "center") : reveal(space, address, home);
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

const renumber = (layout: Layout, by: number): Layout =>
  "children" in layout ?
    { ...layout, id: layout.id + by, children: [renumber(layout.children[0], by), renumber(layout.children[1], by)] }
  : { ...layout, id: layout.id + by };

/** Drops a whole tab beside a pane of the active one, or into an empty pane. Its own splits stay as they are. */
export function dropTab(space: Workspace, id: number, pane: number, side: Side): Workspace {
  const into = activeTab(space);
  const from = space.tabs.find((t) => t.id === id);
  const target = panesOf(into.layout).find((p) => p.id === pane);
  if (!from || !target || id === into.id) return space;
  const by = lastId(into.layout);
  const added = renumber(from.layout, by);
  const row = side === "left" || side === "right";
  const first = side === "left" || side === "top";
  const layout = change(into.layout, pane, (old) =>
    target.address === null ? added
    : { id: by + lastId(from.layout) + 1, dir: row ? "row" : "column", ratio: 0.5, children: first ? [added, old] : [old, added] });
  if (panesOf(layout).length > MAX_PANES) return space;
  const rest = { ...space, tabs: space.tabs.filter((t) => t.id !== id) };
  return patchTab(rest, into.id, { layout, focused: from.focused + by, zoomed: false });
}

/** Gives the terminal a tab of its own, before the given one or last. */
export function toNewTab(space: Workspace, address: string, before: number | null = null): Workspace {
  const from = findOpen(space, address);
  if (from && !("children" in from.tab.layout)) return selectTab(moveTab(space, from.tab.id, before), from.tab.id);
  if (space.tabs.length >= MAX_TABS) return space;
  const next = addTab(from ? closeIn(space, from.tab, from.pane.id) : space, address);
  return moveTab(next, next.active, before);
}

/** Herdr's split of any number of terminals as splits of two, without those not `wanted`. */
export function layoutOf(arrangement: Arrangement, wanted: (address: string) => boolean): Layout | null {
  let id = 0;
  const build = (node: Arrangement): Layout | null => {
    if (typeof node === "string") return wanted(node) ? { id: ++id, address: node } : null;
    const parts = node.children.flatMap((child, i) => {
      const layout = build(child);
      return layout ? [{ layout, weight: node.weights[i] ?? 1 }] : [];
    });
    if (!parts.length) return null;
    return parts.reduceRight((rest, part) => {
      const weight = part.weight + rest.weight;
      const ratio = Math.min(0.85, Math.max(0.15, part.weight / weight));
      return { weight, layout: { id: ++id, dir: node.row ? "row" : "column", ratio, children: [part.layout, rest.layout] } };
    }).layout;
  };
  return build(arrangement);
}

/** Terminals that ended leave; new ones get tabs, laid out as in Herdr. */
export function followHerdr(space: Workspace, spaces: Space[], terminals: Terminal[]): Workspace {
  const live = new Map(terminals.map((t) => [t.address, t]));
  let next = space;
  for (const tab of space.tabs) {
    for (const pane of panesOf(tab.layout)) {
      if (pane.address !== null && !live.has(pane.address)) next = closeIn(next, next.tabs.find((t) => t.id === tab.id)!, pane.id);
    }
  }
  const taken = new Set([...next.seen, ...next.tabs.flatMap(openAddresses)]);
  const added: Tab[] = [];
  const add = (where: string, arrangement: Arrangement) => {
    const layout = layoutOf(arrangement, (a) => live.has(a) && !taken.has(a));
    if (!layout || panesOf(layout).length > MAX_PANES) return;
    const panes = panesOf(layout);
    for (const p of panes) taken.add(p.address!);
    const lead = panes.find((p) => live.get(p.address!)!.provider) ?? panes[0]!;
    added.push({ id: 0, space: where, layout, focused: lead.id, zoomed: false });
  };
  for (const { id, tabs } of spaces) for (const tab of tabs) add(id, tab);
  for (const t of terminals) if (t.space) add(t.space, t.address);

  const known = new Set(spaces.map((s) => s.id));
  const isEmpty = (t: Tab) => openAddresses(t).length === 0;
  // An empty tab makes room for the space's first terminal, and goes with its space.
  const kept = next.tabs.filter((t) => !isEmpty(t) || (known.has(t.space) && !added.some((a) => a.space === t.space && !("children" in t.layout))));
  const tabs = kept.map((t) => (known.has(t.space) || isEmpty(t) ? t : { ...t, space: live.get(openAddresses(t)[0]!)?.space ?? "" }));
  let id = nextId(next.tabs);
  for (const tab of added) if (tabs.length < MAX_TABS) tabs.push({ ...tab, id: id++ });
  if (!tabs.length) tabs.push(newTab(id, spaces[0]?.id ?? ""));
  const seen = [...taken].filter((a) => live.has(a)).sort();
  const same = tabs.length === space.tabs.length && tabs.every((t, i) => t === space.tabs[i]) && seen.join() === space.seen.join();
  if (same) return space;
  const where = next.tabs.find((t) => t.id === next.active)?.space;
  const front = tabs.find((t) => t.id === next.active) ?? tabs.find((t) => t.space === where) ?? tabs[0]!;
  return selectTab({ ...next, tabs, seen }, front.id);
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
    const { tabs, active, last, seen } = JSON.parse(json ?? "null") as Workspace;
    const ids = new Set(tabs.map((t) => t.id));
    const valid = tabs.length <= MAX_TABS && ids.size === tabs.length && ids.has(active) && tabs.every((t) =>
      Number.isInteger(t.id) && typeof t.space === "string" && validLayout(t.layout) && panesOf(t.layout).some((p) => p.id === t.focused));
    if (!valid || !Array.isArray(seen) || typeof last !== "object" || !last) return null;
    return {
      tabs: tabs.map(({ id, space, layout, focused, zoomed }) => ({ id, space, layout, focused, zoomed: zoomed === true })),
      active, last, seen: seen.filter((a) => typeof a === "string"),
    };
  } catch {
    return null;
  }
}
