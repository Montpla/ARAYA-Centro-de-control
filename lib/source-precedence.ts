// Reglas de prioridad entre fuentes: qué documento manda cuando dos dicen
// cosas distintas del mismo dato. Son decisiones del dueño del proyecto; la
// versión legible y completa está en .github/claude/reglas-de-prioridad.md, y
// cada regla nueva que él decida se añade allí y, si se puede aplicar sola,
// aquí.
//
// Hoy se aplica al avance físico (edificios, oficios, urbanismo, avance total y
// el ejecutado de la Curva S): "deben mandar los edificios y la cubicación".
// Un documento de menos prioridad no pisa lo que ya fijó uno de más prioridad
// para el mismo periodo (el Informe Ejecutivo de octubre dejó Carpintería al
// 96,2 % por encima de la cubicación); sí puede adelantar un periodo nuevo,
// que la siguiente cubicación corregirá.
//
// Fase 3: la prioridad se decide por el TIPO DETECTADO por contenido
// (lib/document-fingerprint.ts) cuando hay señal fuerte; el nombre sólo es
// el fallback para lo ya publicado sin huella guardada y para los tipos sin
// ancla fuerte (ver docs/fase3-reglas-por-confirmar.md). Los rangos son los
// mismos de siempre: cubicación 40 > avance 30 > Project 20 > informe 10;
// el ejecutado de la curva, 50 para el Excel de la curva; planificación y
// flujo, 40 frente a 10 del informe.

type SourceRule = { pattern: RegExp; rank: number; label: string };

const PHYSICAL_PROGRESS_SOURCES: SourceRule[] = [
  { pattern: /cubicaci[oó]n/i, rank: 40, label: "Cubicación" },
  { pattern: /avance[ _-]*(de[ _-]*)?(edificios?|urbanismo)/i, rank: 30, label: "Excel de avance de edificios o urbanismo" },
  { pattern: /convertido de mpp|\.mpp\b|\.xml\b/i, rank: 20, label: "Plan de Project" },
  { pattern: /informe[ _-]*ejecutivo|\.pptx?\b/i, rank: 10, label: "Informe Ejecutivo o presentación" },
];

// Los mismos rangos, por id de tipo detectado.
const PHYSICAL_PROGRESS_PROFILE_RANKS: Record<string, number> = {
  "cubicacion": 40,
  "avance-edificios": 30,
  "plan-project": 20,
  "informe-ejecutivo": 10,
};
const PROFILE_LABELS: Record<string, string> = {
  "cubicacion": "Cubicación",
  "avance-edificios": "Excel de avance de edificios o urbanismo",
  "plan-project": "Plan de Project",
  "informe-ejecutivo": "Informe Ejecutivo o presentación",
  "curva-reprogramada": "Excel de la curva reprogramada",
  "excel-maestro": "Excel maestro de gráficos",
  "flujo-reprogramado": "Excel del flujo reprogramado",
  "seguridad-semanal": "Reporte semanal de Seguridad",
  "gantt-html": "Cronograma Gantt en HTML",
};

export const PHYSICAL_PROGRESS_KEY = /^(buildings\.[^.]+\.(progress|constructionDisciplines(?:\.\d+\.progress)?)|buildings\.[^.]+\.units\.[^.]+\.(progress|disciplines\.[^.]+)|constructionDisciplines\.[^.]+\.progress|urbanismAreas\.[^.]+\.progress|urbanismReportAreas\.[^.]+(?:\.progress)?|projectSnapshot\.(overallProgress|urbanismProgress|activeBuildingsProgress)|monthlyPlan\.\d+\.actual)$/;

// Decisión de la oficina de obra, trasladada por el dueño (25/11/2026): el
// ejecutado de la Curva S —y con él el avance global del resumen— sale del
// Excel de la curva («EJECUTADOS MES …»), no de la cubicación. La cubicación
// sigue mandando en edificios, oficios y urbanismo.
export const CURVE_ACTUAL_KEY = /^(monthlyPlan\.\d+\.actual|projectSnapshot\.overallProgress)$/;
const CURVE_FILE = /curva.*rep.*gram.*\.xlsx\b/i;

/**
 * Prioridad de un documento para el avance físico (0 si no tiene regla).
 * Con `key`, aplica además las excepciones por dato (el ejecutado de la curva).
 * Con `profileIds` (tipos fuertes detectados por contenido, o el tipo del
 * que salió esta clave en un archivo multipropósito) manda el contenido y
 * el nombre no se mira.
 */
export function physicalProgressRank(sourceName: string, key?: string, profileIds?: readonly string[] | null) {
  if (profileIds?.length) {
    if (key && CURVE_ACTUAL_KEY.test(key) && profileIds.includes("curva-reprogramada")) return 50;
    return Math.max(0, ...profileIds.map((id) => PHYSICAL_PROGRESS_PROFILE_RANKS[id] ?? 0));
  }
  const name = String(sourceName ?? "");
  if (key && CURVE_ACTUAL_KEY.test(key) && CURVE_FILE.test(name)) return 50;
  return PHYSICAL_PROGRESS_SOURCES.find((rule) => rule.pattern.test(name))?.rank ?? 0;
}

