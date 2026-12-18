import { desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../db";
import { ACCUMULATING_SERIES_KEYS, mergeAccumulatingSeries, type SeriesCandidate } from "./accumulating-series";
import { projectCutoffSourceAllowed } from "./narrative-update-scope";
import { parseDetectedProfiles, strongProfileIds } from "./document-fingerprint.ts";
import { applyAccumulatingSections, type SectionPublication } from "./accumulating-sections";
import { liveDataEvents, liveDataHistory, uploadedFiles } from "../db/schema";
import {
  LiveDataMap,
  LiveDataValue,
  isFinancialLiveKey,
  redactFinancialFields,
  requiresFinanceAccessForArea,
  requiresFinanceAccessForDocument,
} from "./live-data";

export type PublishedLiveDataRow = {
  historyId: number;
  eventId: number;
  key: string;
  valueJson: string;
  valueType: string;
  area: string;
  sourceFileId: string;
  sourceName: string;
  sourceCurrency: string;
  cutoff: string;
  actorEmail: string;
  actorName: string;
  createdAt: string;
  eventSourceFileId: string;
  eventSourceName: string;
  eventArea: string;
  eventCutoff: string;
  eventChangeCount: number;
  eventMessage: string;
  eventStatus: string;
  eventActorName: string;
  eventCreatedAt: string;
  linkedFileId: string | null;
  linkedFileDeletedAt: string | null;
  linkedFileSupersededByFileId: string | null;
  linkedFileArea: string | null;
  linkedFileDocumentType: string | null;
  // Huella de contenido del archivo de origen (Fase 3), si la tiene guardada.
  linkedFileDetectedProfilesJson?: string | null;
  eventContainsProtectedHistory?: boolean;
};

export type EffectiveLiveDataPoint = {
  key: string;
  valueJson: string;
  valueType: string;
  area: string;
  sourceFileId: string;
  sourceName: string;
  sourceCurrency: string;
  cutoff: string;
  revision: number;
  updatedByEmail: string;
  updatedByName: string;
  updatedAt: string;
};

export type EffectiveLiveDataEvent = {
  id: number;
  sourceFileId: string;
  sourceName: string;
  area: string;
  cutoff: string;
  changeCount: number;
  message: string;
  actorName: string;
  createdAt: string;
};

export type PublishedLiveDataEventRow = EffectiveLiveDataEvent & {
  status: string;
  linkedFileArea: string | null;
  linkedFileDocumentType: string | null;
  containsProtectedHistory?: boolean;
};

export type EffectiveLiveDataSnapshot = {
  values: LiveDataMap;
  points: EffectiveLiveDataPoint[];
  latestEvent: EffectiveLiveDataEvent | null;
  revision: number;
};

function parseLiveValue(valueJson: string): LiveDataValue | undefined {
  try {
    return JSON.parse(valueJson) as LiveDataValue;
  } catch {
    return undefined;
  }
}

function sourceIsActive(row: PublishedLiveDataRow) {
  // Historical/manual revisions may carry a legacy source identifier without a
  // managed uploaded_files row. Only a managed, soft-deleted source is inactive.
  if (!row.sourceFileId || !row.linkedFileId) return true;
  return row.linkedFileId === row.sourceFileId &&
    row.linkedFileDeletedAt === "" &&
    (row.linkedFileSupersededByFileId ?? "") === "";
}

function fileIsProtected(row: PublishedLiveDataRow) {
  return requiresFinanceAccessForDocument(row.linkedFileArea, row.linkedFileDocumentType);
}

function historyRowClassifiesEventAsProtected(row: Pick<
  PublishedLiveDataRow,
  "key" | "area" | "linkedFileArea" | "linkedFileDocumentType"
>) {
  return requiresFinanceAccessForArea(row.area) ||
    isFinancialLiveKey(row.key) ||
    requiresFinanceAccessForDocument(row.linkedFileArea, row.linkedFileDocumentType);
}

function isStrictAncestorPath(ancestor: string, descendant: string) {
  return descendant.startsWith(`${ancestor}.`);
}

function normalizedCutoff(row: Pick<PublishedLiveDataRow, "cutoff" | "eventCutoff">) {
  const raw = row.cutoff || row.eventCutoff;
  const match = raw.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/);
  if (!match) return "";
  return `${match[1]}-${match[2]}-${match[3] ?? "01"}`;
}

