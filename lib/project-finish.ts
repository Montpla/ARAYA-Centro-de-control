/**
 * Fecha de fin del proyecto: una sola fecha y una desviación calculada.
 *
 * Auditoría 13/12/2026 (bloque 2): Resumen/Planificación mostraban fin
 * previsto 06/07/2027 con «+3 días» frente a la base 31/05/2027 (en
 * realidad +36 días naturales), mientras Cronología y el paquete
 * «Remates y limpieza» daban 07/06/2027 con «+7 días». Las tres piezas
 * venían de sitios distintos y ninguna se calculaba desde las otras:
 *
 * - `projectSnapshot.forecastFinish` lo publica el lector de Project
 *   (lib/project-xml.ts) como la fecha de fin más tardía del plan, en ISO.
 * - `projectSnapshot.deviationDays` lo podía publicar el Informe
 *   Ejecutivo como un número suelto, sin relación con las dos fechas.
 * - La cronología y los paquetes son la base documental integrada
 *   (julio de 2026): el MPP de aquel corte proyectaba 07/06/2027 y el
 *   lector de Project no actualiza paquetes ni eventos al subir un plan
 *   nuevo, así que esas pantallas se quedaron en la foto antigua.
 *
 * DUDA DOCUMENTADA (no resuelta inventando): con el código y la base
 * integrada no se puede decidir si el fin real es 07/06/2027 o
 * 06/07/2027; parece una transposición día/mes, pero también consta en
 * HANDOFF.md que en producción (19/11/2026) el fin previsto ya era
 * 06/07/2027, lo que encaja con un plan posterior que retrasa el fin un
 * mes. La fecha que manda es la viva del plan de Project
 * (`forecastFinish`): es la única que se actualiza sola con cada MPP.
 * Si la oficina confirma que el plan dice 07/06/2027, basta subir el
 * MPP correcto (o corregir ese dato vivo) y todas las pantallas seguirán
 * a la misma fecha, porque ya ninguna guarda su propia copia.
 *
 * Reglas que fija este módulo:
 * 1. La desviación en días SIEMPRE se calcula desde base y prevista
 *    (días naturales), nunca se lee un número escrito a mano cuando las
 *    dos fechas son interpretables.
 * 2. Cronología (eventos de fin base/previsto) y el paquete final se
 *    derivan de la misma fecha viva: «Remates y limpieza» cierra el
 *    cronograma, así que su fin es el fin del proyecto, no una copia
 *    propia que pueda quedarse en la foto antigua (07/06/2027).
 */

export type ProjectFinishInput = {
  forecastFinish?: string | null;
  baselineFinish?: string | null;
  deviationDays?: number | null;
};

export type ProjectFinish = {
  /** Fin previsto para mostrar (DD/MM/AAAA si la fecha es interpretable). */
  forecastFinish: string;
  /** Fin de línea base para mostrar (DD/MM/AAAA si es interpretable). */
  baselineFinish: string;
  /** Desviación en días naturales, calculada desde las dos fechas. */
  deviationDays: number;
  /** true si la desviación salió de las fechas y no del número guardado. */
  deviationCalculated: boolean;
};

export type WorkPackageLike = {
  name: string;
  finish: string;
  baselineFinish: string;
  deviationDays: number;
  [key: string]: unknown;
};

const DAY_MS = 86_400_000;

/**
 * Interpreta una fecha del proyecto en ISO (`2027-06-07`, con o sin hora)
 * o en formato español (`07/06/2027`). Devuelve milisegundos UTC del día
 * o null si no es una fecha real (p. ej. 31/02/2027).
 */
export function parseProjectDate(value: string | null | undefined): number | null {
  const text = String(value ?? "").trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/);
  const spanish = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  let year: number;
  let month: number;
  let day: number;
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (spanish) {
    day = Number(spanish[1]);
    month = Number(spanish[2]);
    year = Number(spanish[3]);
  } else {
    return null;
  }
  const parsed = Date.UTC(year, month - 1, day);
  const check = new Date(parsed);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return parsed;
}

