import React from "react";
import { FileSpreadsheet } from "lucide-react";
import { BeaverMascot } from "./BeaverMascot";
import { t } from "../lib/i18n";

interface SignedOutScreenProps {
  onSignIn: () => void;
  onDirectSignIn?: () => void;
  isSigningIn: boolean;
  notice: string | null;
}

export const SignedOutScreen: React.FC<SignedOutScreenProps> = ({
  onSignIn,
  onDirectSignIn,
  isSigningIn,
  notice,
}) => {
  return (
    <div className="min-h-screen bg-stone-50 flex flex-col justify-between pb-safe">
      <header className="border-b border-stone-200 bg-white px-4 sm:px-6 py-3 sm:py-3.5">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <BeaverMascot
              variant="logo"
              className="w-8 h-8 rounded-lg border border-stone-200"
            />
            <span className="text-base sm:text-lg font-bold tracking-tight text-stone-900 font-display">
              MrSheetsCollector
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm text-stone-500 whitespace-nowrap shrink-0">
            <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="hidden xs:inline sm:inline">Google Sheets &amp; Drive</span>
            <span className="sm:hidden">Sheets &amp; Drive</span>
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-8 sm:py-12">
        <div className="max-w-md w-full bg-white border border-stone-200 rounded-2xl p-6 sm:p-8 flex flex-col items-center text-center gap-5">
          <div className="w-40 h-40 sm:w-56 sm:h-56 rounded-2xl overflow-hidden bg-stone-50 border border-stone-200 shadow-sm shrink-0">
            <BeaverMascot variant="collector" className="w-full h-full" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg sm:text-xl font-semibold text-stone-900 font-display">
              {t("Tu archivador incansable de colecciones")}
            </h1>
            <p className="text-sm text-stone-600 leading-relaxed">
              {t("Cada colección tiene su propio archivo en Google Drive, ordenado por pestañas y siempre listo para consultar desde tu móvil u ordenador.")}
            </p>
          </div>

          <div className="w-full">
            <div className="flex flex-col items-center gap-3 w-full">
              <button
                type="button"
                onClick={onSignIn}
                disabled={isSigningIn}
                className="gsi-material-button w-full sm:w-auto"
              >
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      style={{ display: "block" }}
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">
                    {isSigningIn ? t("Conectando...") : t("Iniciar sesión con Google")}
                  </span>
                </div>
              </button>

              {onDirectSignIn && notice && (
                <button
                  type="button"
                  onClick={onDirectSignIn}
                  disabled={isSigningIn}
                  className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 text-sm font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0"
                >
                  {t("Conectar en modo directo")}
                </button>
              )}
            </div>

            {notice && (
              <div className="mt-4 text-left text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5 space-y-1">
                <p>{notice}</p>
                <p className="text-xs text-red-600">
                  {t("Consejo: si estás dentro de una vista previa embebida, también puedes abrir la app en una pestaña nueva o usar «Conectar en modo directo».")}
                </p>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
