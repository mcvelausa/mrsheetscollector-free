import { useState } from "react";
import { Loader2, Sparkles, Wand2 } from "lucide-react";
import { t } from "../lib/i18n";
import { useAiEnabled } from "../lib/aiProvider";
import {
  alwaysLocal,
  canSuggestLocally,
  suggestLocally,
  suggestWithAi,
  type SuggestInput,
  type SuggestTarget,
} from "../lib/aiSuggest";

interface AiSuggestButtonProps {
  target: SuggestTarget;
  /** Gathers the fields and the photo when the button is pressed. */
  getInput: () => Promise<SuggestInput | null>;
  onResult: (text: string) => void;
  disabled?: boolean;
  className?: string;
}

function labelFor(target: SuggestTarget, local: boolean, busy: boolean): string {
  if (local) {
    if (busy) return t("Mirando la foto...");
    return target === "proveedor"
      ? t("Buscar el proveedor en la foto (sin IA)")
      : target === "ean13"
      ? t("Leer el código EAN-13 de la foto (sin IA)")
      : target === "code128"
      ? t("Leer el código CODE128 de la foto (sin IA)")
      : target === "color"
      ? t("Sugerir el color con la foto (sin IA)")
      : target === "objeto"
      ? t("Sugerir el tipo de objeto con la foto (sin IA)")
      : target === "name"
      ? t("Sugerir el nombre con la foto (sin IA)")
      : t("Sugerir la descripción con los datos (sin IA)");
  }
  if (busy) {
    return target === "name"
      ? t("Pensando un nombre...")
      : target === "description"
      ? t("Escribiendo la descripción...")
      : target === "ean13" || target === "code128"
      ? t("Leyendo el código...")
      : t("Pensando...");
  }
  return target === "ean13"
    ? t("Leer el código EAN-13 de la foto con IA")
    : target === "code128"
    ? t("Leer el código CODE128 de la foto con IA")
    : target === "name"
    ? t("Proponer nombre con IA")
    : target === "description"
    ? t("Proponer descripción con IA")
    : target === "color"
    ? t("Proponer el color con IA")
    : t("Proponer el tipo de objeto con IA");
}

/**
 * Small icon button that suggests a field. With AI: ✨. Without AI, object
 * type and colour use the local model (wand icon); the rest is hidden.
 * The label shows on hover.
 */
export default function AiSuggestButton({ target, getInput, onResult, disabled, className = "" }: AiSuggestButtonProps) {
  const aiEnabled = useAiEnabled();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The supplier is always read from the photo (no AI needed).
  const local = !aiEnabled || alwaysLocal(target);
  if (local && !canSuggestLocally(target)) return null;


  const label = labelFor(target, local, busy);

  const run = async () => {
    setError(null);
    setBusy(true);
    try {
      const input = await getInput();
      if (!input) return;
      onResult(local ? await suggestLocally(target, input) : await suggestWithAi(target, input));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("No se pudo proponer el texto con IA."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className={`relative inline-flex shrink-0 ${className}`}>
      <button
        type="button"
        onClick={() => void run()}
        disabled={disabled || busy}
        title={label}
        aria-label={label}
        className={`w-8 h-8 flex items-center justify-center rounded-lg disabled:opacity-50 ${
          local
            ? "text-emerald-700 hover:text-emerald-900 hover:bg-emerald-50"
            : "text-violet-600 hover:text-violet-800 hover:bg-violet-50"
        }`}
      >
        {busy ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : local ? (
          <Wand2 className="w-4 h-4" />
        ) : (
          <Sparkles className="w-4 h-4" />
        )}
      </button>
      {error && (
        <span
          role="alert"
          onClick={() => setError(null)}
          className="absolute right-0 top-full mt-1 z-20 w-60 px-2.5 py-1.5 text-[11px] text-red-800 bg-white border border-red-200 rounded-lg shadow-lg cursor-pointer"
        >
          {error}
        </span>
      )}
    </span>
  );
}
