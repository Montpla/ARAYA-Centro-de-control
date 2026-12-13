// Ficha de cada tipo de archivo que la oficina sube de forma recurrente:
// cómo se reconoce y QUÉ DATOS PUEDE ESCRIBIR. Un archivo no publica nada
// fuera de su ficha, lo lea un lector fijo o la lectura asistida.
//
// Fase 3: el reconocimiento manda por CONTENIDO (huella de
// lib/document-fingerprint.ts, con las anclas de cada lector); el `match`
// por nombre de cada ficha es el fallback cuando no hay señal fuerte y
// para el histórico ya publicado sin huella guardada. Un archivo
// multipropósito lleva la unión de las fichas detectadas.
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
// Un tipo de archivo sin ficha no se restringe aquí; se le añade ficha cuando
// su conjunto de datos esté cerrado. Para cerrarlo: `comprobar-cargas.yml` con
// `detalle=claves` lista lo que cada archivo ha publicado en producción.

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
    id: "informe-ejecutivo",
    label: "Informe Ejecutivo",
    // En cualquier formato: el .pptx lo lee el lector fijo
    // (lib/executive-report.ts) y un PDF del mismo informe, la lectura asistida.
    match: /informe[ _-]*ejecutivo/i,
    allowed: [
      /^projectSnapshot\.(?:declaredCutoff|overallProgress|plannedProgress|urbanismProgress|activeBuildingsProgress|cubicacionesMeasured|deviationDays|deviationPoints|currency|lastUpdated)$/,
      /^buildings\.[^.]+\.(?:progress|constructionDisciplines(?:\.[^.]+\.progress)?|phases\.[^.]+\.progress)$/,
      /^constructionDisciplines(?:\.|$)/,
      /^urbanismAreas\.[^.]+\.progress$/,
      /^urbanismReportAreas(?:\.|$)/,
      /^monthlyPlan\.\d+\.(?:planned|actual|reprogrammed)$/,
      /^reprogrammedFlowMonths\.\d+\.(?:currentDop|originalDop)$/,
      // Seguridad del mes (la carga la convierte en sección mensual) y ventas.
      /^safetyMetrics(?:\.|$)/,
      /^safetyFindings(?:\.|$)/,
      /^structuralDelay(?:\.|$)/,
      /^juneReport\.(?:sales|contracts)\./,
      SECTION,
    ],
  },
  {
    id: "excel-maestro",
    label: "Excel maestro de gráficos",
    // «01 GRAFICOS ARAYA FASE II COMPLETO MODIFICADO <MES>.xlsx» (o su .xls).
    match: /graficos[ _-]*araya.*\.xls[xm]?\b/i,
    allowed: [
      /^monthlyPlan$/,
      /^monthlyPlan\.\d+\.(?:planned|actual)$/,
      /^cubicaciones(?:\.|$)/,
      /^projectSnapshot\.(?:cubicacionesAccounting|cubicacionesMeasured)$/,
      SECTION,
    ],
  },
  {
    id: "plan-project",
    label: "Plan de Project",
    // El .mpp y su conversión («… (convertido de MPP).xml»). Un .xml suelto
    // puede ser una plantilla de clave y valor y no lleva ficha.
    match: /\.mpp\b|convertido de mpp/i,
    allowed: [
      /^buildings\.[^.]+\.progress$/,
      /^buildings\.[^.]+\.phases\.[^.]+\.progress$/,
      /^urbanismReportAreas\.[^.]+\.progress$/,
      /^projectSnapshot\.(?:forecastFinish|scheduleProgress)$/,
      SECTION,
    ],
  },
  {
    id: "flujo-reprogramado",
    label: "Excel del flujo reprogramado",
    match: /flujo.*reprogram.*\.xlsx\b/i,
    allowed: [/^reprogrammedFlow(?:Months|Scopes|Audit)(?:\.|$)/, SECTION],
  },
];

/** Ficha del archivo por su nombre (fallback), o null si no tiene ficha. */
export function documentProfileFor(fileName: string | null | undefined): DocumentProfile | null {
  const name = String(fileName ?? "");
  return DOCUMENT_PROFILES.find((profile) => profile.match.test(name)) ?? null;
}

/**
 * ¿Puede este archivo publicar esta clave según su nombre? Sin ficha, sí.
 * La carga usa la huella de contenido (documentProfilesAllowKey); esto
 * queda para scripts y diagnósticos que sólo tienen el nombre.
 */
export function documentProfileAllowsKey(fileName: string | null | undefined, key: string): boolean {
  const profile = documentProfileFor(fileName);
  return !profile || profile.allowed.some((pattern) => pattern.test(key));
}
