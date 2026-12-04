// Series que acumulan una fila por reporte (la serie semanal de Seguridad).
//
// Cada reporte publica la serie entera tal como la ve, pero la lectura asistida
// a veces devuelve sólo su propia semana: el 04/12/2026 el reporte de la
// semana 23–28/11 dejó la serie con una única fila y el gráfico perdió todas
// las semanas anteriores. Norma del proyecto: «la serie acumula todas las
// semanas; cada reporte sustituye sólo su propia fila». Por eso el valor
// vigente se calcula uniendo las filas de todos los reportes activos: una fila
// por corte, y para un mismo corte gana la publicada después.

export const ACCUMULATING_SERIES_KEYS = ["safetyWeeklySeries"] as const;

export type SeriesCandidate = {
  valueJson: string;
  eventId: number;
  historyId: number;
  // Corte del reporte que publicó la serie: su propia semana.
  cutoff?: string | null;
};

type Row = Record<string, unknown>;

function rowCutoff(row: Row) {
  const value = String(row.cutoff ?? row.endDate ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

// Para una semana manda la fila del reporte de esa misma semana (es su dato
// original); si no la hay, la copia publicada más tarde. Así un reporte que
// arrastra una copia de otra semana no pisa el dato propio de esa semana.
export function mergeAccumulatingSeries(candidates: SeriesCandidate[]): Row[] | undefined {
  const ordered = [...candidates].sort((a, b) => a.eventId - b.eventId || a.historyId - b.historyId);
  const byCutoff = new Map<string, Row>();
  const ownWeek = new Set<string>();
  let any = false;
  for (const candidate of ordered) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate.valueJson);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    any = true;
    for (const row of parsed) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      const cutoff = rowCutoff(row as Row);
      if (!cutoff) continue;
      const own = String(candidate.cutoff ?? "").slice(0, 10) === cutoff;
      // Una copia no pisa la fila original de su semana; dentro de cada tipo
      // manda la publicada después.
      if (ownWeek.has(cutoff) && !own) continue;
      if (own) ownWeek.add(cutoff);
      byCutoff.set(cutoff, row as Row);
    }
  }
  if (!any) return undefined;
  return [...byCutoff.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => row);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Row).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Row)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Comprobación tras publicar una serie acumulativa: la fila de la semana del
 * reporte (o, si no la identifica, todas sus filas) debe estar en la serie
 * vigente. Devuelve el problema o null.
 */
export function accumulatingSeriesIssue(
  update: { valueJson: string; cutoff?: string | null },
  current: unknown,
): string | null {
  let published: unknown;
  try {
    published = JSON.parse(update.valueJson);
  } catch {
    return "el valor publicado no es JSON.";
  }
  if (!Array.isArray(published)) return "el valor publicado no es una serie.";
  if (!Array.isArray(current)) return "la serie vigente no está disponible.";
  const own = String(update.cutoff ?? "").slice(0, 10);
  const rows = published.filter((row): row is Row => Boolean(row) && typeof row === "object" && !Array.isArray(row) && Boolean(rowCutoff(row as Row)));
  const checked = rows.some((row) => rowCutoff(row) === own) ? rows.filter((row) => rowCutoff(row) === own) : rows;
  const byCutoff = new Map(current.filter((row): row is Row => Boolean(row) && typeof row === "object").map((row) => [rowCutoff(row), row]));
  for (const row of checked) {
    const visible = byCutoff.get(rowCutoff(row));
    if (!visible) return `la semana ${rowCutoff(row)} no aparece en la serie vigente.`;
    if (rowCutoff(row) === own && stable(visible) !== stable(row)) return `la semana ${own} no coincide con la publicada.`;
  }
  return null;
}
