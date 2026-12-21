import React, { useEffect, useState } from "react";
import {
  SearchCheck,
  Camera,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Pencil,
  Loader2,
  ExternalLink,
  Plus,
  Image as ImageIcon,
  Layers,
  ScanBarcode,
  X,
  Sparkles,
  Wand2,
} from "lucide-react";
import {
  CatalogIndexEntry,
  FolderSpreadsheetFile,
  OwnershipCheckResult,
} from "../types/inventory";
import {
  loadAllCollectionsCatalog,
  WorkspaceAuthError,
} from "../lib/workspaceApi";
import { aiFetch, useAiEnabled } from "../lib/aiProvider";
import { readTextFromImage, warmUpBrowserReaders, type BarcodeFound } from "../lib/ocr";
import { checkOwnership } from "../../shared/ownership";
import AddToSheetModal, { type ProductDraft } from "./AddToSheetModal";
import MatchQuickEdit from "./MatchQuickEdit";
import ImageLightbox from "./ImageLightbox";
import BarcodeScanner from "./BarcodeScanner";
import { highlightSummary, searchTerms } from "../lib/highlight";
import { getSearchFields, rememberCatalogHeaders } from "../lib/searchFields";
import {
  searchByImage,
  syncImageIndex,
  VISUAL_MAYBE,
  VISUAL_SURE,
  type ImageIndexProgress,
  type VisualMatch,
} from "../lib/imageSearch";

const PHOTO_READER_KEY = "mrsheets:photoReader";
import { apiJsonHeaders } from "../lib/apiAuth";
import { safeExternalHref } from "../lib/driveImage";
import { locale, t } from "../lib/i18n";
import { useOnline } from "../lib/offline";
import { IMAGE_ACCEPT, isImageFile, toUsableImage } from "../lib/heic";

const STOCK_HEADER = /^\s*(stock|existencias|cantidad|unidades)\b/i;

/** The row has a stock column and it says 0 (or less). */
function stockIsZero(entry: CatalogIndexEntry): boolean {
  for (const [h, v] of Object.entries(entry.campos ?? {})) {
    if (!STOCK_HEADER.test(h)) continue;
    const n = Number(String(v).trim().replace(",", "."));
    return String(v).trim() !== "" && Number.isFinite(n) && n <= 0;
  }
  return false;
}

interface CollectionCheckerProps {
  token: string;
  folderFiles: FolderSpreadsheetFile[];
  refreshSignal: number;
  onAuthExpired: () => void;
  /** Old "register" flow (other screen); the button now adds the row here. */
  onAddMissingProduct?: (payload: { queryText?: string; file?: File }) => void;
  driveStrip?: React.ReactNode;
  /** Folder of the Sheets in Drive: new photos go to its Fotos subfolder. */
  driveFolderId?: string;
  /** Goes to the Sheets screen with this row's editor open. */
  onOpenRowInSheets?: (target: { spreadsheetId: string; tabTitle: string; rowNumber: number }) => void;
}

/** A readable name for a catalog row: its name/title column, or the start of its summary. */
function productTitle(entry: CatalogIndexEntry): string {
  const campos = entry.campos || {};
  const key = Object.keys(campos).find((h) =>
    /t[ií]tulo|title|nombre|name|producto|product/i.test(h)
  );
  const name = key ? campos[key] : entry.resumen;
  return name.length > 120 ? `${name.slice(0, 117)}…` : name;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const commaIndex = result.indexOf(",");
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(new Error(t("No se pudo leer la foto.")));
    reader.readAsDataURL(file);
  });
}

