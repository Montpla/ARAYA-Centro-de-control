import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { automationRuns } from "../db/schema";
import { procesadoEnGithub } from "./procesado-github";
import { dueSweeps, pendingSweeps, WATCHDOG_LARGE_PDF_BYTES, type WatchdogFile, type WatchdogSweep } from "./cloudflare-watchdog";
import { pasadaSinTrabajo, RESUMEN_SIN_TRABAJO } from "./vigilante-rapido";

// Ejecución del vigilante de cargas dentro del Worker (ver
// lib/cloudflare-watchdog.ts): consulta D1, pide a GitHub los barridos que
// hagan falta y deja constancia en el centro de automatización.

const REPO = "Montpla/ARAYA-Centro-de-control";
// Una sola fila, que se actualiza en cada pasada: el centro de automatización
// enseña las 20 últimas ejecuciones y 24 pasadas diarias taparían las demás.
export const WATCHDOG_RUN_KEY = "vigilante-cloudflare:latido";
const HISTORY_LIMIT = 12;

type DispatchResult = { sweep: WatchdogSweep["id"]; count: number; ok: boolean; status: number };

async function dispatchSweep(sweep: WatchdogSweep, token: string, fetcher: typeof fetch): Promise<DispatchResult> {
  try {
    const response = await fetcher(`https://api.github.com/repos/${REPO}/actions/workflows/${sweep.workflow}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "araya-centro-de-control",
      },
      body: JSON.stringify({ ref: "main", inputs: sweep.inputs }),
    });
    return { sweep: sweep.id, count: sweep.count, ok: response.ok, status: response.status };
  } catch {
    return { sweep: sweep.id, count: sweep.count, ok: false, status: 0 };
  }
}

/** Una pasada del vigilante. Nunca lanza: un fallo queda en el registro. */
export async function runCloudflareWatchdog(options: { token?: string; fetcher?: typeof fetch; now?: Date } = {}) {
  const now = options.now ?? new Date();
  // Lo habitual: nada pendiente. Una orden a D1 lo comprueba y lo apunta, sin
  // el repaso completo (lib/vigilante-rapido.ts).
  if (await pasadaSinTrabajo((env as unknown as { DB?: Parameters<typeof pasadaSinTrabajo>[0] }).DB, { clave: WATCHDOG_RUN_KEY, ahora: now, pdfGrandeBytes: WATCHDOG_LARGE_PDF_BYTES })) {
    return { status: "passed" as const, summary: RESUMEN_SIN_TRABAJO, sweeps: [], results: [] };
  }
  const token = options.token ?? process.env.GITHUB_ACTIONS_TOKEN ?? "";
  const fetcher = options.fetcher ?? fetch;
  let summary = "";
  let status: "passed" | "observed" = "passed";
  let sweeps: WatchdogSweep[] = [];
  let due: WatchdogSweep[] = [];
  let results: DispatchResult[] = [];
  // Registro de la pasada anterior: cuándo se pidió cada barrido y el historial.
  let history: Array<Record<string, unknown>> = [];
  let lastDispatch: Record<string, string> = {};
  let passes = 0;
  try {
    const [previous] = await getDb().select({ metricsJson: automationRuns.metricsJson }).from(automationRuns).where(eq(automationRuns.idempotencyKey, WATCHDOG_RUN_KEY)).limit(1);
    const metrics = JSON.parse(previous?.metricsJson ?? "{}");
    if (Array.isArray(metrics.history)) history = metrics.history;
    if (metrics.lastDispatch && typeof metrics.lastDispatch === "object") lastDispatch = metrics.lastDispatch;
    passes = Number(metrics.passes) || 0;
  } catch {
    // Sin registro anterior (o ilegible) se empieza de nuevo.
  }
  const iso = now.toISOString();
  try {
    // Archivos activos recientes y sus derivados (una conversión es siempre
    // posterior a su original, así que cae en la misma ventana).
    const files = await getDb().all<Omit<WatchdogFile, "verified"> & { verified: number }>(sql`
      SELECT f.id AS id, f.original_name AS originalName, f.extension AS extension, f.size_bytes AS sizeBytes,
        f.processing_stage AS processingStage, f.created_at AS createdAt, f.updated_at AS updatedAt,
        f.derived_from_file_id AS derivedFromFileId, f.automation_kind AS automationKind,
        f.superseded_at AS supersededAt, f.publication_revision AS publicationRevision,
        CASE WHEN f.superseded_at = '' AND f.processing_stage NOT IN ('recibido', 'extraccion_en_curso')
          THEN EXISTS (SELECT 1 FROM file_activity a WHERE a.file_id = f.id AND a.event_type = 'verificacion_carga')
          ELSE 0 END AS verified
      FROM uploaded_files f
      WHERE f.deleted_at = '' AND f.created_at >= datetime('now', '-50 hours')
    `);
    // Las vars del Worker deciden si la cola durable ya cubre el rescate de
        // un tipo (Fase 5): con COLA_DURABLE apagado no cambia nada.
        sweeps = pendingSweeps(
          files.map((file) => ({ ...file, verified: Boolean(file.verified) })),
          now.getTime(),
          // Con la lectura en GitHub el Worker ya no vacía la cola: el barrido
          // «subidas» (procesar-cola.yml) cubre todos los tipos.
          procesadoEnGithub() ? {} : env as unknown as Record<string, unknown>,
        );
    if (procesadoEnGithub() && !sweeps.some((sweep) => sweep.id === "subidas")) {
      // Reintentos con la hora cumplida y lecturas abandonadas a medias.
      const [vencidos] = await getDb().all<{ total: number }>(sql`
        SELECT COUNT(*) AS total FROM file_processing_jobs
        WHERE (status = 'pendiente' AND updated_at <= ${new Date(now.getTime() - 5 * 60_000).toISOString()})
          OR (status = 'reintentando' AND next_retry_at <= ${iso})
          OR (status = 'en_curso' AND lease_expires_at <= ${iso})
      `);
      const total = Number(vencidos?.total ?? 0);
      if (total) sweeps.push({ id: "subidas", workflow: "procesar-cola.yml", inputs: {}, count: total, reason: `${total} lectura(s) pendientes en la cola` });
    }
    due = dueSweeps(sweeps, lastDispatch, now.getTime());
    if (!sweeps.length) {
      summary = RESUMEN_SIN_TRABAJO;
    } else if (!due.length) {
      summary = `Trabajo pendiente ya pedido hace poco: ${sweeps.map((sweep) => sweep.reason).join("; ")}.`;
    } else if (!token) {
      status = "observed";
      summary = `Hay trabajo pendiente (${due.map((sweep) => sweep.reason).join("; ")}) pero falta GITHUB_ACTIONS_TOKEN para pedir el barrido.`;
    } else {
      results = await Promise.all(due.map((sweep) => dispatchSweep(sweep, token, fetcher)));
      for (const result of results) if (result.ok) lastDispatch[result.sweep] = iso;
      const failed = results.filter((result) => !result.ok);
      status = failed.length ? "observed" : "passed";
      summary = `Barridos pedidos a GitHub: ${due.map((sweep) => sweep.reason).join("; ")}.` +
        (failed.length ? ` No se pudieron pedir: ${failed.map((result) => `${result.sweep} (HTTP ${result.status})`).join(", ")}.` : "");
    }
  } catch (error) {
    status = "observed";
    summary = `El vigilante no pudo completar la pasada: ${error instanceof Error ? error.message.slice(0, 200) : "error desconocido"}.`;
  }
  try {
    // El historial guarda sólo las pasadas que pidieron algo o fallaron.
    if (results.length || status === "observed") {
      history = [{ at: iso, status, sweeps: due.map((sweep) => ({ id: sweep.id, count: sweep.count })), results }, ...history].slice(0, HISTORY_LIMIT);
    }
    const metricsJson = JSON.stringify({ passes: passes + 1, lastPassAt: iso, pending: sweeps.map((sweep) => ({ id: sweep.id, count: sweep.count })), lastDispatch, history });
    await getDb().insert(automationRuns).values({
      kind: "vigilante_cloudflare",
      status,
      idempotencyKey: WATCHDOG_RUN_KEY,
      summary: summary.slice(0, 500),
      metricsJson,
      actorEmail: "system",
      actorName: "Vigilante de cargas (Cloudflare)",
      startedAt: iso,
      completedAt: iso,
    }).onConflictDoUpdate({
      target: automationRuns.idempotencyKey,
      set: { status, summary: summary.slice(0, 500), metricsJson, startedAt: iso, completedAt: iso },
    });
  } catch {
    // Sin registro la pasada sigue siendo válida: los barridos ya se pidieron.
  }
  return { status, summary, sweeps, results };
}
