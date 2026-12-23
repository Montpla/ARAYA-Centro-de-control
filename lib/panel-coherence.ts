// ¿Queda el panel coherente después de una carga? La verificación de cada
// archivo (lib/upload-verification.ts) mira si el archivo entró bien; esto mira
// si los números que pinta el Centro de Control cuadran entre sí.
//
// Identidades reales, no tautologías: el avance y el plan que pinta el
// resumen se derivan del último punto de la Curva S (lib/spatial-live-data),
// así que compararlos entre sí siempre cuadra y no prueba nada. En su lugar
// se contrasta lo publicado por cada fuente en las claves vivas crudas
// (projectSnapshot.* frente a la curva), la identidad aritmética del desvío,
// la monotonía de la serie, la media de edificios empezados frente a su KPI
// publicado, la media de apartamentos frente al avance de su edificio y el
// urbanismo del resumen frente al del plano. Si una clave cruda no existe,
// ese chequeo se omite: no se sustituye por comparar un derivado consigo
// mismo.
//
// Función pura: recibe lo que sirve producción (/api/control-room y
// /api/live-data) y devuelve comprobaciones con el mismo formato que la
// verificación. Sólo porcentajes y fechas, nunca importes.

import { mesDeEtiquetaCurva } from "./auditoria-valores.ts";

export type CoherenceSeverity = "ok" | "aviso" | "anomalia";
export type CoherenceCheck = { id: string; severity: CoherenceSeverity; detail: string };

export type CoherenceInput = {
  cutoff: string;
  planning: {
    physicalActual?: number | null;
    kpiPlan?: number | null;
    kpiDeviationPoints?: number | null;
    curveActualAtCutoff?: number | null;
    curvePlanAtCutoff?: number | null;
    curveCutoffLabel?: string | null;
    // El último ejecutado es una estimación con la cubicación (decisión del
    // dueño del 04/12/2026) hasta que llegue el Excel de la curva del mes.
    curveActualProvisional?: boolean | null;
    curveSeries?: Array<{
      month?: unknown;
      actual?: number | null;
      planned?: number | null;
    }> | null;
  };
  liveValues: Record<string, unknown>;
  buildings: Array<{
    name?: unknown;
    progress?: unknown;
    units?: Array<{ progress?: unknown; alignedProgress?: unknown }> | null;
  }>;
};

const TOLERANCE_POINTS = 0.5;
const asNumber = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const pct = (value: number) => `${Math.round(value * 100) / 100}%`;