export const CollectionChecker: React.FC<CollectionCheckerProps> = ({
  token,
  folderFiles,
  refreshSignal,
  onAuthExpired,
  driveStrip,
  driveFolderId,
  onOpenRowInSheets,
}) => {
  const [addDraft, setAddDraft] = useState<ProductDraft | null>(null);
  /** Catalog row whose photo is open (with stock, cost, colour and PVP to change). */
  const [quickEdit, setQuickEdit] = useState<CatalogIndexEntry | null>(null);
  /** Open the popup ready to type the stock (row out of stock). */
  const [quickEditFocusStock, setQuickEditFocusStock] = useState(false);
  const [addedTo, setAddedTo] = useState<{ file: string; tab: string } | null>(null);
  const [catalog, setCatalog] = useState<CatalogIndexEntry[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [queryText, setQueryText] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [bigPhoto, setBigPhoto] = useState(false);

  const [checking, setChecking] = useState(false);
  /** Set when a photo is chosen: the check then starts by itself. */
  const [autoCheck, setAutoCheck] = useState(false);
  const aiEnabled = useAiEnabled();
  const [readingPhoto, setReadingPhoto] = useState(false);
  /** OCR progress (first use downloads the engine, then it reads). */
  const [ocrProgress, setOcrProgress] = useState<{ percent: number; stage: "loading" | "reading" } | null>(null);
  /** How to read the photo text: OCR in the browser (no AI) or with the AI. */
  const [readerChoice, setReaderChoice] = useState<"ocr" | "ai">(() =>
    localStorage.getItem(PHOTO_READER_KEY) === "ai" ? "ai" : "ocr"
  );
  const photoReader = aiEnabled ? readerChoice : "ocr";
  const chooseReader = (r: "ocr" | "ai") => {
    setReaderChoice(r);
    setPhotoRead(null);
    try {
      localStorage.setItem(PHOTO_READER_KEY, r);
    } catch {
      // ignore
    }
  };
  /** What was read from the current photo, so it isn't read twice. */
  const [photoRead, setPhotoRead] = useState<{
    file: File;
    extraQueries?: string[];
    barcodes?: BarcodeFound[];
    /** Every text line read from the photo. */
    ocrText?: string;
    objeto?: string;
    color?: string;
    detectedName: string;
    detectedDetails: string;
    searchQuery: string;
    altSearchQuery: string;
  } | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [result, setResult] = useState<OwnershipCheckResult | null>(null);
  /** Words of the last search, shown in bold in the results. */
  const [boldTerms, setBoldTerms] = useState<string[]>([]);

  const fetchCatalog = async () => {
    if (folderFiles.length === 0) {
      setCatalog([]);
      return;
    }
    setLoadingCatalog(true);
    setCatalogError(null);
    try {
      const items = await loadAllCollectionsCatalog(token, folderFiles);
      setCatalog(items);
      rememberCatalogHeaders(items);
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        onAuthExpired();
        return;
      }
      setCatalogError(
        err instanceof Error
          ? err.message
          : t("No se pudo leer el catálogo de tus colecciones.")
      );
    } finally {
      setLoadingCatalog(false);
    }
  };

  useEffect(() => {
    fetchCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderFiles, refreshSignal]);

  // Readers for photos without server or internet: load their files once.
  useEffect(() => {
    warmUpBrowserReaders();
  }, []);

  /** Photos of the catalog, for the search by photo without AI. */
  const catalogPhotoUrls = React.useMemo(
    () => [...new Set(catalog.map((c) => c.fotoUrl).filter((u): u is string => Boolean(u)))],
    [catalog]
  );
  /** How many catalog photos the search by photo already knows. */
  const [imageIndex, setImageIndex] = useState<ImageIndexProgress | null>(null);
  const online = useOnline();
  useEffect(() => {
    if (catalogPhotoUrls.length === 0) return;
    const ctrl = new AbortController();
    // In the background: downloads each catalog photo once and keeps its
    // vector on the server; afterwards searching by photo works offline.
    syncImageIndex(catalogPhotoUrls, setImageIndex, ctrl.signal).catch(() => undefined);
    return () => ctrl.abort();
  }, [catalogPhotoUrls, online]);

  // Live barcode scanner (camera, no photo).
  const [scanning, setScanning] = useState(false);
  /** Code read by the scanner for this photo (the frame where it was seen). */
  const scannedRef = React.useRef<{ file: File; barcode: BarcodeFound } | null>(null);

  // A scanned code: the search uses only that code (the frame is just shown).
  const handleScanned = (barcode: BarcodeFound, frame: File) => {
    setScanning(false);
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    scannedRef.current = { file: frame, barcode };
    // Only the barcode is searched: no text read from the frame and no
    // photo similarity.
    setQueryText(barcode.code);
    setPhotoFile(frame);
    setPhotoPreview(URL.createObjectURL(frame));
    setPhotoRead({
      file: frame,
      barcodes: [barcode],
      detectedName: barcode.code,
      detectedDetails: "",
      searchQuery: barcode.code,
      altSearchQuery: "",
      extraQueries: [],
      ocrText: "",
    });
    setResult(null);
    setCheckError(null);
    setAutoCheck(true);
  };

  const handleSelectPhoto = async (picked: File) => {
    if (!isImageFile(picked)) return;
    let file: File;
    try {
      // iPhone HEIC photos become JPEG so they can be shown and read.
      file = await toUsableImage(picked);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : t("No se pudo leer la foto."));
      return;
    }
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoFile(file);
    setPhotoPreview(URL.createObjectURL(file));
    setPhotoRead(null);
    setResult(null);
    setCheckError(null);
    // Choosing a photo starts the check right away.
    setAutoCheck(true);
  };

  const clearPhoto = () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoFile(null);
    setPhotoPreview(null);
    setPhotoRead(null);
    setAutoCheck(false);
  };

  // AI switched off: a photo read by the AI must be read again without it.
  useEffect(() => {
    if (!aiEnabled) setPhotoRead(null);
  }, [aiEnabled]);

  /**
   * Adds the catalog rows whose photo looks like this one to the text result.
   * A very close photo means "ya lo tienes" even when no text matched.
   */
  const mergeVisualMatches = (
    data: OwnershipCheckResult | null,
    visual: VisualMatch[]
  ): OwnershipCheckResult | null => {
    const close = visual.filter((v) => v.score >= VISUAL_MAYBE);
    if (close.length === 0) return data;
    const matches = [...(data?.matches ?? [])];
    for (const v of close) {
      const entry = catalog.find((c) => c.fotoUrl === v.url);
      if (!entry) continue;
      const percent = Math.round(v.score * 100);
      const sure = v.score >= VISUAL_SURE;
      const already = matches.findIndex((m) => m.id === entry.id);
      const motivo = t("Foto muy parecida ({p} %)", { p: percent });
      if (already >= 0) {
        // Text and photo agree: that's a sure match.
        matches[already] = {
          ...matches[already],
          confianza: sure ? "alta" : matches[already].confianza,
          motivo: `${matches[already].motivo} · ${motivo}`,
        };
        continue;
      }
      matches.push({
        id: entry.id,
        coleccion: entry.coleccion,
        fila: entry.fila,
        confianza: sure ? "alta" : "media",
        motivo,
        resumen: entry.resumen,
        fotoUrl: entry.fotoUrl,
      });
    }
    if (matches.length === 0) return data;
    matches.sort((a, b) => (a.confianza === b.confianza ? 0 : a.confianza === "alta" ? -1 : 1));
    const owned = matches.some((m) => m.confianza === "alta");
    const status: OwnershipCheckResult["status"] = owned ? "owned" : "possible_match";
    const byPhoto = t("Encontrado por el parecido de la foto, sin IA ni internet.");
    return {
      detectedName: data?.detectedName ?? "",
      detectedDetails: data?.detectedDetails ?? "",
      extractedQuery: data?.extractedQuery,
      aiWarning: data?.aiWarning,
      ...(data ?? {}),
      status: data?.status === "owned" ? "owned" : status,
      explanation:
        data && data.status !== "not_owned" ? data.explanation : byPhoto,
      matches,
    };
  };

  const handleCheck = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!queryText.trim() && !photoFile) {
      setCheckError(t("Sube una foto o escribe el nombre del producto."));
      return;
    }

    setChecking(true);
    setCheckError(null);
    setResult(null);
    setAddedTo(null);

    try {
      // Step 1 (photo only): the AI reads the text on the photo and we put it
      // in the search box.
      let read = photoRead && photoRead.file === photoFile ? photoRead : null;
      let query = queryText.trim();
      // Search by photo (local model, no AI, no internet) while the text is read.
      const scanOnly = Boolean(photoFile && scannedRef.current?.file === photoFile);
      const visualSearch: Promise<VisualMatch[]> =
        photoFile && !scanOnly && catalogPhotoUrls.length > 0
          ? searchByImage(photoFile, catalogPhotoUrls)
              .then((r) => r.matches)
              .catch(() => [])
          : Promise.resolve([]);
      if (photoFile && !read && photoReader === "ocr") {
        // Read the text in the browser (no AI, the photo stays on the device).
        setReadingPhoto(true);
        setOcrProgress({ percent: 0, stage: "loading" });
        try {
          const ocr = await readTextFromImage(photoFile, (percent, stage) =>
            setOcrProgress({ percent, stage })
          );
          // A barcode found with its product: its title is the most reliable
          // search; the code itself also matches an ISBN/EAN column.
          const barcodes = [...(ocr.barcodes || [])];
          const scanned = scannedRef.current?.file === photoFile ? scannedRef.current.barcode : null;
          if (scanned && !barcodes.some((b) => b.code === scanned.code)) barcodes.unshift(scanned);
          const known = barcodes.find((b) => b.info?.title);
          const barcodeTitle = known?.info
            ? [known.info.title, known.info.subtitle].filter(Boolean).join(" ")
            : "";
          const mainQuery = barcodeTitle || ocr.query || barcodes[0]?.code || "";
          read = {
            file: photoFile,
            detectedName: mainQuery,
            detectedDetails: ocr.otherLines.join(" · "),
            searchQuery: mainQuery,
            altSearchQuery: "",
            extraQueries: [
              ...barcodes.map((b) => b.code),
              ...(barcodeTitle && ocr.query ? [ocr.query] : []),
              ...ocr.otherLines,
            ],
            barcodes,
            ocrText: ocr.text,
            objeto: ocr.objeto,
            color: ocr.color,
          };
        } catch {
          throw new Error(
            t("No se pudo leer la foto sin IA. La primera vez necesita internet para descargar el lector de texto.")
          );
        } finally {
          setReadingPhoto(false);
          setOcrProgress(null);
        }
        setPhotoRead(read);
        query = read.searchQuery;
        setQueryText(query);
      } else if (photoFile && !read && photoReader === "ai") {
        setReadingPhoto(true);
        try {
          const readRes = await aiFetch("/api/read-photo-text", {
            body: JSON.stringify({
              imageBase64: await fileToBase64(photoFile),
              mimeType: photoFile.type || "image/jpeg",
              hint: query,
            }),
          });
          const readData = (await readRes.json()) as {
            detectedName?: string;
            detectedDetails?: string;
            searchQuery?: string;
            altSearchQuery?: string;
            error?: string;
          };
          if (!readRes.ok) {
            throw new Error(readData.error || t("No se pudo leer la foto."));
          }
          read = {
            file: photoFile,
            detectedName: readData.detectedName || "",
            detectedDetails: readData.detectedDetails || "",
            searchQuery: readData.searchQuery || "",
            altSearchQuery: readData.altSearchQuery || "",
            ocrText: [readData.detectedName, readData.detectedDetails].filter(Boolean).join("\n"),
            barcodes:
              scannedRef.current?.file === photoFile ? [scannedRef.current.barcode] : undefined,
          };
        } finally {
          setReadingPhoto(false);
        }
        setPhotoRead(read);
        query = read.searchQuery || read.barcodes?.[0]?.code || "";
        setQueryText(query);
        if (!query) {
          throw new Error(
            t("No se pudo leer texto en la foto. Escribe el nombre en el buscador.")
          );
        }
      }

      // Step 2: plain text search over the sheets, no AI.
      const fromPhoto = Boolean(read && query === read.searchQuery);
      let data: OwnershipCheckResult | null = null;
      const barcodeCodes = read?.barcodes?.map((b) => b.code) ?? [];
      if (query || barcodeCodes.length > 0) {
        const input = {
          // Only codes read (no text): search by them.
          queryText: query || barcodeCodes.join(" "),
          extraQueries: fromPhoto && !scanOnly
            ? [read!.detectedName, read!.altSearchQuery, ...(read!.extraQueries || [])].filter(Boolean)
            : [],
          // Codes read from the photo: a row with the same EAN/ISBN/code wins.
          barcodes: barcodeCodes,
          // "Buscar por" (⚙ Administración): only those columns.
          searchFields: getSearchFields() ?? undefined,
          catalog,
        };
        let res: Response | null = null;
        try {
          res = await fetch("/api/check-ownership", {
            method: "POST",
            headers: apiJsonHeaders(),
            body: JSON.stringify(input),
          });
        } catch {
          res = null; // server not reachable
        }
        if (res && res.status !== 502 && res.status !== 503 && res.status !== 504) {
          const json = (await res.json()) as OwnershipCheckResult & { error?: string };
          if (!res.ok) {
            throw new Error(json.error || t("Error comprobando tus colecciones."));
          }
          data = json;
        } else {
          // No server (e.g. no internet with the app hosted online): the same
          // search runs here, over the local copy of the catalog.
          data = checkOwnership(input, (es, en) => (locale() === "en" ? en : es));
        }
      }

      // Step 3: photos that look like this one.
      const visual = await visualSearch;
      const merged = mergeVisualMatches(data, visual);
      if (!merged) {
        throw new Error(
          photoFile
            ? t("No se pudo leer texto en la foto ni hay fotos parecidas en tu catálogo. Escribe el nombre en el buscador.")
            : t("Error comprobando tus colecciones.")
        );
      }

      setBoldTerms(searchTerms([query, ...barcodeCodes]));
      setResult(
        fromPhoto && read
          ? {
              ...merged,
              detectedName: read.detectedName || merged.detectedName,
              detectedDetails: read.detectedDetails,
              extractedQuery: read.searchQuery,
            }
          : merged
      );
    } catch (err) {
      setCheckError(
        err instanceof Error
          ? err.message
          : t("No se pudo comprobar en tus colecciones.")
      );
    } finally {
      setChecking(false);
    }
  };

  // A new photo starts the check by itself (once the catalog is loaded).
  useEffect(() => {
    if (!autoCheck || !photoFile || checking || loadingCatalog) return;
    setAutoCheck(false);
    void handleCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCheck, photoFile, checking, loadingCatalog]);

  const distinctCollectionsCount = new Set(catalog.map((c) => c.coleccion)).size;

  return (
    <section className="space-y-4 sm:space-y-6">
      {scanning && <BarcodeScanner onDetected={handleScanned} onClose={() => setScanning(false)} />}
      {/* Unified Drive Strip + Header & Catalog Status */}
      <div className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl overflow-hidden">
        {driveStrip}
        <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-end gap-3.5 sm:gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 shrink-0">
            <span className="inline-flex items-center gap-1.5 font-mono-tabular text-xs text-stone-600">
              <Layers className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>
                {loadingCatalog
                  ? t("Indexando colecciones...")
                  : `${t("{n} productos", { n: catalog.length })} · ${
                      distinctCollectionsCount === 1
                        ? t("1 colección")
                        : t("{n} colecciones", { n: distinctCollectionsCount })
                    }`}
              </span>
            </span>
            {imageIndex && imageIndex.total > 0 && !loadingCatalog && (
              <span
                className="inline-flex items-center gap-1.5 font-mono-tabular text-xs text-stone-500"
                title={t("Búsqueda por foto sin IA: fotos del catálogo preparadas. Una vez preparadas, funciona sin internet.")}
              >
                <ImageIcon className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                {imageIndex.indexed < imageIndex.total
                  ? t("Preparando búsqueda por foto {done}/{total}", { done: imageIndex.indexed, total: imageIndex.total })
                  : t("Búsqueda por foto lista")}
              </span>
            )}
            <button
              type="button"
              onClick={fetchCatalog}
              disabled={loadingCatalog}
              className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto min-h-[42px] sm:min-h-[36px] px-3 py-2 sm:py-1.5 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:bg-stone-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingCatalog ? "animate-spin" : ""}`}
              />
              <span>{t("Actualizar catálogo")}</span>
            </button>
          </div>
        </div>
      </div>

      {catalogError && (
        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {catalogError}
        </p>
      )}

      {/* One search bar: type a name or attach a photo (its text fills the box) */}
      <form
        onSubmit={handleCheck}
        className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl p-3 sm:p-4 space-y-3"
      >
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleSelectPhoto(f);
          }}
          className={`flex items-start gap-2 p-2 border rounded-xl transition-colors focus-within:ring-2 focus-within:ring-emerald-500/20 focus-within:border-emerald-600 ${
            isDragging ? "border-emerald-600 bg-emerald-50/40" : "border-stone-300"
          }`}
        >
          {photoPreview && (
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setBigPhoto(true)}
                aria-label={t("Ver foto en grande")}
                className="block w-14 h-14 rounded-lg overflow-hidden bg-stone-100 border border-stone-200"
              >
                <img
                  src={photoPreview}
                  alt={photoFile?.name || t("Foto a comprobar")}
                  className="w-full h-full object-cover"
                />
              </button>
              <button
                type="button"
                onClick={clearPhoto}
                aria-label={t("Quitar foto")}
                className="absolute -top-1.5 -right-1.5 w-5 h-5 flex items-center justify-center bg-stone-900 text-white rounded-full"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          <textarea
            id="ownership-query"
            rows={photoPreview ? 2 : 1}
            value={queryText}
            onChange={(e) => {
              setQueryText(e.target.value);
              setCheckError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (!checking && !loadingCatalog && (queryText.trim() || photoFile)) {
                  void handleCheck(e as unknown as React.FormEvent);
                }
              }
            }}
            aria-label={t("Buscar en tus colecciones")}
            placeholder={t("Escribe un nombre o código, o añade una foto")}
            className="flex-1 min-w-0 self-center px-1.5 py-2 text-base sm:text-sm bg-transparent focus:outline-none resize-none"
          />

          <button
            type="button"
            onClick={() => setScanning(true)}
            title={t("Escanear código de barras")}
            aria-label={t("Escanear código de barras")}
            className="shrink-0 self-center min-w-[44px] min-h-[44px] flex items-center justify-center text-stone-600 hover:text-emerald-700 hover:bg-stone-100 rounded-lg"
          >
            <ScanBarcode className="w-5 h-5" />
          </button>

          <label
            title={t("Elegir o hacer foto")}
            className="shrink-0 self-center min-w-[44px] min-h-[44px] flex items-center justify-center text-stone-600 hover:text-emerald-700 hover:bg-stone-100 rounded-lg cursor-pointer"
          >
            <Camera className="w-5 h-5" />
            <span className="sr-only">{t("Elegir o hacer foto")}</span>
            <input
              type="file"
              accept={IMAGE_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleSelectPhoto(f);
                e.target.value = "";
              }}
            />
          </label>

          <button
            type="submit"
            disabled={checking || loadingCatalog || (!queryText.trim() && !photoFile)}
            aria-label={t("Comprobar si lo tengo")}
            className="shrink-0 self-center inline-flex items-center justify-center gap-2 min-w-[44px] min-h-[44px] px-3 sm:px-4 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-40 transition-colors"
          >
            {checking ? <Loader2 className="w-4 h-4 animate-spin" /> : <SearchCheck className="w-4 h-4" />}
            <span className="hidden sm:inline">{t("Comprobar")}</span>
          </button>
        </div>

        {(checking || aiEnabled) && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            {aiEnabled ? (
              <div
                role="radiogroup"
                aria-label={t("Cómo leer el texto de la foto")}
                className="inline-flex p-0.5 bg-stone-100 rounded-lg text-[11px] font-medium"
              >
                {(["ocr", "ai"] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="radio"
                    aria-checked={photoReader === r}
                    onClick={() => chooseReader(r)}
                    title={
                      r === "ocr"
                        ? t("Leer la foto sin IA (en este equipo)")
                        : t("Leer la foto con IA")
                    }
                    aria-label={r === "ocr" ? t("Sin IA") : t("Con IA")}
                    className={`w-8 h-7 flex items-center justify-center rounded-md transition-colors ${
                      photoReader === r
                        ? `bg-white shadow-xs ${r === "ocr" ? "text-emerald-700" : "text-violet-600"}`
                        : "text-stone-400 hover:text-stone-700"
                    }`}
                  >
                    {r === "ocr" ? <Wand2 className="w-4 h-4" /> : <Sparkles className="w-4 h-4" />}
                  </button>
                ))}
              </div>
            ) : (
              <span />
            )}
            {checking && (
              <span className="text-xs text-stone-500">
                {readingPhoto
                  ? ocrProgress?.stage === "loading"
                    ? t("Preparando el lector de texto... {n}%", { n: ocrProgress.percent })
                    : ocrProgress
                    ? t("Leyendo el texto de la foto... {n}%", { n: ocrProgress.percent })
                    : t("Leyendo el texto de la foto...")
                  : t("Buscando en tus colecciones...")}
              </span>
            )}
          </div>
        )}

        {photoRead?.file === photoFile && (photoRead?.barcodes?.length ?? 0) > 0 && (
          <ul className="flex flex-wrap gap-1.5 px-1">
            {photoRead!.barcodes!.map((b) => (
              <li
                key={b.code}
                title={
                  b.info
                    ? [b.info.title, b.info.subtitle, b.info.authors?.join(", "), b.info.publisher || b.info.brand, b.info.year]
                        .filter(Boolean)
                        .join(" · ")
                    : b.kind === "issn"
                    ? t("Código de revista o cómic: se busca por el código y el número.")
                    : t("No se encontraron datos de este código; se busca por el código.")
                }
                className="inline-flex items-center gap-1.5 text-xs bg-stone-50 border border-stone-200 rounded-full px-2.5 py-1 max-w-full"
              >
                <ScanBarcode className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="font-mono-tabular text-stone-800">{b.code}</span>
                <span className="text-[10px] font-semibold uppercase text-stone-500">
                  {b.kind === "isbn" ? "ISBN" : b.kind === "issn" ? `ISSN ${b.issn}` : b.format}
                </span>
                {b.issue && <span className="text-stone-600">· {t("Número {n}", { n: b.issue })}</span>}
                {b.info?.title && <span className="text-stone-700 truncate">· {b.info.title}</span>}
              </li>
            ))}
          </ul>
        )}

        {checkError && (
          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
            {checkError}
          </p>
        )}
      </form>

      {bigPhoto && photoPreview && (
        <ImageLightbox src={photoPreview} onClose={() => setBigPhoto(false)} />
      )}

      {/* Results Area */}
      {result && (
        <div className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl overflow-hidden">
          <div
            className={`px-4 sm:px-6 py-4 sm:py-5 border-b border-stone-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
              result.status === "owned"
                ? "bg-emerald-50/70"
                : result.status === "possible_match"
                ? "bg-amber-50/70"
                : "bg-stone-50"
            }`}
          >
            <div className="flex items-start gap-3">
              {result.status === "owned" ? (
                <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
              ) : result.status === "possible_match" ? (
                <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-6 h-6 text-stone-500 shrink-0 mt-0.5" />
              )}
              <div>
                <h3 className="text-base font-bold text-stone-900">
                  {result.status === "owned"
                    ? t("Sí, ya lo tienes registrado")
                    : result.status === "possible_match"
                    ? t("Posible coincidencia en tus colecciones")
                    : t("No lo tienes registrado todavía")}
                </h3>
                <p className="text-xs text-stone-600 mt-0.5">
                  <strong className="text-stone-800">{result.detectedName}</strong>
                  {result.detectedDetails ? ` · ${result.detectedDetails}` : ""}
                </p>
                {result.extractedQuery && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-stone-600">
                    <span>
                      {t("Texto leído de la foto:")}{" "}
                      <strong className="text-stone-900">
                        «{result.extractedQuery}»
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => document.getElementById("ownership-query")?.focus()}
                      className="text-emerald-700 hover:underline font-medium py-1"
                    >
                      {t("Editar el texto")}
                    </button>
                  </div>
                )}
                <p className="text-sm text-stone-700 mt-2">{result.explanation}</p>
                {addedTo && (
                  <p className="mt-2 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    {t("Añadido a {file} › {tab}.", addedTo)}
                  </p>
                )}
                {result.aiWarning && (
                  <p className="mt-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    {result.aiWarning}
                  </p>
                )}
              </div>
            </div>

            {result.status !== "owned" && folderFiles.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const read = photoRead && photoRead.file === photoFile ? photoRead : null;
                  const barcodes = read?.barcodes ?? [];
                  const known = barcodes.find((b) => b.info?.title)?.info;
                  setAddDraft({
                    title:
                      (known ? [known.title, known.subtitle].filter(Boolean).join(" ") : "") ||
                      queryText.trim() ||
                      result.detectedName ||
                      "",
                    ocrText: read?.ocrText ?? "",
                    objeto: read?.objeto,
                    color: read?.color,
                    barcodes,
                    photo: photoFile,
                  });
                }}
                className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-medium text-white bg-stone-900 rounded-lg hover:bg-stone-800 whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>{t("Añadir a un Sheet")}</span>
              </button>
            )}
          </div>

          {result.matches.length > 0 && (
            <div className="divide-y divide-stone-200">
              {result.matches.map((match, idx) => (
                <div
                  key={`${match.id}-${idx}`}
                  className="px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-sm text-stone-900">
                        <Layers className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>{match.coleccion}</span>
                      </span>
                      <span aria-hidden="true" className="text-stone-400">
                        ·
                      </span>
                      <span className="font-mono-tabular text-stone-600">
                        {t("Fila {n}", { n: match.fila })}
                      </span>
                      <span aria-hidden="true" className="text-stone-400">
                        ·
                      </span>
                      <span
                        className={
                          match.confianza === "alta"
                            ? "font-medium text-emerald-700"
                            : "font-medium text-amber-700"
                        }
                      >
                        {match.confianza === "alta"
                          ? t("Coincidencia alta")
                          : t("Coincidencia media")}
                      </span>
                    </div>
                    <p className="text-xs text-stone-700">{highlightSummary(match.resumen, boldTerms)}</p>
                    <p className="text-xs text-stone-500">{match.motivo}</p>
                  </div>

                  {(() => {
                    const entry = catalog.find((c) => c.id === match.id);
                    const noStock = entry ? stockIsZero(entry) : false;
                    if (noStock && entry?.spreadsheetId && entry.tabTitle) {
                      // Out of stock: offer to update that row right here.
                      return (
                        <div className="flex flex-col sm:items-end gap-1.5 w-full sm:w-auto shrink-0">
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            {t("Sin stock (0)")}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickEditFocusStock(true);
                              setQuickEdit({ ...entry, fotoUrl: entry.fotoUrl || match.fotoUrl });
                            }}
                            className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto min-h-[42px] sm:min-h-[36px] px-3 py-2 sm:py-1.5 text-xs font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-lg whitespace-nowrap"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>{t("Actualizar stock")}</span>
                          </button>
                        </div>
                      );
                    }
                    if (!entry?.spreadsheetId || !entry.tabTitle) {
                      const safeFoto = safeExternalHref(match.fotoUrl);
                      return safeFoto ? (
                        <a
                          href={safeFoto}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto min-h-[42px] sm:min-h-[36px] px-3 py-2 sm:py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg whitespace-nowrap shrink-0"
                        >
                          <ImageIcon className="w-3.5 h-3.5" />
                          <span>{t("Ver foto guardada")}</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : null;
                    }
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          setQuickEditFocusStock(false);
                          setQuickEdit({ ...entry, fotoUrl: entry.fotoUrl || match.fotoUrl });
                        }}
                        className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto min-h-[42px] sm:min-h-[36px] px-3 py-2 sm:py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg whitespace-nowrap shrink-0"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        <span>{t("Ver foto y stock")}</span>
                      </button>
                    );
                  })()}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {quickEdit?.spreadsheetId && quickEdit.tabTitle && (
        <MatchQuickEdit
          token={token}
          spreadsheetId={quickEdit.spreadsheetId}
          tabTitle={quickEdit.tabTitle}
          rowNumber={quickEdit.fila}
          title={productTitle(quickEdit)}
          fotoUrl={quickEdit.fotoUrl}
          driveFolderId={driveFolderId}
          focusStock={quickEditFocusStock}
          onAuthExpired={onAuthExpired}
          onClose={() => setQuickEdit(null)}
          onEditAll={
            onOpenRowInSheets
              ? () => {
                  const target = {
                    spreadsheetId: quickEdit.spreadsheetId!,
                    tabTitle: quickEdit.tabTitle!,
                    rowNumber: quickEdit.fila,
                  };
                  setQuickEdit(null);
                  onOpenRowInSheets(target);
                }
              : undefined
          }
          onSaved={(changes) => {
            // Keep the catalog and the results in step without reading everything again.
            const id = quickEdit.id;
            const campos = { ...(quickEdit.campos || {}), ...changes };
            const resumen = Object.entries(campos)
              .filter(([, v]) => String(v).trim() !== "")
              .map(([h, v]) => `${h}: ${v}`)
              .join(" · ");
            setCatalog((prev) => prev.map((c) => (c.id === id ? { ...c, campos, resumen } : c)));
            setQuickEdit((prev) => (prev && prev.id === id ? { ...prev, campos, resumen } : prev));
            setResult((prev) =>
              prev
                ? { ...prev, matches: prev.matches.map((m) => (m.id === id ? { ...m, resumen } : m)) }
                : prev
            );
          }}
        />
      )}

      {addDraft && (
        <AddToSheetModal
          token={token}
          folderFiles={folderFiles}
          driveFolderId={driveFolderId}
          draft={addDraft}
          onAuthExpired={onAuthExpired}
          onClose={() => setAddDraft(null)}
          onSaved={(where) => {
            setAddDraft(null);
            setAddedTo(where);
            // The new row is part of the catalog from now on.
            void fetchCatalog();
          }}
        />
      )}
    </section>
  );
};
