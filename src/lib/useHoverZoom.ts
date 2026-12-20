import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";

/** Zoom steps. Hovering starts at 2.5×; double click goes up, click goes down. */
const LEVELS = [1, 2.5, 4, 6, 8];
const START = 1;
/** A click waits this long so it doesn't fire as half of a double click. */
const CLICK_DELAY = 220;

/**
 * Magnifies a photo under the mouse: the image grows around the cursor and
 * stays inside its own box (clip-path), so it doesn't cover anything else.
 * Double click zooms in further, a single click steps back. Mouse only;
 * touch and pen keep the normal image. Spread the result on an <img>.
 */
export function useHoverZoom(enabled = true) {
  const [pos, setPos] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [level, setLevel] = useState(START);
  const clickTimer = useRef<number | null>(null);

  const cancelClick = () => {
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
  };
  useEffect(() => cancelClick, []);

  const scale = pos ? LEVELS[level] : 1;

  const onPointerMove = (e: PointerEvent<HTMLImageElement>) => {
    if (!enabled || e.pointerType !== "mouse") return;
    const img = e.currentTarget;
    const w = img.offsetWidth; // layout size: not affected by the scale
    const h = img.offsetHeight;
    // offsetX/Y are in the image's own coordinates (the point under the
    // cursor). While zoomed, turn that back into the cursor's place in the box.
    const px = e.nativeEvent.offsetX;
    const py = e.nativeEvent.offsetY;
    const bx = pos ? pos.x + scale * (px - pos.x) : px;
    const by = pos ? pos.y + scale * (py - pos.y) : py;
    setPos({
      x: Math.min(w, Math.max(0, bx)),
      y: Math.min(h, Math.max(0, by)),
      w,
      h,
    });
  };

  const onPointerLeave = () => {
    cancelClick();
    setPos(null);
    setLevel(START);
  };

  const onClick = (e: MouseEvent<HTMLImageElement>) => {
    e.stopPropagation(); // a click on the photo never closes the popup
    if (!enabled || !pos) return;
    if (e.detail > 1) return; // second click of a double click
    cancelClick();
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      setLevel((l) => Math.max(0, l - 1));
    }, CLICK_DELAY);
  };

  const onDoubleClick = (e: MouseEvent<HTMLImageElement>) => {
    e.stopPropagation();
    if (!enabled || !pos) return;
    e.preventDefault();
    cancelClick();
    setLevel((l) => Math.min(LEVELS.length - 1, l + 1));
  };

  const k = 1 - 1 / scale;
  const style: CSSProperties | undefined =
    pos && scale > 1
      ? {
          transform: `scale(${scale})`,
          transformOrigin: `${pos.x}px ${pos.y}px`,
          // In the image's own (unscaled) coordinates: what lands back on its box.
          clipPath: `inset(${pos.y * k}px ${(pos.w - pos.x) * k}px ${(pos.h - pos.y) * k}px ${pos.x * k}px)`,
          cursor: level < LEVELS.length - 1 ? "zoom-in" : "zoom-out",
          userSelect: "none",
        }
      : enabled
      ? { cursor: "zoom-in", userSelect: "none" }
      : undefined;

  return { onPointerMove, onPointerLeave, onClick, onDoubleClick, style };
}