/**
 * A later upload is not necessarily a later business period. Reprocessing an
 * old weekly report used to overwrite Safety week 4 simply because its event
 * id was larger. The source cutoff is the primary ordering key; publication
 * order only resolves corrections of the same period (or legacy undated rows).
 *
 * Cutoff ordering only applies when BOTH rows declare one. A one-off
 * correction with no reporting period (the manual-entry screen, a
 * direct /api/live-data patch) isn't "older" than any dated root just
 * because an empty cutoff sorts below a real date — it isn't tied to any
 * period at all. Comparing it by cutoff let an old whole-array publish
 * (with a real cutoff) permanently outrank a newer, undated correction on
 * one of its fields: the write persisted but never appeared in the live
 * snapshot, exactly the class of silent-discard bug this project keeps
 * running into (found 09/09/2026 correcting urbanismReportAreas).
 */
function compareEffectiveRevision(left: PublishedLiveDataRow, right: PublishedLiveDataRow) {
  const leftCutoff = normalizedCutoff(left);
  const rightCutoff = normalizedCutoff(right);
  if (leftCutoff && rightCutoff && leftCutoff !== rightCutoff) return leftCutoff > rightCutoff ? 1 : -1;
  if (left.eventId !== right.eventId) return left.eventId > right.eventId ? 1 : -1;
  if (left.historyId !== right.historyId) return left.historyId > right.historyId ? 1 : -1;
  return 0;
}

function isNewerRevision(left: PublishedLiveDataRow, right: PublishedLiveDataRow) {
  return compareEffectiveRevision(left, right) > 0;
}

function publicEvent(row: PublishedLiveDataRow, changeCount?: number): EffectiveLiveDataEvent {
  return {
    id: row.eventId,
    sourceFileId: row.eventSourceFileId,
    sourceName: row.eventSourceName,
    area: row.eventArea,
    cutoff: row.eventCutoff,
    changeCount: changeCount ?? row.eventChangeCount,
    message: row.eventMessage,
    actorName: row.eventActorName,
    createdAt: row.eventCreatedAt,
  };
}

export function selectLatestVisiblePublishedEvent(
  events: PublishedLiveDataEventRow[],
  financeAccess: boolean,
) {
  const row = events
    .filter((event) => event.status === "published")
    .sort((left, right) => right.id - left.id)
    .find((event) => financeAccess || !(
      requiresFinanceAccessForArea(event.area) ||
      requiresFinanceAccessForDocument(event.linkedFileArea, event.linkedFileDocumentType) ||
      event.containsProtectedHistory === true
    ));
  if (!row) return null;
  return {
    id: row.id,
    sourceFileId: row.sourceFileId,
    sourceName: row.sourceName,
    area: row.area,
    cutoff: row.cutoff,
    changeCount: row.changeCount,
    message: row.message,
    actorName: row.actorName,
    createdAt: row.createdAt,
  } satisfies EffectiveLiveDataEvent;
}

/**
 * Materializes the current dashboard state from immutable, published history.
 * The mutable live_data_points table is only a write-through cache and is never
 * trusted by readers, so a failed publication or a file delete/restore cannot
 * leave a partially visible dashboard.
 */
