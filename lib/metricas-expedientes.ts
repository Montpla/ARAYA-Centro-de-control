/**
 * Métricas por estado de los expedientes (Fase 0: observación).
 *
 * Función pura, sin base de datos ni importes: dada la lista de expedientes
 * (estado y fechas) y el instante de referencia, devuelve cuántos hay en
 * cada estado, cuál es el más antiguo de cada uno y cuántos llevan más de
 * 48 horas en un estado no final (atascados a la vista, no en silencio).
 *
 * Estados reales de `processingStage` en el código: recibido, clasificado,
 * extraccion_pendiente, normalizando, extraccion_en_curso, en_cola,
 * procesando, contraste, observado, sincronizado e historico. Los finales
 * son sincronizado e historico; cualquier otro estado (incluido uno futuro
 * o desconocido) cuenta como no final, para que un atasco nuevo no pase
 * desapercibido en las métricas.
 *
 * Todavía no se expone en ninguna ruta: las rutas de diagnóstico existentes
 * alimentan el panel y cambiar su contrato no es «sin riesgo». Queda la
 * función con su prueba para conectarla en una fase posterior.
 */

export const ESTADOS_FINALES = ["sincronizado", "historico"] as const;

const FINALES = new Set<string>(ESTADOS_FINALES);

/** Umbral de atasco: más de 48 horas sin salir de un estado no final. */
export const UMBRAL_ATASCO_MS = 48 * 60 * 60 * 1000;

export type ExpedienteParaMetricas = {
  processingStage: string;
  createdAt?: string | Date | null;
  updatedAt?: string | Date | null;
};

export type MetricasEstado = {
  cantidad: number;
  /** Fecha de referencia más antigua del estado (ISO), o null si no hay fechas válidas. */
  masAntiguo: string | null;
  /** Cuántos llevan más de 48 h en este estado (sólo estados no finales). */
  masDe48h: number;
};

export type MetricasExpedientes = {
  total: number;
  porEstado: Record<string, MetricasEstado>;
  /** Total de expedientes con más de 48 h en estados no finales. */
  noFinalesMasDe48h: number;
  generadoEn: string;
};

function instanteValido(valor: string | Date | null | undefined): number | null {
  if (valor == null) return null;
  const ms = valor instanceof Date ? valor.getTime() : Date.parse(valor);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * La fecha de referencia de un expediente es su última actualización (cuándo
 * entró en el estado actual, a efectos prácticos); si falta o no es válida,
 * se usa la de creación. Sin ninguna fecha válida cuenta en el total y en
 * su estado, pero no en «más antiguo» ni en «>48 h».
 */
export function metricasPorEstado(
  expedientes: readonly ExpedienteParaMetricas[],
  ahora: Date = new Date(),
): MetricasExpedientes {
  const ahoraMs = ahora.getTime();
  const porEstado: Record<string, MetricasEstado> = {};
  let noFinalesMasDe48h = 0;

  for (const expediente of expedientes) {
    const estado = expediente.processingStage || "sin_estado";
    const metricas = porEstado[estado] ??= { cantidad: 0, masAntiguo: null, masDe48h: 0 };
    metricas.cantidad += 1;

    const referenciaMs = instanteValido(expediente.updatedAt)
      ?? instanteValido(expediente.createdAt);
    if (referenciaMs === null) continue;

    if (metricas.masAntiguo === null || referenciaMs < Date.parse(metricas.masAntiguo)) {
      metricas.masAntiguo = new Date(referenciaMs).toISOString();
    }
    if (!FINALES.has(estado) && ahoraMs - referenciaMs > UMBRAL_ATASCO_MS) {
      metricas.masDe48h += 1;
      noFinalesMasDe48h += 1;
    }
  }

  return {
    total: expedientes.length,
    porEstado,
    noFinalesMasDe48h,
    generadoEn: ahora.toISOString(),
  };
}
