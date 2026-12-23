import { LiveDataUpdate, LiveDataValue, isLiveDataKey, namingToken } from "./live-data";
import { buildingCodeFromTaskName, extractProjectXmlUpdates, isProjectXml } from "./project-xml";
import { readXlsxSheets, readZipEntries, rowsToRecords } from "./xlsx-reader";
import { urbanismDisciplineInText, urbanismDisciplineLabel, findUrbanismDisciplineIndex } from "./urbanism-disciplines";
import { readGanttHtml } from "./gantt-html";
import { mergeDetectedProfiles, type DetectedProfile } from "./document-fingerprint.ts";
import { readOfficeTables, readPptxSlideShapes } from "./ooxml-tables";
import { CURVA_S_MONTH_COUNT, curvaSUpdates, readPptxCurvaS } from "./pptx-curva-s";
import { findBuildingProgress, findFiduciaryBalanceSheet, readPdfText } from "./pdf-text";
import {
  PHASE_WEIGHTS,
  buildingProgressFromPhases,
  type PhaseId,
  type PhaseProgress,
} from "./progress-model";

/** De dónde sale el corte del expediente; se persiste en `cutoff_source`. */
export type CutoffSource = "declarado" | "contenido" | "nombre" | "descripcion" | "sin_corte";

export type DocumentAnalysis = {
  documentType: string;
  documentTypeLabel: string;
  detectedPeriod: string;
  /** Procedencia provisional del corte (antes de leer el contenido). */
  cutoffSource: CutoffSource;
  /** Motivo visible si el corte declarado no vale o no hay corte. */
  cutoffReason: string;
  extractionMode: string;
  extractionModeLabel: string;
  confidence: number;
  reviewReasons: string[];
  summary: string;
};

type StructuredExtraction = {
  updates: LiveDataUpdate[];
  summary: string;
  warnings: string[];
  /**
   * Edificios que el propio documento declara como alcance de un avance.
   * La ruta de carga usa esta lista como comprobacion de completitud: una
   * cubicacion no puede quedar como "sincronizada" si nombra TH-76/TH-77 pero
   * no genero ningun dato vivo para ellos.
   */
  expectedBuildingCodes?: string[];
  // Tipos reconocidos por el contenido (Fase 3, lib/document-fingerprint.ts):
  // deciden ficha y prioridad cuando la señal es fuerte, aunque el nombre
  // del archivo sea neutro o sugiera otro tipo.
  detectedProfiles?: DetectedProfile[];
};

// Etiqueta una lectura con el tipo que sus anclas delatan: el perfil va en
// la extracción y cada dato lleva su detectedProfileId, para que en un
// archivo multipropósito cada clave tenga la prioridad de su tipo y no la
// del nombre del archivo.
function conPerfil(result: StructuredExtraction, profile: DetectedProfile): StructuredExtraction {
  return {
    ...result,
    updates: result.updates.map((update) =>
      update.detectedProfileId ? update : { ...update, detectedProfileId: profile.id }),
    detectedProfiles: mergeDetectedProfiles(result.detectedProfiles, [profile]),
  };
}

export type ArchiveAiDocument = {
  bytes: ArrayBuffer;
  fileName: string;
  extension: string;
  mimeType: string;
};

const archiveAiMime: Record<string, string> = {
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  pdf: "application/pdf",
  png: "image/png",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
};

/** Documentos narrativos/visuales de un ZIP que deben pasar por lectura IA. */
export async function archiveDocumentsForAI(bytes: ArrayBuffer, maxDocuments = 5): Promise<ArchiveAiDocument[]> {
  const allowed = new Set(Object.keys(archiveAiMime));
  const entries = await readZipEntries(bytes, (name) => {
    const normalized = name.toLowerCase();
    if (normalized.endsWith("/") || normalized.startsWith("__macosx/") || normalized.includes("/.")) return false;
    const extension = normalized.slice(normalized.lastIndexOf(".") + 1);
    return allowed.has(extension);
  }, {
    maxEntries: 200,
    maxSelectedEntries: 20,
    maxEntryUncompressedBytes: 25 * 1024 * 1024,
    maxTotalUncompressedBytes: 50 * 1024 * 1024,
    maxCompressionRatio: 200,
  });
  return entries.slice(0, Math.max(1, Math.min(8, maxDocuments))).map((entry) => {
    const fileName = entry.name.split("/").pop() || entry.name;
    const extension = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
    return {
      bytes: entry.data.slice().buffer,
      fileName,
      extension,
      mimeType: archiveAiMime[extension] ?? "application/octet-stream",
    };
  });
}

const monthNumbers: Record<string, string> = {
  ene: "01",
  enero: "01",
  feb: "02",
  febrero: "02",
  mar: "03",
  marzo: "03",
  abr: "04",
  abril: "04",
  may: "05",
  mayo: "05",
  jun: "06",
  junio: "06",
  jul: "07",
  julio: "07",
  ago: "08",
  agosto: "08",
  sep: "09",
  sept: "09",
  septiembre: "09",
  oct: "10",
  octubre: "10",
  nov: "11",
  noviembre: "11",
  dic: "12",
  diciembre: "12",
};

const documentRules = [
  {
    id: "estado_financiero",
    label: "Estado financiero",
    keywords: ["balance", "estado de resultados", "comprobacion", "fideicomiso", "flujo", "financiero", "finanzas"],
  },
  {
    id: "avance_obra",
    label: "Avance de obra",
    // "avance" es demasiado genérico -aparece en "avance de urbanismo",
    // "avance comercial"...- y empataba con "urbanismo" en archivos como
    // "Avance urbanismo.xlsx"; el empate se resolvía por orden de declaración,
    // no por contenido, y clasificaba como avance de obra un archivo que era
    // claramente de urbanismo. "edificio" ya identifica un avance de obra sin
    // depender de esa palabra.
    keywords: ["obra", "edificio", "cubicacion", "produccion", "superestructura", "albanileria", "hormigon"],
  },
  {
    id: "cronograma",
    label: "Cronograma y planificación",
    keywords: ["cronograma", "gantt", "planificacion", "programacion", "mpp", "project", "linea base", "curva s"],
  },
  {
    id: "ventas_cobranza",
    label: "Ventas y cobranza",
    keywords: ["venta", "reserva", "cliente", "cobranza", "morosidad", "desistimiento", "contrato"],
  },
  {
    id: "proveedores_compras",
    label: "Proveedores y compras",
    keywords: ["proveedor", "compra", "cotizacion", "comparativo", "suministro", "pedido", "orden de compra"],
  },
  {
    id: "plano_diseno",
    label: "Plano y diseño",
    keywords: ["plano", "implantacion", "dwg", "autocad", "arquitectura", "diseno", "render"],
  },
  {
    id: "urbanismo",
    label: "Urbanismo",
    keywords: ["urbanismo", "vial", "paisajismo", "jardineria", "infraestructura", "alcantarillado", "aparcamiento"],
  },
  {
    id: "seguridad_permisos",
    label: "Seguridad y permisos",
    keywords: ["seguridad", "accidente", "inspeccion", "incidente", "permiso", "licencia", "confotur", "mived"],
  },
] as const;

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Periodo (corte) de un documento, con precedencia explícita:
 * declarado > contenido > nombre > descripción > sin_corte.
 *
 * Antes el declarado se guardaba tal cual («30/06/2026», el ejemplo del
 * formulario) y el ranking de lectura efectiva sólo entiende ISO, así que un
 * corte declarado en formato español contaba como «sin corte» y competía por
 * orden de publicación. Y sin fecha en ningún sitio la ruta sustituía el
 * corte por el día de la carga: un dato de octubre subido en diciembre ganaba
 * como si fuera de diciembre. Ahora el declarado se normaliza a ISO, el
 * contenido que los lectores fechan (portada del informe, fin de semana de
 * Seguridad, ejecutados de la Curva S, columna de corte de costos, Gantt,
 * CSV/JSON, IA) manda sobre el nombre, y sin fecha el corte es "" con motivo
 * de revisión, nunca hoy.
 *
 * El nombre sigue mandando sobre la descripción: el conversor de .mpp escribe
 * en la descripción la fecha de conversión ("con MPXJ (2026-11-18)"), así que
 * los Project de "CORTE 30-10-2026" quedaron registrados con corte 18/11, el
 * día de la carga, y cada dato posterior de octubre parecía más antiguo.
 *
 * En un rango ("Semana No.3 19-10-2026 al 24-10-2026") el corte es la fecha
 * final, no la de inicio; y "CORTE dd-mm-aaaa" manda sobre cualquier otra.
 */
export function detectPeriod(value: string, declaredCutoff: string, description = "", now = new Date()) {
  return resolveDocumentCutoff({ fileName: value, declaredCutoff, description, now }).cutoff;
}

export type ResolvedCutoff = {
  cutoff: string;
  source: CutoffSource;
  declaredInvalid: boolean;
  /** Motivo visible para la revisión; "" cuando el corte es limpio. */
  reason: string;
};

/**
 * Normaliza un corte escrito por una persona o por un lector a ISO
 * («aaaa-mm-dd» o «aaaa-mm» si sólo trae mes y año). Acepta dd/mm/aaaa,
 * dd-mm-aaaa, dd.mm.aaaa, aaaa-mm-dd, «30 de junio de 2026», «junio 2026» y
 * «06/2026». Devuelve "" si no es una fecha real: «31/02/2026» no vale.
 */
export function normalizeCutoffValue(value: string, now = new Date()): string {
  const raw = String(value ?? "").trim().slice(0, 40);
  if (!raw) return "";
  const normalized = normalize(raw);
  const longForm = normalized.match(
    /^(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\s+de\s+(20\d{2})$/,
  );
  if (longForm) return isoDay(longForm[3], monthNumbers[longForm[2]], longForm[1]) ?? "";
  const monthOfYear = normalized.match(
    /^(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)(?:\s+de)?\s+(20\d{2})$/,
  );
  if (monthOfYear) return `${monthOfYear[2]}-${monthNumbers[monthOfYear[1]]}`;
  const numericMonthYear = normalized.match(/^(0?[1-9]|1[0-2])[./-](20\d{2})$/);
  if (numericMonthYear) return `${numericMonthYear[2]}-${numericMonthYear[1].padStart(2, "0")}`;
  const shortYear = normalized.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2})$/);
  if (shortYear) return isoDay(`20${shortYear[3]}`, shortYear[2], shortYear[1]) ?? "";
  return periodFromText(raw, now);
}

/** El declarado tal como lo escribió quien sube: vacío, válido o inválido. */
export function normalizeDeclaredCutoff(value: string, now = new Date()) {
  const raw = String(value ?? "").trim().slice(0, 40);
  if (!raw) return { cutoff: "", invalid: false };
  const cutoff = normalizeCutoffValue(raw, now);
  return { cutoff, invalid: !cutoff };
}

/**
 * Corte del expediente con su procedencia. `contentCutoffs` son los cortes que
 * traen los datos extraídos; `provisionalCutoff` es el que la ruta pasó a los
 * lectores como `defaults.cutoff` (declarado/nombre/descripción), y se excluye
 * de la moda porque un dato estampado con él no prueba que el contenido lo
 * fechara: si el contenido coincide con el provisional, el valor es el mismo
 * y la procedencia queda en nombre/descripción, sin impacto en el ranking.
 *
 * Del contenido se toma la MODA (el corte que el documento repite en sus
 * datos), con desempate al mayor. El mayor a secas dejaría que una fila
 * suelta con fecha futura —un mes de previsión, la semana siguiente— arrastrara
 * el expediente entero; la moda es el corte del documento y el desempate al
 * mayor resuelve series donde cada fila trae su fecha.
 */
export function resolveDocumentCutoff(input: {
  declaredCutoff?: string;
  fileName?: string;
  description?: string;
  contentCutoffs?: Iterable<string>;
  provisionalCutoff?: string;
  now?: Date;
}): ResolvedCutoff {
  const now = input.now ?? new Date();
  const declared = normalizeDeclaredCutoff(input.declaredCutoff ?? "", now);
  const invalidReason = declared.invalid
    ? `El corte declarado «${String(input.declaredCutoff ?? "").trim().slice(0, 40)}» no es una fecha válida ` +
      "(usa dd/mm/aaaa, dd-mm-aaaa, aaaa-mm-dd o mes y año); no se ha usado."
    : "";
  if (declared.cutoff) {
    return { cutoff: declared.cutoff, source: "declarado", declaredInvalid: false, reason: "" };
  }
  const counts = new Map<string, number>();
  for (const candidate of input.contentCutoffs ?? []) {
    const cutoff = normalizeCutoffValue(String(candidate ?? ""), now);
    if (!cutoff || cutoff === input.provisionalCutoff) continue;
    counts.set(cutoff, (counts.get(cutoff) ?? 0) + 1);
  }
  if (counts.size) {
    const rankable = (cutoff: string) => (cutoff.length === 7 ? `${cutoff}-01` : cutoff);
    const cutoff = [...counts.entries()].sort((left, right) =>
      right[1] - left[1] || rankable(right[0]).localeCompare(rankable(left[0])))[0][0];
    return { cutoff, source: "contenido", declaredInvalid: declared.invalid, reason: invalidReason };
  }
  const fromName = periodFromText(input.fileName ?? "", now);
  if (fromName) {
    return { cutoff: fromName, source: "nombre", declaredInvalid: declared.invalid, reason: invalidReason };
  }
  const fromDescription = periodFromText(input.description ?? "", now);
  if (fromDescription) {
    return { cutoff: fromDescription, source: "descripcion", declaredInvalid: declared.invalid, reason: invalidReason };
  }
  return {
    cutoff: "",
    source: "sin_corte",
    declaredInvalid: declared.invalid,
    reason: [invalidReason, "No se ha identificado un periodo o fecha de corte."]
      .filter(Boolean)
      .join(" "),
  };
}