export function deriveEffectiveLiveDataSnapshot(
  inputRows: PublishedLiveDataRow[],
  financeAccess: boolean,
): EffectiveLiveDataSnapshot {
  const publishedRows = inputRows.filter((row) => row.eventStatus === "published");
  const eventProtected = new Map<number, boolean>();
  for (const row of publishedRows) {
    if (
      row.eventContainsProtectedHistory === true ||
      requiresFinanceAccessForArea(row.eventArea) ||
      requiresFinanceAccessForArea(row.area) ||
      isFinancialLiveKey(row.key) ||
      fileIsProtected(row)
    ) {
      eventProtected.set(row.eventId, true);
    }
  }

  // Siguiente candidato válido (Fase 3). Antes se elegía UN ganador por clave
  // y los filtros posteriores (fuente retirada, corte de Seguridad, área
  // protegida, JSON corrupto, redacción) podían tumbarlo: la clave desaparecía
  // del snapshot y materializeLiveRoot dejaba la semilla demo, aunque hubiera
  // una publicación anterior perfectamente válida. Ahora cada clave tiene su
  // lista ordenada de candidatos y gana el primero que pasa TODOS los filtros;
  // la semilla sólo aparece si ninguno es válido.
  //
  // La lista no se ordena con compareEffectiveRevision: esa comparación no es
  // transitiva (una fila sin corte se compara por publicación y dos fechadas
  // por corte, así que "sin corte rev 117" > "corte 18/11 rev 114" >
  // "corte 31/10 rev 118" > "sin corte rev 117" es un ciclo) y Array.sort con
  // un comparador así devuelve cualquier orden. El 18/11/2026 eso devolvió
  // Vialidad a 7 %. La regla de siempre se aplica por cabezas: las fechadas
  // van ordenadas por corte (luego publicación) y las sin corte por
  // publicación; entre la mejor fechada que queda y la última sin corte que
  // queda manda la publicada después, y se repite con el siguiente de cada
  // lista. El primer elemento es exactamente el ganador de antes.
  const byPublication = (left: PublishedLiveDataRow, right: PublishedLiveDataRow) =>
    left.eventId !== right.eventId ? left.eventId - right.eventId : left.historyId - right.historyId;
  const datedByKey = new Map<string, PublishedLiveDataRow[]>();
  const undatedByKey = new Map<string, PublishedLiveDataRow[]>();
  for (const row of publishedRows) {
    const bucket = normalizedCutoff(row) ? datedByKey : undatedByKey;
    const list = bucket.get(row.key) ?? [];
    list.push(row);
    bucket.set(row.key, list);
  }
  const orderedCandidates = (key: string): PublishedLiveDataRow[] => {
    const dated = [...(datedByKey.get(key) ?? [])].sort((left, right) =>
      normalizedCutoff(right).localeCompare(normalizedCutoff(left)) || byPublication(right, left));
    const undated = [...(undatedByKey.get(key) ?? [])].sort((left, right) => byPublication(right, left));
    const ordered: PublishedLiveDataRow[] = [];
    let datedIndex = 0;
    let undatedIndex = 0;
    while (datedIndex < dated.length || undatedIndex < undated.length) {
      const nextDated = dated[datedIndex];
      const nextUndated = undated[undatedIndex];
      if (nextDated && nextUndated) {
        if (byPublication(nextUndated, nextDated) > 0) {
          ordered.push(nextUndated);
          undatedIndex += 1;
        } else {
          ordered.push(nextDated);
          datedIndex += 1;
        }
      } else if (nextDated) {
        ordered.push(nextDated);
        datedIndex += 1;
      } else if (nextUndated) {
        ordered.push(nextUndated);
        undatedIndex += 1;
      }
    }
    return ordered;
  };

  // Todos los filtros que antes tumbaban al ganador ya elegido, ahora como
  // condición para ser candidato válido. Devuelve el valor visible o
  // undefined si el candidato no puede ganar para este lector.
  const visibleValueOf = (row: PublishedLiveDataRow): LiveDataValue | undefined => {
    if (!sourceIsActive(row)) return undefined;
    // Un reporte de Seguridad publicado antes de esta regla pudo fijar el
    // corte de la obra; no cuenta (ver projectCutoffSourceAllowed).
    const perfilesFuente = strongProfileIds(parseDetectedProfiles(row.linkedFileDetectedProfilesJson));
    if (!projectCutoffSourceAllowed(
      row.key, row.linkedFileArea || row.area, row.sourceName,
      perfilesFuente.length ? perfilesFuente : undefined,
    )) return undefined;
    if (!financeAccess && requiresFinanceAccessForArea(row.area)) return undefined;
    const parsed = parseLiveValue(row.valueJson);
    if (parsed === undefined) return undefined;
    return financeAccess ? parsed : redactFinancialFields(row.key, parsed);
  };

  const exactWinnerByKey = new Map<string, PublishedLiveDataRow>();
  const visibleValueByKey = new Map<string, LiveDataValue>();
  for (const key of new Set([...datedByKey.keys(), ...undatedByKey.keys()])) {
    for (const candidate of orderedCandidates(key)) {
      const visibleValue = visibleValueOf(candidate);
      if (visibleValue === undefined) continue;
      exactWinnerByKey.set(key, candidate);
      visibleValueByKey.set(key, visibleValue);
      break;
    }
  }

  // La supresión ancestro/hijos va DESPUÉS de elegir ganadores válidos: una
  // raíz completa más nueva sustituye a los hijos anteriores y un hijo más
  // nuevo es un parche deliberado sobre una raíz anterior (materializeLiveRoot
  // lo aplica encima). Si el ancestro no tiene ningún candidato válido, no
  // está en el mapa y sus hijos compiten por sí mismos en vez de quedar
  // suprimidos por un ancestro que ni siquiera se puede mostrar.
  const exactWinners = [...exactWinnerByKey.values()];
  const effectiveByKey = new Map(
    exactWinners
      .filter((candidate) => !exactWinners.some((possibleAncestor) =>
        isStrictAncestorPath(possibleAncestor.key, candidate.key) &&
        isNewerRevision(possibleAncestor, candidate)))
      .map((row) => [row.key, row]),
  );

  const values: LiveDataMap = {};
  const points: EffectiveLiveDataPoint[] = [];
  const visibleRows: PublishedLiveDataRow[] = [];

  for (const row of effectiveByKey.values()) {
    const visibleValue = visibleValueByKey.get(row.key);
    if (visibleValue === undefined) continue;

    const protectedProvenance = !financeAccess && (
      eventProtected.get(row.eventId) === true || fileIsProtected(row)
    );
    values[row.key] = visibleValue;
    points.push({
      key: row.key,
      valueJson: JSON.stringify(visibleValue),
      valueType: row.valueType,
      area: row.area,
      sourceFileId: protectedProvenance ? "" : row.sourceFileId,
      sourceName: protectedProvenance ? "Actualizacion protegida" : row.sourceName,
      sourceCurrency: row.sourceCurrency,
      cutoff: row.cutoff,
      revision: row.eventId,
      updatedByEmail: protectedProvenance ? "" : row.actorEmail,
      updatedByName: protectedProvenance ? "Usuario autorizado" : row.actorName,
      updatedAt: row.createdAt,
    });
    visibleRows.push(row);
  }

  visibleRows.sort((left, right) => right.eventId - left.eventId || right.historyId - left.historyId);
  const latestRow = visibleRows[0];
  let latestEvent: EffectiveLiveDataEvent | null = null;
  if (latestRow) {
    const visibleChangeCount = visibleRows.filter((row) => row.eventId === latestRow.eventId).length;
    latestEvent = publicEvent(latestRow, visibleChangeCount);
    if (!financeAccess && eventProtected.get(latestRow.eventId)) {
      latestEvent = {
        ...latestEvent,
        sourceFileId: "",
        sourceName: "Actualizacion protegida",
        area: latestRow.area,
        message: `${visibleChangeCount} datos autorizados actualizados en el Centro de Control.`,
        actorName: "Usuario autorizado",
      };
    }
  }

  return {
    values,
    points,
    latestEvent,
    revision: latestEvent?.id ?? 0,
  };
}

