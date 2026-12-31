import { type RefObject, useLayoutEffect } from "react";

/** What grows above the part of a chat that is being read must not move that part. */
export function useSteady(box: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = box.current;
    const scroller = element?.closest("[data-transcript]");
    if (!element || !scroller) return;
    let height = element.getBoundingClientRect().height;
    const observer = new ResizeObserver(() => {
      const now = element.getBoundingClientRect();
      const grown = now.height - height;
      if (grown && now.top + height <= scroller.getBoundingClientRect().top) scroller.scrollTop += grown;
      height = now.height;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [box]);
}
