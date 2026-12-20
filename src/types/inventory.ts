export type FieldType = "text" | "number";

export interface CategoryField {
  key: string;
  label: string;
  description: string;
  tipo: FieldType;
}

export interface CategoryDefinition {
  nombre: string;
  descripcion: string;
  campos: CategoryField[];
}

export type BatchItemStatus =
  | "queued"
  | "analyzing"
  | "ready"
  | "uploading"
  | "saved"
  | "error";

export interface BatchItem {
  id: string;
  sourceType: "photo" | "sheet_row" | "text_entry";
  file?: File;
  fileName: string;
  mimeType: string;
  previewUrl?: string;
  status: BatchItemStatus;
  searchingImage?: boolean;
  imageSourceLabel?: string;
  targetTabName?: string;
  sourceTabGroupKey?: string;
  errorMsg?: string;
  categoria: string;
  campos: Record<string, string | number>;
  driveFileId?: string;
  imageUrl?: string;
  directImageUrl?: string;
}

export interface SheetMetadata {
  spreadsheetId: string;
  title: string;
  spreadsheetUrl: string;
  sheets: Array<{
    sheetId: number;
    title: string;
  }>;
}

export interface DriveFolderInfo {
  id: string;
  name: string;
  url: string;
}

export interface FolderSpreadsheetFile {
  id: string;
  name: string;
  webViewLink: string;
  modifiedTime?: string;
}

export interface CatalogIndexEntry {
  id: string;
  coleccion: string;
  baseColeccion?: string;
  fila: number;
  resumen: string;
  campos?: Record<string, string>;
  fotoUrl?: string;
  /** Where the row lives (to edit it). */
  spreadsheetId?: string;
  tabTitle?: string;
}

export interface OwnershipMatch {
  id: string;
  coleccion: string;
  fila: number;
  confianza: "alta" | "media";
  motivo: string;
  resumen: string;
  fotoUrl?: string;
}

export interface OwnershipCheckResult {
  status: "owned" | "possible_match" | "not_owned";
  detectedName: string;
  detectedDetails: string;
  extractedQuery?: string;
  explanation: string;
  aiWarning?: string;
  matches: OwnershipMatch[];
}
