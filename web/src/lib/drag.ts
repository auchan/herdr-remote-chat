// Dragging agents, panes and tabs. The address travels with the drag, so it also works between two windows.

import type { DragEvent } from "react";

const TERMINAL = "application/x-herdr-terminal";
const TAB = "application/x-herdr-tab";

interface DraggedTab {
  id: number;
  /** It was in front. */
  front: boolean;
  panes: number;
}
/** What this window is dragging; the browser hides a drag's data until the drop. */
let dragged: { address?: string; tab?: DraggedTab } = {};

export const draggedAddress = () => dragged.address ?? null;
export const draggedTab = () => dragged.tab ?? null;
/** Also for a drop: what was dragged may be gone from the page by then, and never hears of the end. */
export const endDrag = () => {
  dragged = {};
};

/** Makes an element drag its terminal. */
export const dragTerminal = (address: string) => ({
  draggable: true,
  onDragStart: (e: DragEvent) => {
    dragged = { address };
    e.dataTransfer.setData(TERMINAL, address);
    e.dataTransfer.effectAllowed = "move";
  },
  onDragEnd: endDrag,
});

/** Makes an element drag a tab. Another window only takes the terminal of a tab with one. */
export const dragTab = (tab: DraggedTab, addresses: string[]) => ({
  draggable: true,
  onDragStart: (e: DragEvent) => {
    dragged = { tab };
    e.dataTransfer.setData(TAB, String(tab.id));
    if (addresses.length === 1) e.dataTransfer.setData(TERMINAL, addresses[0]!);
    e.dataTransfer.effectAllowed = "move";
  },
  onDragEnd: endDrag,
});

/** Something that panes and the tab bar take. */
export const isOurs = (e: DragEvent) => dragged.tab !== undefined || e.dataTransfer.types.includes(TERMINAL);
export const terminalOf = (e: DragEvent) => e.dataTransfer.getData(TERMINAL) || null;