/** Presenta una fecha interpretable como DD/MM/AAAA; si no, la deja tal cual. */
export function projectFinishDateForDisplay(value: string | null | undefined): string {
  const parsed = parseProjectDate(value);
  if (parsed === null) return String(value ?? "");
  const date = new Date(parsed);
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getUTCFullYear()}`;
}

/**
 * Desviación en días naturales entre línea base y previsión.
 * Positiva si la previsión termina después de la base. Null si alguna
 * fecha no es interpretable.
 */
export function deviationDaysBetween(
  baselineFinish: string | null | undefined,
  forecastFinish: string | null | undefined,
): number | null {
  const baseline = parseProjectDate(baselineFinish);
  const forecast = parseProjectDate(forecastFinish);
  if (baseline === null || forecast === null) return null;
  return Math.round((forecast - baseline) / DAY_MS);
}

/**
 * Resuelve la fecha de fin que deben mostrar TODAS las pantallas.
 * La desviación se calcula desde las fechas; el número guardado sólo se
 * usa como último recurso si alguna fecha no se puede interpretar
 * (p. ej. «Pendiente de programar»), para no inventar un cero.
 */
export function resolveProjectFinish(input: ProjectFinishInput): ProjectFinish {
  const calculated = deviationDaysBetween(input.baselineFinish, input.forecastFinish);
  return {
    forecastFinish: projectFinishDateForDisplay(input.forecastFinish),
    baselineFinish: projectFinishDateForDisplay(input.baselineFinish),
    deviationDays: calculated ?? (typeof input.deviationDays === "number" && Number.isFinite(input.deviationDays)
      ? input.deviationDays
      : 0),
    deviationCalculated: calculated !== null,
  };
}

/**
 * true si una fecha es la transposición día/mes de la otra
 * (07/06/2027 frente a 06/07/2027): mismo año, día y mes cruzados.
 */
export function isDayMonthTransposition(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = parseProjectDate(left);
  const b = parseProjectDate(right);
  if (a === null || b === null || a === b) return false;
  const dateA = new Date(a);
  const dateB = new Date(b);
  return (
    dateA.getUTCFullYear() === dateB.getUTCFullYear() &&
    dateA.getUTCDate() === dateB.getUTCMonth() + 1 &&
    dateA.getUTCMonth() + 1 === dateB.getUTCDate()
  );
}

/**
 * Paquetes con la desviación recalculada desde sus propias fechas.
 * Además, el paquete que cierra el cronograma («Remates…») se alinea
 * siempre con la fecha viva del proyecto: su fin guardado es la foto
 * de la base integrada (el lector de Project no actualiza paquetes al
 * subir un plan nuevo) y mostrar las dos fechas a la vez fue el
 * síntoma de la auditoría. El resto de paquetes conserva su fin.
 */
export function reconcileWorkPackagesWithProjectFinish<T extends WorkPackageLike>(
  packages: readonly T[],
  project: ProjectFinishInput,
): T[] {
  const finish = resolveProjectFinish(project);
  return packages.map((item) => {
    const isClosingPackage = /remates/i.test(item.name);
    const nextFinish = isClosingPackage
      ? finish.forecastFinish
      : projectFinishDateForDisplay(item.finish);
    const nextBaseline = isClosingPackage
      ? finish.baselineFinish
      : projectFinishDateForDisplay(item.baselineFinish);
    const deviation = deviationDaysBetween(nextBaseline, nextFinish);
    if (
      nextFinish === item.finish &&
      nextBaseline === item.baselineFinish &&
      (deviation === null || deviation === item.deviationDays)
    ) {
      return item;
    }
    return {
      ...item,
      finish: nextFinish,
      baselineFinish: nextBaseline,
      deviationDays: deviation ?? item.deviationDays,
    };
  });
}

export type TimelineEventLike = {
  id: string;
  date: string;
  time: string;
  detail: string;
  [key: string]: unknown;
};

const MONTH_LABELS = [
  "ene", "feb", "mar", "abr", "may", "jun",
  "jul", "ago", "sep", "oct", "nov", "dic",
] as const;

function timelineDateLabel(value: string): { date: string; time: string } | null {
  const parsed = parseProjectDate(value);
  if (parsed === null) return null;
  const date = new Date(parsed);
  return {
    date: `${String(date.getUTCDate()).padStart(2, "0")} ${MONTH_LABELS[date.getUTCMonth()]}`,
    time: String(date.getUTCFullYear()),
  };
}

/**
 * Eventos de cronología de fin base/previsto derivados de la fecha viva
 * del proyecto, para que Cronología no conserve la foto de la base
 * integrada cuando el plan se mueve. El resto de eventos (cortes
 * históricos) no se toca: son trazabilidad, no previsión vigente.
 */
export function reconcileTimelineWithProjectFinish<T extends TimelineEventLike>(
  timeline: readonly T[],
  project: ProjectFinishInput,
): T[] {
  const finish = resolveProjectFinish(project);
  const forecastLabel = timelineDateLabel(finish.forecastFinish);
  const baselineLabel = timelineDateLabel(finish.baselineFinish);
  return timeline.map((event) => {
    if (event.id === "evt-forecast" && forecastLabel) {
      return {
        ...event,
        date: forecastLabel.date,
        time: forecastLabel.time,
        detail: `Fin previsto vigente ${finish.forecastFinish} (${finish.deviationDays >= 0 ? "+" : ""}${finish.deviationDays} días frente a la línea base ${finish.baselineFinish}). Remates y limpieza figuran en camino crítico y cierran el cronograma.`,
      };
    }
    if (event.id === "evt-baseline" && baselineLabel) {
      return {
        ...event,
        date: baselineLabel.date,
        time: baselineLabel.time,
        detail: `La previsión vigente (${finish.forecastFinish}) termina ${finish.deviationDays} días naturales ${finish.deviationDays >= 0 ? "después" : "antes"} de esta fecha.`,
      };
    }
    return event;
  });
}