function isoDay(year: string, month: string, day: string) {
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(d) || d < 1) return null;
  // Fecha real del calendario: «31/02/2026» no es un corte.
  const lastDay = new Date(Date.UTC(Number(year), m, 0)).getUTCDate();
  if (d > lastDay) return null;
  return `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function periodFromText(value: string, now: Date) {
  const normalized = normalize(value);
  if (!normalized.trim()) return "";
  const dayFirst = /(?:^|\D)(\d{1,2})[./_-](\d{1,2})[./_-](20\d{2})(?=\D|$)/g;
  const yearFirst = /(?:^|\D)(20\d{2})[./_-](0?[1-9]|1[0-2])[./_-]([0-2]?\d|3[01])(?=\D|$)/g;
  const dates = [
    ...[...normalized.matchAll(dayFirst)].map((match) => ({
      at: match.index ?? 0,
      iso: isoDay(match[3], match[2], match[1]),
    })),
    ...[...normalized.matchAll(yearFirst)].map((match) => ({
      at: match.index ?? 0,
      iso: isoDay(match[1], match[2], match[3]),
    })),
  ]
    .filter((date): date is { at: number; iso: string } => date.iso !== null)
    .sort((left, right) => left.at - right.at);
  if (dates.length) {
    const corte = normalized.search(/\bcorte\b/);
    const afterCorte = corte >= 0 ? dates.find((date) => date.at >= corte) : undefined;
    return (afterCorte ?? dates[dates.length - 1]).iso;
  }
  const isoMonth = normalized.match(/(?:^|\D)(20\d{2})[./_-](0?[1-9]|1[0-2])(?:\D|$)/);
  if (isoMonth) return `${isoMonth[1]}-${isoMonth[2].padStart(2, "0")}`;
  const monthYear = normalized.match(
    /\b(enero|ene|febrero|feb|marzo|mar|abril|abr|mayo|may|junio|jun|julio|jul|agosto|ago|septiembre|sept|sep|octubre|oct|noviembre|nov|diciembre|dic)[\s._/-]*(20\d{2}|\d{2})\b/,
  );
  if (monthYear) {
    const year = monthYear[2].length === 2 ? `20${monthYear[2]}` : monthYear[2];
    return `${year}-${monthNumbers[monthYear[1]]}`;
  }
  // Un mes sin año ("Cubicacion_11_Araya_Oct.xlsx", "Informe_..._Octubre_...")
  // es el último mes con ese nombre que no queda en el futuro, cortado en su
  // último día. Sin esto el corte caía en el día de la carga, posterior a
  // todo el mes que el documento describe. Delimitado por algo que no sea
  // letra: "_" cuenta como carácter de palabra y \b no lo separaría.
  const bareMonth = normalized.match(
    /(?:^|[^a-z])(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sept|sep|oct|nov|dic)(?=[^a-z]|$)/,
  );
  if (bareMonth) {
    const month = Number(monthNumbers[bareMonth[1]]);
    const year = month > now.getUTCMonth() + 1 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
    // Un informe mensual corta al final de su mes: con "aaaa-mm" se ordenaría
    // como el día 1 y perdería frente a cualquier dato de mitad de mes.
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  }
  return "";
}

function extractionMode(extension: string) {
  if (extension === "html" || extension === "htm") return { id: "gantt_directo", label: "Gantt HTML leído desde sus datos estructurados" };
  if (extension === "csv" || extension === "json") {
    return { id: "estructurada_automatica", label: "Extracción estructurada automática" };
  }
  // El XML de Project se lee entero y sin interpretación, igual que un CSV.
  if (extension === "xml") {
    return { id: "plan_project", label: "Plan de Microsoft Project (XML)" };
  }
  // El .xlsx se lee celda a celda, sin IA, así que su rótulo ya no puede
  // prometer una lectura "asistida": lo que hay en la celda es lo que entra.
  // El .xls antiguo sí sigue dependiendo de la interpretación.
  if (extension === "xlsx") {
    return { id: "hoja_directa", label: "Hoja de cálculo leída directamente" };
  }
  if (extension === "xls") {
    return { id: "importador_tabular", label: "Importador tabular asistido (.xls antiguo)" };
  }
  // .mpp, .dwg y .zip se archivan tal cual: ninguna de sus cifras llega al
  // panel. El rótulo anterior ("Importación especializada") daba a entender lo
  // contrario y costó meses de informes de Project subidos con la expectativa
  // razonable de que actualizaran la implantación. El nombre dice ahora lo que
  // el sistema hace de verdad.
  if (extension === "mpp") {
    return { id: "solo_archivo", label: "Solo archivo · guárdalo como XML para que se lea" };
  }
  if (extension === "dwg" || extension === "zip") {
    return { id: "solo_archivo", label: "Solo archivo (sus datos no actualizan el panel)" };
  }
  // De Word y PowerPoint se leen las tablas sin interpretación; su texto
  // corrido sigue pasando por la lectura asistida, porque una frase no es un
  // dato estructurado por bien que se lea.
  if (extension === "docx" || extension === "pptx") {
    return { id: "tablas_directas", label: "Tablas leídas directamente · el texto se interpreta" };
  }
  if (["jpg", "jpeg", "png"].includes(extension)) {
    return { id: "evidencia_visual", label: "Lectura de evidencia visual" };
  }
  return { id: "asistida", label: "Extracción documental asistida" };
}

export function analyzeDocument(input: {
  fileName: string;
  description?: string;
  extension: string;
  declaredCutoff?: string;
  area: string;
  classificationConfidence: number;
}) {
  const haystack = normalize(`${input.fileName} ${input.description ?? ""}`);
  const scored = documentRules
    .map((rule) => ({
      ...rule,
      matches: rule.keywords.filter((keyword) => haystack.includes(keyword)).length,
    }))
    .sort((a, b) => b.matches - a.matches);
  const best = scored[0];
  const fallbackType =
    input.extension === "dwg" ? { id: "plano_diseno", label: "Plano y diseño" } :
      ["jpg", "jpeg", "png"].includes(input.extension) ? { id: "evidencia_fotografica", label: "Evidencia fotográfica" } :
        input.extension === "mpp" ? { id: "cronograma", label: "Cronograma y planificación" } :
          { id: "documento_general", label: "Documento general" };
  const selected = best && best.matches > 0 ? best : fallbackType;
  // Corte provisional: todavía no se ha leído el contenido, así que aquí sólo
  // compiten declarado > nombre > descripción. Tras la extracción la ruta
  // vuelve a resolver con los cortes de los datos (contenido manda sobre el
  // nombre) y persiste el resultado con su procedencia.
  const provisionalCutoff = resolveDocumentCutoff({
    declaredCutoff: input.declaredCutoff ?? "",
    fileName: input.fileName,
    description: input.description ?? "",
  });
  const detectedPeriod = provisionalCutoff.cutoff;
  const mode = extractionMode(input.extension);
  const reviewReasons: string[] = [];
  if (input.classificationConfidence < 0.75) reviewReasons.push("El área sugerida necesita confirmación.");
  if (provisionalCutoff.reason) reviewReasons.push(provisionalCutoff.reason);
  // Finanzas no implica revisión por sí sola: el contrato vivo decide dato a
  // dato. Solo una contradicción, una moneda ambigua o una clave incompatible
  // debe llegar al validador humano.
  if (["avance_obra", "cronograma", "urbanismo"].includes(selected.id)) {
    reviewReasons.push("Puede modificar indicadores operativos, cronograma o geometría del proyecto.");
  }
  if (mode.id !== "estructurada_automatica") {
    reviewReasons.push("El formato necesita un importador o una lectura asistida antes de publicar datos.");
  }
  const confidence = Math.min(
    0.98,
    Math.max(0.35, (best?.matches ?? 0) > 0 ? 0.68 + Math.min(0.24, ((best?.matches ?? 1) - 1) * 0.08) : 0.48),
  );
  return {
    documentType: selected.id,
    documentTypeLabel: selected.label,
    detectedPeriod,
    cutoffSource: provisionalCutoff.source,
    cutoffReason: provisionalCutoff.reason,
    extractionMode: mode.id,
    extractionModeLabel: mode.label,
    confidence,
    reviewReasons,
    summary: `${selected.label} · ${mode.label}${detectedPeriod ? ` · periodo ${detectedPeriod}` : " · periodo pendiente"}.`,
  } satisfies DocumentAnalysis;
}

function parseCsv(text: string) {
  const rows: string[][] = [];
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\"") {
      if (quoted && text[index + 1] === "\"") {
        cell += "\"";
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (!quoted && character === delimiter) {
      row.push(cell.trim());
      cell = "";
      continue;
    }
    if (!quoted && (character === "\n" || character === "\r")) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += character;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function parseValue(raw: unknown): LiveDataValue {
  if (typeof raw !== "string") return raw as LiveDataValue;
  const value = raw.trim();
  if (!value) return "";
  try {
    return JSON.parse(value) as LiveDataValue;
  } catch {
    if (/^-?\d+(?:[.,]\d+)?$/.test(value)) return Number(value.replace(",", "."));
    if (/^(si|sí|true)$/i.test(value)) return true;
    if (/^(no|false)$/i.test(value)) return false;
    return value;
  }
}

/** Procedencia que acompaña a cada dato leído: de dónde sale y a qué corte. */
type ExtractionDefaults = {
  area: string;
  cutoff: string;
  sourceCurrency: "DOP" | "USD";
  sourceName: string;
};

function normalizeUpdate(
  candidate: Record<string, unknown>,
  defaults: { area: string; cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string },
): { warning?: string; update?: LiveDataUpdate } {
  const key = String(candidate.key ?? candidate.clave ?? candidate.campo ?? "").trim();
  if (!isLiveDataKey(key)) return { warning: `La clave ${key || "(vacía)"} no pertenece al modelo vivo de ARAYA.` };
  const rawValue = candidate.value ?? candidate.valor ?? candidate.dato;
  if (rawValue === undefined) return { warning: `La clave ${key} no contiene un valor.` };
  // Una celda en blanco significa "este dato no lo toco", nunca "ponlo a
  // vacío". Sin esto, subir una plantilla con tres filas rellenas publicaba
  // cadenas vacías en todas las demás y borraba los avances reales: en un CSV
  // la celda vacía llega como "" y no como undefined, así que no la frenaba el
  // control de arriba. Para publicar una cadena vacía a propósito hay que
  // escribir "" de forma explícita, que JSON.parse sí distingue.
  if (typeof rawValue === "string" && !rawValue.trim()) return {};
  // El corte de la fila es contenido: se normaliza a ISO («30/06/2026» en un
  // CSV contaba como sin corte en el ranking). Si no es una fecha real se
  // avisa y se usa el corte provisional del documento, nunca el día de carga.
  const rawCutoff = String(candidate.cutoff ?? candidate.corte ?? "").trim().slice(0, 40);
  const contentCutoff = rawCutoff ? normalizeCutoffValue(rawCutoff) : "";
  return {
    ...(rawCutoff && !contentCutoff
      ? { warning: `El corte «${rawCutoff}» de ${key} no es una fecha válida; se usa el corte del documento.` }
      : {}),
    update: {
      key,
      value: parseValue(rawValue),
      area: String(candidate.area ?? defaults.area).slice(0, 80),
      cutoff: contentCutoff || normalizeCutoffValue(defaults.cutoff),
      sourceCurrency: String(candidate.sourceCurrency ?? candidate.moneda ?? defaults.sourceCurrency).toUpperCase() === "USD" ? "USD" as const : "DOP" as const,
      sourceName: defaults.sourceName,
    } satisfies LiveDataUpdate,
  };
}

// Cabeceras con las que la obra rotula sus tablas de avance. No se intenta
// adivinar más allá de esta lista: una columna que no esté aquí se ignora, que
// es preferible a interpretar como avance una columna de otra cosa.
const CABECERAS_EDIFICIO = [
  "edificio", "edificios", "edif", "edif.", "ed.", "torre", "bloque", "codigo", "código", "th",
];
const CABECERAS_AVANCE = [
  "% avance", "avance", "avance (%)", "% ejecutado", "ejecutado", "avance real",
  "% real", "progreso", "% completado", "% de avance", "porcentaje de avance",
  "avance fisico", "avance físico", "avance fisico acumulado", "avance físico acumulado",
  "avance fisico ejecutado", "avance físico ejecutado", "avance acumulado", "% avance acumulado",
];

function esCabeceraEdificio(valor: string) {
  const cabecera = normalizarCabecera(valor).replace(/\s+/g, " ");
  return CABECERAS_EDIFICIO.some((candidate) => normalizarCabecera(candidate) === cabecera) ||
    /^(?:n[º°o.]?\s*)?(?:edif(?:icio)?s?|ed\.?|torres?|bloques?|th)\.?$/.test(cabecera);
}

function esCabeceraAvance(valor: string) {
  const cabecera = normalizarCabecera(valor).replace(/\s+/g, " ");
  return CABECERAS_AVANCE.some((candidate) => normalizarCabecera(candidate) === cabecera) ||
    /^(?:%\s*)?(?:porcentaje\s+(?:de\s+)?)?(?:avance|progreso|ejecutado|completado)(?:\s+(?:fisico|real|de obra|ejecutado|acumulado))*\s*(?:\(%\)|%)?$/.test(cabecera);
}

function buildingCodesFromText(
  text: string,
  knownBuildingTokens?: Set<string>,
) {
  const codes = new Set<string>();
  const add = (raw: string) => {
    const token = raw.replace(/^0+(?=\d)/, "");
    if (!token || (knownBuildingTokens && !knownBuildingTokens.has(token))) return;
    codes.add(`TH-${token.padStart(2, "0")}`);
  };
  const normalized = normalizarCabecera(text);
  const pattern = /\b(?:th|edificios?|edif\.?|ed\.?|torres?|bloques?)\s*(?:n[º°o.]?\s*)?[-#:]?\s*(\d{1,3})(?:\s*(?:y|e|&|\/|-)\s*(?:th\s*[-#:]?\s*)?(\d{1,3}))?/g;
  for (const match of normalized.matchAll(pattern)) {
    add(match[1]);
    if (match[2]) add(match[2]);
  }
  return [...codes];
}

function detectedBuildingProgressScope(
  filas: Array<Record<string, string>>,
  knownBuildingTokens?: Set<string>,
) {
  // El alcance se declara en la caratula o el titulo ("Edificios 76 y 77"),
  // no en cualquier aparicion posterior de un codigo. Unir toda la hoja hacia
  // que el inventario historico de apartamentos TH-01...TH-77 se interpretara
  // como alcance de la cubicacion y dejara el expediente falsamente incompleto.
  // Se examinan las primeras filas una a una y solo se acepta una declaracion
  // que nombre de forma conjunta dos o mas edificios.
  const codes = new Set<string>();
  for (const row of filas.slice(0, 40)) {
    const values = Object.values(row).filter((value) => value.trim());
    const candidates = [...values, values.join(" ")];
    for (const candidate of candidates) {
      const normalized = normalizarCabecera(candidate);
      if (!/\b(?:edificios?|edif\.?|ed\.?|torres?|bloques?|th)\b/.test(normalized)) continue;
      const found = buildingCodesFromText(candidate, knownBuildingTokens);
      if (found.length < 2) continue;
      for (const code of found) codes.add(code);
    }
    if (codes.size >= 2) break;
  }
  return [...codes];
}

// Lectura de números escritos como texto (PDF, CSV, presentaciones, celdas de
// texto en un Excel). La oficina de la obra está en República Dominicana y
// escribe con coma de miles y punto decimal («1,234,567.89»); en España se
// escribe al revés («1.234.567,89»); y un .xlsx guarda el número en formato de
// máquina («53771.928»). Norma del dueño: «es real si lo dice el Excel», así
// que el número se lee como lo escribió quien lo hizo:
//
// - Con punto y coma a la vez, el último separador es el decimal.
// - Sólo comas: en grupos de tres cifras («45,000», «1,234,567») son miles,
//   como en la oficina; si no («12,5»), es coma decimal.
// - Sólo puntos: uno es decimal («53771.928», «45.5»); varios en grupos de
//   tres («1.234.567») son miles.
//
// Caso ambiguo: «1,234» se lee 1234 (formato de la oficina) y «1.234» se lee
// 1,234 (formato de máquina y de la oficina).
export function parseLocalizedNumber(raw: string, options: { decimalSeparator?: "," | "." } = {}): number | null {
  const percentage = /%/.test(String(raw ?? ""));
  let text = String(raw ?? "").replace(/[%\s]/g, "").replace(/^\$|^RD\$|^US\$/i, "");
  if (!text) return null;
  // Las celdas numéricas de XLSX también pueden guardar notación científica.
  // Un entero sin separadores conserva su escala: nunca se inventa una coma.
  if (/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(text)) {
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  }
  if (/^\([\d.,]+\)$/.test(text)) text = `-${text.slice(1, -1)}`;
  const negative = /^-/.test(text);
  text = text.replace(/^[-+]/, "");
  if (!/^[\d.,]+$/.test(text)) return null;
  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  let normalized: string;
  if (lastComma >= 0 && lastDot >= 0) {
    const decimal = lastComma > lastDot ? "," : ".";
    const integer = text.slice(0, Math.max(lastComma, lastDot));
    const fraction = text.slice(Math.max(lastComma, lastDot) + 1);
    const grouped = decimal === "," ? /^\d{1,3}(\.\d{3})+$/ : /^\d{1,3}(,\d{3})+$/;
    if (!grouped.test(integer) || !/^\d+$/.test(fraction)) return null;
    normalized = lastComma > lastDot
      ? text.replace(/\./g, "").replace(",", ".")
      : text.replace(/,/g, "");
  } else if (lastComma >= 0) {
    const commaDecimal = options.decimalSeparator === "," || percentage || /^0,/.test(text);
    normalized = !commaDecimal && /^\d{1,3}(,\d{3})+$/.test(text) ? text.replace(/,/g, "") : text.replace(",", ".");
  } else if (lastDot >= 0 && text.indexOf(".") !== lastDot) {
    normalized = /^\d{1,3}(\.\d{3})+$/.test(text) ? text.replace(/\./g, "") : "";
  } else {
    normalized = text;
  }
  if (!normalized) return null;
  const number = Number(normalized);
  if (!Number.isFinite(number)) return null;
  return negative ? -number : number;
}

export function numeroDeCelda(valor: string) {
  // Una celda vacía vale 0, como siempre: una partida sin nada ejecutado sigue
  // contando en el presupuesto de su oficio.
  if (!String(valor ?? "").replace(/[%\s]/g, "")) return 0;
  return parseLocalizedNumber(valor);
}

// El lector de .xlsx entrega la celda de fecha tal cual la guarda Excel: un
// número de serie de días desde el 30/12/1899, sin interpretar su formato. El
// rango descarta cualquier número que no sea de verdad una fecha (por
// ejemplo, un porcentaje o un peso de la fila de arriba).
function excelSerialToDate(serial: number): Date | null {
  if (!Number.isFinite(serial) || serial < 36_526 || serial > 73_050) return null;
  return new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000);
}

/**
 * Curva S del Excel maestro de obra: "PLAN OPERATIVO" y "EJECUTADO REAL"
 * acumulados, uno por fila, con una fecha de corte mensual en la columna de
 * cada dato. No es una tabla de edificio+avance ni la matriz de disciplinas:
 * es la única fuente de projectSnapshot.overallProgress una vez publicada
 * (ver monthlyPlan en lib/spatial-live-data.ts), así que sin este lector el
 * Excel que de verdad manda el avance físico del proyecto se archivaba sin
 * leer ni una cifra, aunque abriera bien como hoja de cálculo.
 */
function extractCurvaSMonthlyProgress(
  filas: Array<Record<string, string>>,
  defaults: ExtractionDefaults,
): StructuredExtraction | null {
  let planRow = -1;
  let actualRow = -1;
  let labelCol = "";
  for (let indice = 0; indice < filas.length; indice += 1) {
    const celdas = Object.entries(filas[indice]);
    if (planRow < 0) {
      const plan = celdas.find(([, v]) => normalizarCabecera(v) === "plan operativo");
      if (plan) { planRow = indice; labelCol = plan[0]; }
      continue;
    }
    if (actualRow < 0) {
      const actual = celdas.find(([col, v]) => col === labelCol && normalizarCabecera(v) === "ejecutado real");
      if (actual) { actualRow = indice; break; }
    }
  }
  if (planRow < 0 || actualRow < 0) return null;

  // La fila de fechas va justo encima del plan, aunque a veces con el título
  // del proyecto de por medio (una fila con una sola celda de texto).
  let dateRow = -1;
  for (let indice = planRow - 1; indice >= 0 && indice >= planRow - 4; indice -= 1) {
    const fechas = Object.entries(filas[indice]).filter(
      ([col, v]) => col !== labelCol && excelSerialToDate(Number(v)) !== null,
    );
    if (fechas.length >= 6) { dateRow = indice; break; }
  }
  if (dateRow < 0) return null;

  const base = {
    area: defaults.area,
    cutoff: defaults.cutoff,
    sourceCurrency: defaults.sourceCurrency,
    sourceName: defaults.sourceName,
  };
  const updates: LiveDataUpdate[] = [];
  let meses = 0;
  let fueraDeCalendario = 0;
  for (const [col, rawFecha] of Object.entries(filas[dateRow])) {
    if (col === labelCol) continue;
    const fecha = excelSerialToDate(Number(rawFecha));
    if (!fecha) continue;
    // El calendario de la Curva S empieza en junio de 2025 (índice 0); ver
    // planCurveMonths en app/demo-data.ts.
    const indiceMes = (fecha.getUTCFullYear() - 2025) * 12 + (fecha.getUTCMonth() - 5);
    if (indiceMes < 0 || indiceMes > 40) { fueraDeCalendario += 1; continue; }

    const planValor = numeroDeCelda(filas[planRow][col] ?? "");
    if (planValor !== null) {
      updates.push({ key: `monthlyPlan.${indiceMes}.planned`, value: Math.round(planValor * 10_000) / 100, ...base });
      meses += 1;
    }
    const actualValor = numeroDeCelda(filas[actualRow][col] ?? "");
    if (actualValor !== null) {
      updates.push({ key: `monthlyPlan.${indiceMes}.actual`, value: Math.round(actualValor * 10_000) / 100, ...base });
    }
  }
  if (!meses) return null;

  const warnings: string[] = [];
  if (fueraDeCalendario) {
    warnings.push(`${fueraDeCalendario} columna(s) de fecha fuera del calendario de la Curva S se ignoraron.`);
  }
  return conPerfil({
    updates,
    summary: `Curva S actualizada: ${meses} meses de plan operativo y ejecutado real leídos del Excel maestro.`,
    warnings,
  }, { id: "excel-maestro", strength: "fuerte", evidence: "filas «Plan operativo» y «Ejecutado real» con fechas mensuales" });
}

/** Curva reprogramada con edificios, urbanismo y conjunto ponderado. */
export function extractReprogrammedCurve(
  filas: Array<Record<string, string>>,
  defaults: ExtractionDefaults,
): StructuredExtraction | null {
  const start = filas.findIndex((row) => Object.values(row).some((v) => /^reprogramad[oa]$/.test(normalizarCabecera(v))));
  if (start < 0) return null;
  const labelCol = Object.entries(filas[start]).find(([, v]) => /^reprogramad[oa]$/.test(normalizarCabecera(v)))![0];
  const findRow = (label: string, from: number, end: number) => filas.slice(from, end).find((row) => normalizarCabecera(row[labelCol] ?? "") === label);
  const buildings = findRow("edificios", start + 1, start + 5);
  const urbanism = findRow("urbanismo", start + 1, start + 5);
  const combined = findRow("conjunto", start + 1, start + 5);
  if (!buildings || !urbanism || !combined) return null;
  const original = findRow("original", start + 1, filas.length);
  const dates = filas.slice(Math.max(0, start - 4), start).reverse().map((row) =>
    Object.entries(row).flatMap(([col, value]) => {
      const date = excelSerialToDate(Number(value));
      return date ? [{ col, date, index: (date.getUTCFullYear() - 2025) * 12 + date.getUTCMonth() - 5 }] : [];
    }),
  ).find((entries) => entries.length >= 2);
  if (!dates) return null;
  const invalid = (reason: string): StructuredExtraction => conPerfil({ updates: [], summary: "Curva reprogramada identificada, pendiente de corrección.", warnings: [reason] }, { id: "curva-reprogramada", strength: "fuerte", evidence: "fila «Reprogramada» con Edificios, Urbanismo y Conjunto ponderados" });
  if (dates.some((entry, index) => entry.index < 0 || entry.index >= CURVA_S_MONTH_COUNT || (index > 0 && entry.index <= dates[index - 1].index))) {
    return invalid("La curva reprogramada contiene meses repetidos, desordenados o ajenos al calendario del panel.");
  }
  const percent = (raw: string) => {
    const value = parseLocalizedNumber(raw, { decimalSeparator: "," });
    if (value === null) return null;
    const result = /%/.test(raw) || value > 1 ? value : value * 100;
    return Number.isFinite(result) && result >= 0 && result <= 100 ? result : null;
  };
  const weight = (row: Record<string, string>) => {
    const entries = Object.entries(row);
    const before = entries.slice(0, entries.findIndex(([col]) => col === labelCol));
    return before.length === 1 ? percent(before[0][1]) : null;
  };
  const buildingWeight = weight(buildings);
  const urbanismWeight = weight(urbanism);
  if (buildingWeight === null || urbanismWeight === null || Math.abs(buildingWeight + urbanismWeight - 100) > 0.000001) {
    return invalid("Las ponderaciones de edificios y urbanismo no suman el cien por ciento.");
  }
  // El mes explícito de ejecutados fecha el documento; los meses futuros
  // describen planificación y nunca adelantan el corte del avance real.
  const actualTitle = filas.flatMap((row) => Object.values(row)).map(normalizarCabecera).find((v) => /^ejecutados?\s+mes\s+/.test(v));
  const month = actualTitle?.replace(/^ejecutados?\s+mes\s+/, "").split(/\s+/)[0];
  const matchingDates = month ? dates.filter(({ date }) => date.getUTCMonth() + 1 === Number(monthNumbers[month])) : [];
  const cutoff = matchingDates.length === 1 ? matchingDates[0].date.toISOString().slice(0, 10) : defaults.cutoff;
  const base = { area: defaults.area, cutoff, sourceCurrency: defaults.sourceCurrency, sourceName: defaults.sourceName };
  const updates: LiveDataUpdate[] = [];
  for (const { col, index } of dates) {
    const b = percent(buildings[col] ?? "");
    const u = percent(urbanism[col] ?? "");
    const c = percent(combined[col] ?? "");
    const o = original ? percent(original[col] ?? "") : null;
    if (b === null || u === null || c === null || (original && o === null)) {
      return invalid("Falta un porcentaje válido en una serie de la curva reprogramada; no se publica una lectura parcial.");
    }
    if (Math.abs(c - (b * buildingWeight + u * urbanismWeight) / 100) > 0.01) {
      return invalid("El conjunto reprogramado no coincide con las ponderaciones de edificios y urbanismo.");
    }
    for (const [field, value] of [["reprogrammed", c], ["reprogrammedBuildingsProgress", b], ["reprogrammedUrbanismProgress", u], ...(o === null ? [] : [["originalDocumentProgress", o]])] as Array<[string, number]>) {
      updates.push({ key: `monthlyPlan.${index}.${field}`, value, ...base });
    }
  }
  // «EJECUTADOS MES OCTUBRE»: el avance real del conjunto en ese mes. La
  // oficina de obra decidió (25/11/2026) que el ejecutado de la Curva S salga
  // de aquí y no de la cubicación (ver lib/source-precedence.ts). El valor
  // puede estar en cualquier columna del bloque: se toma el único porcentaje
  // de la fila «Conjunto» y se fecha con el mes del título.
  let executed: number | null = null;
  const titleIndex = filas.findIndex((row) => Object.values(row).some((v) => /^ejecutados?\s+mes\s+/.test(normalizarCabecera(v))));
  // El mes del título se fecha con la cabecera; si la cabecera ya empieza
  // después (la curva sólo proyecta meses futuros), se sitúa en el mes del
  // título anterior más cercano a la primera fecha.
  let executedIndex = matchingDates.length === 1 ? matchingDates[0].index : -1;
  const titleMonth = month ? Number(monthNumbers[month]) : NaN;
  if (executedIndex < 0 && Number.isFinite(titleMonth)) {
    const first = dates[0];
    let candidate = (first.date.getUTCFullYear() - 2025) * 12 + titleMonth - 6;
    if (candidate > first.index) candidate -= 12;
    if (candidate >= 0 && candidate < CURVA_S_MONTH_COUNT) executedIndex = candidate;
  }
  const executedCutoff = executedIndex >= 0
    ? new Date(Date.UTC(2025, 6 + executedIndex, 0)).toISOString().slice(0, 10)
    : cutoff;
  if (titleIndex >= 0 && executedIndex >= 0) {
    const combinedActual = findRow("conjunto", titleIndex + 1, titleIndex + 5);
    const candidates = combinedActual
      ? Object.entries(combinedActual).filter(([col]) => col !== labelCol).map(([, raw]) => percent(raw)).filter((value): value is number => value !== null)
      : [];
    if (candidates.length === 1) {
      executed = Math.round(candidates[0] * 100) / 100;
      updates.push({ key: `monthlyPlan.${executedIndex}.actual`, value: executed, ...base, cutoff: executedCutoff });
      updates.push({ key: "projectSnapshot.overallProgress", value: executed, ...base, cutoff: executedCutoff });
    }
  }
  return conPerfil({
    updates,
    summary: `Curva reprogramada: ${dates.length} meses de edificios, urbanismo y conjunto ponderado${original ? ", con la serie original del documento" : ""}.${executed !== null ? ` Ejecutado real del conjunto en ${month}: ${executed} %, que fija el avance de la Curva S; edificios, oficios y urbanismo siguen la cubicación.` : " Sin bloque de ejecutados legible: el avance real no cambia."}`,
    warnings: [],
  }, { id: "curva-reprogramada", strength: "fuerte", evidence: "fila «Reprogramada» con Edificios, Urbanismo y Conjunto y pesos que suman 100" });
}

/**
 * Lee una tabla de avance por edificio de una hoja corriente.
 *
 * Es el caso que de verdad ahorra trabajo: la oficina mantiene su Excel con una
 * columna de edificio y otra de porcentaje, y hasta ahora ese archivo sólo se
 * podía interpretar con IA. Aquí se lee tal cual, y sólo se acepta lo que es
 * inequívoco: la fila tiene que nombrar un edificio reconocible y traer un
 * número entre 0 y 100.
 */
function extractSheetProgress(
  filas: Array<Record<string, string>>,
  defaults: { area: string; cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string; knownBuildingTokens?: Set<string> },
): StructuredExtraction | null {
  // Una cubicacion real puede llevar una caratula extensa. Se buscan hasta 100
  // filas con contenido y se conservan las letras de columna del XML; asi
  // funcionan tambien "EDIF." y "Avance fisico acumulado", que antes no
  // coincidían con la lista exacta y dejaban el libro sin datos.
  let headerIndex = -1;
  let columnaEdificio = "";
  let columnaAvance = "";
  for (let index = 0; index < Math.min(filas.length, 100); index += 1) {
    const cells = Object.entries(filas[index]);
    const building = cells.find(([, value]) => esCabeceraEdificio(value));
    const progress = cells.find(([, value]) => esCabeceraAvance(value));
    if (!building || !progress || building[0] === progress[0]) continue;
    headerIndex = index;
    columnaEdificio = building[0];
    columnaAvance = progress[0];
    break;
  }
  if (headerIndex < 0) return null;

  const updates: LiveDataUpdate[] = [];
  const warnings: string[] = [];
  let descartadas = 0;
  for (const registro of filas.slice(headerIndex + 1, headerIndex + 1 + 250)) {
    const etiqueta = registro[columnaEdificio] ?? "";
    const codigo = buildingCodeFromTaskName(etiqueta) ||
      (/^\s*(?:th[\s-]*)?(\d{1,3})\s*$/i.test(etiqueta)
        ? `TH-${etiqueta.replace(/\D/g, "").padStart(2, "0")}`
        : "");
    const valor = numeroDeCelda(registro[columnaAvance] ?? "");
    if (!codigo || valor === null || valor < 0 || valor > 100) {
      if (etiqueta) descartadas += 1;
      continue;
    }
    if (defaults.knownBuildingTokens && !defaults.knownBuildingTokens.has(codigo.replace(/^TH-/i, "").replace(/^0+(?=\d)/, ""))) {
      descartadas += 1;
      continue;
    }
    updates.push({
      key: `buildings.${codigo}.progress`,
      value: valor,
      area: "obra",
      cutoff: defaults.cutoff,
      sourceCurrency: defaults.sourceCurrency,
      sourceName: defaults.sourceName,
    });
  }

  if (!updates.length) return null;
  if (descartadas) warnings.push(`${descartadas} filas no nombran un edificio reconocible y se han dejado fuera.`);
  return conPerfil({
    updates,
    summary: `${updates.length} edificios actualizados desde la tabla de la hoja de cálculo.`,
    warnings,
    expectedBuildingCodes: updates.map((update) => update.key.split(".")[1]),
  }, { id: "avance-edificios", strength: "debil", evidence: "tabla con cabeceras de edificio y avance" });
}

function normalizarCabecera(valor: string) {
  return valor
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * A qué fase del panel pertenece una columna de disciplina de la cubicación.
 *
 * El informe mensual mide por oficio (infraestructura, superestructura,
 * albañilería, instalaciones, y un puñado de oficios de acabado); el panel
 * trabaja con cinco fases. Este es el único sitio donde se traduce un oficio a
 * su fase, y devuelve null para lo que no es una disciplina de obra, de modo
 * que una columna de fecha o de estado no se confunde con avance.
 *
 * El orden importa: "infraestructura" contiene "estructura", así que la obra
 * común se comprueba antes que la superestructura.
 */
function faseDeDisciplina(cabecera: string): PhaseId | null {
  const c = normalizarCabecera(cabecera);
  if (!c) return null;
  if (/(infraest|cimentac|fundac|platea|obra comun|\bcomun\b)/.test(c)) return "comun";
  if (/(superestr|estructura|encofrad|hormigon)/.test(c)) return "superestructura";
  if (/(albanil|mamposter)/.test(c)) return "albanileria";
  if (/(instalac|instal\b)/.test(c)) return "instalaciones";
  if (/(acabado|pintura|revest|ceramic|herrer|carpint|ventana|vidrio|aluminio|sanitar|misc|estucad|zocalo|\bpiso|plafon|mampara|panel solar|texturiz|remate)/.test(c)) {
    return "acabados";
  }
  return null;
}

/**
 * Lee una tabla de avance por edificio y por oficio (la matriz de la cubicación
 * mensual): una fila por edificio y una columna por disciplina.
 *
 * Es el formato del Informe Ejecutivo y de la cubicación que la obra emite cada
 * mes, y hasta ahora no se leía solo porque no tiene una única columna de
 * "avance", sino una por oficio. Aquí se traduce cada oficio a su fase, los
 * oficios de acabado se promedian en una sola cifra de acabados, y de las cinco
 * fases sale el avance del edificio con los mismos pesos que usa el panel
 * (lib/progress-model.ts). Así el mismo informe que ya se sube cada mes
 * actualiza las cifras y colores de todos los edificios sin tocar nada a mano.
 */
function extractMatrixProgress(
  filas: Array<Record<string, string>>,
  defaults: { area: string; cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string; knownBuildingTokens?: Set<string> },
): StructuredExtraction | null {
  // La cabecera es la primera fila con una columna de edificio y al menos dos
  // columnas que son disciplinas reconocibles. Exigir dos evita que una tabla
  // de fechas ("Edificio | Fin plan | Estado") se tome por una de avance.
  let cabeceraIndice = -1;
  let columnaEdificio = "";
  let disciplinas: Array<{ columna: string; fase: PhaseId }> = [];
  for (let indice = 0; indice < Math.min(filas.length, 100); indice += 1) {
    // Las filas vienen indexadas por columna ("A", "B"…), no por posición: se
    // guarda la clave de cada columna, no un número.
    const celdas = Object.entries(filas[indice]);
    const edificio = celdas.find(([, valor]) => esCabeceraEdificio(valor));
    if (!edificio) continue;
    const cols: Array<{ columna: string; fase: PhaseId }> = [];
    for (const [columna, valor] of celdas) {
      if (columna === edificio[0]) continue;
      const fase = faseDeDisciplina(valor);
      if (fase) cols.push({ columna, fase });
    }
    if (cols.length >= 2) {
      cabeceraIndice = indice;
      columnaEdificio = edificio[0];
      disciplinas = cols;
      break;
    }
  }
  if (cabeceraIndice < 0) return null;

  const updates: LiveDataUpdate[] = [];
  const warnings: string[] = [];
  let descartadas = 0;
  for (const registro of filas.slice(cabeceraIndice + 1, cabeceraIndice + 1 + 250)) {
    const etiqueta = registro[columnaEdificio] ?? "";
    const codigo = buildingCodeFromTaskName(etiqueta) ||
      (/^\s*(?:th[\s-]*)?(\d{1,3})\s*$/i.test(etiqueta)
        ? `TH-${etiqueta.replace(/\D/g, "").padStart(2, "0")}`
        : "");
    if (!codigo) {
      if (etiqueta.trim()) descartadas += 1;
      continue;
    }
    if (defaults.knownBuildingTokens && !defaults.knownBuildingTokens.has(codigo.replace(/^TH-/i, "").replace(/^0+(?=\d)/, ""))) {
      descartadas += 1;
      continue;
    }
    // Los acabados llegan repartidos en varias columnas (pintura, revestimientos,
    // herrería…), así que se agrupan por fase y se promedian dentro de cada una.
    const porFase = new Map<PhaseId, number[]>();
    for (const { columna, fase } of disciplinas) {
      const valor = numeroDeCelda(registro[columna] ?? "");
      if (valor === null || valor < 0 || valor > 100) continue;
      const lista = porFase.get(fase) ?? [];
      lista.push(valor);
      porFase.set(fase, lista);
    }
    const phases: PhaseProgress[] = [];
    for (const definicion of PHASE_WEIGHTS) {
      const valores = porFase.get(definicion.id);
      if (!valores || !valores.length) continue;
      phases.push({
        id: definicion.id,
        name: definicion.name,
        progress: valores.reduce((suma, valor) => suma + valor, 0) / valores.length,
      });
    }
    if (!phases.length) {
      descartadas += 1;
      continue;
    }
    const baseUpdate = {
      area: "obra",
      cutoff: defaults.cutoff,
      sourceCurrency: defaults.sourceCurrency,
      sourceName: defaults.sourceName,
    } as const;
    updates.push({
      key: `buildings.${codigo}.progress`,
      value: buildingProgressFromPhases(phases),
      ...baseUpdate,
    });
    // No se sustituye el array completo: cada fase se publica por su posicion
    // estable. Asi una cubicacion parcial conserva las fases que no midio y el
    // detalle del edificio puede colorearse con la disciplina realmente leida.
    for (const phase of phases) {
      const phaseIndex = PHASE_WEIGHTS.findIndex((definition) => definition.id === phase.id);
      if (phaseIndex < 0) continue;
      updates.push({
        key: `buildings.${codigo}.phases.${phaseIndex}.progress`,
        value: phase.progress,
        ...baseUpdate,
      });
    }
  }

  if (!updates.length) return null;
  if (descartadas) warnings.push(`${descartadas} filas no nombran un edificio reconocible y se han dejado fuera.`);
  const buildingCodes = [...new Set(
    updates.map((update) => update.key.match(/^buildings\.([^.]+)\./)?.[1]).filter(Boolean) as string[],
  )];
  return conPerfil({
    updates,
    summary: `${buildingCodes.length} edificios y sus fases actualizados desde la tabla de avance por disciplina.`,
    warnings,
    expectedBuildingCodes: buildingCodes,
  }, { id: "avance-edificios", strength: "debil", evidence: "matriz edificio × oficio" });
}

/**
 * Lee la tabla resumen de la hoja CARATULA de una cubicacion contractual.
 *
 * Su forma real es "Capitulo | Monto RD$ | En el periodo | % | Anterior
 * acumulado | % | Actual acumulado | %". El ultimo porcentaje es el avance
 * fisico acumulado que debe colorear cada edificio; no es una tabla ordinaria
 * de "Edificio / Avance" y por eso antes se archivaba sin tocar el plano.
 */
function extractCubicacionCoverProgress(
  filas: Array<Record<string, string>>,
  defaults: { area: string; cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string; knownBuildingTokens?: Set<string> },
): StructuredExtraction | null {
  let headerIndex = -1;
  let buildingColumn = "";
  let budgetColumn = "";
  let accumulatedColumn = "";
  let progressColumn = "";

  for (let index = 0; index < Math.min(filas.length, 100); index += 1) {
    const cells = Object.entries(filas[index]);
    const chapterIndex = cells.findIndex(([, value]) => /^(?:capitulo|capítulo)$/.test(normalizarCabecera(value)));
    const accumulatedIndex = cells.findIndex(([, value]) => /^actual\s+acumulado\.?$/.test(normalizarCabecera(value)));
    if (chapterIndex < 0 || accumulatedIndex < 0) continue;
    const percentAfterAccumulated = cells.findIndex(
      ([, value], cellIndex) => cellIndex > accumulatedIndex && /^%|porcentaje$/.test(normalizarCabecera(value)),
    );
    if (percentAfterAccumulated < 0) continue;
    const budgetIndex = cells.findIndex(([, value]) => /^monto\b|presupuesto/.test(normalizarCabecera(value)));
    headerIndex = index;
    buildingColumn = cells[chapterIndex][0];
    accumulatedColumn = cells[accumulatedIndex][0];
    progressColumn = cells[percentAfterAccumulated][0];
    budgetColumn = budgetIndex >= 0 ? cells[budgetIndex][0] : "";
    break;
  }
  if (headerIndex < 0) return null;

  const updates: LiveDataUpdate[] = [];
  const buildingCodes: string[] = [];
  let totalBudget = 0;
  let totalAccumulated = 0;
  let measuredRows = 0;
  let declaredOverall: number | null = null;
  const baseUpdate = {
    area: "obra",
    cutoff: defaults.cutoff,
    sourceCurrency: defaults.sourceCurrency,
    sourceName: defaults.sourceName,
  } as const;

  for (const row of filas.slice(headerIndex + 1, headerIndex + 1 + 100)) {
    const label = row[buildingColumn] ?? "";
    const normalizedLabel = normalizarCabecera(label);
    const code = buildingCodeFromTaskName(label);
    const rawProgress = parseLocalizedNumber(row[progressColumn] ?? "", { decimalSeparator: "," });
    if (rawProgress === null || rawProgress < 0) continue;
    const progress = rawProgress <= 1 ? rawProgress * 100 : rawProgress;
    if (progress > 100) continue;
    const budget = budgetColumn ? numeroDeCelda(row[budgetColumn] ?? "") : null;
    const accumulated = numeroDeCelda(row[accumulatedColumn] ?? "");
    const hasAmounts = budget !== null && accumulated !== null && budget > 0 && accumulated >= 0;

    // En algunos libros la celda de URBANISMO es una formula externa cuyo
    // texto cacheado no llega al lector, pero siempre es la primera fila
    // economica del resumen, antes del primer edificio. Esa posicion estable
    // permite conservarla sin confundir un subtotal posterior con Urbanismo.
    const isUrbanism = /^urbanismo\b/.test(normalizedLabel) ||
      (!buildingCodes.length && !code && hasAmounts);
    if (!code && !isUrbanism) {
      // La fila TOTAL viene inmediatamente despues del ultimo edificio y deja
      // vacio Capitulo. Su porcentaje declarado incluye Urbanismo y evita que
      // una formula de texto ausente lo saque del ponderado.
      if (buildingCodes.length >= 2 && !label.trim() && hasAmounts && declaredOverall === null) {
        declaredOverall = progress;
      }
      continue;
    }
    if (code && defaults.knownBuildingTokens && !defaults.knownBuildingTokens.has(
      code.replace(/^TH-/i, "").replace(/^0+(?=\d)/, ""),
    )) continue;

    if (code) {
      updates.push({ key: `buildings.${code}.progress`, value: progress, ...baseUpdate });
      buildingCodes.push(code);
    } else {
      updates.push({ key: "urbanismAreas.0.progress", value: progress, ...baseUpdate });
      // El resumen lee el urbanismo de projectSnapshot; sin esto el plano
      // mostraba la cubicación (31,89 %) y la cabecera el Informe (28,9 %).
      updates.push({ key: "projectSnapshot.urbanismProgress", value: Math.round(progress * 100) / 100, ...baseUpdate });
    }

    if (hasAmounts) {
      totalBudget += budget;
      totalAccumulated += accumulated;
      measuredRows += 1;
    }
  }
  if (!buildingCodes.length) return null;

  // El total fisico es el acumulado ponderado por el presupuesto de cada
  // capitulo (urbanismo + edificios), la misma formula de la fila TOTAL del
  // libro. Nunca se promedian porcentajes simples entre edificios.
  const overallProgress = declaredOverall ??
    (measuredRows > 0 && totalBudget > 0 ? (totalAccumulated / totalBudget) * 100 : null);
  // Norma vigente (oficina de obra, 25/11/2026): el avance global y el
  // ejecutado de la Curva S salen del Excel de la curva reprogramada
  // («EJECUTADOS MES …»), nunca de la cubicación. La cubicación publica
  // edificios, oficios y urbanismo; su total ponderado sólo se cita en el
  // resumen para poder contrastarlo con la curva.
  const overallNote = overallProgress !== null
    ? ` Total ponderado de la cubicación: ${Math.round(overallProgress * 100) / 100} % (referencia; el avance global lo fija el Excel de la curva).`
    : "";
  // El total se guarda en el mes de la cubicación como referencia: con él se
  // estima el avance provisional de un mes cuyo Excel de la curva aún no ha
  // llegado (applyProvisionalActual en lib/monthly-plan.ts). Sin periodo
  // propio (corte vacío: ya no se sustituye por el día de carga) no se sabe a
  // qué mes pertenece y no se guarda.
  if (overallProgress !== null) {
    const cutoffMatch = /^(\d{4})-(\d{2})/.exec(normalizeCutoffValue(defaults.cutoff ?? ""));
    const monthIndex = cutoffMatch ? (Number(cutoffMatch[1]) - 2025) * 12 + (Number(cutoffMatch[2]) - 6) : -1;
    if (monthIndex >= 0 && monthIndex < CURVA_S_MONTH_COUNT) {
      updates.push({ key: `monthlyPlan.${monthIndex}.cubicacionProgress`, value: Math.round(overallProgress * 100) / 100, ...baseUpdate });
    }
  }
  return conPerfil({
    updates,
    summary: `${buildingCodes.length} edificios y urbanismo actualizados desde la caratula de la cubicacion.${overallNote}`,
    warnings: [],
    expectedBuildingCodes: [...new Set(buildingCodes)],
  }, { id: "cubicacion", strength: "fuerte", evidence: "carátula con Capítulo, Monto y Actual acumulado" });
}

// El propio encabezado de la sección, en mayúsculas, ES el oficio: no hay
// columna de disciplina en esta hoja. Los nombres son los que trae la
// cubicación real de ARAYA; el nombre canónico es el mismo que usa
// constructionDisciplines (app/june-report-data.ts), que es lo que
// lib/unit-progress.ts ya usa como respaldo de un apartamento sin dato
// propio de Albañilería o Instalaciones. "instalaciones" y "revestimientos"
// necesitan alias porque la hoja los abrevia distinto al nombre canónico;
// el resto coincide una vez quitados acentos y mayúsculas.
const CUBICACION_DISCIPLINE_TOKENS: ReadonlyArray<{ token: RegExp; canonicalName: string }> = [
  { token: /^infraestructura\.?$/, canonicalName: "Infraestructura" },
  { token: /^superestructura\.?$/, canonicalName: "Superestructura" },
  { token: /^instalaciones\.?$/, canonicalName: "Inst. eléctricas, sanitarias y gas" },
  { token: /^albanileria\.?$/, canonicalName: "Albañilería" },
  { token: /^herreria\.?$/, canonicalName: "Herrería" },
  { token: /^revestimientos\.?$/, canonicalName: "Revestimientos y cerámica" },
  { token: /^carpinteria\.?$/, canonicalName: "Carpintería" },
  { token: /^pintura\.?$/, canonicalName: "Pintura" },
  { token: /^miscelaneos\.?$/, canonicalName: "Misceláneos" },
];

/**
 * Lee el detalle de partidas de una cubicación por edificio: una hoja con un
 * bloque de partidas por cada "EDIFICIO N", agrupadas bajo un encabezado de
 * oficio (INFRAESTRUCTURA, SUPERESTRUCTURA, INSTALACIONES, ALBAÑILERIA,
 * HERRERIA, REVESTIMIENTOS, CARPINTERIA, PINTURA, MISCELANEOS).
 *
 * A diferencia de extractCubicacionCoverProgress (que solo lee el % acumulado
 * por edificio de la CARATULA), esta hoja sí trae el avance por oficio -el
 * dato que le faltaba a cada apartamento- pero repartido en miles de filas de
 * partida sin ninguna columna de "oficio": el propio encabezado en mayúsculas
 * es el oficio. Se agrega por presupuesto contractual (columna "Total"), la
 * misma fórmula que usa el resto de la cubicación, sumando TODOS los
 * edificios de la hoja: el resultado es el oficio del proyecto completo, el
 * mismo alcance que ya tiene constructionDisciplines.
 *
 * Antes de esto, ningún lector tocaba esta hoja para nada más que el avance
 * por edificio (extractCubicacionCoverProgress, sobre la CARATULA); el
 * detalle de partidas se archivaba sin leer, y por eso "Albañilería" e
 * "Instalaciones" en cada apartamento llevaban semanas sin moverse aunque el
 * edificio sí avanzara.
 */
// Margen entre la suma de los oficios y el total de edificios del propio
// Excel: por debajo es redondeo y partidas sin oficio (preliminares).
const CUBICACION_SELF_CHECK_POINTS = 1;

export function extractCubicacionDisciplineProgress(
  filas: Array<Record<string, string>>,
  defaults: { area: string; cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string; knownBuildingTokens?: Set<string> },
): StructuredExtraction | null {
  let partidaColumn = "";
  let totalColumn = "";
  let montoAcumuladoColumn = "";
  let descripcionColumn = "";

  for (let index = 0; index < Math.min(filas.length, 60); index += 1) {
    const cells = Object.entries(filas[index]);
    const partidaIndex = cells.findIndex(([, value]) => /^n[°ºo]?\s*partida\.?$/.test(normalizarCabecera(value)));
    descripcionColumn = cells.find(([, value]) => /^descripcion/.test(normalizarCabecera(value)))?.[0] ?? descripcionColumn;
    if (partidaIndex < 0) continue;
    const totalIndex = cells.findIndex(([, value]) => /^total$/.test(normalizarCabecera(value)));
    const montoIndexes = cells
      .map(([, value], cellIndex) => (/^monto$/.test(normalizarCabecera(value)) ? cellIndex : -1))
      .filter((cellIndex) => cellIndex >= 0);
    if (totalIndex < 0 || !montoIndexes.length) continue;
    // Hay dos columnas "MONTO" (la del periodo y la acumulada); la acumulada
    // es siempre la última, junto al "% acumulado" con el que cuadra la
    // cubicación entera.
    partidaColumn = cells[partidaIndex][0];
    totalColumn = cells[totalIndex][0];
    montoAcumuladoColumn = cells[montoIndexes[montoIndexes.length - 1]][0];
    break;
  }
  if (!partidaColumn || !totalColumn || !montoAcumuladoColumn) return null;

  const budgetByDiscipline = new Map<string, number>();
  const accumulatedByDiscipline = new Map<string, number>();
  const byBuilding = new Map<string, Map<string, { budget: number; accumulated: number }>>();
  let currentBuilding = "";
  let currentDiscipline = "";
  let partidaRowCount = 0;
  // Total del capítulo de edificios que trae el propio Excel: sirve para
  // comprobar que la suma de oficios reproduce lo que dice el documento.
  let chapterBudget: number | null = null;
  let chapterAccumulated: number | null = null;

  for (const row of filas) {
    const label = (row[partidaColumn] ?? "").trim();
    const description = row[descripcionColumn] ?? "";
    if (/^edificio\s+\d+/i.test(description.trim())) {
      currentBuilding = buildingCodeFromTaskName(description) ?? "";
    }
    if (!label) continue;
    if (chapterBudget === null && descripcionColumn &&
      /^capitulo:?\s*edificios$/.test(normalizarCabecera(row[descripcionColumn] ?? ""))) {
      chapterBudget = numeroDeCelda(row[totalColumn] ?? "");
      chapterAccumulated = numeroDeCelda(row[montoAcumuladoColumn] ?? "");
      continue;
    }
    // Una fila de partida real siempre trae su número; el encabezado de
    // oficio ("SUPERESTRUCTURA.") y los subgrupos internos ("Hormigón.") no.
    // Distinguir así evita depender de que las demás columnas del encabezado
    // estén en blanco: algunas traen una fórmula cacheada en 0 en vez de
    // vacío, y sumar eso duplicaría lo que ya suman sus propias partidas.
    // El número de partida puede venir con punto («80.»): también es partida.
    if (!/^\d+\.?$/.test(label)) {
      const normalized = normalizarCabecera(label);
      const match = CUBICACION_DISCIPLINE_TOKENS.find((entry) => entry.token.test(normalized));
      // Un subgrupo que no es ninguno de los 9 oficios no cierra el oficio en
      // curso: "Hormigón." va dentro de "SUPERESTRUCTURA.", no fuera de ella.
      if (match) currentDiscipline = match.canonicalName;
      continue;
    }
    if (!currentDiscipline) continue;
    const budget = numeroDeCelda(row[totalColumn] ?? "");
    const accumulated = numeroDeCelda(row[montoAcumuladoColumn] ?? "");
    // Las rectificaciones firmadas del detalle participan en la suma. Se
    // valida el acumulado del oficio, no el signo de cada partida aislada.
    if (budget === null || accumulated === null) continue;
    budgetByDiscipline.set(currentDiscipline, (budgetByDiscipline.get(currentDiscipline) ?? 0) + budget);
    accumulatedByDiscipline.set(currentDiscipline, (accumulatedByDiscipline.get(currentDiscipline) ?? 0) + accumulated);
    if (currentBuilding && (!defaults.knownBuildingTokens || defaults.knownBuildingTokens.has(
      currentBuilding.replace(/^TH-/i, "").replace(/^0+(?=\d)/, ""),
    ))) {
      const disciplines = byBuilding.get(currentBuilding) ?? new Map<string, { budget: number; accumulated: number }>();
      const amounts = disciplines.get(currentDiscipline) ?? { budget: 0, accumulated: 0 };
      amounts.budget += budget;
      amounts.accumulated += accumulated;
      disciplines.set(currentDiscipline, amounts);
      byBuilding.set(currentBuilding, disciplines);
    }
    partidaRowCount += 1;
  }
  if (!partidaRowCount) return null;

  // Norma del dueño: «es real si lo dice el Excel». Si la suma de los oficios
  // no reproduce el total del capítulo de edificios del propio documento, la
  // lectura está mal (columnas, filas cortadas, números mal interpretados) y
  // no se publica: la verificación lo trata como anomalía y lo arregla.
  if (chapterBudget !== null && chapterAccumulated !== null && chapterBudget > 0) {
    const totalBudget = [...budgetByDiscipline.values()].reduce((sum, value) => sum + value, 0);
    const totalAccumulated = [...accumulatedByDiscipline.values()].reduce((sum, value) => sum + value, 0);
    const read = totalBudget > 0 ? (totalAccumulated / totalBudget) * 100 : 0;
    const declared = (chapterAccumulated / chapterBudget) * 100;
    if (Math.abs(read - declared) > CUBICACION_SELF_CHECK_POINTS) {
      const detalle = `la suma de los oficios da ${read.toFixed(2)} % de avance de edificios y el propio Excel dice ${declared.toFixed(2)} %`;
      return conPerfil({
        updates: [],
        summary: `Autocomprobación fallida en los oficios de la cubicación: ${detalle}; no se publican hasta que cuadren.`,
        warnings: [`Autocomprobación fallida: ${detalle}.`],
      }, { id: "cubicacion", strength: "fuerte", evidence: "detalle de partidas (Nº partida, descripción, total y monto)" });
    }
  }

  const baseUpdate = {
    area: "obra",
    cutoff: defaults.cutoff,
    sourceCurrency: defaults.sourceCurrency,
    sourceName: defaults.sourceName,
  } as const;
  const updates: LiveDataUpdate[] = [];
  const warnings: string[] = [];
  for (const [name, budget] of budgetByDiscipline) {
    if (budget <= 0) continue;
    const accumulated = accumulatedByDiscipline.get(name) ?? 0;
    const progress = Math.round((accumulated / budget) * 10_000) / 100;
    if (!Number.isFinite(progress) || progress < 0 || progress > 100) {
      warnings.push(`El acumulado de ${name} queda fuera del intervalo de avance; se conserva el diagnóstico sin recortarlo.`);
      continue;
    }
    updates.push({
      // El punto de "Inst." partiría la clave en un segmento de más: las
      // claves vivas se separan por ".", y el nombre canónico de esa
      // disciplina trae uno propio. namingToken() descarta la puntuación al
      // comparar, así que quitarlo aquí no cambia a qué entidad apunta.
      key: `constructionDisciplines.${name.replace(/\./g, "")}.progress`,
      value: Math.round(progress * 100) / 100,
      ...baseUpdate,
    });
  }
  for (const [code, disciplines] of byBuilding) {
    const values: Array<{ name: string; progress: number }> = [];
    let valid = true;
    for (const [name, amounts] of disciplines) {
      if (amounts.budget <= 0) { valid = false; break; }
      // La suma de partidas redondeadas puede sobrepasar el cierre por
      // milésimas de punto. Validar con la misma precisión de los oficios
      // publicados; un exceso que alcance una centésima sigue rechazándose.
      const progress = Math.round(amounts.accumulated / amounts.budget * 10_000) / 100;
      if (!Number.isFinite(progress) || progress < 0 || progress > 100) { valid = false; break; }
      values.push({ name, progress });
    }
    if (!valid || !values.length) {
      warnings.push(`No se publica el desglose de oficios de ${code}: contiene un acumulado no válido.`);
      continue;
    }
    // Una lista por edificio mantiene la publicación atómica bajo el límite
    // de cambios; no se atribuye este avance a apartamentos individuales.
    updates.push({ key: `buildings.${code}.constructionDisciplines`, value: values, ...baseUpdate });
  }
  if (!updates.length && !warnings.length) return null;

  return conPerfil({
    updates,
    summary: `${updates.filter((update) => update.key.startsWith("constructionDisciplines.")).length} oficio(s) de construcción actualizados desde el detalle de partidas de la cubicación; ${updates.filter((update) => update.key.startsWith("buildings.")).length} edificios con desglose propio.`,
    warnings,
  }, { id: "cubicacion", strength: "fuerte", evidence: "detalle de partidas (Nº partida, descripción, total y monto)" });
}

/** Capítulos del urbanismo: cociente acumulado, sin usar el % del periodo. */
export function extractCubicacionUrbanismProgress(
  filas: Array<Record<string, string>>,
  defaults: {
    cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string;
    currentUrbanismReportAreas?: ReadonlyArray<{ name: string; progress: number }>;
  },
): StructuredExtraction | null {
  const header = filas.slice(0, 60).find((row) =>
    Object.values(row).some((value) => /^n[°ºo]?\s*partida\.?$/.test(normalizarCabecera(value))) &&
    Object.values(row).filter((value) => /^monto$/.test(normalizarCabecera(value))).length >= 2,
  );
  if (!header) return null;
  const entries = Object.entries(header);
  const description = entries.find(([, value]) => /^descripcion/.test(normalizarCabecera(value)))?.[0];
  const budgetColumn = entries.find(([, value]) => /^total$/.test(normalizarCabecera(value)))?.[0];
  const amountColumns = entries.filter(([, value]) => /^monto$/.test(normalizarCabecera(value)));
  const accumulatedColumn = amountColumns[amountColumns.length - 1]?.[0];
  if (!description || !budgetColumn || !accumulatedColumn) return null;
  const updates: LiveDataUpdate[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const current = defaults.currentUrbanismReportAreas ? [...defaults.currentUrbanismReportAreas] : null;
  let inUrbanism = false;
  for (const row of filas) {
    const name = normalizarCabecera(row[description] ?? "");
    if (/^capitulo:?\s*edificios$|^edificio\s+\d+/.test(name)) break;
    if (/^urbanismo$/.test(name)) { inUrbanism = true; continue; }
    if (!inUrbanism) continue;
    const id = urbanismDisciplineInText(name);
    if (!id || seen.has(id)) continue;
    // Sólo encabezados de capítulo, no partidas cuyo texto mencione un oficio.
    const firstColumn = entries.find(([, value]) => /^n[°ºo]?\s*partida\.?$/.test(normalizarCabecera(value)))?.[0];
    if (!firstColumn || /^\d+\.?$/.test((row[firstColumn] ?? "").trim())) continue;
    const budget = parseLocalizedNumber(row[budgetColumn] ?? "");
    const accumulated = parseLocalizedNumber(row[accumulatedColumn] ?? "");
    if (budget === null || budget <= 0 || accumulated === null) continue;
    const progress = accumulated / budget * 100;
    if (!Number.isFinite(progress) || progress < 0 || progress > 100) {
      warnings.push(`El acumulado de urbanismo ${urbanismDisciplineLabel(id)} no es un porcentaje válido.`);
      continue;
    }
    seen.add(id);
    const label = urbanismDisciplineLabel(id);
    const base = { area: "obra", cutoff: defaults.cutoff, sourceCurrency: defaults.sourceCurrency, sourceName: defaults.sourceName };
    const index = current ? findUrbanismDisciplineIndex(current, label) : -1;
    if (current && index < 0) {
      updates.push({ key: `urbanismReportAreas.${current.length}`, value: { name: label, progress }, ...base });
      current.push({ name: label, progress });
    } else {
      updates.push({ key: `urbanismReportAreas.${label}.progress`, value: progress, ...base });
    }
    // La ficha espacial y el desglose reciben también las correcciones a la
    // baja: su conciliación histórica conserva el mayor de ambos valores.
    const spatial = id === "vialidad" ? "urban-roads" : id === "paisajismo" ? "urban-landscape" : null;
    if (spatial) updates.push({ key: `urbanismAreas.${spatial}.progress`, value: progress, ...base });
  }
  return updates.length ? conPerfil({ updates, warnings, summary: `${seen.size} capítulos de urbanismo actualizados desde la cubicación.` }, { id: "cubicacion", strength: "fuerte", evidence: "detalle de partidas de urbanismo (Nº partida y columnas de monto)" }) : null;
}

/**
 * Lee el resumen "Monto Cubicación": el número de cubicación y su monto
 * certificado en el periodo comparten la MISMA hoja que la carátula de
 * avance físico por edificio, en sus primeras filas ("Avance edificio.xlsx"
 * / Cubicación 9 la trae así). Por eso se llama sin consumir la hoja -el
 * llamador no hace `continue` tras esto-: extractCubicacionCoverProgress
 * todavía tiene que leer la tabla de edificios que sigue debajo.
 *
 * cubicacionCaratula (panel de Finanzas) es una lista con una entrada por
 * cubicación; como cada mes aparece un número nuevo, escribir un campo de
 * una entrada existente no basta -hay que añadir la entrada si no existe
 * todavía-, así que este lector recibe el array vigente completo
 * (currentCubicacionCaratula) y publica la lista ya actualizada como un
 * solo valor de raíz. Antes de esto nadie leía este dato: sólo se extraía
 * el avance físico de la carátula y el detalle de partidas por oficio, y el
 * monto certificado -el número financiero real de cada cubicación mensual-
 * se archivaba sin publicar nada.
 */
function extractCubicacionMontoResumen(
  filas: Array<Record<string, string>>,
  defaults: {
    area: string;
    cutoff: string;
    sourceCurrency: "DOP" | "USD";
    sourceName: string;
    currentCubicacionCaratula?: ReadonlyArray<{ label: string; montoDop: number; cutoff: string }>;
  },
): StructuredExtraction | null {
  let numero = "";
  let monto: number | null = null;

  for (const row of filas.slice(0, 20)) {
    const cells = Object.entries(row);
    if (!numero) {
      for (const [, valor] of cells) {
        const match = normalizarCabecera(valor).match(/^cubicacion\s+n(?:ro\.?|[o°]\.?)?\.?\s*(\d+)/);
        if (match) { numero = match[1]; break; }
      }
    }
    if (monto === null) {
      const labelIndex = cells.findIndex(([, valor]) => /^monto\s+cubicacion:?$/.test(normalizarCabecera(valor)));
      if (labelIndex >= 0) {
        const [labelColumn] = cells[labelIndex];
        for (const [columna, valor] of cells) {
          if (columna === labelColumn) continue;
          const numeroCelda = numeroDeCelda(valor);
          if (numeroCelda !== null && numeroCelda > 0) { monto = numeroCelda; break; }
        }
      }
    }
  }
  if (!numero || monto === null) return null;

  const label = `Cubicación Nº${numero}`;
  const otrasCubicaciones = (defaults.currentCubicacionCaratula ?? [])
    .filter((item) => namingToken(item.label) !== namingToken(label));
  const lista = [
    ...otrasCubicaciones,
    { label, montoDop: Math.round(monto * 100) / 100, cutoff: defaults.cutoff },
  ];

  return conPerfil({
    updates: [{
      key: "cubicacionCaratula",
      value: lista,
      // "finanzas" fijo aquí descartaba el dato en la práctica: esta hoja
      // vive dentro de una cubicación real clasificada como "obra" (no
      // "financeProtectedUpload", porque el resto del archivo es avance
      // físico), y updateIsAutoPublishable (app/api/files/route.ts) sólo
      // exime del área del archivo a los datos NO financieros -éste sí lo
      // es (isFinancialLiveKey) -, así que un área distinta a la del
      // archivo lo aislaba en silencio en cada carga real. cubicacionCara-
      // tula ya está en financialRootSet: la vista de Finanzas lo protege
      // igual sin necesidad de que el dato lleve esa etiqueta.
      area: defaults.area,
      cutoff: defaults.cutoff,
      sourceCurrency: defaults.sourceCurrency,
      sourceName: defaults.sourceName,
    }],
    summary: `Monto certificado de ${label} añadido a la carátula de cubicaciones.`,
    warnings: [],
  }, { id: "cubicacion", strength: "fuerte", evidence: "«Cubicación Nro.» y «Monto Cubicación» en la carátula" });
}

// El primer dígito antes del primer guión del código de partida es el
// capítulo contable del fideicomiso: 1 = obra, 2 = comercialización y
// administración fiduciaria, 3 = legal y financiero. costBreakdown del panel
// sólo tiene esas tres categorías (Construcción, Operación, Otros); en vez de
// inventar un criterio de reparto, se suma cada partida al capítulo que el
// propio documento ya le asigna.
const COST_CATEGORY_BUCKETS: ReadonlyArray<{ prefix: RegExp; bucket: string }> = [
  { prefix: /^1-/, bucket: "Construcción" },
  { prefix: /^2-/, bucket: "Operación" },
  { prefix: /^3-/, bucket: "Otros" },
];

/**
 * Lee un desglose de costos por partida presupuestaria ("1-1-1 Terreno",
 * "2-2-1 Comisiones por Venta"...) con una columna "Corte <mes> <año>" por
 * cada corte disponible y, si la trae, el movimiento del mes en curso en una
 * columna suelta con el mismo mes sin la palabra "Corte" delante.
 *
 * Antes de esto nadie leía esta hoja: no es la tabla de edificio+avance, ni
 * la matriz de disciplinas, ni la carátula de una cubicación, así que
 * quedaba catalogada sin actualizar ningún indicador ("Costo Ago-26.xlsx",
 * confianza 0.48, "no se reconoció ninguna tabla de datos en la hoja").
 */
function extractCostByCategoryProgress(
  filas: Array<Record<string, string>>,
  defaults: { area: string; cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string },
): StructuredExtraction | null {
  let headerIndex = -1;
  let cumulativeColumn = "";
  let periodColumn = "";
  let contentCutoff = "";
  let allDateColumns = new Set<string>();

  for (let index = 0; index < Math.min(filas.length, 30); index += 1) {
    const cells = Object.entries(filas[index]);
    const cortes: Array<{ columna: string; monthKey: string }> = [];
    const periodos: Array<{ columna: string; monthKey: string }> = [];
    for (const [columna, valor] of cells) {
      const normalizado = normalizarCabecera(valor);
      const corte = normalizado.match(/^corte\s+([a-z]+)\s+(\d{4})\.?$/);
      if (corte && monthNumbers[corte[1]]) {
        cortes.push({ columna, monthKey: `${corte[2]}${monthNumbers[corte[1]]}` });
        continue;
      }
      const periodo = normalizado.match(/^([a-z]+)\s+(\d{4})\.?$/);
      if (periodo && monthNumbers[periodo[1]]) {
        periodos.push({ columna, monthKey: `${periodo[2]}${monthNumbers[periodo[1]]}` });
      }
    }
    if (cortes.length < 2) continue;
    // El corte más reciente es el acumulado vigente; uno solo (sin otro corte
    // anterior con el que compararlo) podría ser cualquier tabla con una
    // columna de fecha suelta, así que hacen falta al menos dos.
    cortes.sort((a, b) => a.monthKey.localeCompare(b.monthKey));
    const ultimoCorte = cortes[cortes.length - 1];
    cumulativeColumn = ultimoCorte.columna;
    // La columna «Corte <mes> <año>» fecha el contenido: sus datos llevan ese
    // corte (fin de mes), no el provisional del nombre ni el día de carga.
    const corteYear = Number(ultimoCorte.monthKey.slice(0, 4));
    const corteMonth = Number(ultimoCorte.monthKey.slice(4, 6));
    const lastDay = new Date(Date.UTC(corteYear, corteMonth, 0)).getUTCDate();
    contentCutoff = `${corteYear}-${String(corteMonth).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
    periodColumn = periodos.find((p) => p.monthKey === ultimoCorte.monthKey)?.columna ?? "";
    // Un corte anterior descartado (aquí, "Corte Julio") sigue siendo una
    // columna de fecha: si no se excluye también, una fila donde el mes en
    // curso viene vacío ("1-1-1 Terreno", sin movimiento en agosto) deja dos
    // columnas candidatas a partida en vez de una y la detección falla.
    allDateColumns = new Set([...cortes.map((c) => c.columna), ...periodos.map((p) => p.columna)]);
    headerIndex = index;
    break;
  }
  if (headerIndex < 0) return null;

  // La columna de la partida no trae cabecera propia (la fila de cabeceras
  // sólo nombra las columnas de fecha): es la única columna que aparece en
  // las filas de datos sin ser ninguna de las de fecha.
  const dateColumns = allDateColumns;
  let categoryColumn = "";
  for (const row of filas.slice(headerIndex + 1, headerIndex + 5)) {
    const candidatas = Object.keys(row).filter((columna) => !dateColumns.has(columna));
    if (candidatas.length === 1) {
      categoryColumn = candidatas[0];
      break;
    }
  }
  if (!categoryColumn) return null;

  const cumulativeByBucket = new Map<string, number>();
  const periodByBucket = new Map<string, number>();
  let matchedRows = 0;

  for (const row of filas.slice(headerIndex + 1, headerIndex + 1 + 200)) {
    const label = (row[categoryColumn] ?? "").trim();
    const match = COST_CATEGORY_BUCKETS.find((entry) => entry.prefix.test(label));
    if (!match) continue;
    const cumulative = numeroDeCelda(row[cumulativeColumn] ?? "");
    if (cumulative !== null) {
      cumulativeByBucket.set(match.bucket, (cumulativeByBucket.get(match.bucket) ?? 0) + cumulative);
    }
    if (periodColumn) {
      const periodo = numeroDeCelda(row[periodColumn] ?? "");
      if (periodo !== null) periodByBucket.set(match.bucket, (periodByBucket.get(match.bucket) ?? 0) + periodo);
    }
    matchedRows += 1;
  }
  if (!matchedRows) return null;

  const baseUpdate = {
    area: "finanzas",
    cutoff: contentCutoff || normalizeCutoffValue(defaults.cutoff),
    sourceCurrency: defaults.sourceCurrency,
    sourceName: defaults.sourceName,
  } as const;
  const updates: LiveDataUpdate[] = [];
  for (const [bucket, cumulative] of cumulativeByBucket) {
    updates.push({ key: `costBreakdown.${bucket}.cumulative`, value: Math.round(cumulative * 100) / 100, ...baseUpdate });
    const periodo = periodByBucket.get(bucket);
    if (periodo !== undefined) {
      updates.push({ key: `costBreakdown.${bucket}.june`, value: Math.round(periodo * 100) / 100, ...baseUpdate });
    }
  }
  if (!updates.length) return null;

  return {
    updates,
    summary: `Costos agrupados en ${cumulativeByBucket.size} categoría(s) desde el desglose por partida presupuestaria, con corte ${baseUpdate.cutoff || "sin fecha"} de su columna de corte.`,
    warnings: [],
  };
}

