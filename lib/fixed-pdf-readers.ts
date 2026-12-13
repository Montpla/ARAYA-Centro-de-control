import type { LiveDataUpdate, LiveDataValue } from "./live-data";
import { documentProfileFor } from "./document-profiles.ts";
import { hasWeeklySafetyReportTitle, parseWeeklySafetyReport, type PdfTextItem } from "./safety-weekly-report.ts";
import type { DetectedProfile } from "./document-fingerprint.ts";

// Lectores fijos de PDF: tipos de archivo recurrentes que se leen sin IA a
// partir de las posiciones del texto (las saca pdf.js en GitHub Actions,
// scripts/lector-fijo-pdf.mjs). La carga los consulta antes que al lector
// general; si el archivo no es de un tipo con lector fijo, devuelven null.

export type FixedReaderSection = {
  label: string;
  description: string;
  valueJson: string;
  suggestedArea: string;
  confidence: number;
  evidence: string;
};

export type FixedReaderExtraction = {
  updates: LiveDataUpdate[];
  summary: string;
  warnings: string[];
  // El lector cubre el documento entero: la lectura asistida no lo completa.
  complete: true;
  // Bloques que se publican como sección trazable, no como campo.
  sections: FixedReaderSection[];
  // Huella de contenido (Fase 3): el tipo se reconoció por el documento,
  // no por el nombre.
  detectedProfiles?: DetectedProfile[];
};

const PERFIL_SEGURIDAD: DetectedProfile = {
  id: "seguridad-semanal",
  strength: "fuerte",
  evidence: "título «Reporte semanal de indicadores» y periodo del propio documento",
};

/** Tipos de archivo (id de ficha) con lector fijo de PDF. */
export const FIXED_PDF_READER_PROFILES = ["seguridad-semanal"] as const;

/**
 * ¿Se espera lector fijo para este archivo antes de abrirlo? Por el nombre
 * o por la huella fuerte ya guardada de una lectura anterior. Con el
 * contenido delante (posiciones de texto) decide readWithFixedPdfReader.
 */
export function hasFixedPdfReader(
  fileName: string,
  extension: string,
  knownProfileIds?: readonly string[],
) {
  if (extension.toLowerCase() !== "pdf") return false;
  const profile = documentProfileFor(fileName);
  return (profile !== null &&
    (FIXED_PDF_READER_PROFILES as readonly string[]).includes(profile.id)) ||
    (knownProfileIds ?? []).some((id) =>
      (FIXED_PDF_READER_PROFILES as readonly string[]).includes(id));
}

/**
 * Reporte semanal de Seguridad (lib/safety-weekly-report.ts): la foto de la
 * semana, una fila de la serie por cada semana del mes que trae el reporte,
 * los hallazgos y dos secciones (actos seguros y charlas). Si el documento no
 * cuadra consigo mismo, no publica nada.
 */
function weeklySafetyReport(
  pages: PdfTextItem[][],
  input: { sourceCurrency: "DOP" | "USD"; sourceName: string },
): FixedReaderExtraction {
  const parsed = parseWeeklySafetyReport(pages, input.sourceName);
  if (!parsed.ok) {
    return {
      updates: [],
      summary: `Autocomprobación fallida en el reporte semanal de Seguridad: ${parsed.reason}.`,
      warnings: ["El reporte no se publica hasta que el lector fijo reproduzca sus propios totales."],
      complete: true,
      sections: [],
    };
  }
  const { report } = parsed;
  const base = { area: "seguridad", cutoff: report.endDate, sourceCurrency: input.sourceCurrency, sourceName: input.sourceName };
  const evidence = `Reporte semanal de Seguridad, semana ${report.weekNumber} (${report.startDate} a ${report.endDate}).`;
  const updates: LiveDataUpdate[] = [
    { key: "safetyMetrics", value: report.metrics as unknown as LiveDataValue, ...base },
    { key: "safetyWeeklySeries", value: report.rows as unknown as LiveDataValue, ...base },
    ...(report.findings.length ? [{ key: "safetyFindings", value: report.findings as unknown as LiveDataValue, ...base }] : []),
  ];
  const sections: FixedReaderSection[] = [
    ...(report.safeActs.length ? [{
      label: "Actos seguros",
      description: "Buenas prácticas observadas durante el periodo reportado.",
      valueJson: JSON.stringify(report.safeActs),
      suggestedArea: "seguridad",
      confidence: 1,
      evidence: `${evidence} Tabla «ACTOS SEGUROS».`,
    }] : []),
    ...(report.talksTopic ? [{
      label: "Charlas de seguridad (SST)",
      description: "Temas tratados en las charlas de seguridad y salud en el trabajo.",
      valueJson: JSON.stringify([{ label: "Tema", value: report.talksTopic }]),
      suggestedArea: "seguridad",
      confidence: 1,
      evidence: `${evidence} Apartado «Charlas SST».`,
    }] : []),
  ];
  return {
    updates,
    summary: `Reporte semanal de Seguridad leído con el lector fijo: semana ${report.weekNumber} (${report.startDate} a ${report.endDate}), ${report.rows.length} semana(s) del mes en la serie y ${report.findings.length} hallazgo(s). Los totales del propio reporte cuadran.`,
    warnings: parsed.warnings,
    complete: true,
    sections,
  };
}

/**
 * Lectura de un PDF con su lector fijo, o null si el archivo no es de un tipo
 * que lo tenga (o es su primera subida sin posiciones de texto, que sigue el
 * camino general hasta que el lector fijo lo relea).
 *
 * Fase 3: con posiciones de texto la decisión es por CONTENIDO, no por el
 * nombre. Un reporte renombrado a neutro se lee con su lector fijo; un PDF
 * que no es el reporte devuelve null y sigue el flujo general/IA; un
 * reporte que no cuadra consigo mismo devuelve el fallo (no se publica
 * nada), se llame como se llame. Sin posiciones, el nombre (o la huella ya
 * guardada del expediente) sigue siendo la única pista para pedir la
 * relectura al circuito de GitHub.
 */
export function readWithFixedPdfReader(input: {
  extension: string;
  sourceName: string;
  sourceCurrency: "DOP" | "USD";
  // Posiciones del texto sacadas con pdf.js fuera del Worker.
  pdfPages?: PdfTextItem[][];
  // Relectura de un archivo ya subido: no se vuelve a leer con IA (pisaría lo
  // que publicó el lector fijo); se espera a que el lector fijo lo relea.
  reprocess: boolean;
  // Tipos fuertes ya detectados en una lectura anterior del expediente.
  knownProfileIds?: readonly string[];
}): FixedReaderExtraction | null {
  if (input.extension.toLowerCase() !== "pdf") return null;
  if (input.pdfPages?.length) {
    const esReporte = hasWeeklySafetyReportTitle(input.pdfPages);
    if (!esReporte && !hasFixedPdfReader(input.sourceName, input.extension)) return null;
    const lectura = weeklySafetyReport(input.pdfPages, input);
    return esReporte ? { ...lectura, detectedProfiles: [PERFIL_SEGURIDAD] } : lectura;
  }
  const conocido = hasFixedPdfReader(input.sourceName, input.extension) ||
    (input.knownProfileIds ?? []).includes("seguridad-semanal");
  if (!conocido || !input.reprocess) return null;
  return {
    updates: [],
    summary: "Este reporte se lee con el lector fijo de Seguridad; se ha solicitado su lectura y llegará en unos minutos.",
    warnings: [],
    complete: true,
    sections: [],
    detectedProfiles: [PERFIL_SEGURIDAD],
  };
}
