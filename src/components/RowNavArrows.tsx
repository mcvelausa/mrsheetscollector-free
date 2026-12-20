import { useEffect } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { t } from "../lib/i18n";

interface RowNavArrowsProps {
  /** Go to the previous row; undefined on the first one. */
  onPrev?: () => void;
  /** Go to the next row; undefined on the last one. */
  onNext?: () => void;
}

/** Typing in a field: the arrow keys move the cursor there, not the row. */
function isEditing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.isContentEditable ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)
  );
}

/**
 * Left and right arrows on the edges of a row popup, to move to the
 * previous/next row of the table. ← and → on the keyboard do the same
 * (except while typing in a field). Place it inside the popup's overlay.
 */
export default function RowNavArrows({ onPrev, onNext }: RowNavArrowsProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || isEditing(e.target)) return;
      if (e.key === "ArrowLeft" && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === "ArrowRight" && onNext) {
        e.preventDefault();
        onNext();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onPrev, onNext]);

  const base =
    "absolute top-1/2 -translate-y-1/2 z-20 w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center rounded-full bg-white/90 text-stone-700 shadow-lg border border-stone-200 hover:bg-white hover:text-stone-950 disabled:opacity-0 disabled:pointer-events-none transition";

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onPrev?.();
        }}
        disabled={!onPrev}
        title={t("Fila anterior")}
        aria-label={t("Fila anterior")}
        className={`${base} left-1 sm:left-3`}
      >
        <ChevronLeft className="w-5 h-5" />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onNext?.();
        }}
        disabled={!onNext}
        title={t("Fila siguiente")}
        aria-label={t("Fila siguiente")}
        className={`${base} right-1 sm:right-3`}
      >
        <ChevronRight className="w-5 h-5" />
      </button>
    </>
  );
}