export function sanitizePublishedHistoryRows(
  inputRows: PublishedLiveDataRow[],
  financeAccess: boolean,
) {
  const protectedEventIds = new Set<number>();
  for (const row of inputRows) {
    if (row.eventStatus === "published" && (
      row.eventContainsProtectedHistory === true ||
      historyRowClassifiesEventAsProtected(row)
    )) protectedEventIds.add(row.eventId);
  }
  return inputRows
    .filter((row) => row.eventStatus === "published")
    .sort((left, right) => right.historyId - left.historyId)
    .flatMap((row) => {
      if (!financeAccess && (
        requiresFinanceAccessForArea(row.eventArea) ||
        requiresFinanceAccessForArea(row.area)
      )) return [];
      const parsed = parseLiveValue(row.valueJson);
      if (parsed === undefined) return [];
      const visibleValue = financeAccess ? parsed : redactFinancialFields(row.key, parsed);
      if (visibleValue === undefined) return [];
      const protectedProvenance = !financeAccess && (
        protectedEventIds.has(row.eventId) || fileIsProtected(row)
      );
      return [{
        ...row,
        valueJson: JSON.stringify(visibleValue),
        sourceFileId: protectedProvenance ? "" : row.sourceFileId,
        sourceName: protectedProvenance ? "Actualizacion protegida" : row.sourceName,
        actorEmail: protectedProvenance ? "" : row.actorEmail,
        actorName: protectedProvenance ? "Usuario autorizado" : row.actorName,
        eventSourceFileId: protectedProvenance ? "" : row.eventSourceFileId,
        eventSourceName: protectedProvenance ? "Actualizacion protegida" : row.eventSourceName,
        eventMessage: protectedProvenance
          ? "Datos autorizados actualizados en el Centro de Control."
          : row.eventMessage,
        eventActorName: protectedProvenance ? "Usuario autorizado" : row.eventActorName,
        linkedFileArea: protectedProvenance ? null : row.linkedFileArea,
        linkedFileDocumentType: protectedProvenance ? null : row.linkedFileDocumentType,
      }];
    });
}

