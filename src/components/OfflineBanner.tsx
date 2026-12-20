import { useState } from "react";
import { CheckCircle2, CloudOff, Loader2, RefreshCw, X } from "lucide-react";
import { formatSyncTime, useLastSheetsSync } from "../lib/offline";
import { t } from "../lib/i18n";

interface OfflineBannerProps {
  online: boolean;
  /** Working from the local copy without a Google session. */
  offlineSession: boolean;
  pendingCount: number;
  /** Sheets edits made offline, waiting to be sent. */
  pendingEdits: number;
  syncingEdits: boolean;
  /** "N changes sent" after coming back online. */
  syncNotice: string | null;
  onDismissNotice: () => void;
  connecting: boolean;
  onConnect: () => void;
}

/** Explains what works and what is switched off while there's no connection. */
export default function OfflineBanner({
  online,
  offlineSession,
  pendingCount,
  pendingEdits,
  syncingEdits,
  syncNotice,
  onDismissNotice,
  connecting,
  onConnect,
}: OfflineBannerProps) {
  const lastSync = useLastSheetsSync();
  const [showDetails, setShowDetails] = useState(false);
  const editsNote =
    pendingEdits > 0
      ? " " + t("{n} cambios en tus Sheets esperan en este equipo y se enviarán al volver la conexión.", { n: pendingEdits })
      : "";

  if (online && !offlineSession) {
    if (syncingEdits && pendingEdits > 0) {
      return (
        <div role="status" className="flex items-center gap-2 text-sm rounded-xl sm:rounded-lg px-4 py-3 border bg-sky-50 border-sky-200 text-sky-950">
          <Loader2 className="w-4 h-4 text-sky-600 animate-spin shrink-0" />
          {t("Enviando a Google Sheets {n} cambios hechos sin conexión…", { n: pendingEdits })}
        </div>
      );
    }
    if (syncNotice) {
      return (
        <div role="status" className="flex items-start sm:items-center justify-between gap-2 text-sm rounded-xl sm:rounded-lg px-4 py-3 border bg-emerald-50 border-emerald-200 text-emerald-950">
          <span className="flex items-start sm:items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5 sm:mt-0" />
            {syncNotice}
          </span>
          <button type="button" onClick={onDismissNotice} aria-label={t("Cerrar")} className="p-1 text-emerald-700 hover:text-emerald-900 shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>
      );
    }
    return null;
  }

  if (online && offlineSession) {
    return (
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-sm rounded-xl sm:rounded-lg px-4 py-3 border bg-sky-50 border-sky-200 text-sky-950">
        <span className="flex items-start sm:items-center gap-2">
          <RefreshCw className="w-4 h-4 text-sky-600 shrink-0 mt-0.5 sm:mt-0" />
          <span>
            {pendingCount > 0
              ? t("Estás trabajando con la copia local de tus Sheets (del {date}). Conecta tu cuenta de Google para actualizarla y guardar los {n} productos pendientes.", { date: formatSyncTime(lastSync), n: pendingCount })
              : t("Estás trabajando con la copia local de tus Sheets (del {date}). Conecta tu cuenta de Google para actualizarla y guardar cambios.", { date: formatSyncTime(lastSync) })}
            {editsNote}
          </span>
        </span>
        <button
          type="button"
          onClick={onConnect}
          disabled={connecting}
          className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 text-xs font-medium text-white bg-sky-700 rounded-lg hover:bg-sky-800 disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          {connecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {t("Conectar con Google")}
        </button>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="text-sm rounded-xl sm:rounded-lg px-4 py-3 border bg-amber-50 border-amber-200 text-amber-950"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <span className="flex items-start sm:items-center gap-2">
          <CloudOff className="w-4 h-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
          <span>
            <strong>{t("Sin conexión.")}</strong>{" "}
            {pendingCount > 0
              ? t("Ves la copia local de tus Sheets (del {date}); {n} productos esperan a guardarse en este equipo.", { date: formatSyncTime(lastSync), n: pendingCount })
              : t("Ves la copia local de tus Sheets (del {date}).", { date: formatSyncTime(lastSync) })}
            {editsNote}
          </span>
        </span>
        <button
          type="button"
          onClick={() => setShowDetails((v) => !v)}
          className="text-xs font-medium text-amber-800 hover:underline self-start sm:self-auto whitespace-nowrap"
        >
          {showDetails ? t("Ocultar") : t("¿Qué funciona?")}
        </button>
      </div>
      {showDetails && (
        <div className="mt-2.5 grid sm:grid-cols-2 gap-3 text-xs">
          <div>
            <p className="font-semibold text-emerald-800 mb-1">{t("Funciona")}</p>
            <ul className="list-disc pl-4 space-y-0.5 text-stone-700">
              <li>{t("Ver tus Sheets y buscar por texto en «¿Lo tengo?» (copia local)")}</li>
              <li>{t("Buscar por foto sin IA: lee el texto y los códigos de barras, y la compara con las fotos de tu catálogo ya preparadas")}</li>
              <li>{t("Sugerir objeto, color, nombre y descripción con la librería local (sin IA)")}</li>
              <li>{t("La IA local de tu equipo (llama.cpp u Ollama), si está en marcha")}</li>
              <li>{t("Añadir productos: esperan en este equipo y se guardan en Sheets al volver internet")}</li>
              <li>{t("Editar filas, stock y precios de tus Sheets: se guardan en este equipo y se envían solos al volver internet")}</li>
              <li>{t("Editar la lista de productos y tus colecciones")}</li>
            </ul>
          </div>
          <div>
            <p className="font-semibold text-amber-800 mb-1">
              {t("Desactivado hasta que vuelva internet")}
            </p>
            <ul className="list-disc pl-4 space-y-0.5 text-stone-700">
              <li>{t("Subir fotos a Drive")}</li>
              <li>{t("Ver las fotos guardadas en Drive")}</li>
              <li>{t("Preparar la búsqueda por foto con las fotos nuevas del catálogo")}</li>
              <li>{t("Gemini y Claude (IA en la nube)")}</li>
              <li>{t("Buscar imágenes en la web y los datos de un código de barras (título, autor)")}</li>
              <li>{t("Iniciar sesión con Google")}</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
