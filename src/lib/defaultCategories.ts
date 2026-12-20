import { CategoryDefinition, CategoryField } from "../types/inventory";
import { t } from "./i18n";

export const DEFAULT_CATEGORIES: CategoryDefinition[] = [
  {
    nombre: "Cómics",
    descripcion:
      t("Cómics, historietas, mangas, grapas y novelas gráficas de colección o venta."),
    campos: [
      {
        key: "titulo",
        label: t("Título"),
        description: t("Título principal del cómic, serie o manga"),
        tipo: "text",
      },
      {
        key: "numero",
        label: t("Número"),
        description: t("Número de ejemplar, tomo o volumen (ej. #12, Vol. 3)"),
        tipo: "text",
      },
      {
        key: "editorial",
        label: t("Editorial"),
        description:
          t("Editorial visible o reconocible (Marvel, DC, Panini, Ivrea, Ovni Press, etc.)"),
        tipo: "text",
      },
      {
        key: "anio",
        label: t("Año"),
        description: t("Año de publicación si aparece en portada o es reconocible"),
        tipo: "text",
      },
      {
        key: "autores",
        label: t("Guion / Dibujo"),
        description: t("Autores, guionista o dibujante si aparecen en la portada"),
        tipo: "text",
      },
      {
        key: "estado",
        label: t("Estado"),
        description: t("Estado físico estimado (Nuevo, Muy bueno, Usado, Colección)"),
        tipo: "text",
      },
      {
        key: "cantidad",
        label: t("Cantidad"),
        description: t("Cantidad de ejemplares visibles en la foto"),
        tipo: "number",
      },
      {
        key: "precio",
        label: t("Precio"),
        description: t("Importe numérico del precio sin símbolo (ej. 19.95)"),
        tipo: "number",
      },
      {
        key: "moneda",
        label: t("Moneda"),
        description:
          t("Moneda del precio: Pesetas, Euros o Dolares (vacío si no hay precio)"),
        tipo: "text",
      },
      {
        key: "notas",
        label: t("Notas"),
        description: t("Portada variante, edición especial, detalles de conservación"),
        tipo: "text",
      },
    ],
  },
  {
    nombre: "Collection",
    descripcion:
      t("Mercancía general de tienda, artículos variados, accesorios, snacks o productos comerciales."),
    campos: [
      {
        key: "producto",
        label: t("Producto"),
        description: t("Nombre comercial completo del producto"),
        tipo: "text",
      },
      {
        key: "marca",
        label: t("Marca"),
        description: t("Marca o fabricante del producto"),
        tipo: "text",
      },
      {
        key: "presentacion",
        label: t("Presentación / Variante"),
        description: t("Tamaño, peso, sabor, color, talla o modelo"),
        tipo: "text",
      },
      {
        key: "sku",
        label: t("Código / SKU"),
        description: t("Código de barras, modelo o SKU si es visible"),
        tipo: "text",
      },
      {
        key: "costo",
        label: t("Costo"),
        description: t("Importe numérico del costo sin símbolo o vacío"),
        tipo: "number",
      },
      {
        key: "precio_venta",
        label: t("Precio Venta"),
        description: t("Importe numérico del precio de venta sin símbolo o vacío"),
        tipo: "number",
      },
      {
        key: "moneda",
        label: t("Moneda"),
        description:
          t("Moneda del precio: Pesetas, Euros o Dolares (vacío si no hay precio)"),
        tipo: "text",
      },
      {
        key: "stock",
        label: t("Stock"),
        description: t("Cantidad de unidades visibles en la foto"),
        tipo: "number",
      },
      {
        key: "notas",
        label: t("Notas"),
        description: t("Observaciones relevantes para el inventario de tienda"),
        tipo: "text",
      },
    ],
  },
];

const STORAGE_KEY = "mrsheetscollector_categories_v1";
const LEGACY_STORAGE_KEY = "inventarioia_categories_v1"; // gitleaks:allow (localStorage key name, not a secret)
const PRICE_CURRENCY_MIGRATED_KEY = "mrsheetscollector_price_currency_v1";

function isPriceField(field: CategoryField): boolean {
  return /\b(precio|price|costo|coste|importe|valor)\b/i.test(
    `${field.key} ${field.label}`
  );
}

function isCurrencyField(field: CategoryField): boolean {
  return /\b(moneda|currency|divisa)\b/i.test(`${field.key} ${field.label}`);
}

function migratePriceAndCurrencyFields(
  categories: CategoryDefinition[]
): CategoryDefinition[] {
  return categories.map((cat) => {
    const hasCurrency = cat.campos.some(isCurrencyField);
    const hasPrice = cat.campos.some(isPriceField);
    if (!hasPrice) return cat;

    const updatedCampos: CategoryField[] = [];
    let lastPriceIndex = -1;

    for (const field of cat.campos) {
      if (isPriceField(field)) {
        updatedCampos.push({
          ...field,
          tipo: "number",
          description:
            field.description && /num[eé]ric/i.test(field.description)
              ? field.description
              : t("Importe numérico sin símbolo de moneda (ej. 19.95)"),
        });
        lastPriceIndex = updatedCampos.length - 1;
      } else {
        updatedCampos.push(field);
      }
    }

    if (!hasCurrency && lastPriceIndex >= 0) {
      updatedCampos.splice(lastPriceIndex + 1, 0, {
        key: "moneda",
        label: t("Moneda"),
        description:
          t("Moneda del precio: Pesetas, Euros o Dolares (vacío si no hay precio)"),
        tipo: "text",
      });
    }

    return { ...cat, campos: updatedCampos };
  });
}

export function loadSavedCategories(): CategoryDefinition[] {
  try {
    const raw =
      localStorage.getItem(STORAGE_KEY) ||
      localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return DEFAULT_CATEGORIES;
    const parsed = JSON.parse(raw) as CategoryDefinition[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      if (!localStorage.getItem(PRICE_CURRENCY_MIGRATED_KEY)) {
        const migrated = migratePriceAndCurrencyFields(parsed);
        localStorage.setItem(PRICE_CURRENCY_MIGRATED_KEY, "1");
        saveCategoriesToStorage(migrated);
        return migrated;
      }
      return parsed;
    }
    return DEFAULT_CATEGORIES;
  } catch {
    return DEFAULT_CATEGORIES;
  }
}

export function saveCategoriesToStorage(categories: CategoryDefinition[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(categories));
  } catch {
    // Ignore storage quota issues
  }
}
