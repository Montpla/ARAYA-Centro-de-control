// Pasada mínima del vigilante de cargas (plan gratuito de Cloudflare: 10 ms de
// CPU por invocación). Casi siempre no hay nada pendiente: una sola orden a D1
// lo comprueba y, si es así, apunta la pasada. Ante la menor duda no toca nada
// y lib/cloudflare-watchdog-run.ts hace el repaso completo.
//
// Los criterios son a propósito MÁS AMPLIOS que los de pendingSweeps
// (lib/cloudflare-watchdog.ts): repasar de más sólo cuesta CPU; dar por bueno
// un archivo atascado lo dejaría sin rescate. tests/vigilante-rapido.test.mjs
// comprueba con miles de combinaciones que nunca pasa eso. Sin Drizzle ni otros
// módulos pesados, para que arrancar tampoco cueste.

export const RESUMEN_SIN_TRABAJO = "Sin trabajo pendiente.";

// 50 h, como la consulta completa (que descarta después lo de más de 48 h).
const VENTANA_MS = 50 * 60 * 60 * 1000;

const HIJO = `SELECT 1 FROM uploaded_files h WHERE h.derived_from_file_id = f.id AND h.deleted_at = '' AND h.created_at >= ?3`;

const SQL = `
UPDATE automation_runs SET
  status = 'passed', summary = ?5, started_at = ?1, completed_at = ?1,
  metrics_json = json_set(metrics_json,
    '$.passes', COALESCE(json_extract(metrics_json, '$.passes'), 0) + 1,
    '$.lastPassAt', ?1, '$.pending', json('[]'))
WHERE idempotency_key = ?2 AND json_valid(metrics_json)
  AND NOT EXISTS (
    SELECT 1 FROM uploaded_files f
    WHERE f.created_at >= ?3 AND f.deleted_at = '' AND (
      f.processing_stage IN ('recibido', 'extraccion_en_curso')
      OR (lower(f.extension) = 'mpp' AND NOT EXISTS (${HIJO} AND h.automation_kind = 'mpp_to_xml'))
      OR (lower(f.extension) = 'xls' AND NOT EXISTS (${HIJO}))
      OR (lower(f.extension) = 'pdf' AND f.size_bytes > ?6 AND f.publication_revision IS NULL AND NOT EXISTS (${HIJO}))
      OR (f.superseded_at = ''
        AND (f.derived_from_file_id <> '' OR NOT (lower(f.extension) IN ('mpp', 'dwg', 'xls') OR (lower(f.extension) = 'pdf' AND f.size_bytes > ?6)))
        AND NOT EXISTS (SELECT 1 FROM file_activity a WHERE a.file_id = f.id AND a.event_type = 'verificacion_carga'))
    ))
  AND NOT EXISTS (
    SELECT 1 FROM file_processing_jobs
    WHERE (status = 'pendiente' AND updated_at <= ?4)
      OR (status = 'reintentando' AND next_retry_at <= ?1)
      OR (status = 'en_curso' AND lease_expires_at <= ?1))`;

type BaseMinima = {
  prepare(sql: string): { bind(...valores: unknown[]): { run(): Promise<{ meta?: { changes?: number } }> } };
};

/**
 * Apunta la pasada y devuelve `true` sólo si es seguro que no hay nada que
 * pedir. `false` (hay algo, falta el registro anterior o la consulta falla)
 * significa «haz el repaso completo».
 */
export async function pasadaSinTrabajo(db: BaseMinima | undefined, opciones: { clave: string; ahora: Date; pdfGrandeBytes: number }): Promise<boolean> {
  if (!db) return false;
  const ms = opciones.ahora.getTime();
  try {
    const resultado = await db.prepare(SQL).bind(
      opciones.ahora.toISOString(),
      opciones.clave,
      new Date(ms - VENTANA_MS).toISOString().replace("T", " ").slice(0, 19),
      new Date(ms - 5 * 60_000).toISOString(),
      RESUMEN_SIN_TRABAJO,
      opciones.pdfGrandeBytes,
    ).run();
    return Number(resultado?.meta?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}
