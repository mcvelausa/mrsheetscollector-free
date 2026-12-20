import React, { useState } from "react";
import { Check, Copy, Download, Terminal, X } from "lucide-react";

interface MacSetupModalProps {
  onClose: () => void;
}

const VSCODE_COMMAND = "code inventarioia";
const VSCODE_FALLBACK = 'open -a "Visual Studio Code" inventarioia';

const MAC_BOOTSTRAP_SCRIPT = `#!/usr/bin/env bash
set -e

mkdir -p inventarioia/backend/services inventarioia/frontend/src inventarioia/desktop
echo "Carpeta inventarioia creada en $(pwd)/inventarioia"
echo "Abriendo en Visual Studio Code..."
if command -v code >/dev/null 2>&1; then
  code inventarioia
else
  open -a "Visual Studio Code" inventarioia
fi
`;

export const MacSetupModal: React.FC<MacSetupModalProps> = ({ onClose }) => {
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const handleCopy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedCmd(text);
    setTimeout(() => setCopiedCmd(null), 1800);
  };

  const handleDownloadScript = () => {
    const blob = new Blob([MAC_BOOTSTRAP_SCRIPT], { type: "text/x-shellscript" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "abrir_inventarioia_mac.sh";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mac-setup-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg overflow-hidden shadow-lg">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-slate-700" />
            <h2
              id="mac-setup-title"
              className="text-base font-semibold text-slate-900"
            >
              Comandos en Mac y Visual Studio Code
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-sm text-slate-600">
          <p>
            Aunque ya puedes usar <strong>InventarioIA</strong> directamente desde esta web con tu Google Sheets y Google Drive, si quieres abrir la carpeta local en Visual Studio Code desde la Terminal de macOS, usa:
          </p>

          <div className="space-y-2">
            <div className="flex items-center justify-between bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 font-mono-tabular text-xs">
              <span>{VSCODE_COMMAND}</span>
              <button
                type="button"
                onClick={() => handleCopy(VSCODE_COMMAND)}
                className="text-slate-300 hover:text-white inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                {copiedCmd === VSCODE_COMMAND ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedCmd === VSCODE_COMMAND ? "Copiado" : "Copiar"}</span>
              </button>
            </div>

            <p className="text-xs text-slate-500">
              Si la Terminal dice <code className="font-mono-tabular">command not found: code</code>, usa este comando alternativo nativo de macOS:
            </p>

            <div className="flex items-center justify-between bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 font-mono-tabular text-xs">
              <span>{VSCODE_FALLBACK}</span>
              <button
                type="button"
                onClick={() => handleCopy(VSCODE_FALLBACK)}
                className="text-slate-300 hover:text-white inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                {copiedCmd === VSCODE_FALLBACK ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedCmd === VSCODE_FALLBACK ? "Copiado" : "Copiar"}</span>
              </button>
            </div>
          </div>

          <div className="pt-2 flex items-center justify-between border-t border-slate-200">
            <button
              type="button"
              onClick={handleDownloadScript}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar script (.sh)</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Entendido
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
