export type MonthlyActualPoint = {
  actual: number | null;
};

export type ProvisionalCurvePoint = MonthlyActualPoint & {
  // Total ponderado de la cubicación de ese mes (sólo referencia).
  cubicacionProgress?: number | null;
  // true cuando «actual» es una estimación y no el dato del Excel de la curva.
  actualProvisional?: boolean;
};

export type MonthlyCurvePoint = MonthlyActualPoint & {
  planned: number;
};

export type DeclaredPhysicalCutoff = {
  declaredCutoff?: string | null;
  overallProgress?: number | null;
  plannedProgress?: number | null;
};

function finitePercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Plan vigente en un mes de la Curva S: el reprogramado si ese mes lo tiene y,
 * si no, el Plan Operativo original.
 *
 * Desde la reprogramación de septiembre de 2026 el Informe Ejecutivo mide el
 * desvío oficial contra el plan reprogramado (octubre: 32,06 % frente a
 * 39,8 %, −7,7 pp) y cita aparte el desvío contra el original (−25,4 pp). La
 * cabecera del panel muestra el oficial; la Curva S dibuja los dos planes.
 */
export function currentPlannedProgress(point: { planned: number; reprogrammed?: number | null }) {
  return finitePercent(point.reprogrammed) ? point.reprogrammed : point.planned;
}

/** Índice del calendario de la Curva S (junio 2025 = 0) para una fecha ISO. */
export function curveMonthIndex(date: string | null | undefined): number | null {
  const match = /^(\d{4})-(\d{2})/.exec(date ?? "");
  if (!match) return null;
  const index = (Number(match[1]) - 2025) * 12 + (Number(match[2]) - 6);
  return index >= 0 ? index : null;
}

/**
 * Ancla en la Curva S el avance físico que declara un informe cuyo corte es
 * posterior al último "Ejecutado Real" de la curva.
 *
 * El Excel maestro no llega todos los meses, pero el Informe Ejecutivo sí. Sin
 * esto, el resumen seguía mostrando el último mes del Excel (p. ej. agosto)
 * bajo la etiqueta del corte nuevo (octubre), aunque el informe ya estuviera
 * publicado. Sólo se ancla el ejecutado del mes del corte; el plan de ese mes
 * sigue siendo el del Plan Operativo (ver el comentario del cuerpo).
 *
 * No se ancla nada si el corte no es posterior al último ejecutado (el Excel
 * del mes manda) ni si el valor declarado retrocede respecto al acumulado ya
 * medido. Muta la lista, como clearTrailingMonthlyActualPlaceholders.
 */
export function anchorDeclaredCutoff<T extends MonthlyCurvePoint>(
  points: T[],
  declared: DeclaredPhysicalCutoff,
): boolean {
  let lastActualIndex = -1;
  for (let index = 0; index < points.length; index += 1) {
    if (points[index].actual !== null) lastActualIndex = index;
  }
  const index = curveMonthIndex(declared.declaredCutoff);
  const actual = declared.overallProgress;
  if (index === null || index <= lastActualIndex || index >= points.length) return false;
  if (!finitePercent(actual) || actual <= 0) return false;
  const lastActual = lastActualIndex >= 0 ? points[lastActualIndex].actual : null;
  if (finitePercent(lastActual) && actual < lastActual) return false;
  // Sólo el ejecutado. El "programado al corte" que declara el informe puede
  // pertenecer a otro cronograma (el plan reprogramado: 39,8 % en octubre de
  // 2026 frente al 57,48 % del Plan Operativo original). Escribirlo en la
  // línea del Plan Operativo la hacía bajar de 45,58 % en septiembre a 39,8 %
  // en octubre: una curva acumulada que retrocede. Cada plan va en su línea.
  points[index] = { ...points[index], actual };
  return true;
}

/**
 * Convierte en "sin dato" los ceros de fórmula que quedan al final de una
 * Curva S después del último avance real positivo.
 *
 * En los Excel de obra las celdas de meses futuros contienen fórmulas y Excel
 * las entrega como 0. Esos ceros no son mediciones: si se conservan, el último
 * mes del programa pasa a ser el corte real y el panel termina mostrando
 * 0 % ejecutado frente a 100 % planificado. Los ceros iniciales se respetan
 * porque sí representan el arranque del proyecto.
 *
 * La función muta la lista para que el cliente conserve la misma referencia
 * que usa su sincronizador en vivo.
 */
export function clearTrailingMonthlyActualPlaceholders<T extends MonthlyActualPoint>(
  points: T[],
) {
  let lastPositiveIndex = -1;
  for (let index = 0; index < points.length; index += 1) {
    const actual = points[index].actual;
    if (typeof actual === "number" && Number.isFinite(actual) && actual > 0) {
      lastPositiveIndex = index;
    }
  }

  if (lastPositiveIndex < 0) return 0;

  let cleared = 0;
  for (let index = lastPositiveIndex + 1; index < points.length; index += 1) {
    if (points[index].actual !== 0) continue;
    points[index] = { ...points[index], actual: null };
    cleared += 1;
  }
  return cleared;
}

/**
 * Avance provisional mientras no llega el Excel de la curva de un mes.
 *
 * Norma del dueño (04/12/2026): si la cubicación de un mes ya muestra avance
 * en los edificios, el avance global y la Curva S también deben avanzar. El
 * ejecutado oficial lo fija el Excel de la curva; hasta que llegue, el mes se
 * estima sumando al último ejecutado oficial lo que subió la cubicación entre
 * los dos meses (octubre 32,06 % + (44,99 − 38,01) = 39,04 % en noviembre).
 * No se usa el total de la cubicación tal cual porque mide importe
 * certificado y va varios puntos por encima de la curva.
 *
 * La estimación se marca con actualProvisional y desaparece sola en cuanto se
 * publica el ejecutado de ese mes. Muta la lista, como las demás funciones.
 */
export function applyProvisionalActual<T extends ProvisionalCurvePoint>(points: T[]): number {
  let lastActualIndex = -1;
  for (let index = 0; index < points.length; index += 1) {
    if (points[index].actual !== null) lastActualIndex = index;
  }
  if (lastActualIndex < 0) return 0;
  const baseActual = points[lastActualIndex].actual;
  const baseCubicacion = points[lastActualIndex].cubicacionProgress;
  if (!finitePercent(baseActual) || !finitePercent(baseCubicacion)) return 0;
  let applied = 0;
  let previousCubicacion = baseCubicacion;
  for (let index = lastActualIndex + 1; index < points.length; index += 1) {
    const cubicacion = points[index].cubicacionProgress;
    // Sin cubicación de ese mes, o con una que retrocede, no se estima más.
    if (!finitePercent(cubicacion) || cubicacion < previousCubicacion) break;
    const estimate = Math.min(100, Math.round((baseActual + cubicacion - baseCubicacion) * 100) / 100);
    points[index] = { ...points[index], actual: estimate, actualProvisional: true };
    previousCubicacion = cubicacion;
    applied += 1;
  }
  return applied;
}

/** ¿El último ejecutado de la curva es una estimación provisional? */
export function latestActualIsProvisional(points: ProvisionalCurvePoint[]): boolean {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    if (points[index].actual !== null) return points[index].actualProvisional === true;
  }
  return false;
}