/**
 * Lee una cifra de avance que pertenece al alcance completo de una
 * cubicacion, por ejemplo "Edificios 76 y 77" + "Avance fisico ejecutado
 * 4,25 %". Solo se usa cuando no existe una tabla individual por edificio y la
 * etiqueta del porcentaje es inequivoca; una cantidad o un total economico no
 * puede entrar por esta via.
 */
function extractScopedBuildingProgress(
  filas: Array<Record<string, string>>,
  defaults: { area: string; cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string; knownBuildingTokens?: Set<string> },
): StructuredExtraction | null {
  const codes = detectedBuildingProgressScope(filas, defaults.knownBuildingTokens);
  if (!codes.length) return null;

  let progress: number | null = null;
  for (let rowIndex = 0; rowIndex < filas.length && progress === null; rowIndex += 1) {
    const values = Object.values(filas[rowIndex]);
    for (let cellIndex = 0; cellIndex < values.length; cellIndex += 1) {
      const label = values[cellIndex];
      const normalized = normalizarCabecera(label);
      if (!/\bavance\s+(?:fisico|real|de obra|ejecutado|acumulado)|\bporcentaje\s+de\s+avance|%\s*avance/.test(normalized)) {
        continue;
      }

      const inline = label.match(/(-?\d+(?:[.,]\d+)?)\s*%/);
      if (inline) {
        progress = numeroDeCelda(inline[1]);
        break;
      }

      const candidates = [
        ...values.slice(cellIndex + 1),
        ...Object.values(filas[rowIndex + 1] ?? {}),
      ];
      for (const candidate of candidates) {
        const parsed = numeroDeCelda(candidate);
        if (parsed === null || parsed < 0) continue;
        // Si la etiqueta declara porcentaje, Excel guarda con frecuencia 22%
        // como 0,22. Fuera de una etiqueta porcentual no se aplica esta regla.
        const value = parsed > 0 && parsed <= 1 && /%|porcentaje/.test(normalized)
          ? parsed * 100
          : parsed;
        if (value <= 100) {
          progress = Math.round(value * 100) / 100;
          break;
        }
      }
    }
  }
  if (progress === null || progress < 0 || progress > 100) return null;

  return conPerfil({
    updates: codes.map((code) => ({
      key: `buildings.${code}.progress`,
      value: progress,
      area: "obra",
      cutoff: defaults.cutoff,
      sourceCurrency: defaults.sourceCurrency,
      sourceName: defaults.sourceName,
    })),
    summary: `${codes.length} edificios actualizados desde el avance fisico explicito de la cubicacion.`,
    warnings: [],
    expectedBuildingCodes: codes,
  }, { id: "cubicacion", strength: "debil", evidence: "alcance de edificios declarado con avance físico explícito" });
}

