/**
 * Registro estructurado de fallos (Fase 0: observación, sin cambiar lógica).
 *
 * Antes, varios `.catch(() => undefined)` y los disparos a GitHub sin token
 * tragaban el fallo en silencio: el expediente se quedaba atascado y no había
 * forma de saber por qué mirando el registro del Worker. Ahora cada fallo
 * deja una línea JSON con prefijo `[araya-error]` y los campos fileId,
 * etapa, motivo y hora, fácil de buscar en los registros de Cloudflare.
 *
 * Normas del repositorio: nunca se registra contenido de archivos, importes
 * ni secretos. El motivo se sanea (se truncan textos largos y se tachan
 * posibles tokens) antes de escribirlo.
 */

/** Longitud máxima del motivo registrado; lo demás se corta con «…». */
const MOTIVO_MAXIMO = 300;

/**
 * Deja un motivo seguro para el registro: texto plano de una línea, sin
 * posibles secretos (Bearer …, tokens de GitHub/OpenAI y pares clave=valor
 * sensibles) y truncado. Acepta cualquier cosa que lance un `.catch`.
 */
export function sanearMotivo(motivo: unknown): string {
  const texto = motivo instanceof Error
    ? motivo.message
    : typeof motivo === "string"
      ? motivo
      : motivo == null
        ? "sin detalle"
        : String(motivo);
  const saneado = texto
    .replace(/Bearer\s+\S+/gi, "Bearer [tachado]")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]+/g, "[tachado]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]+/g, "[tachado]")
    .replace(/\bsk-[A-Za-z0-9_-]+/g, "[tachado]")
    .replace(/\b(token|api[_-]?key|secret|password|authorization)\s*[:=]\s*\S+/gi, "$1=[tachado]")
    .replace(/\s+/g, " ")
    .trim();
  if (!saneado) return "sin detalle";
  return saneado.length > MOTIVO_MAXIMO
    ? `${saneado.slice(0, MOTIVO_MAXIMO)}…`
    : saneado;
}

export type DatosError = {
  /** Expediente afectado, si se conoce. */
  fileId?: string | null;
  /** Etapa descriptiva donde ocurrió el fallo (p. ej. "disparo_mpp_sin_token"). */
  etapa: string;
  /** Error o texto del fallo; se sanea antes de registrarlo. */
  motivo: unknown;
  /** Hora del fallo; por defecto, ahora. Útil en pruebas. */
  hora?: Date | string;
};

/**
 * Registra un fallo como una línea JSON por `console.error` y devuelve
 * `undefined`, para poder usarlo directamente en un `.catch` sin cambiar el
 * resultado que ya devolvía el código:
 *
 *   await operacion().catch((error) =>
 *     registrarError({ fileId: id, etapa: "mi_etapa", motivo: error }));
 */
export function registrarError(datos: DatosError): undefined {
  const hora = datos.hora instanceof Date
    ? datos.hora.toISOString()
    : datos.hora ?? new Date().toISOString();
  console.error(
    `[araya-error] ${JSON.stringify({
      fileId: datos.fileId ?? null,
      etapa: datos.etapa,
      motivo: sanearMotivo(datos.motivo),
      hora,
    })}`,
  );
  return undefined;
}
