import { env } from "cloudflare:workers";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  liveDataEvents,
  liveDataPoints,
  uploadedFiles,
} from "../db/schema";
import { readEffectiveLiveData } from "./effective-live-data";
import {
  CanonicalPublicationPoint,
  planStalePublicationRecovery,
} from "./live-data-publication-recovery";
import {
  LiveDataMap,
  LiveDataUpdate,
  isCommercialLiveKey,
  isCutoffOlder,
  isFinancialLiveKey,
  isLiveDataKey,
  liveValueType,
  requiresFinanceAccessForArea,
  requiresFinanceAccessForDocument,
} from "./live-data";
import {
  MotivoRechazo,
  compareContractKeys,
  validateLiveDataContract,
} from "./live-data-contract";
import { ACCUMULATING_SERIES_KEYS } from "./accumulating-series";
import {
  PublicationVerification,
  verifyPublishedLiveData,
} from "./post-publish-verification";

const MAX_UPDATES = 250;
const MAX_VALUE_SIZE = 250_000;
const MAX_ATOMIC_PUBLICATION_STATEMENTS = 20;
const MAX_ATOMIC_JSON_BYTES = 1_800_000;

function expectedAtomicPublicationStatementCount(hasReviewClosure: boolean, extraStatements = 0) {
  // Nine set-based statements publish any batch from 1 to MAX_UPDATES rows.
  // Review closure adds five more statements, independently of row count.
  // Group publication adds at most two: the rejected-keys diagnostic in
  // file_activity and their motivos in the proposals' notes.
  return (hasReviewClosure ? 14 : 9) + extraStatements;
}

export type LiveDataActor = {
  email: string;
  displayName: string;
  financeAccess?: boolean;
};

export type NormalizedLiveDataUpdate = {
  area: string;
  cutoff: string;
  key: string;
  sourceCurrency: "DOP" | "USD";
  sourceFileId: string;
  sourceName: string;
  valueJson: string;
  valueType: string;
};

export type LiveDataReviewClosure = {
  fileId: string;
  proposalGeneration: string;
  completedAction: string;
  note: string;
  proposalCount: number;
  publishedKeys?: string[];
} & (
  | {
      mode: "reservation";
      reservationId: number;
      processingAction: string;
    }
  | {
      mode: "insert";
      requestKey: string;
    }
);

type UploadedFileSnapshot = typeof uploadedFiles.$inferSelect;

type D1Bindable = string | number | null;

type AtomicD1Statement = {
  bind: (...values: D1Bindable[]) => AtomicD1Statement;
};

type AtomicD1Database = {
  prepare: (sql: string) => AtomicD1Statement;
  batch: (statements: AtomicD1Statement[]) => Promise<unknown[]>;
};

function getAtomicD1() {
  const database = (env as unknown as { DB?: AtomicD1Database }).DB;
  if (!database) throw new Error("La base de datos transaccional no está disponible.");
  return database;
}

function statement(
  database: AtomicD1Database,
  sql: string,
  ...values: D1Bindable[]
) {
  return database.prepare(sql).bind(...values);
}

function assertBoundedAtomicJson(label: string, payload: string) {
  if (new TextEncoder().encode(payload).byteLength > MAX_ATOMIC_JSON_BYTES) {
    throw new Error(`${label} supera el tamaño transaccional seguro.`);
  }
}

function failedInvariantStatement(
  database: AtomicD1Database,
  eventId: number,
  conditionSql: string,
  ...values: D1Bindable[]
) {
  // The event already owns this primary key. If the expected CAS result is
  // absent, this conditional insert raises a constraint error and D1 rolls the
  // complete batch back.
  return statement(
    database,
    `INSERT INTO live_data_events (id, actor_email, actor_name)
     SELECT ?, '', ''
     WHERE NOT (${conditionSql})`,
    eventId,
    ...values,
  );
}

// failedInvariantStatement reclama a propósito la clave primaria que ya tiene
// el evento cuando el CAS no se cumplió, para que D1 rechace el batch
// completo. Es la única forma esperada de que database.batch() falle por una
// colisión de concurrencia real (otra publicación ganó la carrera para el
// mismo dato) — se detecta por esa firma concreta para no enmascarar un
// fallo distinto con un mensaje que no le corresponde.
function isConcurrentPublicationRejection(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /unique constraint failed/i.test(message) && /live_data_events/i.test(message);
}

export function normalizeLiveDataUpdates(input: {
  updates: LiveDataUpdate[];
  area?: string;
  cutoff?: string;
  sourceFileId?: string;
  sourceName?: string;
}) {
  if (!Array.isArray(input.updates) || input.updates.length === 0) {
    throw new Error("Incluye al menos un dato para actualizar.");
  }
  if (input.updates.length > MAX_UPDATES) {
    throw new Error(`Una actualización admite como máximo ${MAX_UPDATES} datos.`);
  }
  const normalized = input.updates.map((update) => {
    const key = String(update?.key ?? "").trim();
    if (!isLiveDataKey(key)) throw new Error(`La clave ${key || "(vacía)"} no pertenece al modelo vivo de ARAYA.`);
    const valueJson = JSON.stringify(update.value);
    if (valueJson === undefined || valueJson.length > MAX_VALUE_SIZE) {
      throw new Error(`El valor de ${key} no es válido o supera el tamaño permitido.`);
    }
    return {
      area: String(update.area ?? input.area ?? "direccion").slice(0, 80),
      cutoff: String(update.cutoff ?? input.cutoff ?? "").slice(0, 40),
      key,
      sourceCurrency: update.sourceCurrency === "USD" ? "USD" as const : "DOP" as const,
      sourceFileId: String(update.sourceFileId ?? input.sourceFileId ?? "").slice(0, 80),
      sourceName: String(update.sourceName ?? input.sourceName ?? "Actualización manual").slice(0, 255),
      valueJson,
      valueType: liveValueType(update.value),
    } satisfies NormalizedLiveDataUpdate;
  });
  // Sin comprobación de duplicados aquí: la publicación por grupos aparta
  // la clave repetida o en conflicto con su motivo y publica el resto.
  return normalized;
}