// La línea temporal del flujo reprogramado, en el mismo orden que
// reprogrammedFlowMonths (app/reprogrammed-flow-data.ts). El flujo se actualiza
// por índice de esa lista, así que este orden es el contrato: cada etiqueta de
// mes del Excel se traduce a su posición aquí. Es una línea fija del proyecto.
const FLOW_MONTH_ORDER = [
  "dic-25", "ene-26", "feb-26", "mar-26", "abr-26", "may-26", "jun-26", "jul-26",
  "ago-26", "sep-26", "oct-26", "nov-26", "dic-26", "ene-27", "feb-27", "mar-27",
  "abr-27", "may-27", "jun-27", "jul-27",
];

/** "Dic-25", "Jul-26"… → "dic-25", "jul-26"; devuelve "" si no es un mes. */
function mesDeFlujo(valor: string): string {
  const limpio = normalizarCabecera(valor).replace(/\s+/g, "");
  return FLOW_MONTH_ORDER.includes(limpio) ? limpio : "";
}

/** Importe con separadores de miles y coma o punto decimal → número. */
function importeDeCelda(valor: string): number | null {
  // Misma regla que numeroDeCelda (formato de la oficina, español o de máquina).
  return parseLocalizedNumber(valor.replace(/[^\d,.\-]/g, ""));
}

