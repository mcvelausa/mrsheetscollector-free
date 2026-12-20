import { useEffect, useState } from "react";
import { Check, Globe, Image as ImageIcon, Sparkles } from "lucide-react";
import {
  fetchAiProviders,
  getSelectedAiProvider,
  isAiAutoOff,
  isAiEnabled,
  PROVIDER_SHORT_LABELS,
  providerUnavailableReason,
  setAiEnabled,
  setSelectedAiProvider,
  type AiProviderId,
  type AiProviderOption,
} from "../lib/aiProvider";
import { t } from "../lib/i18n";

const SESSION_KEY = "mrsheets:aiProviderChosen";

const DESCRIPTIONS = (): Record<AiProviderId, string> => ({
  google: t("Rápido y económico, en la nube de Google."),
  "google-account": t("Gemini con tu propia cuenta de Google, sin clave de API."),
  claude: t("El más preciso leyendo portadas y fichas, en la nube de Anthropic."),
  gemma: t("Gratis y privado: corre en tu Mac."),
});

function alreadyChosenThisSession(): boolean {
  try {
    return sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function markChosenThisSession(): void {
  try {
    sessionStorage.setItem(SESSION_KEY, "1");
  } catch {
    // ignore
  }
}

/**
 * Startup screen to pick the AI provider, shown once per browser session.
 * Skipped when the .env sets AI_PROVIDER_ASK=false: AI_PROVIDER is used instead.
 */
export default function AiProviderPicker() {
  const [options, setOptions] = useState<AiProviderOption[] | null>(null);
  const [selected, setSelected] = useState<AiProviderId | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchAiProviders()
      .then((info) => {
        if (cancelled) return;
        const anyReady = info.providers.some((p) => p.configured);
        if (!anyReady) {
          // No AI set up: don't ask, the whole app works in "sin IA" mode.
          if (isAiEnabled()) setAiEnabled(false, true);
          return;
        }
        // An AI is ready again after the app switched it off by itself.
        if (!isAiEnabled() && isAiAutoOff()) setAiEnabled(true);
        if (!isAiEnabled()) return; // AI switched off: nothing to choose
        if (!info.ask) {
          setSelectedAiProvider(info.default);
          return;
        }
        if (alreadyChosenThisSession()) return;
        const ready = info.providers.filter((p) => p.configured);
        const stored = getSelectedAiProvider();
        const preselect =
          [stored, info.default].find((id) =>
            ready.some((p) => p.id === id)
          ) ??
          ready[0]?.id ??
          stored ??
          info.default;
        setOptions(info.providers);
        setSelected(preselect);
        setOpen(true);
      })
      .catch((err) => console.warn("[AiProviderPicker]", err));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!open || !options || !selected) return null;

  const noneReady = options.every((o) => !o.configured);
  const selectedOption = options.find((o) => o.id === selected);
  const canContinue = Boolean(selectedOption?.configured) || noneReady;

  const confirm = () => {
    setSelectedAiProvider(selected);
    markChosenThisSession();
    setOpen(false);
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-stone-900/50 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-picker-title"
    >
      <div className="bg-white border-t sm:border border-stone-200 rounded-t-3xl sm:rounded-xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden shadow-lg pb-safe">
        <div className="w-10 h-1 bg-stone-300 rounded-full mx-auto mt-2.5 mb-1 sm:hidden shrink-0" />
        <div className="px-5 sm:px-6 py-3.5 sm:py-4 border-b border-stone-200 shrink-0">
          <h2
            id="ai-picker-title"
            className="text-base font-semibold text-stone-900 flex items-center gap-2"
          >
            <Sparkles className="w-4 h-4 text-emerald-600 shrink-0" />
            {t("¿Qué IA quieres usar?")}
          </h2>
          <p className="mt-1 text-xs text-stone-500">
            {t("Puedes cambiarla cuando quieras desde el menú ⚙ Administración.")}
          </p>
        </div>

        <div
          role="radiogroup"
          aria-labelledby="ai-picker-title"
          className="px-5 sm:px-6 py-4 flex flex-col gap-2.5 overflow-y-auto"
        >
          {options.map((o) => {
            const reason = providerUnavailableReason(o);
            const disabled = Boolean(reason) && !noneReady;
            const isSelected = o.id === selected;
            return (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                disabled={disabled}
                onClick={() => setSelected(o.id)}
                onDoubleClick={() => !disabled && confirm()}
                className={`text-left rounded-lg border px-3.5 py-3 transition-colors flex items-start gap-3 ${
                  isSelected
                    ? "border-emerald-600 bg-emerald-50/60 ring-1 ring-emerald-600"
                    : "border-stone-200 hover:border-stone-300 hover:bg-stone-50"
                } disabled:opacity-55 disabled:cursor-not-allowed disabled:hover:bg-white disabled:hover:border-stone-200`}
              >
                <span
                  className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                    isSelected
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-stone-300 bg-white"
                  }`}
                >
                  {isSelected && <Check className="w-3 h-3" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-stone-900">
                    {PROVIDER_SHORT_LABELS[o.id]}
                  </span>
                  <span className="block text-xs text-stone-600 mt-0.5">
                    {DESCRIPTIONS()[o.id]}
                  </span>
                  <span className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-stone-500">
                    <span className="inline-flex items-center gap-1">
                      <ImageIcon className="w-3 h-3" />
                      {o.supportsImages ? t("Analiza fotos") : t("Sin fotos")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Globe className="w-3 h-3" />
                      {o.supportsWebSearch
                        ? t("Busca imágenes en la web")
                        : t("Sin búsqueda web")}
                    </span>
                  </span>
                  {reason && (
                    <span className="block mt-1.5 text-[11px] font-medium text-amber-700">
                      {reason}
                    </span>
                  )}
                </span>
              </button>
            );
          })}

          {noneReady && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              {t("Ninguna IA está lista todavía. Añade una clave en el archivo .env (o arranca Ollama para Gemma) y reinicia el servidor. Puedes continuar, pero las funciones de IA darán error.")}
            </p>
          )}
        </div>

        <div className="px-5 sm:px-6 py-3.5 border-t border-stone-200 flex justify-end shrink-0">
          <button
            type="button"
            onClick={confirm}
            disabled={!canContinue}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 text-sm font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50 transition-colors"
          >
            {t("Usar {name}", { name: PROVIDER_SHORT_LABELS[selected] })}
          </button>
        </div>
      </div>
    </div>
  );
}