async function loadPointPublicationState(keys: string[]) {
  const db = getDb();
  const points = await db
    .select()
    .from(liveDataPoints)
    .where(sql`${liveDataPoints.key} IN (
      SELECT value FROM json_each(${JSON.stringify(keys)})
    )`);
  const revisionIds = [...new Set(points.map((point) => point.revision))];
  const events = revisionIds.length
    ? await db
        .select({
          id: liveDataEvents.id,
          status: liveDataEvents.status,
          createdAt: liveDataEvents.createdAt,
        })
        .from(liveDataEvents)
        .where(sql`${liveDataEvents.id} IN (
          SELECT value FROM json_each(${JSON.stringify(revisionIds)})
        )`)
    : [];
  return { events, points };
}

async function recoverInterruptedPointPublications(keys: string[]) {
  let state = await loadPointPublicationState(keys);
  const statusByRevision = new Map(state.events.map((event) => [event.id, event.status]));
  if (state.points.every((point) => statusByRevision.get(point.revision) === "published")) {
    return state.points;
  }

  const canonical = await readEffectiveLiveData(true);
  const plan = planStalePublicationRecovery({
    points: state.points,
    events: state.events,
    canonicalPoints: canonical.points as CanonicalPublicationPoint[],
  });
  if (plan.repairs.length) {
    const database = getAtomicD1();
    const repairPayload = JSON.stringify(plan.repairs);
    const staleEventPayload = JSON.stringify([...plan.staleEventIds]);
    const recoveryGuardEventId = [...plan.staleEventIds][0];
    if (!recoveryGuardEventId) {
      throw new Error("La recuperación no tiene una revisión de guarda válida.");
    }
    assertBoundedAtomicJson("La recuperación de revisiones", repairPayload);
    const repairs: AtomicD1Statement[] = [
      statement(
        database,
        `WITH repairs AS (
           SELECT
             json_extract(item.value, '$.key') AS key,
             CAST(json_extract(item.value, '$.staleRevision') AS INTEGER) AS staleRevision,
             json_extract(item.value, '$.replacement.valueJson') AS valueJson,
             json_extract(item.value, '$.replacement.valueType') AS valueType,
             json_extract(item.value, '$.replacement.area') AS area,
             json_extract(item.value, '$.replacement.sourceFileId') AS sourceFileId,
             json_extract(item.value, '$.replacement.sourceName') AS sourceName,
             json_extract(item.value, '$.replacement.sourceCurrency') AS sourceCurrency,
             json_extract(item.value, '$.replacement.cutoff') AS cutoff,
             CAST(json_extract(item.value, '$.replacement.revision') AS INTEGER) AS revision,
             json_extract(item.value, '$.replacement.updatedByEmail') AS updatedByEmail,
             json_extract(item.value, '$.replacement.updatedByName') AS updatedByName,
             json_extract(item.value, '$.replacement.updatedAt') AS updatedAt
           FROM json_each(?) AS item
           WHERE json_extract(item.value, '$.replacement') IS NOT NULL
         )
         UPDATE live_data_points AS point
         SET value_json = repairs.valueJson, value_type = repairs.valueType,
             area = repairs.area, source_file_id = repairs.sourceFileId,
             source_name = repairs.sourceName, source_currency = repairs.sourceCurrency,
             cutoff = repairs.cutoff, revision = repairs.revision,
             updated_by_email = repairs.updatedByEmail,
             updated_by_name = repairs.updatedByName, updated_at = repairs.updatedAt
         FROM repairs
         WHERE point.key = repairs.key AND point.revision = repairs.staleRevision`,
        repairPayload,
      ),
      statement(
        database,
        `DELETE FROM live_data_points AS point
         WHERE EXISTS (
           SELECT 1 FROM json_each(?) AS item
           WHERE json_extract(item.value, '$.replacement') IS NULL
             AND point.key = json_extract(item.value, '$.key')
             AND point.revision = CAST(json_extract(item.value, '$.staleRevision') AS INTEGER)
         )`,
        repairPayload,
      ),
      failedInvariantStatement(
        database,
        recoveryGuardEventId,
        `NOT EXISTS (
           SELECT 1 FROM json_each(?) AS item
           WHERE (
             json_extract(item.value, '$.replacement') IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM live_data_points AS point
               WHERE point.key = json_extract(item.value, '$.key')
                 AND point.revision = CAST(json_extract(item.value, '$.replacement.revision') AS INTEGER)
             )
           ) OR (
             json_extract(item.value, '$.replacement') IS NULL
             AND EXISTS (
               SELECT 1 FROM live_data_points AS point
               WHERE point.key = json_extract(item.value, '$.key')
             )
           )
         )`,
        repairPayload,
      ),
      statement(
        database,
        `UPDATE live_data_events AS event
         SET status = 'compensated'
         WHERE event.status = 'preparing'
           AND event.id IN (SELECT value FROM json_each(?))
           AND NOT EXISTS (SELECT 1 FROM live_data_points WHERE revision = event.id)`,
        staleEventPayload,
      ),
    ];
    await database.batch(repairs);
    state = await loadPointPublicationState(keys);
  }

  const refreshedStatus = new Map(state.events.map((event) => [event.id, event.status]));
  const unstablePoint = state.points.find((point) =>
    refreshedStatus.get(point.revision) !== "published");
  if (unstablePoint) {
    throw new Error(
      `La clave ${unstablePoint.key} pertenece a una revisión en curso; vuelve a intentarlo en unos instantes.`,
    );
  }
  return state.points;
}

