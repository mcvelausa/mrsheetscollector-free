import { useEffect, useRef, useState } from "react";
import { Flashlight, Loader2, ScanBarcode, X } from "lucide-react";
import { readBarcodeFromFrame } from "../lib/browserBarcodes";
import type { BarcodeFound } from "../lib/ocr";
import { t } from "../lib/i18n";

interface BarcodeScannerProps {
  /** The code read, and the camera frame where it was seen (used as the photo). */
  onDetected: (barcode: BarcodeFound, frame: File) => void;
  onClose: () => void;
}

type TorchTrack = Omit<MediaStreamTrack, "getCapabilities"> & {
  getCapabilities?: () => MediaTrackCapabilities & { torch?: boolean };
};

/**
 * Live barcode reader with the phone's camera: no photo needed, the code is
 * read from the video as soon as it is in focus (ZXing, free and offline).
 */
export default function BarcodeScanner({ onDetected, onClose }: BarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<TorchTrack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const doneRef = useRef(false);
  const detectedRef = useRef(onDetected);
  detectedRef.current = onDetected;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: number | undefined;
    let stopped = false;
    let wide = false;
    let lastRead: { code: string; at: number } | null = null;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    const scan = async () => {
      const video = videoRef.current;
      if (stopped || doneRef.current || !video || !ctx) return;
      if (video.readyState >= 2 && video.videoWidth > 0) {
        // Only the middle of the image (where the guide is). One frame looks
        // at a wide band (big codes), the next at a tight one at full
        // resolution (small or far codes).
        const w = video.videoWidth;
        const h = video.videoHeight;
        wide = !wide;
        const cropW = Math.round(w * (wide ? 0.9 : 0.5));
        const cropH = Math.round(h * (wide ? 0.5 : 0.3));
        const sx = Math.round((w - cropW) / 2);
        const sy = Math.round((h - cropH) / 2);
        const scale = Math.min(1, 1280 / cropW);
        canvas.width = Math.round(cropW * scale);
        canvas.height = Math.round(cropH * scale);
        ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, canvas.width, canvas.height);
        try {
          const found = await readBarcodeFromFrame(ctx.getImageData(0, 0, canvas.width, canvas.height));
          // A blurry frame can give a wrong code: accept it only when the
          // same code is read twice within a second and a half.
          const now = Date.now();
          const confirmed =
            found && lastRead && lastRead.code === found.code && now - lastRead.at < 1500;
          if (found) lastRead = { code: found.code, at: now };
          if (found && confirmed && !doneRef.current && !stopped) {
            doneRef.current = true;
            navigator.vibrate?.(80);
            // The whole frame becomes the photo of the search.
            const full = document.createElement("canvas");
            full.width = w;
            full.height = h;
            full.getContext("2d")!.drawImage(video, 0, 0, w, h);
            const blob = await new Promise<Blob | null>((r) => full.toBlob(r, "image/jpeg", 0.9));
            const safeCode = found.code.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "codigo";
            const frame = new File([blob ?? new Blob()], `escaneo-${safeCode}.jpg`, { type: "image/jpeg" });
            detectedRef.current(found, frame);
            return;
          }
        } catch {
          // a frame that can't be read: try the next one
        }
      }
      timer = window.setTimeout(() => void scan(), 60);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(t("Este navegador no puede usar la cámara. Abre la app por https (en Safari en el iPhone)."));
        setStarting(false);
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
      } catch (err) {
        const name = err instanceof DOMException ? err.name : "";
        setError(
          name === "NotAllowedError"
            ? t("No hay permiso para usar la cámara. Actívalo en los ajustes del navegador y vuelve a intentarlo.")
            : t("No se pudo abrir la cámara.")
        );
        setStarting(false);
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      const track = stream.getVideoTracks()[0] as TorchTrack | undefined;
      trackRef.current = track ?? null;
      setTorchAvailable(Boolean(track?.getCapabilities?.().torch));
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      setStarting(false);
      void scan();
    })();

    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  const toggleTorch = async () => {
    const track = trackRef.current;
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
      setTorchOn(!torchOn);
    } catch {
      setTorchAvailable(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={t("Escanear código de barras")}>
      <div className="flex items-center justify-between gap-3 px-4 pt-[max(env(safe-area-inset-top),0.75rem)] pb-3">
        <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
          <ScanBarcode className="w-4 h-4" />
          {t("Escanear código de barras")}
        </h2>
        <div className="flex items-center gap-1">
          {torchAvailable && (
            <button
              type="button"
              onClick={() => void toggleTorch()}
              aria-label={torchOn ? t("Apagar linterna") : t("Encender linterna")}
              aria-pressed={torchOn}
              className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full ${torchOn ? "bg-amber-400 text-black" : "hover:bg-white/10"}`}
            >
              <Flashlight className="w-5 h-5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Cerrar")}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      <div className="relative flex-1 min-h-0 overflow-hidden">
        <video ref={videoRef} playsInline muted className="absolute inset-0 w-full h-full object-cover" />
        {/* Guide: put the code inside the frame. */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="relative w-[85%] max-w-md aspect-[2/1] rounded-2xl border-2 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]">
            <div className="absolute left-3 right-3 top-1/2 h-0.5 bg-emerald-400/90 animate-pulse" />
          </div>
        </div>
        {starting && !error && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="w-6 h-6 animate-spin" />
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <p className="max-w-sm text-sm text-center bg-black/70 rounded-xl p-4 leading-snug">{error}</p>
          </div>
        )}
      </div>

      <p className="px-4 pt-3 pb-[max(env(safe-area-inset-bottom),1rem)] text-center text-xs text-white/80">
        {t("Pon el código de barras dentro del recuadro. Se lee solo, sin hacer foto.")}
      </p>
    </div>
  );
}