/**
 * Lee la tabla de flujo mensual del Excel de finanzas (hoja "Comparación
 * Mensual") y actualiza el flujo reprogramado del panel mes a mes.
 *
 * Es la parte que cambia de verdad cada mes: cuando un mes cierra, su importe
 * real entra. Se reconoce por una columna de mes y columnas de "real" de
 * Urbanismo, Edificios y Total; cada fila se traduce a su posición en la línea
 * temporal del flujo (FLOW_MONTH_ORDER) y se publican los importes de ese mes.
 * No toca los totales por ámbito ni la auditoría, que se revisan aparte.
 */
export function extractReprogrammedFlowUpdates(
  hojas: Array<Array<Record<string, string>>>,
  defaults: { area: string; cutoff: string; sourceCurrency: "DOP" | "USD"; sourceName: string; sourceFileId?: string },
): StructuredExtraction | null {
  for (const filas of hojas) {
    let cabeceraIndice = -1;
    let colMes = "";
    let colTotalReal = "";
    let colUrbReal = "";
    let colEdiReal = "";
    let colTotalPresup = "";
    for (let indice = 0; indice < Math.min(filas.length, 15); indice += 1) {
      const celdas = Object.entries(filas[indice]);
      const mes = celdas.find(([, v]) => normalizarCabecera(v) === "mes");
      if (!mes) continue;
      const busca = (pred: (c: string) => boolean) => celdas.find(([, v]) => pred(normalizarCabecera(v)))?.[0] ?? "";
      colTotalReal = busca((c) => c.includes("total") && c.includes("real"));
      colUrbReal = busca((c) => c.includes("urb") && c.includes("real"));
      colEdiReal = busca((c) => c.includes("edi") && c.includes("real"));
      colTotalPresup = busca((c) => c.includes("total") && (c.includes("presup") || c.includes("presupuest")));
      if (colTotalReal && colUrbReal && colEdiReal) {
        cabeceraIndice = indice;
        colMes = mes[0];
        break;
      }
    }
    if (cabeceraIndice < 0) continue;

    const updates: LiveDataUpdate[] = [];
    let meses = 0;
    for (const registro of filas.slice(cabeceraIndice + 1, cabeceraIndice + 1 + 30)) {
      const mes = mesDeFlujo(registro[colMes] ?? "");
      if (!mes) continue;
      const indice = FLOW_MONTH_ORDER.indexOf(mes);
      const totalReal = importeDeCelda(registro[colTotalReal] ?? "");
      const urbReal = importeDeCelda(registro[colUrbReal] ?? "");
      const ediReal = importeDeCelda(registro[colEdiReal] ?? "");
      // Un mes sin su real total no se toca: mejor no mover nada que publicar a medias.
      if (totalReal === null || urbReal === null || ediReal === null) continue;
      const totalPresup = colTotalPresup ? importeDeCelda(registro[colTotalPresup] ?? "") : null;
      const base = {
        area: defaults.area,
        cutoff: defaults.cutoff,
        sourceCurrency: defaults.sourceCurrency,
        sourceName: defaults.sourceName,
      };
      updates.push({ key: `reprogrammedFlowMonths.${indice}.status`, value: "actual", ...base });
      updates.push({ key: `reprogrammedFlowMonths.${indice}.currentDop`, value: totalReal, ...base });
      updates.push({ key: `reprogrammedFlowMonths.${indice}.urbanismDop`, value: urbReal, ...base });
      updates.push({ key: `reprogrammedFlowMonths.${indice}.buildingsDop`, value: ediReal, ...base });
      if (totalPresup !== null) {
        updates.push({ key: `reprogrammedFlowMonths.${indice}.originalDop`, value: totalPresup, ...base });
        updates.push({ key: `reprogrammedFlowMonths.${indice}.varianceDop`, value: Math.round((totalPresup - totalReal) * 100) / 100, ...base });
      }
      meses += 1;
    }

    if (!meses) return null;
    // La hoja de comparación sólo trae meses reales. La hoja de
    // reprogramación conserva la previsión futura de cada alcance.
    const lastActual = Math.max(...updates.map((update) => Number(update.key.split(".")[1])));
    const sourceCutoff = new Date(Date.UTC(2025, 12 + lastActual, 0)).toISOString().slice(0, 10);
    for (const update of updates) update.cutoff = sourceCutoff;
    const forecasts = new Map<string, Map<string, { original: number; current: number }>>();
    const scopeTotals = new Map<string, Record<string, number>>();
    for (const sheet of hojas) {
      let scope = ""; let monthColumn = ""; let originalColumn = ""; let currentColumn = "";
      for (const row of sheet) {
        const entries = Object.entries(row);
        const heading = entries.map(([, value]) => normalizarCabecera(value)).find((value) => value === "urbanismo" || value === "edificios");
        if (heading) { scope = heading; monthColumn = ""; originalColumn = ""; currentColumn = ""; }
        if (scope) {
          const label = normalizarCabecera(row.A ?? ""); const value = importeDeCelda(row.B ?? "");
          const field = label.startsWith("total proyeccion") ? "projectBudgetDop" : label.startsWith("acumulado real anterior") ? "priorActualDop" : label.startsWith("real total acumulado") ? "actualToCutoffDop" : label.startsWith("restante a distribuir") ? "remainingForecastDop" : "";
          if (field && value !== null) {
            const totals = scopeTotals.get(scope) ?? {}; totals[field] = value; scopeTotals.set(scope, totals);
          }
        }
        const originalHeader = entries.find(([, value]) => normalizarCabecera(value) === "presupuesto original");
        const currentHeader = entries.find(([, value]) => normalizarCabecera(value) === "presupuesto reprogramado");
        if (originalHeader && currentHeader && scope) {
          monthColumn = entries.find(([, value]) => normalizarCabecera(value) === "mes")?.[0] ?? "";
          originalColumn = originalHeader[0]; currentColumn = currentHeader[0]; continue;
        }
        if (!scope || !monthColumn) continue;
        const month = mesDeFlujo(row[monthColumn] ?? "");
        if (!month || FLOW_MONTH_ORDER.indexOf(month) <= lastActual) continue;
        const original = importeDeCelda(row[originalColumn] ?? "");
        const current = importeDeCelda(row[currentColumn] ?? "");
        if (original === null || current === null || original < 0 || current < 0) continue;
        const scopes = forecasts.get(month) ?? new Map<string, { original: number; current: number }>();
        scopes.set(scope, { original, current }); forecasts.set(month, scopes);
      }
    }
    let forecastMonths = 0;
    for (const [month, scopes] of forecasts) {
      const urbanism = scopes.get("urbanismo"); const buildings = scopes.get("edificios");
      if (!urbanism || !buildings) continue;
      const index = FLOW_MONTH_ORDER.indexOf(month);
      const current = urbanism.current + buildings.current; const original = urbanism.original + buildings.original;
      const base = { area: defaults.area, cutoff: sourceCutoff, sourceCurrency: defaults.sourceCurrency, sourceName: defaults.sourceName };
      for (const [field, value] of [["status", "forecast"], ["currentDop", current], ["originalDop", original], ["varianceDop", current - original], ["urbanismDop", urbanism.current], ["buildingsDop", buildings.current]] as Array<[string, string | number]>) {
        updates.push({ key: `reprogrammedFlowMonths.${index}.${field}`, value, ...base });
      }
      forecastMonths += 1;
    }
    // El resumen distingue el real del periodo y los anticipos acumulados.
    // No se incorporan cuentas ajenas al alcance Urbanismo/Edificios.
    for (const sheet of hojas) {
      const header = sheet.findIndex((row) => normalizarCabecera(row.B ?? "") === "presupuestado" && normalizarCabecera(row.C ?? "") === "real" && normalizarCabecera(row.F ?? "").includes("anticipos acumulados"));
      if (header < 0) continue;
      const scopes: Array<Record<string, LiveDataValue>> = [];
      for (const [token, id, label] of [["urbanismo", "urbanism", "Urbanismo"], ["edificios", "buildings", "Edificios"]]) {
        const row = sheet.slice(header + 1).find((item) => normalizarCabecera(item.A ?? "").startsWith(token));
        const totals = scopeTotals.get(token);
        if (!row || !totals || ["projectBudgetDop", "priorActualDop", "actualToCutoffDop", "remainingForecastDop"].some((key) => totals[key] === undefined)) continue;
        const fields = ["budgetPeriodDop", "actualPeriodDop", "varianceDop", "varianceRatio", "advancesAccumulatedDop", "actualWithAdvancesDop"];
        const columns = ["B", "C", "D", "E", "F", "G"];
        const values = columns.map((column) => importeDeCelda(row[column] ?? ""));
        if (values.some((value) => value === null)) continue;
        const value = { id, label, ...totals, ...Object.fromEntries(fields.map((field, index) => [field, values[index]!])) };
        scopes.push(value);
      }
      if (scopes.length !== 2) continue;
      const total: Record<string, LiveDataValue> = { id: "total", label: "Conjunto" };
      for (const field of Object.keys(scopes[0]).filter((key) => key !== "id" && key !== "label" && key !== "varianceRatio")) total[field] = Number(scopes[0][field]) + Number(scopes[1][field]);
      total.varianceRatio = Number(total.budgetPeriodDop) === 0 ? 0 : Number(total.varianceDop) / Number(total.budgetPeriodDop);
      const base = { area: defaults.area, cutoff: sourceCutoff, sourceCurrency: defaults.sourceCurrency, sourceName: defaults.sourceName };
      if (Math.abs(Number(total.actualToCutoffDop) + Number(total.remainingForecastDop) - Number(total.projectBudgetDop)) <= .01) {
        scopes.push(total);
        updates.push({ key: "reprogrammedFlowScopes", value: scopes, ...base });
        for (const [field, value] of [["cutoff", sourceCutoff], ["workbookSheetCount", hojas.length], ["originalTotalDop", total.projectBudgetDop], ["reprogrammedTotalDop", Number(total.actualToCutoffDop) + Number(total.remainingForecastDop)], ["totalCheckDifferenceDop", Number(total.actualToCutoffDop) + Number(total.remainingForecastDop) - Number(total.projectBudgetDop)], ["actualPeriodDop", total.actualPeriodDop], ["actualToCutoffDop", total.actualToCutoffDop], ["remainingForecastDop", total.remainingForecastDop]] as Array<[string, LiveDataValue]>) updates.push({ key: `reprogrammedFlowAudit.${field}`, value, ...base });
      }
    }
    return conPerfil({
      updates,
      summary: `${meses} meses reales y ${forecastMonths} meses de previsión del flujo reprogramado actualizados desde el Excel de finanzas. Los anticipos acumulados conservan su alcance y no se añaden al gasto mensual.`,
      warnings: [],
    }, {
      id: "flujo-reprogramado",
      strength: "fuerte",
      evidence: forecastMonths || updates.some((update) => update.key === "reprogrammedFlowScopes")
        ? "cabecera Mes con columnas real de Urbanismo, Edificios y Total, y hojas de alcance"
        : "cabecera Mes con columnas real de Urbanismo, Edificios y Total",
    });
  }
  return null;
}