async function settleFailedPreparingEvent(eventId: number) {
  const db = getDb();
  const [current] = await db
    .select()
    .from(liveDataEvents)
    .where(eq(liveDataEvents.id, eventId))
    .limit(1);
  if (current?.status === "published") return current;
  if (current?.status === "preparing") {
    await db
      .update(liveDataEvents)
      .set({ status: "compensated" })
      .where(and(eq(liveDataEvents.id, eventId), eq(liveDataEvents.status, "preparing")));
  }
  return null;
}

// Publicación por grupos (Fase 3): cada clave se valida secuencialmente
// contra el estado vigente más las ya aceptadas del lote. Una clave inválida,
// de corte anterior, duplicada, en conflicto antepasado/hija o financiera sin
// permiso se aparta con su motivo y no arrastra al resto; el grupo aceptado
// se publica en el mismo batch atómico D1 de siempre (CAS e invariantes
// intactos). Si ninguna se acepta no se crea evento y, si hay cierre de
// revisión, las propuestas se cierran como descartadas con su motivo.

export type ClaveRechazada = {
  clave: string;
  codigo: string;
  motivo: string;
  motivos: MotivoRechazo[];
};

export type ResultadoPublicacion = Omit<typeof liveDataEvents.$inferSelect, "id"> & {
  id: number | null;
  verification: PublicationVerification | null;
  publicadas: string[];
  rechazadas: ClaveRechazada[];
};

function esCorteAnterior(
  update: NormalizedLiveDataUpdate,
  existing: { cutoff: string } | undefined,
) {
  // Una corrección manual explícita (sin archivo detrás) sabe lo que hace;
  // el reproceso automático de un expediente antiguo no. Ese es exactamente
  // el patrón que dejó "safetyMetrics" clavado en la semana del 10 al 15 de
  // agosto mientras archivos más nuevos ya habían publicado la del 31.
  if (update.sourceName === "Actualización manual") return false;
  // La serie semanal acumula una fila por reporte: una semana anterior
  // también entra (lib/accumulating-series.ts).
  if ((ACCUMULATING_SERIES_KEYS as readonly string[]).includes(update.key)) return false;
  // Una sección con el mismo nombre acumula lo que trae cada archivo,
  // también de una semana anterior (lib/accumulating-sections.ts).
  if (/^discoveredSections\.\d+$/.test(update.key)) return false;
  return existing ? isCutoffOlder(update.cutoff, existing.cutoff) : false;
}

function particionarPublicacion(input: {
  normalized: NormalizedLiveDataUpdate[];
  actor: LiveDataActor;
  currentValues: LiveDataMap;
  pointSnapshots: Map<string, { cutoff: string }>;
  protectedFileIds: Set<string>;
  sourceFileId?: string;
}): { aceptadas: NormalizedLiveDataUpdate[]; rechazadas: ClaveRechazada[] } {
  const workingValues: LiveDataMap = { ...input.currentValues };
  const aceptadas: Array<{ update: NormalizedLiveDataUpdate; indice: number }> = [];
  const rechazadas: Array<{ rechazada: ClaveRechazada; indice: number }> = [];
  const clavesVistas = new Set<string>();
  const ordenadas = input.normalized
    .map((update, indice) => ({ update, indice }))
    .sort((left, right) => compareContractKeys(left.update.key, right.update.key));

  for (const { update, indice } of ordenadas) {
    const rechazar = (codigo: string, motivo: string, motivos?: MotivoRechazo[]) => {
      rechazadas.push({
        indice,
        rechazada: {
          clave: update.key,
          codigo,
          motivo,
          motivos: motivos ?? [{ codigo, ruta: update.key, mensaje: motivo }],
        },
      });
    };
    if (clavesVistas.has(update.key)) {
      rechazar(
        "clave_duplicada",
        `La clave ${update.key} aparece más de una vez en la misma publicación; se conserva la primera.`,
      );
      continue;
    }
    clavesVistas.add(update.key);
    const conflicto = aceptadas.find(({ update: aceptada }) =>
      update.key.startsWith(`${aceptada.key}.`) || aceptada.key.startsWith(`${update.key}.`));
    if (conflicto) {
      rechazar(
        "ruta_en_conflicto",
        `La publicación no puede mezclar ${conflicto.update.key} con su ruta relacionada ${update.key}; se conserva la primera representación.`,
      );
      continue;
    }
    const sourceFileId = update.sourceFileId || String(input.sourceFileId ?? "");
    if (input.actor.financeAccess !== true && (
      requiresFinanceAccessForArea(update.area) ||
      isFinancialLiveKey(update.key) ||
      input.protectedFileIds.has(sourceFileId)
    )) {
      rechazar(
        "sin_permiso_financiero",
        `La clave ${update.key} contiene datos financieros o comerciales y requiere autorización expresa.`,
      );
      continue;
    }
    const existing = input.pointSnapshots.get(update.key);
    if (esCorteAnterior(update, existing)) {
      rechazar(
        "corte_anterior",
        `su corte es anterior al ya publicado (corte ${update.cutoff} frente a ${existing?.cutoff}); se conserva el vigente`,
      );
      continue;
    }
    const contrato = validateLiveDataContract(update.key, update.valueJson, workingValues);
    if (!contrato.valid) {
      rechazar(
        contrato.motivos[0].codigo,
        contrato.motivos.map((motivo) => motivo.mensaje).join(" "),
        contrato.motivos,
      );
      continue;
    }
    aceptadas.push({ update, indice });
    workingValues[update.key] = JSON.parse(update.valueJson) as LiveDataMap[string];
  }

  return {
    aceptadas: aceptadas.sort((a, b) => a.indice - b.indice).map(({ update }) => update),
    rechazadas: rechazadas.sort((a, b) => a.indice - b.indice).map(({ rechazada }) => rechazada),
  };
}

