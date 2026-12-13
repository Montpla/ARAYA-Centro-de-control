import type { LiveDataUpdate } from "./live-data";
import { parseExecutiveReport, readExecutiveSlides } from "./executive-report.ts";
import type { FixedReaderSection } from "./fixed-pdf-readers.ts";
import { mergeDetectedProfiles, type DetectedProfile } from "./document-fingerprint.ts";

// Lectores fijos de documentos de Office. A diferencia de los PDF
// (lib/fixed-pdf-readers.ts), un .pptx es un ZIP con XML que el Worker abre
// solo: el archivo se lee sin IA en la misma subida, sin pasar por GitHub.

export type FixedOfficeExtraction = {
  // false: el documento no cuadra consigo mismo y no se publica nada de él.
  ok: boolean;
  cutoff: string;
  updates: LiveDataUpdate[];
  sections: FixedReaderSection[];
  summary: string;
  warnings: string[];
  // Huella de contenido (Fase 3): el informe se reconoció por su texto.
  detectedProfiles?: DetectedProfile[];
};

const PERFIL_INFORME: DetectedProfile = {
  id: "informe-ejecutivo",
  strength: "fuerte",
  evidence: "texto «Informe Ejecutivo» y bloques reconocidos por el título de la lámina",
};

export function isExecutiveReportFile(fileName: string, extension: string) {
  return extension.toLowerCase() === "pptx" && /informe[ _-]*ejecutivo/i.test(String(fileName ?? ""));
}

/**
 * Informe Ejecutivo mensual (lib/executive-report.ts): avance del conjunto,
 * plan reprogramado, urbanismo y edificios al corte, urbanismo por capítulo,
 * edificios por capítulo y las tablas del informe como secciones.
 *
 * Fase 3: se intenta en TODO .pptx, sin puerta de nombre. Devuelve null
 * sólo si el contenido no es un Informe Ejecutivo (sigue el flujo general
 * y la IA, como cualquier presentación); si es el informe pero no cuadra
 * consigo mismo, devuelve el fallo y no se publica nada. El nombre sólo
 * decide el caso ambiguo de siempre: un archivo que se llama Informe
 * Ejecutivo pero no se abre o no trae su texto sigue siendo un fallo, no
 * una presentación cualquiera.
 */
export async function readExecutiveReportFixed(input: {
  bytes: ArrayBuffer;
  extension: string;
  sourceName: string;
  sourceCurrency: "DOP" | "USD";
  area: string;
}): Promise<FixedOfficeExtraction | null> {
  if (input.extension.toLowerCase() !== "pptx") return null;
  const nombreDiceInforme = isExecutiveReportFile(input.sourceName, input.extension);
  const failed = (reason: string, esInforme = true): FixedOfficeExtraction => ({
    ok: false,
    cutoff: "",
    updates: [],
    sections: [],
    summary: `Autocomprobación fallida en el Informe Ejecutivo: ${reason}.`,
    warnings: ["El informe no se publica hasta que sus propias cifras coincidan entre sí."],
    ...(esInforme ? { detectedProfiles: [PERFIL_INFORME] } : {}),
  });
  let parsed;
  try {
    parsed = parseExecutiveReport(await readExecutiveSlides(input.bytes));
  } catch {
    // Sin abrirla no se sabe si es el informe: sólo falla si el nombre lo
    // afirma; si no, sigue el flujo general como cualquier presentación.
    return nombreDiceInforme ? failed("la presentación no se pudo abrir", false) : null;
  }
  if (!parsed.ok) {
    if (parsed.reason === "no es un Informe Ejecutivo") {
      return nombreDiceInforme ? failed(parsed.reason, false) : null;
    }
    return failed(parsed.reason);
  }
  const { report } = parsed;
  const base = { area: input.area, cutoff: report.cutoff, sourceCurrency: input.sourceCurrency, sourceName: input.sourceName };
  const updates: LiveDataUpdate[] = [];
  const push = (key: string, value: number | null) => {
    if (value !== null) updates.push({ key, value, ...base, detectedProfileId: "informe-ejecutivo" });
  };
  push("projectSnapshot.overallProgress", report.overall);
  push("projectSnapshot.plannedProgress", report.reprogrammed);
  push("projectSnapshot.urbanismProgress", report.urbanismReal);
  push("projectSnapshot.activeBuildingsProgress", report.buildingsReal);
  for (const chapter of report.urbanismChapters) push(`urbanismReportAreas.${chapter.label}.progress`, chapter.real);
  // El punto separa los segmentos de una clave viva: el nombre va sin puntos.
  for (const chapter of report.buildingChapters) push(`constructionDisciplines.${chapter.label.replace(/\./g, "")}.progress`, chapter.executed);
  const money = (value: string) => {
    const number = Number(value);
    return Number.isFinite(number) ? `RD$ ${number.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : value;
  };
  const sections: FixedReaderSection[] = report.sections.map((section) => ({
    label: section.label,
    description: section.description,
    valueJson: JSON.stringify(section.area === "finanzas"
      ? section.values.map((item) => ({ label: item.label, value: money(item.value) }))
      : section.values),
    suggestedArea: section.area,
    confidence: 1,
    evidence: section.evidence,
  }));
  return {
    ok: true,
    cutoff: report.cutoff,
    updates,
    sections,
    summary: `Informe Ejecutivo leído con el lector fijo (corte ${report.cutoff}): avance del conjunto ${report.overall} %` +
      `${report.reprogrammed !== null ? ` frente a ${report.reprogrammed} % reprogramado` : ""}, ` +
      `${report.urbanismChapters.length} capítulos de urbanismo, ${report.buildingChapters.length} de edificios y ${sections.length} secciones. ` +
      "Las cifras que el informe repite coinciden entre sí.",
    warnings: parsed.warnings,
    detectedProfiles: [PERFIL_INFORME],
  };
}

/**
 * Une la lectura directa del .pptx (matriz, Curva S, Seguridad, ventas) con
 * la del lector fijo: cada clave se publica una vez y manda la lectura
 * directa, que ya la tenía. Si el informe no cuadra, no se publica nada.
 */
export function mergeExecutiveReport<
  T extends { updates: LiveDataUpdate[]; summary: string; warnings: string[]; detectedProfiles?: DetectedProfile[] },
>(
  direct: T,
  fixed: FixedOfficeExtraction,
): T {
  const detectedProfiles = mergeDetectedProfiles(direct.detectedProfiles, fixed.detectedProfiles);
  if (!fixed.ok) return { ...direct, updates: [], summary: fixed.summary, warnings: fixed.warnings, detectedProfiles };
  const known = new Set(direct.updates.map((update) => update.key));
  return {
    ...direct,
    updates: [...direct.updates, ...fixed.updates.filter((update) => !known.has(update.key))],
    summary: `${fixed.summary} ${direct.updates.length ? `Lectura directa: ${direct.summary}` : ""}`.trim(),
    warnings: [...direct.warnings, ...fixed.warnings],
    detectedProfiles,
  };
}