// Indicadores y hallazgos de seguridad del informe de obra.
//
// Esta lámina nunca actualizó nada, y no por falta de datos: de un PowerPoint
// sólo se leían las tablas, y aquí no hay ninguna. Cada indicador son tres
// cuadros de texto seguidos —el número, su etiqueta y el matiz—, que es una
// estructura tan buena como una fila de tabla en cuanto se lee agrupada por
// forma. El resultado es que Seguridad y Salud se quedaba congelada mes tras
// mes mientras el informe traía el dato delante.
//
// Se emiten las listas completas (no índice a índice) para que un mes con
// menos hallazgos que el anterior no arrastre los que ya no aplican.
function esNumeroDeIndicador(texto: string) {
  return /^\d{1,3}(?:[.,]\d{3})*(?:[.,]\d+)?\s*%?$/.test(texto.trim());
}

function esEtiquetaDeIndicador(texto: string) {
  const limpio = texto.trim();
  if (limpio.length < 4 || limpio.length > 70) return false;
  if (esNumeroDeIndicador(limpio)) return false;
  // El pie de página lleva el nombre del fideicomiso y va justo antes del
  // número de diapositiva: sin esto, ese número se colaría como indicador.
  return !/fideicomiso|punta cana/i.test(limpio);
}

export function extractSafetyUpdates(
  laminas: string[][][],
  defaults: ExtractionDefaults,
): LiveDataUpdate[] {
  // El área y el corte tienen que ir en cada dato: la publicación automática
  // exige que coincidan con los del documento, y un dato sin área se queda
  // esperando revisión manual para siempre sin que nada lo explique.
  const marca = {
    area: defaults.area,
    cutoff: defaults.cutoff,
    sourceCurrency: defaults.sourceCurrency,
    sourceName: defaults.sourceName,
  };
  const updates: LiveDataUpdate[] = [];

  for (const formas of laminas) {
    const textoLamina = formas.map((forma) => forma.join(" ")).join(" ");

    if (/segurid/i.test(textoLamina) && /salud/i.test(textoLamina)) {
      const metricas: Array<{ label: string; value: string; detail: string }> = [];
      for (let indice = 0; indice < formas.length && metricas.length < 12; indice += 1) {
        const valor = formas[indice];
        const etiqueta = formas[indice + 1];
        if (valor?.length !== 1 || !esNumeroDeIndicador(valor[0])) continue;
        if (etiqueta?.length !== 1 || !esEtiquetaDeIndicador(etiqueta[0])) continue;
        const posibleDetalle = formas[indice + 2];
        const detalle = posibleDetalle?.length === 1 &&
          !esNumeroDeIndicador(posibleDetalle[0]) &&
          posibleDetalle[0].length <= 80
          ? posibleDetalle[0].trim()
          : "";
        metricas.push({ label: etiqueta[0].trim(), value: valor[0].trim(), detail: detalle });
        indice += detalle ? 2 : 1;
      }
      // Tres indicadores es el mínimo para descartar una coincidencia suelta:
      // la lámina real trae cinco o más.
      if (metricas.length >= 3) {
        updates.push({ key: "safetyMetrics", value: metricas, ...marca });
      }
    }

    for (let indice = 0; indice < formas.length; indice += 1) {
      if (!/actos\s+y\s+condiciones\s+inseguras/i.test(formas[indice].join(" "))) continue;
      const lista = formas[indice + 1];
      if (!lista || lista.length < 2) continue;
      updates.push({
        key: "safetyFindings",
        value: lista.map((linea) => linea.trim()).filter(Boolean).slice(0, 20),
        ...marca,
      });
      break;
    }
  }

  return updates;
}

// Compromisos del contrato de préstamo con IFC.
//
// La matriz de obligaciones estaba escrita a mano en el código: el informe de
// análisis se podía abrir desde el panel, pero cambiarlo no cambiaba nada de lo
// que se veía. Ahora se lee del propio informe.
//
// El PDF titula sus secciones dibujando cada letra por separado ("C o m p r o
// m i s o s"), que es cómo coloca los glifos, y dentro de cada una lista los
// compromisos como "Nombre: qué obliga a hacer". Ambas cosas son reconocibles
// sin interpretar nada.
const IFC_SECCIONES_IGNORADAS = /^(?:introducci|resumen|conclusi)/i;

