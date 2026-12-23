import { env } from "cloudflare:workers";
import { and, asc, eq, gt, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import { fileProcessingJobs, uploadedFiles } from "../db/schema";
import {
  claveIdempotencia,
  colaDurableActiva,
  decidirTrasFallo,
  esConflictoCas,
  expedienteEnAlcanceCola,
  leaseHasta,
  salidaAutomatica,
  type EstadoTrabajo,
} from "./cola-durable";
import { avisarProcesadoEnGithub, procesadoEnGithub } from "./procesado-github";
import { registrarError, sanearMotivo } from "./registro-errores";

/**
 * Fase 2: outbox durable + consumidor por fileId.
 *
 * El trabajo vive en D1 (file_processing_jobs) desde el momento en que el
 * original está en R2 y la fila del expediente existe. Cloudflare Queues,
 * cuando se cree y se declare (ver docs/cola-durable.md), solo acelera el
 * aviso: el consumidor reclama el trabajo en D1 con lease, lee el original
 * de R2 por fileId y lo procesa por el circuito de siempre (POST
 * /api/files vía SELF con identidad interna). Sin cola declarada, el cron
 * de 15 minutos drena el outbox igual: durable aunque más lento.
 *
 * Interruptor: COLA_DURABLE en vars del Worker, apagado por defecto. Con
 * el interruptor apagado nadie encola y el circuito actual no cambia.
 */

// Mismo umbral que LARGE_PDF_BYTES en lib/pdf-compression-trigger.ts; se
// repite aquí para no importar ese módulo (arrastra el contexto de
// petición de vinext) en el camino del cron.
const PDF_GRANDE_BYTES = 15 * 1024 * 1024;

type ColaBinding = { send: (mensaje: unknown) => Promise<void> };
type Bucket = {
  get: (key: string) => Promise<{
    body: ReadableStream;
    httpMetadata?: { contentType?: string };
    arrayBuffer: () => Promise<ArrayBuffer>;
  } | null>;
};
type SelfBinding = { fetch: typeof fetch };

function entorno(): Record<string, unknown> {
  return env as unknown as Record<string, unknown>;
}

export function colaDurableEncendida(): boolean {
  return colaDurableActiva(entorno());
}

function colaBinding(): ColaBinding | null {
  const cola = entorno().COLA_ARCHIVOS as ColaBinding | undefined;
  return cola && typeof cola.send === "function" ? cola : null;
}

/**
 * Encola el procesado de un expediente. Idempotente: el índice parcial de
 * la migración garantiza un solo trabajo vivo por expediente; si ya hay
 * uno, se devuelve el existente sin crear otro.
 */
export async function encolarProcesado(input: {
  fileId: string;
  enqueuedBy: string;
}): Promise<{ jobId: string; creado: boolean }> {
  const db = getDb();
  const clave = claveIdempotencia(input.fileId);
  const ahora = new Date().toISOString();
  const id = crypto.randomUUID();
  const insertados = await db
    .insert(fileProcessingJobs)
    .values({
      id,
      fileId: input.fileId,
      kind: "procesar_archivo",
      status: "pendiente",
      idempotencyKey: clave,
      enqueuedBy: input.enqueuedBy,
      createdAt: ahora,
      updatedAt: ahora,
    })
    .onConflictDoNothing()
    .returning({ id: fileProcessingJobs.id });
  let jobId = insertados[0]?.id ?? "";
  const creado = Boolean(jobId);
  if (!jobId) {
    const [existente] = await db
      .select({ id: fileProcessingJobs.id })
      .from(fileProcessingJobs)
      .where(and(
        eq(fileProcessingJobs.idempotencyKey, clave),
        inArray(fileProcessingJobs.status, ["pendiente", "en_curso", "reintentando"]),
      ))
      .limit(1);
    jobId = existente?.id ?? id;
  }
  // Aviso a Cloudflare Queues si está declarada. Si el aviso falla, el
  // trabajo sigue en el outbox y lo drena el cron: nunca se pierde.
  // Con la lectura en GitHub, el aviso va allí en vez de a Queues.
  if (procesadoEnGithub()) {
    if (creado) await avisarProcesadoEnGithub(input.fileId);
    return { jobId, creado };
  }
  const cola = colaBinding();
  if (cola && creado) {
    await cola.send({ jobId, fileId: input.fileId }).catch((error) =>
      registrarError({ fileId: input.fileId, etapa: "cola_aviso_fallido", motivo: error }));
  }
  return { jobId, creado };
}

type Trabajo = typeof fileProcessingJobs.$inferSelect;

/**
 * Reclama un trabajo concreto con lease. La actualización es condicional
 * (CAS sobre estado y lease): si otro consumidor ganó, devuelve null.
 */
async function reclamarTrabajo(jobId: string, dueno: string): Promise<Trabajo | null> {
  const db = getDb();
  const ahora = new Date();
  const ahoraIso = ahora.toISOString();
  const [trabajo] = await db
    .select()
    .from(fileProcessingJobs)
    .where(eq(fileProcessingJobs.id, jobId))
    .limit(1);
  if (!trabajo) return null;
  const reclamable =
    trabajo.status === "pendiente" ||
    (trabajo.status === "reintentando" &&
      (!trabajo.nextRetryAt || trabajo.nextRetryAt <= ahoraIso)) ||
    (trabajo.status === "en_curso" &&
      (!trabajo.leaseExpiresAt || trabajo.leaseExpiresAt <= ahoraIso));
  if (!reclamable) return null;
  const [reclamado] = await db
    .update(fileProcessingJobs)
    .set({
      status: "en_curso",
      attempts: trabajo.attempts + 1,
      leaseOwner: dueno,
      leaseExpiresAt: leaseHasta(ahora),
      heartbeatAt: ahoraIso,
      nextRetryAt: "",
      updatedAt: ahoraIso,
    })
    .where(and(
      eq(fileProcessingJobs.id, jobId),
      eq(fileProcessingJobs.status, trabajo.status),
      eq(fileProcessingJobs.updatedAt, trabajo.updatedAt),
    ))
    .returning();
  return reclamado ?? null;
}

async function latido(jobId: string, dueno: string) {
  const ahora = new Date();
  await getDb()
    .update(fileProcessingJobs)
    .set({
      heartbeatAt: ahora.toISOString(),
      leaseExpiresAt: leaseHasta(ahora),
      updatedAt: ahora.toISOString(),
    })
    .where(and(
      eq(fileProcessingJobs.id, jobId),
      eq(fileProcessingJobs.status, "en_curso"),
      eq(fileProcessingJobs.leaseOwner, dueno),
    ))
    .catch((error) => registrarError({ etapa: "cola_latido", motivo: error }));
}

async function cerrarTrabajo(
  trabajo: Trabajo,
  dueno: string,
  resultado: { estado: EstadoTrabajo; motivo: string; proximoIntentoEn?: string },
) {
  const ahora = new Date().toISOString();
  await getDb()
    .update(fileProcessingJobs)
    .set({
      status: resultado.estado,
      lastError: sanearMotivo(resultado.motivo),
      nextRetryAt: resultado.proximoIntentoEn ?? "",
      leaseOwner: "",
      leaseExpiresAt: "",
      completedAt: resultado.estado === "completado" || resultado.estado === "fallido" || resultado.estado === "descartado"
        ? ahora
        : "",
      updatedAt: ahora,
    })
    .where(and(
      eq(fileProcessingJobs.id, trabajo.id),
      eq(fileProcessingJobs.leaseOwner, dueno),
    ));
}

/**
 * Procesa un trabajo reclamado: lee el original de R2 por fileId y lo pasa
 * por el circuito de ingesta de siempre con identidad interna (la persona
 * que subió el archivo; ver la rama colaInterna en app/api/files/route.ts).
 * No se re-sube nada desde fuera: el archivo ya estaba guardado.
 */
export async function procesarTrabajo(jobId: string): Promise<"completado" | "reintentando" | "fallido" | "sin_reclamo"> {
  const dueno = `cola:${crypto.randomUUID()}`;
  const trabajo = await reclamarTrabajo(jobId, dueno);
  if (!trabajo) return "sin_reclamo";
  const db = getDb();
  const [archivo] = await db
    .select()
    .from(uploadedFiles)
    .where(eq(uploadedFiles.id, trabajo.fileId))
    .limit(1);
  if (!archivo || archivo.deletedAt) {
    await cerrarTrabajo(trabajo, dueno, {
      estado: "descartado",
      motivo: "El expediente ya no existe o está retirado.",
    });
    return "fallido";
  }
  const tokenInterno = String(entorno().COLA_INTERNA_TOKEN ?? "");
  if (!tokenInterno) {
    const decision = decidirTrasFallo({
      intentos: trabajo.attempts,
      motivo: "Falta el secreto COLA_INTERNA_TOKEN en el Worker; el trabajo espera en el outbox.",
      transitorio: true,
    });
    await cerrarTrabajo(trabajo, dueno, {
      estado: decision.estado,
      motivo: decision.motivo,
      proximoIntentoEn: decision.proximoIntentoEn,
    });
    registrarError({ fileId: trabajo.fileId, etapa: "cola_sin_token_interno", motivo: decision.motivo });
    return decision.estado === "reintentando" ? "reintentando" : "fallido";
  }
  const bucket = entorno().FILES as Bucket | undefined;
  const objeto = bucket ? await bucket.get(archivo.storageKey) : null;
  if (!objeto) {
    const decision = decidirTrasFallo({
      intentos: trabajo.attempts,
      motivo: "El original no está en el almacenamiento R2.",
      transitorio: false,
    });
    await cerrarTrabajo(trabajo, dueno, { estado: decision.estado, motivo: decision.motivo });
    return "fallido";
  }
  const bytes = await objeto.arrayBuffer();
  const form = new FormData();
  form.set("file", new File([bytes], archivo.originalName, {
    type: objeto.httpMetadata?.contentType || archivo.mimeType,
  }));
  form.set("processNow", "true");
  form.set("reprocess", "true");
  form.set("reprocessFileId", archivo.id);
  form.set("colaFileId", archivo.id);
  form.set("area", archivo.area);
  form.set("description", archivo.description);
  form.set("declaredCutoff", archivo.declaredCutoff);
  form.set("sourceCurrency", archivo.sourceCurrency);
  // El valor persistido en el expediente, nunca un «true» fijo: un
  // expediente en revisión manual deliberada (autoPublish=false) se
  // reprocesa sin publicar y vuelve a contraste a esperar a una persona.
  form.set("autoPublish", String(archivo.autoPublish));
  const self = entorno().SELF as SelfBinding | undefined;
  const latidos = setInterval(() => { void latido(trabajo.id, dueno); }, 60_000);
  try {
    const respuesta = await (self ? self.fetch.bind(self) : fetch)(
      "https://araya-centro-control.invalid/api/files",
      {
        method: "POST",
        headers: {
          "x-araya-background-processing": "1",
          "x-araya-cola-interna": tokenInterno,
        },
        body: form,
      },
    );
    const payload = await respuesta.clone().json().catch(() => ({})) as {
      error?: string;
      receipt?: { outcome?: string; retryWorthy?: boolean };
    };
    const observado = payload.receipt?.outcome === "observed";
    if (respuesta.ok && !observado) {
      await cerrarTrabajo(trabajo, dueno, { estado: "completado", motivo: "" });
      return "completado";
    }
    const motivo = payload.error || (observado
      ? "El intento terminó observado."
      : `Respuesta ${respuesta.status} del circuito de ingesta.`);
    const transitorio = esConflictoCas(motivo) ||
      respuesta.status >= 500 ||
      respuesta.status === 409 ||
      respuesta.status === 429 ||
      (observado && payload.receipt?.retryWorthy === true);
    const decision = decidirTrasFallo({ intentos: trabajo.attempts, motivo, transitorio });
    await cerrarTrabajo(trabajo, dueno, {
      estado: decision.estado,
      motivo: decision.motivo,
      proximoIntentoEn: decision.proximoIntentoEn,
    });
    if (decision.estado === "reintentando") {
      const cola = colaBinding();
      if (cola) {
        await cola.send({ jobId: trabajo.id, fileId: trabajo.fileId }).catch((error) =>
          registrarError({ fileId: trabajo.fileId, etapa: "cola_aviso_reintento", motivo: error }));
      }
      return "reintentando";
    }
    return "fallido";
  } catch (error) {
    const motivo = error instanceof Error ? error.message : "Fallo técnico del consumidor.";
    const decision = decidirTrasFallo({
      intentos: trabajo.attempts,
      motivo,
      transitorio: true,
    });
    await cerrarTrabajo(trabajo, dueno, {
      estado: decision.estado,
      motivo: decision.motivo,
      proximoIntentoEn: decision.proximoIntentoEn,
    });
    registrarError({ fileId: trabajo.fileId, etapa: "cola_consumidor", motivo: error });
    return decision.estado === "reintentando" ? "reintentando" : "fallido";
  } finally {
    clearInterval(latidos);
  }
}

/**
 * Drena trabajos vencidos del outbox. Lo llama el cron de 15 minutos y
 * sirve de red aunque Cloudflare Queues no esté declarada todavía.
 * Paginación completa por cursor (updatedAt, id): nunca solo los 200
 * recientes.
 */
export async function drenarColaDurable(maxTrabajos = 20): Promise<number> {
  if (!colaDurableEncendida() || procesadoEnGithub()) return 0;
  const db = getDb();
  const ahoraIso = new Date().toISOString();
  let procesados = 0;
  let cursor: { updatedAt: string; id: string } | null = null;
  while (procesados < maxTrabajos) {
    const condicionCursor: SQL | undefined = cursor
      ? or(
          gt(fileProcessingJobs.updatedAt, cursor.updatedAt),
          and(
            eq(fileProcessingJobs.updatedAt, cursor.updatedAt),
            gt(fileProcessingJobs.id, cursor.id),
          ),
        )
      : undefined;
    // Solo vencidos, filtrados en SQL (antes se traían todos los vivos y se
    // descartaban en JS en cada pasada del cron).
    const filas = await db
      .select({ id: fileProcessingJobs.id, updatedAt: fileProcessingJobs.updatedAt })
      .from(fileProcessingJobs)
      .where(and(
        or(
          eq(fileProcessingJobs.status, "pendiente"),
          and(
            eq(fileProcessingJobs.status, "reintentando"),
            or(eq(fileProcessingJobs.nextRetryAt, ""), lte(fileProcessingJobs.nextRetryAt, ahoraIso)),
          ),
          and(
            eq(fileProcessingJobs.status, "en_curso"),
            or(eq(fileProcessingJobs.leaseExpiresAt, ""), lte(fileProcessingJobs.leaseExpiresAt, ahoraIso)),
          ),
        ),
        condicionCursor,
      ))
      .orderBy(asc(fileProcessingJobs.updatedAt), asc(fileProcessingJobs.id))
      .limit(200);
    if (!filas.length) break;
    for (const fila of filas) {
      cursor = { updatedAt: fila.updatedAt, id: fila.id };
      await procesarTrabajo(fila.id);
      procesados += 1;
      if (procesados >= maxTrabajos) break;
    }
    if (filas.length < 200) break;
  }
  return procesados;
}

/**
 * Barrido de expedientes atascados con salida automática (contraste sin
 * discrepancias y con publicación automática pedida, observado
 * transitorio, recibido/extracción con lease caducado): los encola en el
 * outbox. Paginación completa por cursor
 * sobre uploaded_files, en páginas de 200 hasta agotar, con techo por
 * pasada para no monopolizar el cron.
 */
export async function barrerExpedientesAtascados(maxEncolados = 50): Promise<number> {
  if (!colaDurableEncendida() || procesadoEnGithub()) return 0;
  const db = getDb();
  let encolados = 0;
  let cursor: { updatedAt: string; id: string } | null = null;
  while (encolados < maxEncolados) {
    const condicionCursor: SQL | undefined = cursor
      ? or(
          gt(uploadedFiles.updatedAt, cursor.updatedAt),
          and(eq(uploadedFiles.updatedAt, cursor.updatedAt), gt(uploadedFiles.id, cursor.id)),
        )
      : undefined;
    const filas = await db
      .select({
        id: uploadedFiles.id,
        extension: uploadedFiles.extension,
        sizeBytes: uploadedFiles.sizeBytes,
        status: uploadedFiles.status,
        processingStage: uploadedFiles.processingStage,
        discrepancyCount: uploadedFiles.discrepancyCount,
        autoPublish: uploadedFiles.autoPublish,
        updatedAt: uploadedFiles.updatedAt,
        // Un expediente recién recibido aún no tiene recibo (''): sin la guarda
        // json_extract lanza «malformed JSON» y tumba el barrido entero.
        retryWorthy: sql<number | null>`CASE WHEN json_valid(${uploadedFiles.processingReceiptJson}) THEN json_extract(${uploadedFiles.processingReceiptJson}, '$.retryWorthy') END`,
      })
      .from(uploadedFiles)
      .where(and(
        eq(uploadedFiles.deletedAt, ""),
        inArray(uploadedFiles.processingStage, [
          "contraste",
          "observado",
          "recibido",
          "extraccion_en_curso",
        ]),
        condicionCursor,
      ))
      .orderBy(asc(uploadedFiles.updatedAt), asc(uploadedFiles.id))
      .limit(200);
    if (!filas.length) break;
    for (const fila of filas) {
      cursor = { updatedAt: fila.updatedAt, id: fila.id };
      const retryWorthy = fila.retryWorthy === 1 ? true : fila.retryWorthy === 0 ? false : null;
      const salida = salidaAutomatica({
        processingStage: fila.processingStage,
        status: fila.status,
        discrepancyCount: fila.discrepancyCount,
        retryWorthy,
        // Un contraste en revisión manual deliberada no se encola.
        autoPublish: fila.autoPublish,
        updatedAt: fila.updatedAt,
      });
      if (salida.accion !== "encolar") continue;
      // Fase 5: mismo alcance que la subida al diferir. Sin esto, encender
      // la cola para un tipo encolaría atascados de todos los tipos (y
      // conversiones pesadas) en la primera pasada.
      if (!expedienteEnAlcanceCola(entorno(), fila.extension, fila.sizeBytes, PDF_GRANDE_BYTES)) continue;
      const encolado = await encolarProcesado({ fileId: fila.id, enqueuedBy: "barrido-cola-durable" });
      if (encolado.creado) encolados += 1;
      if (encolados >= maxEncolados) break;
    }
    if (filas.length < 200) break;
  }
  return encolados;
}

/** Entrada del consumer de Cloudflare Queues (worker/index.ts). */
export async function consumirLoteCola(batch: {
  messages: Array<{
    body: unknown;
    ack: () => void;
    retry: (opciones?: { delaySeconds?: number }) => void;
  }>;
}): Promise<void> {
  if (procesadoEnGithub()) {
    // Mensajes que quedaran de antes del cambio: el trabajo está en D1.
    await avisarProcesadoEnGithub();
    for (const mensaje of batch.messages) mensaje.ack();
    return;
  }
  for (const mensaje of batch.messages) {
    const cuerpo = (mensaje.body ?? {}) as { jobId?: string };
    if (!cuerpo.jobId) {
      mensaje.ack();
      continue;
    }
    try {
      const resultado = await procesarTrabajo(cuerpo.jobId);
      // El outbox manda: si quedó reintentando, su hora vive en D1 y el
      // cron lo drena; el mensaje se confirma para no duplicar avisos.
      void resultado;
      mensaje.ack();
    } catch (error) {
      registrarError({ etapa: "cola_lote", motivo: error });
      mensaje.retry({ delaySeconds: 60 });
    }
  }
}
