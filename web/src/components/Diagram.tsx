import { ChartNetwork, Code } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type DiagramImage, drawDiagram } from "../lib/diagram";
import { w } from "../lib/i18n";
import { useLook } from "../lib/look";
import { CopyButton } from "./Markdown";
import { useOpenPicture } from "./Pictures";

/** A Mermaid block as a picture. Until it is drawn, or if it can't be, the code shows. */
export function Diagram({ code, children }: { code: string; children: (button?: ReactNode) => ReactNode }) {
  const look = useLook();
  const open = useOpenPicture();
  const [image, setImage] = useState<DiagramImage | null>(null);
  const [asCode, setAsCode] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<DOMRect | null>(null);
  useEffect(() => {
    let current = true;
    const show = (next: DiagramImage | null) => {
      if (!current) return;
      before.current = box.current!.getBoundingClientRect();
      setImage(next);
    };
    drawDiagram(code).then(show, () => show(null));
    return () => {
      current = false;
    };
  }, [code, look]);
  // Drawn above what is being read, it must not move that.
  useLayoutEffect(() => {
    const scroller = box.current!.closest("[data-transcript]");
    if (before.current && scroller && before.current.bottom <= scroller.getBoundingClientRect().top) {
      scroller.scrollTop += box.current!.getBoundingClientRect().height - before.current.height;
    }
    before.current = null;
  }, [image]);

  const toggle = (
    <button
      type="button"
      aria-label={asCode ? w.showDiagram : w.showCode}
      title={asCode ? w.showDiagram : w.showCode}
      className="grid size-8 place-items-center rounded-md text-faint hover:bg-fill-strong hover:text-fg touch:size-10"
      onClick={() => setAsCode(!asCode)}
    >
      {asCode ? <ChartNetwork size="0.9375rem" /> : <Code size="0.9375rem" />}
    </button>
  );
  return (
    <div ref={box}>
      {!image || asCode ? children(image ? toggle : undefined) : (
        <div className="overflow-hidden rounded-xl border border-line bg-side">
          <div className="flex items-center pr-1 pl-4 text-xs text-faint">
            <span className="mr-auto">mermaid</span>
            {toggle}
            <CopyButton text={code} />
          </div>
          <button
            type="button"
            aria-label={w.openPicture("")}
            className="block w-full cursor-zoom-in px-4 pt-1 pb-4"
            onClick={() => open([{ id: image.url, url: image.url }], 0)}
          >
            <img
              src={image.url}
              alt="mermaid"
              className="mx-auto"
              // Known before the picture is loaded, so that nothing moves then. At most 32rem tall.
              style={{ aspectRatio: `${image.width} / ${image.height}`, width: `min(100%, ${image.width / 16}rem, ${(32 * image.width) / image.height}rem)` }}
            />
          </button>
        </div>
      )}
    </div>
  );
}
