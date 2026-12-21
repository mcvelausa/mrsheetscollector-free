import { useEffect, useState } from "react";
import { Check, Copy, PlusSquare, Share, Smartphone, X } from "lucide-react";
import QRCode from "qrcode";
import { safeExternalHref } from "../lib/driveImage";
import { t, tj } from "../lib/i18n";

/** True when the app is already running from the iPhone home screen. */
function isInstalledApp(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** Already on an iPhone/iPad: a QR to scan makes no sense there. */
function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/**
 * The published app: the iPhone always installs this address. Set
 * VITE_PUBLIC_APP_URL at build time (e.g. your Render URL); otherwise the
 * address the app is opened from is used.
 */
const APP_URL: string =
  safeExternalHref(import.meta.env.VITE_PUBLIC_APP_URL as string | undefined) ||
  `${window.location.origin}/`;

/** Steps to install MrSheetsCollector on the iPhone home screen. */
export default function IphoneAppModal({ onClose }: { onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const installed = isInstalledApp();
  const url = APP_URL;

  // QR with the address: point the iPhone camera at it to open it in Safari.
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (isIos()) return;
    QRCode.toDataURL(url, { margin: 1, width: 360, color: { dark: "#1c1917", light: "#ffffff" } })
      .then(setQr)
      .catch(() => setQr(null));
  }, [url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard not available: the address is visible and selectable anyway
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-stone-900/40 p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="iphone-app-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[90dvh] overflow-y-auto"
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-stone-200">
          <h2
            id="iphone-app-title"
            className="flex items-center gap-2 text-base font-semibold text-stone-900 font-display"
          >
            <Smartphone className="w-4 h-4 text-emerald-600" />
            {t("App para iPhone")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Cerrar")}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-stone-500 hover:text-stone-900 rounded-lg hover:bg-stone-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm text-stone-700">
          <div className="flex items-center gap-3">
            <img
              src="/icons/icon-180.png"
              alt=""
              className="w-14 h-14 rounded-2xl border border-stone-200 shrink-0"
            />
            <p className="leading-snug">
              {t("Instala MrSheetsCollector en la pantalla de inicio: se abre a pantalla completa, como una app, y funciona sin conexión.")}
            </p>
          </div>

          {installed ? (
            <p className="flex items-center gap-2 text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-3">
              <Check className="w-4 h-4 shrink-0" />
              {t("Ya estás usando la app instalada.")}
            </p>
          ) : (
            <>
              <div>
                <p className="text-[11px] font-medium text-stone-500 mb-1">
                  {t("Dirección de la app")}
                </p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 min-w-0 truncate px-2.5 py-2 bg-stone-50 border border-stone-200 rounded-lg text-xs select-all">
                    {url}
                  </code>
                  <button
                    type="button"
                    onClick={copy}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg shrink-0"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? t("Copiada") : t("Copiar")}
                  </button>
                </div>
              </div>

              {qr && (
                <div className="flex items-center gap-4 p-3 bg-stone-50 border border-stone-200 rounded-xl">
                  <img
                    src={qr}
                    alt={t("Código QR con la dirección de la app")}
                    className="w-32 h-32 rounded-lg bg-white shrink-0"
                  />
                  <p className="text-xs leading-snug text-stone-600">
                    {t("Apunta con la cámara del iPhone a este código y toca el aviso para abrir la app en Safari. Luego sigue los pasos de abajo.")}
                  </p>
                </div>
              )}

              <ol className="space-y-2.5">
                <li className="flex gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-stone-900 text-white text-[11px] flex items-center justify-center shrink-0">1</span>
                  <span>{t("Abre esta dirección en Safari en tu iPhone.")}</span>
                </li>
                <li className="flex gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-stone-900 text-white text-[11px] flex items-center justify-center shrink-0">2</span>
                  <span>
                    {tj("Pulsa el botón Compartir {icon}.", {
                      icon: <Share className="inline w-4 h-4 -mt-0.5 text-sky-600" />,
                    })}
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-stone-900 text-white text-[11px] flex items-center justify-center shrink-0">3</span>
                  <span>
                    {tj("Elige {action} y pulsa Añadir.", {
                      action: (
                        <strong className="whitespace-nowrap">
                          <PlusSquare className="inline w-4 h-4 -mt-0.5" /> {t("Añadir a pantalla de inicio")}
                        </strong>
                      ),
                    })}
                  </span>
                </li>
              </ol>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
