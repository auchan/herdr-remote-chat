// Dragging agents and panes. The address travels with the drag, so it also works between two windows.

import type { DragEvent } from "react";

const TERMINAL = "application/x-herdr-terminal";
let dragged: string | null = null;

/** What this window is dragging; the browser hides a drag's data until the drop. */
export const draggedAddress = () => dragged;

/** Makes an element drag its terminal. */
export const dragTerminal = (address: string) => ({
  draggable: true,
  onDragStart: (e: DragEvent) => {
    dragged = address;
    e.dataTransfer.setData(TERMINAL, address);
    e.dataTransfer.effectAllowed = "move";
  },
  onDragEnd: () => {
    dragged = null;
  },
});

export const carriesTerminal = (e: DragEvent) => e.dataTransfer.types.includes(TERMINAL);
export const terminalOf = (e: DragEvent) => e.dataTransfer.getData(TERMINAL) || null;