export function evaluatePanelCoherence(input: CoherenceInput): CoherenceCheck[] {
  const checks: CoherenceCheck[] = [];
  const { planning, liveValues } = input;

  const publishedActual = asNumber(liveValues["projectSnapshot.overallProgress"]);
  const curveActual = asNumber(planning.curveActualAtCutoff);
  // Con el mes provisional es lo esperado que no coincidan: el publicado es el
  // último oficial. Lo que falta es un documento, y se avisa más abajo.
  const provisional = planning.curveActualProvisional === true;
  if (!provisional && publishedActual !== null && curveActual !== null && Math.abs(publishedActual - curveActual) > TOLERANCE_POINTS) {
    checks.push({
      id: "curva_vs_resumen",
      severity: "anomalia",
      detail: `El avance publicado en el snapshot es ${pct(publishedActual)} pero el último punto de la Curva S es ${pct(curveActual)}: dos fuentes del mismo dato no coinciden.`,
    });
  }

  const publishedPlan = asNumber(liveValues["projectSnapshot.plannedProgress"]);
  const curvePlan = asNumber(planning.curvePlanAtCutoff);
  if (publishedPlan !== null && curvePlan !== null && Math.abs(publishedPlan - curvePlan) > TOLERANCE_POINTS) {
    checks.push({
      id: "plan_vs_curva",
      severity: "aviso",
      detail: `El plan publicado en el snapshot (${pct(publishedPlan)}) no coincide con el de la Curva S en el corte (${pct(curvePlan)}).`,
    });
  }

  const actual = asNumber(planning.physicalActual);
  const plan = asNumber(planning.kpiPlan);
  const deviation = asNumber(planning.kpiDeviationPoints);
  if (actual !== null && plan !== null && deviation !== null && Math.abs(deviation - (actual - plan)) > 0.11) {
    checks.push({
      id: "desvio_identidad",
      severity: "anomalia",
      detail: `El desvío mostrado (${pct(deviation)} pp) no es ejecutado menos plan (${pct(actual)} − ${pct(plan)}).`,
    });
  }

  const cutoffMonth = /^\d{4}-\d{2}/.test(String(input.cutoff ?? ""))
    ? String(input.cutoff).slice(0, 7)
    : mesDeEtiquetaCurva(input.cutoff, input.cutoff);
  const curveMonth = mesDeEtiquetaCurva(planning.curveCutoffLabel, input.cutoff);
  if (provisional && curveMonth) {
    checks.push({
      id: "curva_atrasada",
      severity: "aviso",
      detail: `El ejecutado de la Curva S es provisional y el corte vigente es ${curveMonth}: falta subir el Excel de la curva reprogramada de ese mes, que fija el ejecutado.`,
    });
  } else if (cutoffMonth && curveMonth && curveMonth < cutoffMonth) {
    checks.push({
      id: "curva_atrasada",
      severity: "aviso",
      detail: `La Curva S se quedó en ${curveMonth} («${String(planning.curveCutoffLabel)}») y el corte vigente es ${cutoffMonth}: falta subir el Excel de la curva reprogramada de ese mes, que fija el ejecutado.`,
    });
  }

  const series = Array.isArray(planning.curveSeries) ? planning.curveSeries : [];
  let previousActual: number | null = null;
  let previousPlanned: number | null = null;
  for (const point of series) {
    const pointActual = asNumber(point?.actual);
    const pointPlanned = asNumber(point?.planned);
    const label = String(point?.month ?? "sin etiqueta");
    if (pointActual !== null && (pointActual < 0 || pointActual > 100)) {
      checks.push({ id: "curva_fuera_de_rango", severity: "anomalia", detail: `El ejecutado de la Curva S en «${label}» (${pct(pointActual)}) está fuera de 0–100 %.` });
    }
    if (pointActual !== null && previousActual !== null && pointActual < previousActual - 0.01) {
      checks.push({ id: "curva_no_monotona", severity: "anomalia", detail: `El ejecutado acumulado de la Curva S baja en «${label}»: de ${pct(previousActual)} a ${pct(pointActual)}.` });
    }
    if (pointPlanned !== null && previousPlanned !== null && pointPlanned < previousPlanned - 0.01) {
      checks.push({ id: "curva_no_monotona", severity: "aviso", detail: `El plan acumulado de la Curva S baja en «${label}»: de ${pct(previousPlanned)} a ${pct(pointPlanned)}.` });
    }
    if (pointActual !== null) previousActual = pointActual;
    if (pointPlanned !== null) previousPlanned = pointPlanned;
  }

  const invalid: string[] = [];
  input.buildings.forEach((building, index) => {
    const value = asNumber(building?.progress);
    if (value === null || value < 0 || value > 100) invalid.push(String(building?.name ?? `buildings.${index}`));
  });
  if (invalid.length) {
    checks.push({
      id: "edificios_sin_avance",
      severity: "anomalia",
      detail: `${invalid.length} edificio(s) sin avance válido (no se pueden colorear): ${invalid.slice(0, 6).join(", ")}${invalid.length > 6 ? " …" : ""}.`,
    });
  }

  const started = input.buildings
    .map((building) => asNumber(building?.progress))
    .filter((value): value is number => value !== null && value > 0);
  const publishedActive = asNumber(liveValues["projectSnapshot.activeBuildingsProgress"]);
  if (started.length && publishedActive !== null) {
    const mean = started.reduce((sum, value) => sum + value, 0) / started.length;
    if (Math.abs(mean - publishedActive) > TOLERANCE_POINTS) {
      checks.push({
        id: "edificios_empezados_vs_kpi",
        severity: "aviso",
        detail: `La media de los ${started.length} edificios empezados es ${pct(mean)} pero el KPI publicado de edificios en marcha es ${pct(publishedActive)}.`,
      });
    }
  }

  const mismatched: string[] = [];
  input.buildings.forEach((building, index) => {
    const target = asNumber(building?.progress);
    const units = Array.isArray(building?.units) ? building.units : [];
    if (target === null || !units.length) return;
    const shown = units
      .map((unit) => asNumber(unit?.alignedProgress) ?? asNumber(unit?.progress))
      .filter((value): value is number => value !== null);
    if (shown.length !== units.length) return;
    const mean = shown.reduce((sum, value) => sum + value, 0) / shown.length;
    if (Math.abs(mean - target) > TOLERANCE_POINTS) {
      mismatched.push(`${String(building?.name ?? `buildings.${index}`)}: edificio ${pct(target)} frente a apartamentos ${pct(mean)}`);
    }
  });
  if (mismatched.length) {
    checks.push({
      id: "apartamentos_vs_edificio",
      severity: "anomalia",
      detail: `El avance de los apartamentos no coincide con el de su edificio en ${mismatched.length} edificio(s): ${mismatched.slice(0, 6).join("; ")}${mismatched.length > 6 ? " …" : ""}.`,
    });
  }

  const overall = asNumber(liveValues["projectSnapshot.overallProgress"]);
  if (overall !== null && (overall < 0 || overall > 100)) {
    checks.push({ id: "avance_fuera_de_rango", severity: "anomalia", detail: `El avance físico total (${pct(overall)}) está fuera de 0–100 %.` });
  }

  const urbanismMap = asNumber(liveValues["urbanismAreas.0.progress"]);
  const urbanismSummary = asNumber(liveValues["projectSnapshot.urbanismProgress"]);
  if (urbanismMap !== null && urbanismSummary !== null && Math.abs(urbanismMap - urbanismSummary) > TOLERANCE_POINTS) {
    checks.push({
      id: "urbanismo_vs_plano",
      severity: "aviso",
      detail: `El urbanismo del resumen (${pct(urbanismSummary)}) no coincide con el del plano (${pct(urbanismMap)}).`,
    });
  }

  return checks;
}
