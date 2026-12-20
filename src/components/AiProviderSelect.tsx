import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import {
  fetchAiProviders,
  getSelectedAiProvider,
  isAiBusy,
  onAiBusyChange,
  onAiProviderChange,
  PROVIDER_SHORT_LABELS,
  providerNeedsInternet,
  providerUnavailableReason,
  setSelectedAiProvider,
  type AiProviderId,
  type AiProviderOption,
  useGeminiAccountStatus,
} from "../lib/aiProvider";
import { useOnline } from "../lib/offline";
import { t } from "../lib/i18n";

/** Compact provider switcher for the top bar. */
export default function AiProviderSelect({ className = "" }: { className?: string }) {
  const [options, setOptions] = useState<AiProviderOption[]>([]);
  const [selected, setSelected] = useState<AiProviderId | null>(
    getSelectedAiProvider()
  );
  const [busy, setBusy] = useState(isAiBusy());
  const online = useOnline();

  useEffect(() => onAiBusyChange(setBusy), []);

  // Re-read the list when Gemini with your account is connected or not.
  const account = useGeminiAccountStatus();
  useEffect(() => {
    let cancelled = false;
    fetchAiProviders()
      .then((info) => {
        if (cancelled) return;
        setOptions(info.providers);
        setSelected((current) => current ?? info.default);
      })
      .catch((err) => console.warn("[AiProviderSelect]", err));
    const unsubscribe = onAiProviderChange(setSelected);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [account.ready]);

  if (options.length === 0) return null;

  const current = options.find((o) => o.id === selected);
  const reason = current
    ? !online && providerNeedsInternet(current.id)
      ? t("sin conexión: usa la IA local")
      : providerUnavailableReason(current)
    : null;
  const title = current
    ? `${t("Proveedor de IA")}: ${current.label}${reason ? ` (${reason})` : ""}${
        current.supportsImages ? "" : ` · ${t("no analiza fotos")}`
      }`
    : t("Proveedor de IA");
  const fullTitle = busy ? `${title} · ${t("trabajando…")}` : title;

  return (
    <label
      title={fullTitle}
      aria-busy={busy}
      className={`relative inline-flex items-center gap-1 min-h-[38px] sm:min-h-[34px] px-2 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:bg-stone-50 transition-colors ${className}`}
    >
      <Sparkles
        className={`w-3.5 h-3.5 shrink-0 ${
          reason ? "text-amber-500" : "text-emerald-600"
        } ${busy ? "ai-sparkle-busy" : ""}`}
      />
      <span className="sr-only">{t("Proveedor de IA")}</span>
      <select
        value={selected ?? ""}
        onChange={(e) => setSelectedAiProvider(e.target.value as AiProviderId)}
        className="flex-1 min-w-0 appearance-none bg-transparent pr-1 outline-none cursor-pointer"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {PROVIDER_SHORT_LABELS[o.id]}
            {!online && providerNeedsInternet(o.id)
              ? ` (${t("sin conexión")})`
              : o.configured
              ? ""
              : o.id === "gemma"
              ? ` (${t("no disponible")})`
              : o.id === "google-account"
              ? ` (${t("sin conectar")})`
              : ` (${t("sin clave")})`}
          </option>
        ))}
      </select>
    </label>
  );
}