// Formato de file_activity «datos_descartados» que ya lee la verificación de
// cargas: «N por <motivo>: clave, clave · ...». El motivo va sin «: » ni
// « · » para que el lector no confunda el separador con el texto.
function mensajeDatosDescartados(rechazadas: ClaveRechazada[]) {
  const agrupadas = new Map<string, string[]>();
  for (const rechazada of rechazadas) {
    const motivo = rechazada.motivo.replace(/: /g, " — ").replace(/ · /g, ", ");
    agrupadas.set(motivo, [...(agrupadas.get(motivo) ?? []), rechazada.clave]);
  }
  return [...agrupadas.entries()]
    .map(([motivo, claves]) => `${claves.length} por ${motivo}: ${claves.slice(0, 12).join(", ")}${claves.length > 12 ? " …" : ""}`)
    .join(" · ")
    .slice(0, 1900);
}

function resumenRechazadas(rechazadas: ClaveRechazada[]) {
  return rechazadas
    .map((rechazada) => `${rechazada.clave}: ${rechazada.motivo}`)
    .join(" · ")
    .slice(0, 1000);
}

// Cierre de revisión sin publicación: ninguna clave se aceptó, así que no se
// crea evento de datos vivos, pero las propuestas no quedan pendientes para
// siempre: se descartan con su motivo en notes, la revisión se cierra y el
// expediente queda integrado con diagnóstico, todo en un batch atómico. El
// centinela es una propuesta transitoria cuya clave primaria hace de guarda
// de invariantes (como failedInvariantStatement con el evento) y se borra en
// el mismo batch: no queda rastro si el batch confirma.
async function cerrarRevisionSinPublicacion(input: {
  closure: LiveDataReviewClosure;
  rechazadas: ClaveRechazada[];
  actor: LiveDataActor;
  fileSnapshot: UploadedFileSnapshot;
  updatedAt: string;
  diagnosticoDescartadas?: boolean;
}) {
  const database = getAtomicD1();
  const { closure, rechazadas, actor, fileSnapshot, updatedAt } = input;
  const sentinelId = `cierre-sin-publicacion:${closure.fileId}:${closure.proposalGeneration}`;
  const notasJson = JSON.stringify(rechazadas.map((rechazada) => ({
    clave: rechazada.clave,
    nota: rechazada.motivo.slice(0, 1000),
  })));
  const notaCierre = `${closure.note} Ningún dato se publicó: ${resumenRechazadas(rechazadas)}`.slice(0, 1000);
  const invariant = (conditionSql: string, ...values: D1Bindable[]) => statement(
    database,
    `INSERT INTO document_data_proposals (id, file_id, generation, key, value_json, value_type)
     SELECT ?, ?, ?, '__cierre_sin_publicacion__', 'null', 'null'
     WHERE NOT (${conditionSql})`,
    sentinelId,
    closure.fileId,
    closure.proposalGeneration,
    ...values,
  );
  const statements: AtomicD1Statement[] = [
    statement(
      database,
      `INSERT INTO document_data_proposals (id, file_id, generation, key, value_json, value_type, status)
       VALUES (?, ?, ?, '__cierre_sin_publicacion__', 'null', 'null', 'centinela')`,
      sentinelId,
      closure.fileId,
      closure.proposalGeneration,
    ),
    statement(
      database,
      `UPDATE document_data_proposals AS propuesta
       SET notes = notas.nota, updated_at = ?
       FROM (
         SELECT json_extract(item.value, '$.clave') AS clave,
                json_extract(item.value, '$.nota') AS nota
         FROM json_each(?) AS item
       ) AS notas
       WHERE propuesta.file_id = ? AND propuesta.generation = ?
         AND propuesta.key = notas.clave AND propuesta.status = 'pendiente'`,
      updatedAt,
      notasJson,
      closure.fileId,
      closure.proposalGeneration,
    ),
    statement(
      database,
      `UPDATE document_data_proposals
       SET status = 'descartado_automatico', updated_at = ?
       WHERE file_id = ? AND generation = ? AND status = 'pendiente'`,
      updatedAt,
      closure.fileId,
      closure.proposalGeneration,
    ),
    invariant(
      `NOT EXISTS (
         SELECT 1 FROM document_data_proposals
         WHERE file_id = ? AND generation = ? AND status = 'pendiente'
       ) AND (
         SELECT COUNT(*) FROM document_data_proposals
         WHERE file_id = ? AND generation = ? AND status = 'descartado_automatico'
       ) = ?`,
      closure.fileId,
      closure.proposalGeneration,
      closure.fileId,
      closure.proposalGeneration,
      closure.proposalCount,
    ),
  ];
  if (closure.mode === "reservation") {
    statements.push(statement(
      database,
      `UPDATE file_reviews
       SET action = ?, note = ?, proposal_count = ?, publication_revision = NULL,
           claimed_at = '', lease_expires_at = ''
       WHERE id = ? AND file_id = ? AND action = ?`,
      closure.completedAction,
      notaCierre,
      closure.proposalCount,
      closure.reservationId,
      closure.fileId,
      closure.processingAction,
    ));
    statements.push(invariant(
      `EXISTS (
         SELECT 1 FROM file_reviews
         WHERE id = ? AND file_id = ? AND action = ? AND publication_revision IS NULL
       )`,
      closure.reservationId,
      closure.fileId,
      closure.completedAction,
    ));
  } else {
    statements.push(statement(
      database,
      `INSERT OR IGNORE INTO file_reviews (
         file_id, action, note, proposal_count, publication_revision,
         request_key, actor_email, actor_name, created_at
       ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
      closure.fileId,
      closure.completedAction,
      notaCierre,
      closure.proposalCount,
      closure.requestKey,
      actor.email,
      actor.displayName,
      updatedAt,
    ));
    statements.push(invariant(
      `EXISTS (
         SELECT 1 FROM file_reviews
         WHERE file_id = ? AND request_key = ? AND action = ?
       )`,
      closure.fileId,
      closure.requestKey,
      closure.completedAction,
    ));
  }
  statements.push(statement(
    database,
    `UPDATE uploaded_files
     SET status = 'integrado', processing_stage = 'sincronizado',
         processing_progress = 100, processing_summary = ?, requires_review = 0,
         review_status = 'aprobado_con_alertas', reviewed_by_email = ?,
         reviewed_by_name = ?, reviewed_at = ?, updated_at = ?
     WHERE id = ? AND deleted_at = ''
       AND publication_revision IS ? AND updated_at = ?`,
    `Ningún dato se publicó; ${rechazadas.length} clave(s) rechazada(s) con diagnóstico. ${resumenRechazadas(rechazadas)}`.slice(0, 1000),
    actor.email,
    actor.displayName,
    updatedAt,
    updatedAt,
    closure.fileId,
    fileSnapshot.publicationRevision ?? null,
    fileSnapshot.updatedAt,
  ));
  statements.push(invariant(
    `EXISTS (
       SELECT 1 FROM uploaded_files
       WHERE id = ? AND deleted_at = '' AND updated_at = ?
         AND review_status = 'aprobado_con_alertas'
     )`,
    closure.fileId,
    updatedAt,
  ));
  if (input.diagnosticoDescartadas !== false) {
    statements.push(statement(
      database,
      `INSERT INTO file_activity (
         file_id, event_type, message, actor_email, actor_name, created_at
       ) VALUES (?, 'datos_descartados', ?, ?, ?, ?)`,
      closure.fileId,
      mensajeDatosDescartados(rechazadas),
      actor.email,
      actor.displayName,
      updatedAt,
    ));
  }
  statements.push(statement(
    database,
    "DELETE FROM document_data_proposals WHERE id = ?",
    sentinelId,
  ));
  try {
    await database.batch(statements);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? "");
    throw new Error(`No se pudo cerrar la revisión sin publicación: ${message}`);
  }
}

export async function publishLiveDataUpdates(input: {
  normalized: NormalizedLiveDataUpdate[];
  actor: LiveDataActor;
  area?: string;
  cutoff?: string;
  sourceFileId?: string;
  sourceName?: string;
  message?: string;
  reviewClosure?: LiveDataReviewClosure;
  financialValidation?: unknown;
  monetaryAudit?: unknown;
  sourceAuthority?: unknown;
  affectedViews?: string[];
  // La ingesta automática fusiona las rechazadas con su propio diagnóstico
  // previo en un solo datos_descartados; el resto de llamantes deja que la
  // publicación lo escriba.
  diagnosticoDescartadas?: boolean;
}): Promise<ResultadoPublicacion> {
  if (!input.normalized.length) throw new Error("No hay cambios preparados para publicar.");
  const db = getDb();
  const linkedFileIds = [...new Set([
    ...input.normalized.map((update) => update.sourceFileId),
    String(input.sourceFileId ?? "").trim(),
  ].filter(Boolean))];
  const keys = input.normalized.map((update) => update.key);
  const [currentLiveData, pointRows, fileRows] = await Promise.all([
    readEffectiveLiveData(true),
    recoverInterruptedPointPublications(keys),
    linkedFileIds.length
      ? db.select().from(uploadedFiles).where(sql`${uploadedFiles.id} IN (
          SELECT value FROM json_each(${JSON.stringify(linkedFileIds)})
        )`)
      : Promise.resolve([] as UploadedFileSnapshot[]),
  ]);
  if (fileRows.length !== linkedFileIds.length) {
    throw new Error("Uno de los archivos de origen ya no existe; no se publicara ningun dato.");
  }
  const unavailableFile = fileRows.find((file) => file.deletedAt !== "");
  if (unavailableFile) {
    throw new Error(`El archivo ${unavailableFile.id} esta eliminado; restauralo antes de publicar sus datos.`);
  }
  const pointSnapshots = new Map(pointRows.map((row) => [row.key, row]));
  const fileSnapshots = new Map(fileRows.map((row) => [row.id, row]));
  if (input.reviewClosure) {
    const closureFile = fileSnapshots.get(input.reviewClosure.fileId);
    if (!closureFile || closureFile.proposalGeneration !== input.reviewClosure.proposalGeneration) {
      throw new Error("La generación documental cambió antes de publicar; vuelve a revisar el archivo.");
    }
    if (!Number.isSafeInteger(input.reviewClosure.proposalCount) || input.reviewClosure.proposalCount < 1) {
      throw new Error("El cierre de revisión no contiene un número de propuestas válido.");
    }
    if (input.reviewClosure.publishedKeys) {
      const uniquePublishedKeys = new Set(input.reviewClosure.publishedKeys);
      if (
        uniquePublishedKeys.size !== input.reviewClosure.publishedKeys.length ||
        uniquePublishedKeys.size > input.reviewClosure.proposalCount ||
        input.reviewClosure.publishedKeys.some((key) => !input.normalized.some((update) => update.key === key))
      ) {
        throw new Error("El cierre automático parcial no coincide con las propuestas publicadas.");
      }
    }
  }
  const protectedFileIds = new Set(
    input.actor.financeAccess === true
      ? []
      : fileRows
        .filter((file) => requiresFinanceAccessForDocument(file.area, file.documentType))
        .map((file) => file.id),
  );
  const { aceptadas, rechazadas } = particionarPublicacion({
    normalized: input.normalized,
    actor: input.actor,
    currentValues: currentLiveData.values,
    pointSnapshots,
    protectedFileIds,
    sourceFileId: input.sourceFileId,
  });
  const updatedAt = new Date().toISOString();

  if (!aceptadas.length) {
    if (input.reviewClosure) {
      const closureFile = fileSnapshots.get(input.reviewClosure.fileId);
      if (closureFile) {
        await cerrarRevisionSinPublicacion({
          closure: input.reviewClosure,
          rechazadas,
          actor: input.actor,
          fileSnapshot: closureFile,
          updatedAt,
          diagnosticoDescartadas: input.diagnosticoDescartadas,
        });
      }
    }
    return {
      id: null,
      sourceFileId: String(input.sourceFileId ?? input.normalized[0].sourceFileId).slice(0, 80),
      sourceName: String(input.sourceName ?? input.normalized[0].sourceName).slice(0, 255),
      area: String(input.area ?? input.normalized[0].area).slice(0, 80),
      cutoff: String(input.cutoff ?? input.normalized[0].cutoff).slice(0, 40),
      changeCount: 0,
      message: `Ningún dato se publicó: ${rechazadas.length} clave(s) rechazada(s) con diagnóstico.`,
      financialValidationJson: "",
      monetaryAuditJson: "",
      sourceAuthorityJson: "",
      affectedViewsJson: "",
      verificationJson: "",
      status: "sin_publicacion",
      actorEmail: input.actor.email,
      actorName: input.actor.displayName,
      createdAt: updatedAt,
      verification: null,
      publicadas: [],
      rechazadas,
    };
  }

  const acceptedFileIds = [...new Set([
    ...aceptadas.map((update) => update.sourceFileId),
    ...(input.reviewClosure ? [input.reviewClosure.fileId] : []),
    ...(input.sourceFileId && aceptadas.every((update) => !update.sourceFileId)
      ? [input.sourceFileId]
      : []),
  ].filter(Boolean))];
  const protectedUpdate = aceptadas.find((update) =>
    requiresFinanceAccessForArea(update.area) || isFinancialLiveKey(update.key));
  const protectedFile = acceptedFileIds
    .map((fileId) => fileSnapshots.get(fileId))
    .find((file) => file && requiresFinanceAccessForDocument(file.area, file.documentType));
  const requestedEventArea = String(input.area ?? aceptadas[0].area).slice(0, 80);
  const hasCommercialContent = aceptadas.some((update) => isCommercialLiveKey(update.key)) ||
    acceptedFileIds.some((fileId) => {
      const file = fileSnapshots.get(fileId);
      return file?.area === "comercial" || file?.documentType === "ventas_cobranza";
    });
  const publicationProtected = Boolean(protectedUpdate || protectedFile);
  const eventArea = publicationProtected && !requiresFinanceAccessForArea(requestedEventArea)
    ? hasCommercialContent ? "comercial" : "finanzas"
    : requestedEventArea;
  const updatePayloadJson = JSON.stringify(aceptadas.map((update) => ({
    ...update,
    expectedRevision: pointSnapshots.get(update.key)?.revision ?? null,
  })));
  const filePayloadJson = JSON.stringify(acceptedFileIds.map((fileId) => {
    const file = fileSnapshots.get(fileId);
    return {
      id: fileId,
      expectedPublicationRevision: file?.publicationRevision ?? null,
      expectedUpdatedAt: file?.updatedAt ?? "",
    };
  }));
  assertBoundedAtomicJson("La publicación", updatePayloadJson);
  assertBoundedAtomicJson("El conjunto de archivos", filePayloadJson);
  const financialValidationJson = input.financialValidation ? JSON.stringify(input.financialValidation) : "";
  const monetaryAuditJson = input.monetaryAudit ? JSON.stringify(input.monetaryAudit) : "";
  const sourceAuthorityJson = input.sourceAuthority ? JSON.stringify(input.sourceAuthority) : "";
  const affectedViewsJson = input.affectedViews ? JSON.stringify(input.affectedViews) : "";
  for (const [label, payload] of [
    ["La validación financiera", financialValidationJson],
    ["La auditoría monetaria", monetaryAuditJson],
    ["La autoridad documental", sourceAuthorityJson],
    ["Las vistas afectadas", affectedViewsJson],
  ] as const) {
    if (payload) assertBoundedAtomicJson(label, payload);
  }
  const baseMessage = String(
    input.message ?? `${aceptadas.length} datos actualizados en el Centro de Control.`,
  );
  const eventMessage = (rechazadas.length
    ? `${baseMessage} ${rechazadas.length} clave(s) rechazada(s): ${rechazadas.map((r) => r.clave).join(", ")}.`
    : baseMessage).slice(0, 500);
  const [createdEvent] = await db
    .insert(liveDataEvents)
    .values({
      sourceFileId: String(input.sourceFileId ?? aceptadas[0].sourceFileId).slice(0, 80),
      sourceName: String(input.sourceName ?? aceptadas[0].sourceName).slice(0, 255),
      area: eventArea,
      cutoff: String(input.cutoff ?? aceptadas[0].cutoff).slice(0, 40),
      changeCount: aceptadas.length,
      message: eventMessage,
      financialValidationJson,
      monetaryAuditJson,
      sourceAuthorityJson,
      affectedViewsJson,
      status: "preparing",
      actorEmail: input.actor.email,
      actorName: input.actor.displayName,
      createdAt: updatedAt,
    })
    .returning();
  if (!createdEvent) throw new Error("No se pudo crear la revisión de datos.");

  let event = createdEvent;
  try {
    const database = getAtomicD1();
    const atomicStatements: AtomicD1Statement[] = [];
    atomicStatements.push(statement(
      database,
      `INSERT INTO live_data_history (
         event_id, key, value_json, value_type, area, source_file_id,
         source_name, source_currency, cutoff, actor_email, actor_name, created_at
       )
       SELECT ?,
         json_extract(item.value, '$.key'),
         json_extract(item.value, '$.valueJson'),
         json_extract(item.value, '$.valueType'),
         json_extract(item.value, '$.area'),
         json_extract(item.value, '$.sourceFileId'),
         json_extract(item.value, '$.sourceName'),
         json_extract(item.value, '$.sourceCurrency'),
         json_extract(item.value, '$.cutoff'),
         ?, ?, ?
       FROM json_each(?) AS item`,
      event.id,
      input.actor.email,
      input.actor.displayName,
      updatedAt,
      updatePayloadJson,
    ));
    atomicStatements.push(statement(
      database,
      `WITH updates AS (
         SELECT
           json_extract(item.value, '$.key') AS key,
           json_extract(item.value, '$.valueJson') AS valueJson,
           json_extract(item.value, '$.valueType') AS valueType,
           json_extract(item.value, '$.area') AS area,
           json_extract(item.value, '$.sourceFileId') AS sourceFileId,
           json_extract(item.value, '$.sourceName') AS sourceName,
           json_extract(item.value, '$.sourceCurrency') AS sourceCurrency,
           json_extract(item.value, '$.cutoff') AS cutoff,
           CAST(json_extract(item.value, '$.expectedRevision') AS INTEGER) AS expectedRevision
         FROM json_each(?) AS item
       )
       UPDATE live_data_points AS point
       SET value_json = updates.valueJson,
           value_type = updates.valueType,
           area = updates.area,
           source_file_id = updates.sourceFileId,
           source_name = updates.sourceName,
           source_currency = updates.sourceCurrency,
           cutoff = updates.cutoff,
           revision = ?, updated_by_email = ?, updated_by_name = ?, updated_at = ?
       FROM updates
       WHERE point.key = updates.key
         AND updates.expectedRevision IS NOT NULL
         AND point.revision = updates.expectedRevision`,
      updatePayloadJson,
      event.id,
      input.actor.email,
      input.actor.displayName,
      updatedAt,
    ));
    atomicStatements.push(statement(
      database,
      `INSERT OR IGNORE INTO live_data_points (
         key, value_json, value_type, area, source_file_id, source_name,
         source_currency, cutoff, revision, updated_by_email, updated_by_name, updated_at
       )
       SELECT
         json_extract(item.value, '$.key'),
         json_extract(item.value, '$.valueJson'),
         json_extract(item.value, '$.valueType'),
         json_extract(item.value, '$.area'),
         json_extract(item.value, '$.sourceFileId'),
         json_extract(item.value, '$.sourceName'),
         json_extract(item.value, '$.sourceCurrency'),
         json_extract(item.value, '$.cutoff'),
         ?, ?, ?, ?
       FROM json_each(?) AS item
       WHERE json_extract(item.value, '$.expectedRevision') IS NULL`,
      event.id,
      input.actor.email,
      input.actor.displayName,
      updatedAt,
      updatePayloadJson,
    ));
    atomicStatements.push(failedInvariantStatement(
      database,
      event.id,
      `NOT EXISTS (
         SELECT 1 FROM json_each(?) AS item
         WHERE NOT EXISTS (
           SELECT 1 FROM live_data_points AS point
           WHERE point.key = json_extract(item.value, '$.key')
             AND point.revision = ?
         )
       )`,
      updatePayloadJson,
      event.id,
    ));
    atomicStatements.push(statement(
      database,
      `WITH files AS (
         SELECT
           json_extract(item.value, '$.id') AS id,
           CAST(json_extract(item.value, '$.expectedPublicationRevision') AS INTEGER) AS expectedRevision,
           json_extract(item.value, '$.expectedUpdatedAt') AS expectedUpdatedAt
         FROM json_each(?) AS item
       )
       UPDATE uploaded_files AS file
       SET status = 'integrado', processing_stage = 'sincronizado',
           processing_progress = 100, processing_summary = ?, requires_review = 0,
           review_status = 'aprobado', reviewed_by_email = ?, reviewed_by_name = ?,
           reviewed_at = ?, publication_revision = ?, published_at = ?, updated_at = ?
       FROM files
       WHERE file.id = files.id AND file.deleted_at = ''
         AND file.publication_revision IS files.expectedRevision
         AND file.updated_at = files.expectedUpdatedAt`,
      filePayloadJson,
      `${aceptadas.length} datos normalizados y publicados en la revisión ${event.id}.`,
      input.actor.email,
      input.actor.displayName,
      updatedAt,
      event.id,
      updatedAt,
      updatedAt,
    ));
    atomicStatements.push(failedInvariantStatement(
      database,
      event.id,
      `NOT EXISTS (
         SELECT 1 FROM json_each(?) AS item
         WHERE NOT EXISTS (
           SELECT 1 FROM uploaded_files AS file
           WHERE file.id = json_extract(item.value, '$.id')
             AND file.deleted_at = ''
             AND file.publication_revision = ?
             AND file.updated_at = ?
         )
       )`,
      filePayloadJson,
      event.id,
      updatedAt,
    ));
    atomicStatements.push(statement(
      database,
      `INSERT INTO file_activity (
         file_id, event_type, message, actor_email, actor_name, created_at
       )
       SELECT json_extract(item.value, '$.id'), 'datos_publicados', ?, ?, ?, ?
       FROM json_each(?) AS item`,
      `${aceptadas.length} datos publicados en la revisión ${event.id}; las pantallas han quedado sincronizadas.`,
      input.actor.email,
      input.actor.displayName,
      updatedAt,
      filePayloadJson,
    ));
    let extraStatements = 0;
    if (rechazadas.length && acceptedFileIds.length && input.diagnosticoDescartadas !== false) {
      extraStatements += 1;
      atomicStatements.push(statement(
        database,
        `INSERT INTO file_activity (
           file_id, event_type, message, actor_email, actor_name, created_at
         )
         SELECT json_extract(item.value, '$.id'), 'datos_descartados', ?, ?, ?, ?
         FROM json_each(?) AS item`,
        mensajeDatosDescartados(rechazadas),
        input.actor.email,
        input.actor.displayName,
        updatedAt,
        filePayloadJson,
      ));
    }
    if (input.reviewClosure) {
      const closure = input.reviewClosure;
      const acceptedKeys = new Set(aceptadas.map((update) => update.key));
      const publishedProposalKeys = (closure.publishedKeys ?? input.normalized.map((update) => update.key))
        .filter((key) => acceptedKeys.has(key));
      const publishedProposalKeysJson = JSON.stringify(publishedProposalKeys);
      const closureNote = (rechazadas.length
        ? `${closure.note} Rechazadas con diagnóstico: ${resumenRechazadas(rechazadas)}`
        : closure.note).slice(0, 1000);
      if (rechazadas.length) {
        extraStatements += 1;
        atomicStatements.push(statement(
          database,
          `UPDATE document_data_proposals AS propuesta
           SET notes = notas.nota, updated_at = ?
           FROM (
             SELECT json_extract(item.value, '$.clave') AS clave,
                    json_extract(item.value, '$.nota') AS nota
             FROM json_each(?) AS item
           ) AS notas
           WHERE propuesta.file_id = ? AND propuesta.generation = ?
             AND propuesta.key = notas.clave AND propuesta.status = 'pendiente'`,
          updatedAt,
          JSON.stringify(rechazadas.map((rechazada) => ({
            clave: rechazada.clave,
            nota: rechazada.motivo.slice(0, 1000),
          }))),
          closure.fileId,
          closure.proposalGeneration,
        ));
      }
      atomicStatements.push(statement(
        database,
        `UPDATE document_data_proposals
         SET status = CASE
               WHEN key IN (SELECT value FROM json_each(?)) THEN 'publicado'
               ELSE 'descartado_automatico'
             END,
             updated_at = ?
         WHERE file_id = ? AND generation = ? AND status = 'pendiente'`,
        publishedProposalKeysJson,
        updatedAt,
        closure.fileId,
        closure.proposalGeneration,
      ));
      atomicStatements.push(failedInvariantStatement(
        database,
        event.id,
        `NOT EXISTS (
           SELECT 1 FROM document_data_proposals
           WHERE file_id = ? AND generation = ? AND status = 'pendiente'
         )`,
        closure.fileId,
        closure.proposalGeneration,
      ));
      atomicStatements.push(failedInvariantStatement(
        database,
        event.id,
        `(
           SELECT COUNT(*) FROM document_data_proposals
           WHERE file_id = ? AND generation = ?
             AND status IN ('publicado', 'descartado_automatico')
         ) = ? AND (
           SELECT COUNT(*) FROM document_data_proposals
           WHERE file_id = ? AND generation = ? AND status = 'publicado'
         ) = ?`,
        closure.fileId,
        closure.proposalGeneration,
        closure.proposalCount,
        closure.fileId,
        closure.proposalGeneration,
        publishedProposalKeys.length,
      ));
      if (closure.mode === "reservation") {
        atomicStatements.push(statement(
          database,
          `UPDATE file_reviews
           SET action = ?, note = ?, proposal_count = ?, publication_revision = ?,
               claimed_at = '', lease_expires_at = ''
           WHERE id = ? AND file_id = ? AND action = ?`,
          closure.completedAction,
          closureNote,
          closure.proposalCount,
          event.id,
          closure.reservationId,
          closure.fileId,
          closure.processingAction,
        ));
        atomicStatements.push(failedInvariantStatement(
          database,
          event.id,
          `EXISTS (
             SELECT 1 FROM file_reviews
             WHERE id = ? AND file_id = ? AND action = ? AND publication_revision = ?
           )`,
          closure.reservationId,
          closure.fileId,
          closure.completedAction,
          event.id,
        ));
      } else {
        atomicStatements.push(statement(
          database,
          `INSERT OR IGNORE INTO file_reviews (
             file_id, action, note, proposal_count, publication_revision,
             request_key, actor_email, actor_name, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          closure.fileId,
          closure.completedAction,
          closureNote,
          closure.proposalCount,
          event.id,
          closure.requestKey,
          input.actor.email,
          input.actor.displayName,
          updatedAt,
        ));
        atomicStatements.push(failedInvariantStatement(
          database,
          event.id,
          `EXISTS (
             SELECT 1 FROM file_reviews
             WHERE file_id = ? AND request_key = ? AND action = ? AND publication_revision = ?
           )`,
          closure.fileId,
          closure.requestKey,
          closure.completedAction,
          event.id,
        ));
      }
    }
    atomicStatements.push(statement(
      database,
      "UPDATE live_data_events SET status = 'published' WHERE id = ? AND status = 'preparing'",
      event.id,
    ));
    atomicStatements.push(failedInvariantStatement(
      database,
      event.id,
      "EXISTS (SELECT 1 FROM live_data_events WHERE id = ? AND status = 'published')",
      event.id,
    ));
    if (atomicStatements.length !== expectedAtomicPublicationStatementCount(Boolean(input.reviewClosure), extraStatements)) {
      throw new Error("La publicación no coincide con el contrato transaccional esperado.");
    }
    if (atomicStatements.length > MAX_ATOMIC_PUBLICATION_STATEMENTS) {
      throw new Error("La publicación supera el presupuesto transaccional seguro.");
    }
    await database.batch(atomicStatements);
    event = { ...event, status: "published" };
  } catch (error) {
    try {
      const committedEvent = await settleFailedPreparingEvent(event.id);
      if (committedEvent) {
        // A lost Worker response can make an already committed D1 batch reject
        // locally. The durable event is authoritative and must not be undone.
        event = committedEvent;
      } else {
        throw error;
      }
    } catch (settlementError) {
      if (settlementError === error) {
        if (isConcurrentPublicationRejection(error)) {
          throw new Error(
            "Alguien más publicó un cambio para el mismo dato justo antes; vuelve a intentarlo con los valores más recientes.",
          );
        }
        throw error;
      }
      throw new AggregateError(
        [error, settlementError],
        `No se pudo confirmar el resultado de la revisión ${event.id}.`,
      );
    }
  }

  const verification = await verifyPublishedLiveData({
    eventId: event.id,
    updates: aceptadas,
    sourceFileIds: acceptedFileIds,
  }).catch((error): PublicationVerification => ({
    status: "failed",
    revision: event.id,
    checkedKeys: aceptadas.length,
    visibleKeys: 0,
    affectedViews: input.affectedViews ?? [],
    issues: [error instanceof Error ? error.message : "La comprobación posterior no pudo ejecutarse."],
    checkedAt: new Date().toISOString(),
  }));
  return {
    ...event,
    verification,
    publicadas: aceptadas.map((update) => update.key),
    rechazadas,
  };
}