async function readProtectedEventIds(eventIds: number[]) {
  const uniqueIds = [...new Set(eventIds)];
  if (!uniqueIds.length) return new Set<number>();
  const db = getDb();
  const protectedIds = new Set<number>();
  for (let offset = 0; offset < uniqueIds.length; offset += 80) {
    const classifiers = await db
      .select({
        eventId: liveDataHistory.eventId,
        key: liveDataHistory.key,
        area: liveDataHistory.area,
        linkedFileArea: uploadedFiles.area,
        linkedFileDocumentType: uploadedFiles.documentType,
      })
      .from(liveDataHistory)
      .leftJoin(uploadedFiles, eq(liveDataHistory.sourceFileId, uploadedFiles.id))
      .where(inArray(liveDataHistory.eventId, uniqueIds.slice(offset, offset + 80)));
    for (const classifier of classifiers) {
      if (historyRowClassifiesEventAsProtected(classifier)) {
        protectedIds.add(classifier.eventId);
      }
    }
  }
  return protectedIds;
}

async function annotateProtectedEventHistory(rows: PublishedLiveDataRow[]) {
  const protectedIds = await readProtectedEventIds(rows.map((row) => row.eventId));
  return rows.map((row) => ({
    ...row,
    eventContainsProtectedHistory: protectedIds.has(row.eventId),
  }));
}