function esProsa(texto: string) {
  const legibles = texto.match(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9 ,.;:%()¿?¡!'"-]/g)?.length ?? 0;
  return texto.length > 0 && legibles / texto.length > 0.92;
}

// Sólo conectores que rara vez terminan una palabra española. "a", "la", "el" y
// "en" quedan fuera a propósito: partían "Favorecida" en "Favorecid a" y
// "Escuela" en "Escue la".
const IFC_CONECTORES = ["del", "de", "las", "los", "por", "para", "con", "y"];

/**
 * Rehace las palabras de un título dibujado letra a letra.
 *
 * El PDF coloca cada glifo por separado y el hueco entre palabras es del mismo
 * carácter que el hueco entre letras, así que al recuperar el texto la
 * separación se pierde: "RequisitosdeInformación". Las mayúsculas marcan dónde
 * empieza cada palabra salvo en los conectores, que van en minúscula y quedan
 * pegados a la anterior; por eso se separan aparte.
 */
function rehacerTitulo(letras: string[]) {
  const junto = letras.join("");
  const trozos = junto.split(/(?=[A-ZÁÉÍÓÚÑ])/).filter(Boolean);
  const palabras: string[] = [];
  for (const trozo of trozos) {
    const conector = IFC_CONECTORES.find((candidato) =>
      trozo.length > candidato.length + 3 && trozo.toLowerCase().endsWith(candidato));
    if (conector) {
      palabras.push(trozo.slice(0, trozo.length - conector.length), conector);
    } else {
      palabras.push(trozo);
    }
  }
  return palabras.join(" ").replace(/\s+/g, " ").trim();
}

// Palabras que sí siguen legítimamente a una "A" suelta, para no pegarlas.
const IFC_TRAS_A_SUELTA = /^(?:partir|trav[eé]s|pesar|fin|favor|cambio|cargo|medida|nivel|efectos|corto|largo|mediano|continuaci[oó]n|prop[oó]sito)$/i;

/**
 * Une la primera letra cuando el PDF la separa por ajuste de espaciado.
 *
 * El documento dibuja "T ransacciones" y "A viso": la primera letra va en su
 * propia orden de dibujo para afinar el hueco, y al recuperar el texto queda
 * suelta. Sólo se corrige al principio de un compromiso, y no cuando la letra
 * es una "A" que de verdad funciona como preposición.
 */
function unirLetraSuelta(texto: string) {
  return texto.replace(/^([A-ZÁÉÍÓÚÑ]) ([a-záéíóúñ]{2,})/, (completo, letra: string, resto: string) =>
    letra === "A" && IFC_TRAS_A_SUELTA.test(resto) ? completo : `${letra}${resto}`);
}

export function extractIfcCommitments(texto: string, defaults: ExtractionDefaults): LiveDataUpdate[] {
  const plano = texto.replace(/\s+/g, " ");
  if (!/IFC/.test(plano)) return [];

  // Un título es una tirada larga de piezas de una sola letra. Se busca por
  // piezas y no por caracteres: buscando por caracteres, la tirada se comía la
  // primera letra del párrafo siguiente ("Compromisos Afirmativos E" dejaba
  // "xistencia" fuera del primer compromiso).
  const piezas = plano.split(" ");
  const secciones: Array<{ title: string; desde: number; hasta: number }> = [];
  let indice = 0;
  while (indice < piezas.length) {
    if ([...piezas[indice]].length !== 1 || !/\p{L}/u.test(piezas[indice])) {
      indice += 1;
      continue;
    }
    let fin = indice;
    while (fin < piezas.length && [...piezas[fin]].length === 1 && /\p{L}/u.test(piezas[fin])) fin += 1;
    if (fin - indice >= 6) {
      secciones.push({ title: rehacerTitulo(piezas.slice(indice, fin)), desde: fin, hasta: piezas.length });
    }
    indice = fin;
  }
  if (secciones.length < 2) return [];
  secciones.forEach((seccion, posicion) => {
    const siguiente = secciones[posicion + 1];
    if (siguiente) seccion.hasta = siguiente.desde - [...siguiente.title.replace(/ /g, "")].length;
  });

  const grupos: Array<{ title: string; items: string[] }> = [];
  for (const seccion of secciones) {
    if (IFC_SECCIONES_IGNORADAS.test(seccion.title)) continue;
    const cuerpo = piezas.slice(seccion.desde, seccion.hasta).join(" ").trim();
    if (!cuerpo) continue;

    // Forma preferida: "Nombre del compromiso: qué obliga a hacer."
    const etiquetados = [...cuerpo.matchAll(/([A-ZÁÉÍÓÚÑ][^:.]{2,70}):\s*([^:]*?\.)(?=\s+[A-ZÁÉÍÓÚÑ]|\s*$)/g)]
      .map((item) => `${unirLetraSuelta(item[1].trim())}: ${item[2].trim()}`);
    const items = (etiquetados.length >= 2
      ? etiquetados
      : (cuerpo.match(/[^.]+\./g) ?? []).map((frase) => unirLetraSuelta(frase.trim())))
      .filter((item) => item.length >= 20 && item.length <= 300 && esProsa(item))
      .slice(0, 15);

    if (items.length) grupos.push({ title: seccion.title, items });
  }

  // Con un solo grupo no hay matriz que valga: casi seguro se ha reconocido
  // algo que no era un título.
  if (grupos.length < 2) return [];
  return [{
    key: "ifcComplianceGroups",
    value: grupos.slice(0, 10),
    area: defaults.area,
    cutoff: defaults.cutoff,
    sourceCurrency: defaults.sourceCurrency,
    sourceName: defaults.sourceName,
  }];
}

// Informe de ventas mensual.
//
// Es un PowerPoint de prosa —"de los 172 clientes, 106 al día, 42 pendientes y
// 24 vencidos"—, no una tabla ni cuadros de indicadores, así que la IA leía los
// titulares (cobranza, contratos) pero se dejaba el detalle (mix de producto,
// reservas por fase) y esos gráficos no se movían. El informe llega con las
// mismas frases cada mes, y sobre esas frases fijas se puede leer de forma
// determinista: entonces la IA ya no hace falta para ventas y todo se actualiza.
function numeroVentas(texto: string | undefined): number | null {
  if (!texto) return null;
  // Quita espacios dentro del número ("64,810 .00") y separadores de millar.
  const limpio = texto.replace(/\s+/g, "").replace(/,/g, "");
  const valor = Number.parseFloat(limpio);
  return Number.isFinite(valor) ? valor : null;
}

function decimalVentas(texto: string | undefined): number | null {
  if (!texto) return null;
  const limpio = texto.replace(/\s+/g, "");
  // En esta lámina los ritmos son decimales de una cifra ("4,9" o "4.9").
  // No se reutiliza numeroVentas porque allí la coma representa millares en
  // importes como "64,810.00".
  if (/^\d+,\d{1,2}$/.test(limpio)) return Number.parseFloat(limpio.replace(",", "."));
  const valor = Number.parseFloat(limpio.replace(/,/g, ""));
  return Number.isFinite(valor) ? valor : null;
}

function primerNumero(texto: string, patron: RegExp): number | null {
  return numeroVentas(texto.match(patron)?.[1]);
}

export function extractSalesReport(textoLaminas: string, defaults: ExtractionDefaults): LiveDataUpdate[] {
  const t = textoLaminas.replace(/\s+/g, " ");
  // Guarda: sólo actúa sobre el informe de ventas, no sobre cualquier PPTX.
  if (!/informe de ventas/i.test(t) && !/estatus de cobranza/i.test(t)) return [];

  const marca = {
    area: defaults.area,
    cutoff: defaults.cutoff,
    sourceCurrency: defaults.sourceCurrency,
    sourceName: defaults.sourceName,
  };
  const updates: LiveDataUpdate[] = [];
  const anota = (key: string, valor: number | string | null) => {
    if (valor !== null && valor !== "") updates.push({ key, value: valor, ...marca });
  };

  // Reservas y fases.
  anota("juneReport.sales.reservations", primerNumero(t, /(\d+)\s+Reservadas/i));
  anota("juneReport.sales.averageMonthly", primerNumero(t, /Reservadas\s+([\d.,]+)\s+por\s+Mes/i));
  const activas = t.match(/(\d+)\s+Activas\s+([\d.,]+)\s+por\s+Mes/i);
  anota("juneReport.sales.active", numeroVentas(activas?.[1]));
  anota("juneReport.sales.activeAverageMonthly", numeroVentas(activas?.[2]));
  const faseUno = t.match(/(\d+)\s+Activas\s*-\s*(\d+)%\s+Fase\s+I\b/i);
  anota("juneReport.sales.phaseOneActive", numeroVentas(faseUno?.[1]));
  anota("juneReport.sales.phaseOneSales", numeroVentas(faseUno?.[2]));
  anota("juneReport.sales.phaseTwoActive", primerNumero(t, /(\d+)\s+Activas\s*-\s*\d+%\s+Fase\s+II/i));
  anota("juneReport.sales.withdrawn", primerNumero(t, /(\d+)\s+Desistidas\s*[–-]/i));

  // Ritmo mensual por modelo. La lámina usa cuatro nombres fijos y separa el
  // modelo con un guion del valor ("Balcony – 6.3 Unidades / Mes"). Se guarda
  // dentro del informe comercial para que el panel y las siguientes cargas
  // compartan exactamente el mismo contrato vivo.
  for (const model of ["Balcony", "Garden", "Sunset", "Flex"] as const) {
    const escaped = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = t.match(new RegExp(`${escaped}\\s*[–—-]\\s*([\\d.,]+)\\s*Unidades?\\s*\\/?\\s*Mes`, "i"));
    anota(
      `juneReport.sales.reservationsByModel.${model}`,
      decimalVentas(match?.[1]),
    );
  }

  // Depuración y vinculación (pipeline de contratos).
  anota("juneReport.contracts.reviewed", primerNumero(t, /(\d+)\s+Unidades\s+Depuradas/i));
  anota("juneReport.contracts.pendingReview", primerNumero(t, /(\d+)\s+Unidades\s+por\s+Depurar/i));
  anota("juneReport.contracts.linked", primerNumero(t, /(\d+)\s+unidades\s+vinculadas/i));
  anota("juneReport.contracts.linking", primerNumero(t, /(\d+)\s+en\s+proceso\s+de\s+vinculaci/i));
  anota("juneReport.contracts.signing", primerNumero(t, /(\d+)\s+en\s+proceso\s+de\s+firma/i));
  anota("juneReport.contracts.inReview", primerNumero(t, /(\d+)\s+cliente[s]?\s+en\s+proceso\s+de\s+depuraci/i));
  anota("juneReport.contracts.awaitingDocuments", primerNumero(t, /(\d+)\s+clientes\s+a\s+la\s+espera\s+de\s+documentos/i));

  // Cobranza.
  anota("juneReport.collections.contracts", primerNumero(t, /De\s+los\s+(\d+)\s+clientes\s+con\s+contratos/i));
  anota("juneReport.collections.current", primerNumero(t, /(\d+)\s+clientes\s+al\s+d[ií]a/i));
  anota("juneReport.collections.installmentsPending", primerNumero(t, /(\d+)\s+clientes\s+con\s+cuotas\s+pendientes/i));
  anota("juneReport.collections.overdue", primerNumero(t, /(\d+)\s+clientes\s+con\s+cuotas\s+vencidas/i));
  anota("juneReport.collections.overdueUsd", primerNumero(t, /Monto\s+Total\s+Vencido\s+US\$?\s*([\d.,\s]+?)\s+Estatus/i));
  const corte = t.match(/con\s+contratos\s+al\s+(\d{2}\/\d{2})\s*\/?\s*(\d{4})/i);
  if (corte) anota("juneReport.collections.cutoff", `${corte[1]}/${corte[2]}`);
  // Dos indicadores que el informe declara con una frase, no en una tabla: el
  // techo de morosidad ("la morosidad no supera el 1%") y el recaudo logrado
  // frente a lo proyectado ("recaudo de más del 92% de lo proyectado"). Antes se
  // quedaban como "propuesta de sección nueva" sin llegar al panel.
  anota("juneReport.collections.arrearsMaxPercent", primerNumero(t, /morosidad\s+no\s+supera\s+el\s+([\d.,]+)\s*%/i));
  anota("juneReport.collections.collectedVsProjectedPercent", primerNumero(t, /recaudo\s+(?:de\s+)?m[aá]s\s+del\s+([\d.,]+)\s*%\s+de\s+lo\s+proyectado/i));

  // Mix de producto: sólo el valor (reservas activas por modelo), por nombre;
  // el resolver lo traduce a posición y no toca los demás campos.
  const mix = t.match(/\((\d+)\s+Garden,\s*(\d+)\s+Sunset\s+y\s+(\d+)\s+Balcony/i);
  if (mix) {
    anota("salesModels.Garden.value", numeroVentas(mix[1]));
    anota("salesModels.Sunset.value", numeroVentas(mix[2]));
    anota("salesModels.Balcony Flex.value", numeroVentas(mix[3]));
  }

  // Metas de recaudación por fase (la sección que ya se modeló).
  const metaUno = t.match(/FASE\s+I\s+US\s*\$?\s*(\d+)\s*\.?\s*(\d+)?\s*M/i);
  const metaDos = t.match(/FASE\s+II\s+US\s*\$?\s*(\d+)\s*\.?\s*(\d+)?\s*M/i);
  const millones = (m: RegExpMatchArray | null) =>
    m ? Math.round((Number(m[1]) + (m[2] ? Number(`0.${m[2]}`) : 0)) * 1_000_000) : null;
  if (metaUno || metaDos) {
    anota("collectionTargets.Fase I.targetUsd", millones(metaUno));
    anota("collectionTargets.Fase II.targetUsd", millones(metaDos));
  }

  return updates;
}

function resumenDeSeguridad(updates: LiveDataUpdate[]) {
  const partes: string[] = [];
  const metricas = updates.find((update) => update.key === "safetyMetrics");
  const hallazgos = updates.find((update) => update.key === "safetyFindings");
  if (Array.isArray(metricas?.value)) partes.push(`${metricas.value.length} indicadores de seguridad`);
  if (Array.isArray(hallazgos?.value)) partes.push(`${hallazgos.value.length} hallazgos de campo`);
  return `${partes.join(" y ")} leídos del informe de obra.`;
}

export async function extractStructuredUpdates(
  bytes: ArrayBuffer,
  extension: string,
  defaults: {
    area: string;
    cutoff: string;
    sourceCurrency: "DOP" | "USD";
    sourceName: string; sourceFileId?: string;
    // Los edificios que existen ahora mismo, para no dar de alta uno inventado
    // a partir de una tarea mal rotulada del plan.
    knownBuildingTokens?: Set<string>;
    // El avance de urbanismo por disciplina ya publicado. Un plan de Project
    // parcial (p. ej. "Urbanismo fase I") solo debe adelantar una disciplina,
    // nunca retrasarla con una cifra de alcance menor: ver
    // extractProjectXmlUpdates.
    currentUrbanismReportAreas?: ReadonlyArray<{ name: string; progress: number }>;
    // La carátula de cubicaciones ya publicada. Cada mes aparece un número de
    // cubicación nuevo, así que hay que añadir la entrada a la lista vigente
    // en vez de escribir un campo suelto: ver extractCubicacionMontoResumen.
    currentCubicacionCaratula?: ReadonlyArray<{ label: string; montoDop: number; cutoff: string }>;
  },
): Promise<StructuredExtraction> {
  if (extension === "html" || extension === "htm") {
    const html = new TextDecoder("utf-8").decode(bytes);
    // La huella es el propio bloque de datos: si está, es un Gantt aunque su
    // contenido no cuadre y no se publique nada de él.
    const hayBloqueGantt = /<script\b[^>]*\bid\s*=\s*(["'])gantt-data\1/i.test(html);
    const perfilGantt: DetectedProfile = { id: "gantt-html", strength: "fuerte", evidence: "bloque script#gantt-data" };
    try {
      const result = readGanttHtml(html, defaults.sourceName);
      return result ? conPerfil({
        updates: [{ key: `ganttSchedules.${result.kind}`, value: result.schedule, area: defaults.area, cutoff: result.schedule.cutoff, sourceName: defaults.sourceName, sourceCurrency: defaults.sourceCurrency }],
        summary: `${result.schedule.tasks.length} tareas del ${result.schedule.title} incorporadas con corte ${result.schedule.cutoff}. Su avance se conserva con el alcance del cronograma.`, warnings: [],
      }, perfilGantt) : { updates: [], summary: "HTML archivado sin bloque Gantt reconocido.", warnings: ["No se encontró un bloque de datos Gantt compatible."] };
    } catch {
      return {
        updates: [], summary: "El Gantt no se publica parcialmente.",
        warnings: ["El bloque Gantt contiene una estructura, fecha o porcentaje no válido."],
        ...(hayBloqueGantt ? { detectedProfiles: [perfilGantt] } : {}),
      };
    }
  }
  if (!["csv", "json", "xml", "xlsx", "docx", "pptx", "zip", "pdf"].includes(extension)) {
    return {
      updates: [],
      summary: "El original está catalogado. Falta ejecutar el importador específico del formato.",
      warnings: [],
    };
  }
  // Un PDF no guarda tablas: guarda instrucciones de dibujo, así que su
  // estructura no se puede reconstruir con garantías. Lo que sí se puede es
  // recuperar el texto y buscar en él parejas inequívocas de edificio y
  // porcentaje. Si no aparece ninguna, el documento sigue su camino hacia la
  // lectura con IA, que es la herramienta adecuada para el texto corrido.
  if (extension === "pdf") {
    let lectura;
    try {
      lectura = await readPdfText(bytes);
    } catch {
      return { updates: [], summary: "El PDF no se pudo abrir para leer su texto.", warnings: [] };
    }

    if (lectura.scanned) {
      return {
        updates: [],
        summary: "El PDF es un escaneo: no contiene texto, sino la imagen de un documento.",
        warnings: ["Se interpretará con lectura asistida, que es lo que sirve para una imagen."],
      };
    }

    // Huella del PDF por su texto: el reporte semanal de Seguridad y el
    // Informe Ejecutivo se delatan por su título (y el periodo, en
    // Seguridad), aunque el archivo se haya renombrado a neutro. El lector
    // fijo de Seguridad sigue necesitando las posiciones de pdf.js; la
    // huella hace que la carga lo pida igual (ver app/api/files/route.ts).
    const textoPlano = lectura.text.replace(/\s+/g, " ");
    const perfilesPdf: DetectedProfile[] = [
      ...(/reporte\s+semanal\s+de\s+indicadores/i.test(textoPlano) &&
        /\d{1,2}\s*\/\s*\d{1,2}\s*\/\s*\d{4}\s+al\s+\d{1,2}\s*\/\s*\d{1,2}\s*\/\s*\d{4}/.test(textoPlano)
        ? [{ id: "seguridad-semanal", strength: "fuerte" as const, evidence: "título «Reporte semanal de indicadores» y periodo en el texto" }]
        : []),
      ...(/informe\s+ejecutivo/i.test(textoPlano) &&
        (/resumen\s+ejecutivo/i.test(textoPlano) || /avance\s+f[ií]sico\s+del\s+conjunto/i.test(textoPlano))
        ? [{ id: "informe-ejecutivo", strength: "fuerte" as const, evidence: "texto «Informe Ejecutivo» con resumen ejecutivo en el PDF" }]
        : []),
    ];
    const compromisos = extractIfcCommitments(lectura.text, defaults);
    const balanceFiduciario = findFiduciaryBalanceSheet(lectura.text);
    const corteFiduciario = balanceFiduciario?.cutoff || defaults.cutoff;
    const datosFiduciarios: LiveDataUpdate[] = balanceFiduciario ? [
      { key: "fiduciaryStatementSummary.cutoff", value: corteFiduciario, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
      { key: "fiduciaryStatementSummary.balance.assetsDop", value: balanceFiduciario.assetsDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
      { key: "fiduciaryStatementSummary.balance.liabilitiesDop", value: balanceFiduciario.liabilitiesDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
      { key: "fiduciaryStatementSummary.balance.contributedEquityDop", value: balanceFiduciario.contributedEquityDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
      { key: "fiduciaryStatementSummary.balance.accumulatedEquityResultDop", value: balanceFiduciario.accumulatedEquityResultDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
      { key: "fiduciaryStatementSummary.balance.grossEquityDop", value: balanceFiduciario.grossEquityDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
      { key: "fiduciaryStatementSummary.balance.periodResultDop", value: balanceFiduciario.periodResultDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
      { key: "fiduciaryStatementSummary.balance.netEquityDop", value: balanceFiduciario.netEquityDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
      ...(balanceFiduciario.liquidityDop === null ? [] : [
        { key: "fiduciaryStatementSummary.balance.liquidityDop", value: balanceFiduciario.liquidityDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP" as const, sourceName: defaults.sourceName },
      ]),
      ...(balanceFiduciario.payablesDop === null ? [] : [
        { key: "fiduciaryStatementSummary.balance.payablesDop", value: balanceFiduciario.payablesDop, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP" as const, sourceName: defaults.sourceName },
      ]),
      { key: "fiduciaryBalanceSections", value: balanceFiduciario.sections, area: "finanzas", cutoff: corteFiduciario, sourceCurrency: "DOP", sourceName: defaults.sourceName },
    ] : [];
    const filas = findBuildingProgress(lectura.text, defaults.knownBuildingTokens);
    if (!filas.length) {
      if (compromisos.length || datosFiduciarios.length) {
        const grupos = compromisos[0]?.value;
        return {
          detectedProfiles: perfilesPdf,
          updates: [...datosFiduciarios, ...compromisos],
          summary: [
            datosFiduciarios.length ? `Balance fiduciario al ${corteFiduciario} leído y cuadrado con ${datosFiduciarios.length} datos vivos.` : "",
            compromisos.length ? `Matriz de obligaciones IFC actualizada (${Array.isArray(grupos) ? grupos.length : 0} bloques).` : "",
          ].filter(Boolean).join(" "),
          warnings: [],
        };
      }
      return {
        updates: [],
        summary: lectura.text
          ? "Se leyó el texto del PDF, sin avances por edificio reconocibles."
          : "No se pudo extraer texto de este PDF.",
        warnings: [],
        detectedProfiles: perfilesPdf,
      };
    }

    return {
      detectedProfiles: perfilesPdf,
      updates: [
        ...datosFiduciarios,
        ...filas.map((fila) => ({
          key: `buildings.${fila.code}.progress`,
          value: fila.value,
          area: defaults.area,
          cutoff: defaults.cutoff,
          sourceCurrency: defaults.sourceCurrency,
          sourceName: defaults.sourceName,
        })),
        ...compromisos,
      ],
      summary: `${filas.length} edificios actualizados desde el texto del PDF.` +
        (datosFiduciarios.length ? ` Balance fiduciario al ${corteFiduciario} leído y cuadrado.` : ""),
      warnings: [],
    };
  }

  // Un ZIP se abre y se procesa lo que lleve dentro. Es habitual que el corte
  // mensual llegue como carpeta comprimida con varios archivos, y hasta ahora
  // el conjunto se archivaba entero sin mirarlo.
  //
  // Se recorren por orden de fiabilidad —primero lo que se lee sin
  // interpretación— y se devuelve el primero que aporte datos. Se procesa uno y
  // no todos a propósito: dos archivos del mismo ZIP pueden contradecirse, y
  // publicar los dos dejaría el resultado a merced del orden de compresión.
  if (extension === "zip") {
    const PRIORIDAD = ["csv", "json", "xml", "xlsx", "docx", "pptx"];
    let entradas;
    try {
      entradas = await readZipEntries(bytes, (name) => {
        const limpio = name.toLowerCase();
        // Se ignoran las carpetas y los restos que mete macOS al comprimir.
        if (limpio.endsWith("/") || limpio.startsWith("__macosx/") || limpio.includes("/.")) return false;
        return PRIORIDAD.some((ext) => limpio.endsWith(`.${ext}`));
      }, {
        maxEntries: 200,
        maxSelectedEntries: 40,
        maxEntryUncompressedBytes: 25 * 1024 * 1024,
        maxTotalUncompressedBytes: 50 * 1024 * 1024,
        maxCompressionRatio: 200,
      });
    } catch {
      return {
        updates: [],
        summary: "El archivo comprimido no se pudo abrir.",
        warnings: ["Comprueba que es un .zip y que no está dañado ni protegido con contraseña."],
      };
    }

    if (!entradas.length) {
      return {
        updates: [],
        summary: "El comprimido no contiene ningún archivo que se pueda leer.",
        warnings: [`Dentro se buscan ${PRIORIDAD.join(", ")}. Los demás se conservan, pero sus datos no entran.`],
      };
    }

    const ordenadas = [...entradas].sort((izquierda, derecha) => {
      const posicion = (nombre: string) =>
        PRIORIDAD.findIndex((ext) => nombre.toLowerCase().endsWith(`.${ext}`));
      return posicion(izquierda.name) - posicion(derecha.name);
    });

    const avisos: string[] = [];
    let perfilesZip: DetectedProfile[] = [];
    for (const entrada of ordenadas) {
      const interna = entrada.name.slice(entrada.name.lastIndexOf(".") + 1).toLowerCase();
      const copia = entrada.data.slice().buffer;
      const resultado = await extractStructuredUpdates(copia, interna, {
        ...defaults,
        sourceName: `${defaults.sourceName} › ${entrada.name}`,
      });
      perfilesZip = mergeDetectedProfiles(perfilesZip, resultado.detectedProfiles);
      if (resultado.updates.length) {
        return {
          updates: resultado.updates,
          summary: `${resultado.summary} (desde ${entrada.name}, dentro del comprimido)`,
          warnings: resultado.warnings,
          detectedProfiles: perfilesZip,
        };
      }
      if (resultado.warnings.length) avisos.push(`${entrada.name}: ${resultado.warnings[0]}`);
    }

    return {
      updates: [],
      summary: `Se abrieron ${entradas.length} archivos del comprimido, sin datos aplicables.`,
      warnings: avisos.slice(0, 3),
      detectedProfiles: perfilesZip,
    };
  }

  // Word y PowerPoint comparten envoltorio con Excel: un ZIP con XML. De ellos
  // se leen sólo las TABLAS, que es donde hay estructura de verdad; el texto
  // corrido de un informe sigue necesitando interpretación, porque "el edificio
  // 14 va por el 60%" no es un dato estructurado por bien que se lea.
  if (extension === "docx" || extension === "pptx") {
    // Los indicadores de seguridad viven en cuadros de texto, no en tablas, así
    // que se leen aparte y se suman a lo que encuentren las tablas: un mismo
    // informe trae la cubicación en tabla y la seguridad en cuadros, y antes
    // sólo podía aplicarse una de las dos cosas.
    let seguridad: LiveDataUpdate[] = [];
    let ventas: LiveDataUpdate[] = [];
    if (extension === "pptx") {
      try {
        const laminas = await readPptxSlideShapes(bytes);
        seguridad = extractSafetyUpdates(laminas, defaults);
        // El informe de ventas es prosa: se lee del texto de todas las láminas
        // con patrones anclados a sus frases fijas.
        const texto = laminas.map((formas) => formas.map((forma) => forma.join(" ")).join(" ")).join(" ");
        ventas = extractSalesReport(texto, defaults);
      } catch {
        // Sin formas legibles se sigue con las tablas.
      }
    }
    // La Curva S del Informe Ejecutivo es un gráfico: se lee directamente.
    let curvaS: LiveDataUpdate[] = [];
    if (extension === "pptx") {
      try {
        const grafico = await readPptxCurvaS(bytes);
        if (grafico) {
          curvaS = curvaSUpdates(grafico, CURVA_S_MONTH_COUNT).map(({ key, value }) => ({
            key,
            value,
            // Igual que los demás lectores del documento: el área del archivo,
            // para que la publicación automática no lo aísle por área.
            area: defaults.area,
            cutoff: defaults.cutoff,
            sourceCurrency: defaults.sourceCurrency,
            sourceName: defaults.sourceName,
          }));
        }
      } catch {
        // Sin gráficos legibles se sigue con el resto.
      }
    }
    const noTabulares = [...seguridad, ...ventas, ...curvaS];
    // Bloques propios del Informe Ejecutivo dentro de una presentación:
    // señal débil, porque una lámina suelta no convierte el archivo entero
    // en el informe (el lector fijo, con el texto «Informe Ejecutivo» y
    // sus bloques, es quien da la señal fuerte).
    const perfilesNoTabulares: DetectedProfile[] = [
      ...(seguridad.length ? [{ id: "informe-ejecutivo", strength: "debil" as const, evidence: "lámina de Seguridad y Salud con indicadores" }] : []),
      ...(ventas.length ? [{ id: "informe-ejecutivo", strength: "debil" as const, evidence: "frases fijas del informe de ventas" }] : []),
      ...(curvaS.length ? [{ id: "informe-ejecutivo", strength: "debil" as const, evidence: "gráfico de Curva S en la presentación" }] : []),
    ];
    let tablas;
    try {
      tablas = await readOfficeTables(bytes, extension);
    } catch {
      return {
        updates: noTabulares,
        summary: noTabulares.length
          ? "No se pudieron leer las tablas, pero sí el texto (seguridad o ventas)."
          : "El documento no se pudo abrir.",
        warnings: [`Comprueba que el archivo es un .${extension} moderno y no una versión antigua.`],
        detectedProfiles: perfilesNoTabulares,
      };
    }
    if (!tablas.length) {
      if (noTabulares.length) {
        return {
          updates: noTabulares,
          summary: resumenDeSeguridad(noTabulares),
          warnings: [],
          detectedProfiles: perfilesNoTabulares,
        };
      }
      return {
        updates: [],
        summary: "El documento no contiene ninguna tabla.",
        warnings: ["Sólo se leen las tablas; el texto corrido se interpreta aparte."],
      };
    }
    for (const filas of tablas) {
      const porClave = rowsToRecords(filas, ["clave", "key", "campo"]);
      if (porClave.records.length) {
        const warnings: string[] = [];
        const updates: LiveDataUpdate[] = [];
        for (const registro of porClave.records.slice(0, 250)) {
          const normalizado = normalizeUpdate(registro, defaults);
          if (normalizado.warning) warnings.push(normalizado.warning);
          if (normalizado.update) updates.push(normalizado.update);
        }
        if (updates.length) {
          return {
            updates: [...updates, ...noTabulares],
            summary: `${updates.length} datos leídos de una tabla del documento` +
              (noTabulares.length ? `, más ${resumenDeSeguridad(noTabulares)}` : "") + ".",
            warnings,
            detectedProfiles: perfilesNoTabulares,
          };
        }
      }
      const tabla = extractSheetProgress(filas, defaults);
      if (tabla) return { ...tabla, detectedProfiles: mergeDetectedProfiles(tabla.detectedProfiles, perfilesNoTabulares) };
      // La cubicación mensual llega como matriz (un edificio por fila, un oficio
      // por columna): el Informe Ejecutivo la trae así. Es el formato que se
      // subía cada mes sin que actualizara nada.
      const matriz = extractMatrixProgress(filas, defaults);
      if (matriz) return { ...matriz, detectedProfiles: mergeDetectedProfiles(matriz.detectedProfiles, perfilesNoTabulares) };
    }
    if (noTabulares.length) {
      return {
        updates: noTabulares,
        summary: resumenDeSeguridad(noTabulares),
        warnings: [],
        detectedProfiles: perfilesNoTabulares,
      };
    }
    return {
      updates: [],
      summary: `Se leyeron ${tablas.length} tablas, pero ninguna tiene una forma reconocible.`,
      warnings: [
        "Se esperan columnas de clave y valor, una tabla de edificio y avance, o la matriz de avance por oficio de la cubicación.",
      ],
    };
  }

  // Una hoja de cálculo se lee celda a celda, sin IA de por medio. Es lo que
  // permite subir el Excel tal y como lo trabaja la oficina —sin convertirlo a
  // CSV ni a XML— y que lo escrito en la celda sea exactamente lo que se
  // publica. Se admiten dos formas, porque son las dos que llegan de verdad:
  // la plantilla de clave y valor, y la tabla de avance con sus cabeceras.
  if (extension === "xlsx") {
    let hojas;
    try {
      hojas = await readXlsxSheets(bytes);
    } catch {
      return {
        updates: [],
        summary: "La hoja de cálculo no se pudo abrir.",
        warnings: ["Comprueba que el archivo es un .xlsx (Excel moderno) y no un .xls antiguo."],
      };
    }

    // Se recorren TODAS las hojas y se unen sus datos. Una cubicación real
    // separa carátula, relación ejecutada y avance por edificios; devolver la
    // primera coincidencia dejaba sin leer justo las hojas posteriores.
    const results: StructuredExtraction[] = [];
    const expectedBuildingCodes = new Set<string>();
    for (const filas of hojas) {
      for (const code of detectedBuildingProgressScope(filas, defaults.knownBuildingTokens)) {
        expectedBuildingCodes.add(code);
      }

      // El monto certificado de la cubicación ("CUBICACION Nro. X" / "Monto
      // Cubicación:") comparte hoja con la carátula de avance físico por
      // edificio de la misma cubicación real (el resumen ocupa las primeras
      // filas y la tabla de edificios sigue debajo): no puede tratarse como
      // una coincidencia excluyente que cierre la hoja, o la carátula que
      // sigue debajo se quedaría sin leer.
      const montoCubicacion = extractCubicacionMontoResumen(filas, defaults);
      if (montoCubicacion) results.push(montoCubicacion);

      const porClave = rowsToRecords(filas, ["clave", "key", "campo"]);
      if (porClave.records.length) {
        const warnings: string[] = [];
        const updates: LiveDataUpdate[] = [];
        for (const registro of porClave.records.slice(0, 250)) {
          const normalizado = normalizeUpdate(registro, defaults);
          if (normalizado.warning) warnings.push(normalizado.warning);
          if (normalizado.update) updates.push(normalizado.update);
        }
        if (updates.length) {
          results.push({
            updates,
            summary: `${updates.length} datos leídos directamente de la hoja de cálculo.`,
            warnings,
          });
          continue;
        }
      }

      const reprogramada = extractReprogrammedCurve(filas, defaults);
      if (reprogramada) {
        results.push(reprogramada);
        continue;
      }
      const curvaS = extractCurvaSMonthlyProgress(filas, defaults);
      if (curvaS) {
        results.push(curvaS);
        continue;
      }

      const caratula = extractCubicacionCoverProgress(filas, defaults);
      if (caratula) {
        results.push(caratula);
        for (const code of caratula.expectedBuildingCodes ?? []) expectedBuildingCodes.add(code);
        continue;
      }

      // El detalle de partidas de la misma cubicación (otra hoja del mismo
      // libro) trae el avance por oficio que la carátula no trae. Se prueba
      // antes que los lectores genéricos de tabla porque su forma -miles de
      // filas de partida bajo un encabezado de oficio, sin columna de
      // avance por edificio- podría, si no se reconoce primero, colarse por
      // extractSheetProgress/extractMatrixProgress y leerse mal.
      const urbanismoCubicacion = extractCubicacionUrbanismProgress(filas, defaults);
      if (urbanismoCubicacion) results.push(urbanismoCubicacion);
      const disciplinas = extractCubicacionDisciplineProgress(filas, defaults);
      if (disciplinas) {
        results.push(disciplinas);
        continue;
      }

      // Un desglose de costos por partida presupuestaria ("1-1-1 Terreno"...)
      // con columnas "Corte <mes> <año>": otra forma financiera real que
      // ningún lector reconocía, distinta de la cubicación (no hay Nº de
      // partida ni columnas de avance físico, sólo importes por categoría).
      const costos = extractCostByCategoryProgress(filas, defaults);
      if (costos) {
        results.push(costos);
        continue;
      }

      const tabla = extractSheetProgress(filas, defaults);
      if (tabla) {
        results.push(tabla);
        for (const code of tabla.expectedBuildingCodes ?? []) expectedBuildingCodes.add(code);
        continue;
      }

      // Una hoja con la matriz de la cubicación (edificio por fila, oficio por
      // columna) también se lee sola.
      const matriz = extractMatrixProgress(filas, defaults);
      if (matriz) {
        results.push(matriz);
        for (const code of matriz.expectedBuildingCodes ?? []) expectedBuildingCodes.add(code);
        continue;
      }

      const scoped = extractScopedBuildingProgress(filas, defaults);
      if (scoped) {
        results.push(scoped);
        for (const code of scoped.expectedBuildingCodes ?? []) expectedBuildingCodes.add(code);
      }
    }

    // El Excel de finanzas: su flujo mensual actualiza el flujo reprogramado del
    // panel. Se prueba sobre el libro entero porque la tabla suele ir en una
    // hoja posterior a los detalles.
    const flujo = extractReprogrammedFlowUpdates(hojas, defaults);
    if (flujo) {
      if (defaults.sourceFileId) flujo.updates.push({ key: "reprogrammedFlowAudit.sourceFileId", value: defaults.sourceFileId, area: defaults.area, cutoff: flujo.updates[0]?.cutoff ?? defaults.cutoff, sourceName: defaults.sourceName, sourceCurrency: defaults.sourceCurrency });
      flujo.updates.push({ key: "reprogrammedFlowAudit.sourceName", value: defaults.sourceName, area: defaults.area, cutoff: flujo.updates[0]?.cutoff ?? defaults.cutoff, sourceName: defaults.sourceName, sourceCurrency: defaults.sourceCurrency });
      const xmlSheets = await readZipEntries(bytes, (name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name));
      const formulaCount = xmlSheets.reduce((count, entry) => count + [...new TextDecoder().decode(entry.data).matchAll(/<f(?:\s[^>]*)?>/g)].length, 0);
      flujo.updates.push({ key: "reprogrammedFlowAudit.formulaCount", value: formulaCount, area: defaults.area, cutoff: defaults.cutoff, sourceName: defaults.sourceName, sourceCurrency: defaults.sourceCurrency });
      for (const update of flujo.updates) update.detectedProfileId ??= "flujo-reprogramado";
      results.push(flujo);
    }

    if (results.length) {
      // La primera lectura fiable de una clave manda; las hojas de resumen
      // suelen repetir el mismo dato que el detalle y no deben publicarlo dos
      // veces ni convertir el orden de hojas en una fuente de contradicciones.
      const byKey = new Map<string, LiveDataUpdate>();
      for (const result of results) {
        for (const update of result.updates) {
          if (!byKey.has(update.key)) byKey.set(update.key, update);
        }
      }
      return {
        updates: [...byKey.values()],
        summary: results.map((result) => result.summary).filter(Boolean).join(" "),
        warnings: [...new Set(results.flatMap((result) => result.warnings))],
        expectedBuildingCodes: [...expectedBuildingCodes],
        // Un libro multipropósito (cubicación + flujo, curva + maestro…)
        // conserva la huella de cada hoja: la ficha es la unión.
        detectedProfiles: mergeDetectedProfiles(...results.map((result) => result.detectedProfiles)),
      };
    }

    return {
      updates: [],
      summary: "No se reconoció ninguna tabla de datos en la hoja.",
      warnings: [
        "Se esperan columnas de clave y valor, una tabla de edificio y avance, la matriz de avance por oficio, o el flujo mensual de finanzas.",
      ],
      expectedBuildingCodes: [...expectedBuildingCodes],
    };
  }

  const text = new TextDecoder("utf-8").decode(bytes);

  // El XML de Project entra por su propio lector: no son pares clave/valor sino
  // un plan de obra entero, del que se derivan los avances por edificio. Es la
  // via para los cortes mensuales que antes llegaban en .mpp y se archivaban
  // sin leer, porque ese formato binario no se puede abrir sin un conversor de
  // pago.
  if (extension === "xml") {
    if (!isProjectXml(text)) {
      return {
        updates: [],
        summary: "El XML no es un plan de Microsoft Project.",
        warnings: ["Sólo se interpretan los XML guardados desde Project con Archivo → Guardar como → XML."],
      };
    }
    const plan = extractProjectXmlUpdates(
      text,
      defaults.knownBuildingTokens,
      defaults.sourceName,
      defaults.currentUrbanismReportAreas,
    );
    return conPerfil({
      updates: plan.updates.map((update) => ({
        key: update.key,
        value: update.value,
        area: defaults.area,
        cutoff: defaults.cutoff,
        sourceCurrency: defaults.sourceCurrency,
        sourceName: defaults.sourceName,
      })),
      summary: plan.summary,
      warnings: plan.warnings,
    }, { id: "plan-project", strength: "fuerte", evidence: "namespace MSPDI de Microsoft Project" });
  }

  let candidates: Record<string, unknown>[] = [];
  try {
    if (extension === "json") {
      const payload = JSON.parse(text) as unknown;
      const raw = Array.isArray(payload)
        ? payload
        : payload && typeof payload === "object" && Array.isArray((payload as { updates?: unknown[] }).updates)
          ? (payload as { updates: unknown[] }).updates
          : [];
      candidates = raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
    } else {
      const rows = parseCsv(text);
      const headers = (rows.shift() ?? []).map(normalize);
      candidates = rows.map((values) =>
        Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])),
      );
    }
  } catch {
    return {
      updates: [],
      summary: "El archivo estructurado no se pudo interpretar de forma segura.",
      warnings: ["Comprueba que el CSV o JSON tenga las columnas key/clave y value/valor."],
    };
  }
  const warnings: string[] = [];
  const updates: LiveDataUpdate[] = [];
  candidates.slice(0, 250).forEach((candidate) => {
    const normalized = normalizeUpdate(candidate, defaults);
    if (normalized.warning) warnings.push(normalized.warning);
    if (normalized.update) updates.push(normalized.update);
  });
  return {
    updates,
    summary: updates.length
      ? `${updates.length} cambios estructurados extraídos y preparados para contraste.`
      : "No se encontraron cambios compatibles con el contrato vivo.",
    warnings,
  };
}
