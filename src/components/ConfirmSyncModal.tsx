import React from "react";
import { t, tj } from "../lib/i18n";
import {
  FileSpreadsheet,
  FolderOpen,
  Image as ImageIcon,
  Bookmark,
  Save,
  X,
} from "lucide-react";

import { buildCollectionSpreadsheetName } from "../lib/workspaceApi";

interface ConfirmSyncModalProps {
  folderName: string;
  categoryCounts: Array<{ categoria: string; tabName?: string; count: number }>;
  totalItems: number;
  photoFilesToUploadCount: number;
  useImageFormula: boolean;
  /** Sheet chosen in "Sheet destino"; without it, one file per collection. */
  targetSheetName?: string;
  isSyncing: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmSyncModal: React.FC<ConfirmSyncModalProps> = ({
  folderName,
  categoryCounts,
  totalItems,
  photoFilesToUploadCount,
  useImageFormula,
  targetSheetName,
  isSyncing,
  onConfirm,
  onCancel,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 bg-stone-900/50 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-sync-title"
    >
      <div className="bg-white border-t sm:border border-stone-200 rounded-t-3xl sm:rounded-xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden shadow-lg pb-safe">
        <div className="w-10 h-1 bg-stone-300 rounded-full mx-auto mt-2.5 mb-1 sm:hidden shrink-0" />
        <div className="px-5 sm:px-6 py-3.5 sm:py-4 border-b border-stone-200 flex items-center justify-between gap-2 shrink-0">
          <h2
            id="confirm-sync-title"
            className="text-base font-semibold text-stone-900 flex items-center gap-2 min-w-0"
          >
            <Save className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="truncate">{t("Confirmar guardado en {name}", { name: folderName })}</span>
          </h2>
          <button
            type="button"
            onClick={onCancel}
            disabled={isSyncing}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-stone-500 hover:text-stone-900 rounded-lg hover:bg-stone-100 disabled:opacity-40 shrink-0"
            aria-label={t("Cancelar")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 sm:p-6 overflow-y-auto space-y-4">
          <p className="text-sm text-stone-600 leading-relaxed">
            {targetSheetName ? tj(
              totalItems === 1
                ? "Se va a guardar {n} producto en el Sheet {sheet}:"
                : "Se van a guardar {n} productos en el Sheet {sheet}:",
              {
                n: (
                  <strong className="font-mono-tabular text-stone-900">
                    {totalItems}
                  </strong>
                ),
                sheet: <strong className="text-stone-900">{targetSheetName}</strong>,
              }
            ) : tj(
              totalItems === 1
                ? "Se va a guardar {n} producto dentro de la carpeta {folder} en Google Drive, creando o actualizando un archivo separado para cada colección:"
                : "Se van a guardar {n} productos dentro de la carpeta {folder} en Google Drive, creando o actualizando un archivo separado para cada colección:",
              {
                n: (
                  <strong className="font-mono-tabular text-stone-900">
                    {totalItems}
                  </strong>
                ),
                folder: (
                  <strong className="inline-flex items-center gap-1 text-stone-900">
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{folderName}</span>
                  </strong>
                ),
              }
            )}
          </p>

          <div className="bg-stone-50 border border-stone-200 rounded-lg divide-y divide-stone-200">
            {categoryCounts.map((entry) => (
              <div
                key={`${entry.categoria}::${entry.tabName || ""}`}
                className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs sm:text-sm"
              >
                <span className="flex items-center gap-2 text-stone-800 font-medium min-w-0">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="truncate">
                    {targetSheetName || buildCollectionSpreadsheetName(entry.categoria)}
                    {entry.tabName ? (
                      <span className="inline-flex items-center gap-1 text-stone-500 font-normal ml-1.5">
                        <Bookmark className="w-3 h-3 shrink-0" />
                        <span>{entry.tabName}</span>
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="font-mono-tabular text-xs text-stone-600 whitespace-nowrap shrink-0">
                  {entry.count === 1 ? t("+1 fila") : t("+{n} filas", { n: entry.count })}
                </span>
              </div>
            ))}
          </div>

          {photoFilesToUploadCount > 0 && (
            <div className="flex items-start gap-2.5 text-xs text-stone-600 bg-stone-50 border border-stone-200 rounded-lg p-3">
              <ImageIcon className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>
                {tj(
                  useImageFormula
                    ? "Se subirán {n} fotos a la subcarpeta {folder} para incluir el enlace en cada fila y su vista previa en miniatura."
                    : "Se subirán {n} fotos a la subcarpeta {folder} para incluir el enlace en cada fila.",
                  {
                    n: (
                      <strong className="font-mono-tabular text-stone-900">
                        {photoFilesToUploadCount}
                      </strong>
                    ),
                    folder: (
                      <strong className="text-stone-800">{folderName} / Fotos</strong>
                    ),
                  }
                )}
              </span>
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 sm:gap-3 pt-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={isSyncing}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 text-sm font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:bg-stone-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {t("Cancelar")}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={isSyncing}
              className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto min-h-[44px] px-4 py-2.5 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <Save className="w-4 h-4" />
              <span>{isSyncing ? t("Guardando...") : t("Confirmar y guardar")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
