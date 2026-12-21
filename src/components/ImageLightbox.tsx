import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, Loader2, X } from "lucide-react";
import { safeExternalHref } from "../lib/driveImage";
import { t } from "../lib/i18n";
import { useHoverZoom } from "../lib/useHoverZoom";

interface ImageLightboxProps {
  /** Image to show big. */
  src: string;
  /** Link for "Abrir original" (defaults to src). */
  href?: string;
  onClose: () => void;
}

/** The photo of a "Vista Previa" cell, big, over everything. */
export default function ImageLightbox({ src, href, onClose }: ImageLightboxProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    // Capture: Escape closes the photo, not the editor under it.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const zoom = useHoverZoom(loaded);
  const link = safeExternalHref(href || src);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("Foto")}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-[100] bg-stone-950/85 backdrop-blur-sm flex items-center justify-center p-4 sm:p-8"
    >
      <div className="absolute top-3 right-3 flex items-center gap-2">
        {link && (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded-lg"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            {t("Abrir original")}
          </a>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          aria-label={t("Cerrar")}
          className="min-w-[40px] min-h-[40px] flex items-center justify-center text-white bg-white/10 hover:bg-white/20 rounded-lg"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {!loaded && !failed && <Loader2 className="absolute w-6 h-6 animate-spin text-white/80" />}
      {failed ? (
        <p className="text-sm text-white/80">{t("No se pudo cargar la foto.")}</p>
      ) : (
        <img
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          {...zoom}
          className={`max-w-full max-h-full object-contain rounded-lg shadow-2xl transition-opacity ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
    </div>,
    document.body
  );
}
