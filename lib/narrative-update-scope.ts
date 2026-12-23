import type { LiveDataUpdate } from "./live-data";

const SAFETY_WEEKLY_TEXT_FIELDS = ["week", "startDate", "endDate", "cutoff"] as const;
const SAFETY_WEEKLY_NUMBER_FIELDS = [
  "eventsWeek", "eventsCumulative", "personnel", "hoursWeek", "hoursCumulative",
  "observationsWeek", "observationsCumulative", "meetingsWeek", "meetingsCumulative",
  "inspectionsWeek", "inspectionsCumulative", "openActions",
] as const;

function weeklyNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  // «13,800» (oficina de República Dominicana) o «13.800» (España): miles.
  const text = value.trim().replace(/\s/g, "");
  const thousands = /^\d{1,3}(?:[.,]\d{3})+$/.test(text) ? text.replace(/[.,]/g, "") : text.replace(",", ".");
  const parsed = Number(thousands);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Fila de la serie semanal de Seguridad con la forma exacta del contrato:
 * sólo sus campos, cifras como número y «no consta» como null. La lectura
 * asistida devolvía a veces campos extra o cifras en texto y la fila entera se
 * descartaba por «no encaja en el contrato» (semana 16–21/11/2026).
 */
export function normalizeSafetyWeeklyRow(row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const source = row as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const field of SAFETY_WEEKLY_TEXT_FIELDS) result[field] = String(source[field] ?? "").trim();
  for (const field of SAFETY_WEEKLY_NUMBER_FIELDS) result[field] = weeklyNumber(source[field]);
  return result;
}

/** El área del dato sigue su esquema aunque el informe agrupe varios ámbitos. */
export function prepareNarrativeUpdate(update: LiveDataUpdate): LiveDataUpdate {
  const weekly = update.key === "safetyWeeklySeries" && Array.isArray(update.value)
    ? { value: update.value.map(normalizeSafetyWeeklyRow) as LiveDataUpdate["value"] }
    : /^safetyWeeklySeries\.\d+$/.test(update.key)
      ? { value: normalizeSafetyWeeklyRow(update.value) as LiveDataUpdate["value"] }
      : {};
  return {
    ...update,
    ...weekly,
    key: update.key === "projectSnapshot.cutoff" ? "projectSnapshot.declaredCutoff" : update.key,
    ...(/^projectSnapshot\.(?:declaredCutoff|cutoff)$/.test(update.key) && /^\d{4}-\d{2}-\d{2}$/.test(update.cutoff ?? "") ? { value: update.cutoff! } : {}),
    ...(/^safety(?:Metrics|Findings|FindingTracking|WeeklySeries)(?:\.|$)/.test(update.key) ? { area: "seguridad" } : {}),
  };
}

// ¿Es el Informe Ejecutivo? Por el tipo fuerte detectado en su contenido
// (Fase 3) o, sin huella, por el nombre de siempre. El alcance narrativo
// sigue al documento, no a cómo se haya renombrado el archivo.
function esInformeEjecutivo(sourceName: string, profileIds?: readonly string[] | null) {
  if (profileIds?.length) return profileIds.includes("informe-ejecutivo");
  return /informe[ _-]*ejecutivo.*\.pptx$/i.test(sourceName);
}

/** Un resumen ejecutivo mensual no sustituye la serie de reportes semanales. */
export function complementaryNarrativeUpdateAllowed(
  key: string,
  sourceName: string,
  deterministicKeys: string[],
  profileIds?: readonly string[] | null,
) {
  return !(/^safetyWeeklySeries(?:\.|$)/.test(key) && esInformeEjecutivo(sourceName, profileIds) && deterministicKeys.includes("safetyMetrics"));
}

/** Los totales mensuales se conservan aparte de la fotografía semanal vigente. */
export function executiveSafetySummary(
  updates: LiveDataUpdate[],
  sourceName: string,
  profileIds?: readonly string[] | null,
) {
  if (!esInformeEjecutivo(sourceName, profileIds)) return null;
  const update = updates.find((item) => item.key === "safetyMetrics");
  return update && Array.isArray(update.value) ? { metrics: update.value, cutoff: update.cutoff ?? "" } : null;
}

/**
 * El corte de la obra (projectSnapshot.declaredCutoff) no lo fija un reporte
 * de Seguridad: su fecha es la de su semana. El 04/12/2026 el reporte de la
 * semana 23–28/11 lo movió al 28/11 y el resumen comparó el ejecutado de
 * octubre con el plan de noviembre (desvío −22,4 pp en vez de −7,74).
 */
export function projectCutoffSourceAllowed(
  key: string,
  area: string | null | undefined,
  sourceName: string | null | undefined,
  profileIds?: readonly string[] | null,
) {
  if (key !== "projectSnapshot.declaredCutoff") return true;
  if (String(area ?? "") === "seguridad") return false;
  // Por contenido: un reporte semanal de Seguridad renombrado tampoco fija
  // el corte. Sin huella, el nombre de siempre.
  if (profileIds?.length) return !profileIds.includes("seguridad-semanal");
  return !/seguridad/i.test(String(sourceName ?? ""));
}
