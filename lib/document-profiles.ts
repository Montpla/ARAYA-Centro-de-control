// Ficha de cada tipo de archivo que la oficina sube de forma recurrente:
// cómo se reconoce y QUÉ DATOS PUEDE ESCRIBIR. Un archivo no publica nada
// fuera de su ficha, lo lea un lector fijo o la lectura asistida.
//
// Existe porque los fallos de carga se repetían con formas distintas: un
// reporte de Seguridad cambió el corte de toda la obra (04/12/2026), un
// informe colocó cifras en la fila de otro oficio, la cubicación fijaba la
// Curva S… Cada caso se arregló con un parche; la ficha lo impide de raíz.
//
// Cómo se combinan los datos de cada tipo está en:
//  - lib/source-precedence.ts (qué fuente manda),
//  - lib/accumulating-series.ts (la serie semanal suma una fila por reporte),
//  - lib/accumulating-sections.ts (las secciones del mismo nombre se suman).
//
// Un tipo de archivo sin ficha (p. ej. el Informe Ejecutivo) no se restringe
// aquí; se le añade ficha cuando su conjunto de datos esté cerrado.

export type DocumentProfile = {
  id: string;
  label: string;
  match: RegExp;
  // Claves (ya normalizadas) que este tipo de archivo puede publicar.
  allowed: RegExp[];
};

// Cualquier archivo puede aportar bloques nuevos como sección trazable.
const SECTION = /^discoveredSections\.\d+$/;

export const DOCUMENT_PROFILES: DocumentProfile[] = [
  {
    id: "seguridad-semanal",
    label: "Reporte semanal de Seguridad",
    match: /reporte[ _-]*semanal.*seguridad|indicadores[ _-]*de[ _-]*seguridad/i,
    allowed: [
      /^safetyMetrics(?:\.|$)/,
      /^safetyWeeklySeries(?:\.|$)/,
      /^safetyFindings(?:\.|$)/,
      /^safetyFindingTracking(?:\.|$)/,
      SECTION,
    ],
  },
  {
    id: "cubicacion",
    label: "Cubicación",
    // Sólo el libro de la cubicación («Cubicacion_12_Araya_Nov.xlsx»), no un
    // informe o un flujo que la mencione en su nombre.
    match: /^\s*cubicaci[oó]n(?![a-záéíóúñ]).*\.xls[xm]?\b/i,
    allowed: [
      /^buildings\./,
      /^constructionDisciplines\./,
      /^urbanismAreas\./,
      /^urbanismReportAreas\./,
      /^projectSnapshot\.urbanismProgress$/,
      /^monthlyPlan\.\d+\.cubicacionProgress$/,
      /^cubicacionCaratula(?:\.|$)/,
      /^cubicaciones(?:\.|$)/,
      /^projectCertifications(?:\.|$)/,
      SECTION,
    ],
  },
  {
    id: "curva-reprogramada",
    label: "Excel de la curva reprogramada",
    match: /curva.*rep.*gram.*\.xlsx\b/i,
    allowed: [
      /^monthlyPlan\.\d+\.(?:reprogrammed|reprogrammedBuildingsProgress|reprogrammedUrbanismProgress|originalDocumentProgress|actual)$/,
      /^projectSnapshot\.overallProgress$/,
      SECTION,
    ],
  },
  {
    id: "gantt-html",
    label: "Cronograma Gantt en HTML",
    match: /gantt.*\.html?\b/i,
    allowed: [/^ganttSchedules(?:\.|$)/, SECTION],
  },
  {
    id: "flujo-reprogramado",
    label: "Excel del flujo reprogramado",
    match: /flujo.*reprogram.*\.xlsx\b/i,
    allowed: [/^reprogrammedFlow(?:Months|Scopes|Audit)(?:\.|$)/, SECTION],
  },
];

/** Ficha del archivo por su nombre, o null si su tipo aún no tiene ficha. */
export function documentProfileFor(fileName: string | null | undefined): DocumentProfile | null {
  const name = String(fileName ?? "");
  return DOCUMENT_PROFILES.find((profile) => profile.match.test(name)) ?? null;
}

/** ¿Puede este archivo publicar esta clave? Sin ficha, sí. */
export function documentProfileAllowsKey(fileName: string | null | undefined, key: string): boolean {
  const profile = documentProfileFor(fileName);
  return !profile || profile.allowed.some((pattern) => pattern.test(key));
}
