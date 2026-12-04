import type { LiveDataUpdate } from "./live-data";

/** El área del dato sigue su esquema aunque el informe agrupe varios ámbitos. */
export function prepareNarrativeUpdate(update: LiveDataUpdate): LiveDataUpdate {
  return {
    ...update,
    key: update.key === "projectSnapshot.cutoff" ? "projectSnapshot.declaredCutoff" : update.key,
    ...(/^projectSnapshot\.(?:declaredCutoff|cutoff)$/.test(update.key) && /^\d{4}-\d{2}-\d{2}$/.test(update.cutoff ?? "") ? { value: update.cutoff! } : {}),
    ...(/^safety(?:Metrics|Findings|FindingTracking|WeeklySeries)(?:\.|$)/.test(update.key) ? { area: "seguridad" } : {}),
  };
}

/** Un resumen ejecutivo mensual no sustituye la serie de reportes semanales. */
export function complementaryNarrativeUpdateAllowed(key: string, sourceName: string, deterministicKeys: string[]) {
  return !(/^safetyWeeklySeries(?:\.|$)/.test(key) && /informe[ _-]*ejecutivo.*\.pptx$/i.test(sourceName) && deterministicKeys.includes("safetyMetrics"));
}

/** Los totales mensuales se conservan aparte de la fotografía semanal vigente. */
export function executiveSafetySummary(updates: LiveDataUpdate[], sourceName: string) {
  if (!/informe[ _-]*ejecutivo.*\.pptx$/i.test(sourceName)) return null;
  const update = updates.find((item) => item.key === "safetyMetrics");
  return update && Array.isArray(update.value) ? { metrics: update.value, cutoff: update.cutoff ?? "" } : null;
}

/**
 * El corte de la obra (projectSnapshot.declaredCutoff) no lo fija un reporte
 * de Seguridad: su fecha es la de su semana. El 04/12/2026 el reporte de la
 * semana 23–28/11 lo movió al 28/11 y el resumen comparó el ejecutado de
 * octubre con el plan de noviembre (desvío −22,4 pp en vez de −7,74).
 */
export function projectCutoffSourceAllowed(key: string, area: string | null | undefined, sourceName: string | null | undefined) {
  if (key !== "projectSnapshot.declaredCutoff") return true;
  return String(area ?? "") !== "seguridad" && !/seguridad/i.test(String(sourceName ?? ""));
}