async function readEffectivePublishedRows() {
  const db = getDb();
  // Rank inside D1 so the five-second poll transfers a bounded candidate list
  // per key; immutable history may grow indefinitely without growing payloads.
  //
  // Fase 3 (siguiente candidato válido): up to K=5 dated rows and K=5 undated
  // rows per key, instead of only the winner of each partition. The JS filters
  // (retired source, Safety cutoff, protected area, corrupt JSON, redaction)
  // can reject the winner, and with a single candidate the key vanished and
  // the demo seed showed through. Five per partition bounds the payload at
  // ten rows per key while covering any realistic run of invalid winners.
  //
  // Partitioning by "has a date" is still essential: compareEffectiveRevision()
  // only orders by cutoff when BOTH rows declare one, so ranking every row of
  // a key by cutoff here (with an empty cutoff sorting last) silently discarded
  // any newer undated correction before the JS tie-break ever saw it —
  // Vialidad stayed at 7 % after a manual correction to 20,4 % on 18/11/2026.
  // deriveEffectiveLiveDataSnapshot() merges both lists with the usual rule
  // and picks the first candidate that passes every filter.
  const rows = await db.all<PublishedLiveDataRow>(sql`
    WITH eligible AS (
      SELECT
        h.id AS historyId,
        h.event_id AS eventId,
        h.key AS key,
        h.value_json AS valueJson,
        h.value_type AS valueType,
        h.area AS area,
        h.source_file_id AS sourceFileId,
        h.source_name AS sourceName,
        h.source_currency AS sourceCurrency,
        h.cutoff AS cutoff,
        h.actor_email AS actorEmail,
        h.actor_name AS actorName,
        h.created_at AS createdAt,
        e.source_file_id AS eventSourceFileId,
        e.source_name AS eventSourceName,
        e.area AS eventArea,
        e.cutoff AS eventCutoff,
        e.change_count AS eventChangeCount,
        e.message AS eventMessage,
        e.status AS eventStatus,
        e.actor_name AS eventActorName,
        e.created_at AS eventCreatedAt,
        f.id AS linkedFileId,
        f.deleted_at AS linkedFileDeletedAt,
        f.superseded_by_file_id AS linkedFileSupersededByFileId,
        f.area AS linkedFileArea,
        f.document_type AS linkedFileDocumentType,
        f.detected_profiles_json AS linkedFileDetectedProfilesJson,
        ROW_NUMBER() OVER (
          PARTITION BY
            h.key,
            COALESCE(NULLIF(h.cutoff, ''), NULLIF(e.cutoff, '')) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]*'
          ORDER BY
            CASE
              WHEN COALESCE(NULLIF(h.cutoff, ''), NULLIF(e.cutoff, '')) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
                THEN substr(COALESCE(NULLIF(h.cutoff, ''), e.cutoff), 1, 10)
              WHEN COALESCE(NULLIF(h.cutoff, ''), NULLIF(e.cutoff, '')) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
                THEN COALESCE(NULLIF(h.cutoff, ''), e.cutoff) || '-01'
              ELSE ''
            END DESC,
            e.id DESC,
            h.id DESC
        ) AS winnerRank
      FROM live_data_history h
      INNER JOIN live_data_events e ON e.id = h.event_id
      LEFT JOIN uploaded_files f ON f.id = h.source_file_id
      WHERE e.status = 'published'
        AND (
          h.source_file_id = ''
          OR f.id IS NULL
          OR (f.deleted_at = '' AND f.superseded_by_file_id = '')
        )
    )
    SELECT
      historyId,
      eventId,
      key,
      valueJson,
      valueType,
      area,
      sourceFileId,
      sourceName,
      sourceCurrency,
      cutoff,
      actorEmail,
      actorName,
      createdAt,
      eventSourceFileId,
      eventSourceName,
      eventArea,
      eventCutoff,
      eventChangeCount,
      eventMessage,
      eventStatus,
      eventActorName,
      eventCreatedAt,
      linkedFileId,
      linkedFileDeletedAt,
      linkedFileSupersededByFileId,
      linkedFileArea,
      linkedFileDocumentType,
      linkedFileDetectedProfilesJson
    FROM eligible
    WHERE winnerRank <= 5
    ORDER BY historyId DESC
  `);
  return annotateProtectedEventHistory(rows);
}

export async function readPublishedLiveDataRows(limit = 200) {
  const db = getDb();
  const rows = await db
    .select({
      historyId: liveDataHistory.id,
      eventId: liveDataHistory.eventId,
      key: liveDataHistory.key,
      valueJson: liveDataHistory.valueJson,
      valueType: liveDataHistory.valueType,
      area: liveDataHistory.area,
      sourceFileId: liveDataHistory.sourceFileId,
      sourceName: liveDataHistory.sourceName,
      sourceCurrency: liveDataHistory.sourceCurrency,
      cutoff: liveDataHistory.cutoff,
      actorEmail: liveDataHistory.actorEmail,
      actorName: liveDataHistory.actorName,
      createdAt: liveDataHistory.createdAt,
      eventSourceFileId: liveDataEvents.sourceFileId,
      eventSourceName: liveDataEvents.sourceName,
      eventArea: liveDataEvents.area,
      eventCutoff: liveDataEvents.cutoff,
      eventChangeCount: liveDataEvents.changeCount,
      eventMessage: liveDataEvents.message,
      eventStatus: liveDataEvents.status,
      eventActorName: liveDataEvents.actorName,
      eventCreatedAt: liveDataEvents.createdAt,
      linkedFileId: uploadedFiles.id,
      linkedFileDeletedAt: uploadedFiles.deletedAt,
      linkedFileSupersededByFileId: uploadedFiles.supersededByFileId,
      linkedFileArea: uploadedFiles.area,
      linkedFileDocumentType: uploadedFiles.documentType,
      linkedFileDetectedProfilesJson: uploadedFiles.detectedProfilesJson,
    })
    .from(liveDataHistory)
    .innerJoin(liveDataEvents, eq(liveDataHistory.eventId, liveDataEvents.id))
    .leftJoin(uploadedFiles, eq(liveDataHistory.sourceFileId, uploadedFiles.id))
    .where(eq(liveDataEvents.status, "published"))
    .orderBy(desc(liveDataHistory.id))
    .limit(Math.max(1, Math.min(limit, 1_000)));
  return annotateProtectedEventHistory(rows);
}