export function physicalProgressSourceLabel(sourceName: string, profileIds?: readonly string[] | null) {
  if (profileIds?.length) {
    const best = [...profileIds].sort((a, b) =>
      (PHYSICAL_PROGRESS_PROFILE_RANKS[b] ?? 0) - (PHYSICAL_PROGRESS_PROFILE_RANKS[a] ?? 0))[0];
    if (best && PROFILE_LABELS[best]) return PROFILE_LABELS[best];
  }
  const name = String(sourceName ?? "");
  return PHYSICAL_PROGRESS_SOURCES.find((rule) => rule.pattern.test(name))?.label ?? "otro documento";
}

const month = (cutoff: string) => String(cutoff ?? "").slice(0, 7);
const PLANNING_CURVE_KEY = /^monthlyPlan\.\d+\.(planned|reprogrammed|originalDocumentProgress|reprogrammedBuildingsProgress|reprogrammedUrbanismProgress)$/;
const FINANCIAL_FLOW_KEY = /^reprogrammedFlow(?:Months|Scopes|Audit)(?:\.|$)/;
const financialFlowRank = (source: string, profileIds?: readonly string[] | null) =>
  profileIds?.length
    ? profileIds.includes("flujo-reprogramado") ? 40 : profileIds.includes("informe-ejecutivo") ? 10 : 0
    : /flujo.*reprogram.*\.xlsx\b/i.test(source) ? 40 : /\.pptx?\b/i.test(source) ? 10 : 0;
const masterCurve = /graficos[ _-]*araya|plan[ _-]*operativo/i;
function planningRank(source: string, key: string, profileIds?: readonly string[] | null) {
  if (profileIds?.length) {
    if (/\.planned$/.test(key) && profileIds.includes("excel-maestro")) return 40;
    if (!/\.planned$/.test(key) && profileIds.includes("curva-reprogramada")) return 40;
    return profileIds.includes("informe-ejecutivo") ? 10 : 0;
  }
  if (/\.planned$/.test(key) && masterCurve.test(source) && /\.xlsx\b/i.test(source)) return 40;
  if (!/\.planned$/.test(key) && /curva.*rep.*gram.*\.xlsx\b/i.test(source)) return 40;
  return /\.pptx?\b|informe[ _-]*ejecutivo/i.test(source) ? 10 : 0;
}

/**
 * ¿Debe apartarse este dato porque una fuente con más prioridad ya fijó la
 * misma clave para el mismo periodo (o uno posterior)?
 *
 * `incomingProfiles` / `liveProfiles`: tipos fuertes detectados por
 * contenido de cada fuente (en la entrante, el tipo del que salió esta
 * clave si el lector lo etiquetó). Sin perfiles se usa el nombre, como
 * hasta ahora: es el fallback del histórico ya publicado sin huella.
 */
export function blockedByHigherPrioritySource(input: {
  key: string;
  incomingSource: string;
  incomingCutoff: string;
  incomingProfiles?: readonly string[] | null;
  liveSource?: string | null;
  liveCutoff?: string | null;
  liveProfiles?: readonly string[] | null;
}) {
  // La cubicación nunca fija el ejecutado de la Curva S ni el avance global,
  // tampoco en un mes nuevo: lo fija el Excel de la curva (norma de la
  // oficina, 25/11/2026). Cubre también lecturas asistidas de una cubicación.
  // En un archivo multipropósito cubicación + curva, el ejecutado que salió
  // de la curva sí entra: su etiqueta es la de la curva, no la cubicación.
  if (CURVE_ACTUAL_KEY.test(input.key)) {
    if (input.incomingProfiles?.length) {
      if (input.incomingProfiles.includes("cubicacion") &&
        !input.incomingProfiles.includes("curva-reprogramada")) return true;
    } else if (/cubicaci[oó]n/i.test(String(input.incomingSource ?? ""))) {
      return true;
    }
  }
  const planning = PLANNING_CURVE_KEY.test(input.key);
  const financialFlow = FINANCIAL_FLOW_KEY.test(input.key);
  if (!PHYSICAL_PROGRESS_KEY.test(input.key) && !planning && !financialFlow) return false;
  const liveSource = String(input.liveSource ?? "");
  if (!liveSource || liveSource === input.incomingSource) return false;
  const liveRank = financialFlow ? financialFlowRank(liveSource, input.liveProfiles) : planning ? planningRank(liveSource, input.key, input.liveProfiles) : physicalProgressRank(liveSource, input.key, input.liveProfiles);
  const incomingRank = financialFlow ? financialFlowRank(input.incomingSource, input.incomingProfiles) : planning ? planningRank(input.incomingSource, input.key, input.incomingProfiles) : physicalProgressRank(input.incomingSource, input.key, input.incomingProfiles);
  if (liveRank <= incomingRank) return false;
  // La serie «Original» de un informe no sustituye la línea base operativa
  // del Excel maestro, aunque el informe se publique en un mes posterior.
  if (planning && /\.planned$/.test(input.key) && liveRank === 40) return true;
  const incomingMonth = month(input.incomingCutoff);
  const liveMonth = month(input.liveCutoff ?? "");
  // Un periodo nuevo sí entra aunque venga de una fuente de menos prioridad.
  if (/^\d{4}-\d{2}$/.test(incomingMonth) && /^\d{4}-\d{2}$/.test(liveMonth) && incomingMonth > liveMonth) return false;
  return true;
}