async function readLatestPublishedEvents() {
  const db = getDb();
  const events = await db
    .select({
      id: liveDataEvents.id,
      sourceFileId: liveDataEvents.sourceFileId,
      sourceName: liveDataEvents.sourceName,
      area: liveDataEvents.area,
      cutoff: liveDataEvents.cutoff,
      changeCount: liveDataEvents.changeCount,
      message: liveDataEvents.message,
      actorName: liveDataEvents.actorName,
      createdAt: liveDataEvents.createdAt,
      status: liveDataEvents.status,
      linkedFileArea: uploadedFiles.area,
      linkedFileDocumentType: uploadedFiles.documentType,
    })
    .from(liveDataEvents)
    .leftJoin(uploadedFiles, eq(liveDataEvents.sourceFileId, uploadedFiles.id))
    .where(eq(liveDataEvents.status, "published"))
    .orderBy(desc(liveDataEvents.id))
    .limit(100);
  if (!events.length) return [];
  const protectedEventIds = await readProtectedEventIds(events.map((event) => event.id));
  return events.map((event) => ({
    ...event,
    containsProtectedHistory: protectedEventIds.has(event.id),
  }));
}

// Todas las publicaciones vigentes (de archivos activos) de las series que
// acumulan una fila por reporte; ver lib/accumulating-series.ts.
async function readAccumulatingSeriesRows(): Promise<Array<SeriesCandidate & { key: string }>> {
  const db = getDb();
  return db.all<SeriesCandidate & { key: string }>(sql`
    SELECT h.key AS key, h.value_json AS valueJson, h.event_id AS eventId, h.id AS historyId,
      COALESCE(NULLIF(h.cutoff, ''), e.cutoff) AS cutoff
    FROM live_data_history h
    INNER JOIN live_data_events e ON e.id = h.event_id
    LEFT JOIN uploaded_files f ON f.id = h.source_file_id
    WHERE e.status = 'published'
      AND h.key IN (${sql.join(ACCUMULATING_SERIES_KEYS.map((key) => sql`${key}`), sql`, `)})
      AND (
        h.source_file_id = ''
        OR f.id IS NULL
        OR (f.deleted_at = '' AND f.superseded_by_file_id = '')
      )
  `);
}

// Todas las publicaciones vigentes de secciones descubiertas; ver
// lib/accumulating-sections.ts.
async function readSectionPublications(): Promise<SectionPublication[]> {
  const db = getDb();
  return db.all<SectionPublication>(sql`
    SELECT h.key AS key, h.value_json AS valueJson, h.event_id AS eventId, h.id AS historyId,
      COALESCE(NULLIF(h.cutoff, ''), e.cutoff) AS cutoff, h.source_file_id AS sourceFileId
    FROM live_data_history h
    INNER JOIN live_data_events e ON e.id = h.event_id
    LEFT JOIN uploaded_files f ON f.id = h.source_file_id
    WHERE e.status = 'published'
      AND (h.key = 'discoveredSections' OR h.key LIKE 'discoveredSections.%')
      AND (
        h.source_file_id = ''
        OR f.id IS NULL
        OR (f.deleted_at = '' AND f.superseded_by_file_id = '')
      )
  `);
}

export function applyAccumulatingSeries(
  snapshot: EffectiveLiveDataSnapshot,
  seriesRows: Array<SeriesCandidate & { key: string }>,
) {
  for (const key of ACCUMULATING_SERIES_KEYS) {
    if (!(key in snapshot.values)) continue;
    const merged = mergeAccumulatingSeries(seriesRows.filter((row) => row.key === key));
    if (!merged) continue;
    snapshot.values[key] = merged as LiveDataValue;
    const point = snapshot.points.find((entry) => entry.key === key);
    if (point) point.valueJson = JSON.stringify(merged);
  }
  return snapshot;
}

async function readEffectiveLiveDataUncached(financeAccess: boolean) {
  const [rows, events, seriesRows, sectionRows] = await Promise.all([
    readEffectivePublishedRows(),
    readLatestPublishedEvents(),
    readAccumulatingSeriesRows(),
    readSectionPublications(),
  ]);
  const snapshot = applyAccumulatingSeries(deriveEffectiveLiveDataSnapshot(rows, financeAccess), seriesRows);
  applyAccumulatingSections(snapshot.values, snapshot.points, sectionRows);
  const latestEvent = selectLatestVisiblePublishedEvent(events, financeAccess) ?? snapshot.latestEvent;
  return {
    ...snapshot,
    latestEvent,
    revision: latestEvent?.id ?? 0,
  };
}

// Caché del estado vivo (optimización Cloudflare Free, 18/12/2026).
//
// El panel sondea cada 5 segundos y cada sondeo reconstruía el estado desde
// todo el historial publicado (ventana sobre live_data_history + joins +
// relectura de clasificaciones), lo que disparaba las filas leídas de D1
// (12-17 M/día frente al límite gratuito de 5 M/día) y la CPU por petición.
//
// Ahora cada lectura comprueba primero un sello barato (máximos por índice
// de eventos e historial y última actualización de expedientes): si no ha
// cambiado nada que pueda alterar el estado, se devuelve la copia en memoria
// del isolate. Publicar, retirar o restaurar un expediente cambia el sello,
// así que la frescura se mantiene; el TTL es solo una red de seguridad.
// La copia se clona al devolverla porque algunos llamantes mutan el snapshot.
const EFFECTIVE_CACHE_TTL_MS = 60_000;
type EffectiveSnapshot = Awaited<ReturnType<typeof readEffectiveLiveDataUncached>>;
const effectiveCache = new Map<boolean, { stamp: string; expiresAt: number; snapshot: EffectiveSnapshot }>();
const effectiveInFlight = new Map<boolean, Promise<EffectiveSnapshot>>();

async function readLiveDataStamp(): Promise<string> {
  const db = getDb();
  const rows = await db.all<{ stamp: string }>(sql`
    SELECT
      (SELECT COALESCE(MAX(id), 0) FROM live_data_events) || ':' ||
      (SELECT COALESCE(MAX(id), 0) FROM live_data_history) || ':' ||
      (SELECT COALESCE(MAX(updated_at), '') FROM uploaded_files) || ':' ||
      (SELECT COUNT(*) FROM uploaded_files WHERE deleted_at <> '' OR superseded_by_file_id <> '')
      AS stamp
  `);
  return rows[0]?.stamp ?? "";
}

export async function readEffectiveLiveData(financeAccess: boolean) {
  let stamp = "";
  try {
    stamp = await readLiveDataStamp();
  } catch {
    // Sin sello no se usa la caché: se lee como siempre.
    return readEffectiveLiveDataUncached(financeAccess);
  }
  const cached = effectiveCache.get(financeAccess);
  if (cached && cached.stamp === stamp && cached.expiresAt > Date.now()) {
    return structuredClone(cached.snapshot);
  }
  const inFlightKey = financeAccess;
  let pending = effectiveInFlight.get(inFlightKey);
  if (!pending) {
    pending = readEffectiveLiveDataUncached(financeAccess)
      .then((snapshot) => {
        effectiveCache.set(financeAccess, {
          stamp,
          expiresAt: Date.now() + EFFECTIVE_CACHE_TTL_MS,
          snapshot,
        });
        return snapshot;
      })
      .finally(() => {
        effectiveInFlight.delete(inFlightKey);
      });
    effectiveInFlight.set(inFlightKey, pending);
  }
  return structuredClone(await pending);
}

export async function readPublishedLiveDataHistory(financeAccess: boolean) {
  const rows = await readPublishedLiveDataRows(1_000);
  return sanitizePublishedHistoryRows(rows, financeAccess);
}
