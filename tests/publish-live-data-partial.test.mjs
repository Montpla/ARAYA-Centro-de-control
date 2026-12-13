import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

import * as liveData from "../lib/live-data.ts";
import * as recovery from "../lib/live-data-publication-recovery.ts";
import * as accumulatingSeries from "../lib/accumulating-series.ts";
import { LIVE_DATA_SCHEMA } from "../lib/live-data-schema.ts";

// Publicación por grupos con D1 simulada: el doble interpreta las sentencias
// del batch atómico sobre un estado en memoria (puntos, eventos, archivos,
// propuestas, revisiones y actividad), incluidos los invariantes que en D1
// hacen rollback. Así se comprueba el resultado real de publicar, no sólo la
// partición.

const holder = { estado: null };

function tabla(nombre) {
  return new Proxy({ __nombre: nombre }, {
    get: (destino, propiedad) => (propiedad in destino
      ? destino[propiedad]
      : { tabla: nombre, columna: propiedad }),
  });
}

function nuevoEstado() {
  const estado = {
    values: {},
    points: new Map(),
    events: [],
    nextEventId: 100,
    files: new Map(),
    proposals: [],
    reviews: [],
    activity: [],
    history: [],
    batches: [],
  };
  estado.db = {
    select: () => ({
      from: (table) => ({
        where: () => {
          const rows = table.__nombre === "live_data_points"
            ? [...estado.points.values()]
            : table.__nombre === "live_data_events"
              ? estado.events
              : [...estado.files.values()];
          const promesa = Promise.resolve(rows);
          promesa.limit = async (n) => rows.slice(0, n);
          return promesa;
        },
      }),
    }),
    insert: () => ({
      values: (valores) => ({
        returning: async () => {
          const event = { id: estado.nextEventId++, verificationJson: "", ...valores };
          estado.events.push(event);
          return [event];
        },
      }),
    }),
    update: () => ({
      set: (valores) => ({
        where: async () => {
          for (const event of estado.events) {
            if (event.status === "preparing") Object.assign(event, valores);
          }
        },
      }),
    }),
  };
  estado.d1 = {
    prepare: (sql) => ({ bind: (...values) => ({ sql, values }) }),
    batch: async (statements) => {
      const copia = structuredClone({
        points: [...estado.points.entries()],
        events: estado.events,
        files: [...estado.files.entries()],
        proposals: estado.proposals,
        reviews: estado.reviews,
        activity: estado.activity,
        history: estado.history,
      });
      try {
        for (const statement of statements) aplicar(estado, statement.sql, statement.values);
      } catch (error) {
        estado.points = new Map(copia.points);
        estado.events = copia.events;
        estado.files = new Map(copia.files);
        estado.proposals = copia.proposals;
        estado.reviews = copia.reviews;
        estado.activity = copia.activity;
        estado.history = copia.history;
        throw error;
      }
      estado.batches.push(statements.length);
      return statements.map(() => ({ success: true }));
    },
  };
  return estado;
}

function evaluarInvariante(estado, condicion, binds) {
  if (condicion.includes("live_data_points") && condicion.includes("revision = ?")) {
    const [payload, eventId] = binds;
    return JSON.parse(payload).every((item) => estado.points.get(item.key)?.revision === eventId);
  }
  if (condicion.includes("uploaded_files") && condicion.includes("publication_revision = ?")) {
    const [payload, eventId, updatedAt] = binds;
    return JSON.parse(payload).every((item) => {
      const file = estado.files.get(item.id);
      return file && file.deletedAt === "" && file.publicationRevision === eventId && file.updatedAt === updatedAt;
    });
  }
  if (condicion.includes("aprobado_con_alertas")) {
    const [fileId, updatedAt] = binds;
    const file = estado.files.get(fileId);
    return Boolean(file) && file.deletedAt === "" && file.updatedAt === updatedAt &&
      file.reviewStatus === "aprobado_con_alertas";
  }
  if (condicion.includes("document_data_proposals") && condicion.includes("descartado_automatico") && binds.length === 5) {
    const [fileId, generation, , , count] = binds;
    const propuestas = estado.proposals.filter((p) => p.fileId === fileId && p.generation === generation);
    return !propuestas.some((p) => p.status === "pendiente") &&
      propuestas.filter((p) => p.status === "descartado_automatico").length === count;
  }
  if (condicion.includes("document_data_proposals") && condicion.includes("COUNT(*)")) {
    const [fileId, generation, proposalCount, , , publishedCount] = binds;
    const propuestas = estado.proposals.filter((p) => p.fileId === fileId && p.generation === generation);
    return propuestas.filter((p) => ["publicado", "descartado_automatico"].includes(p.status)).length === proposalCount &&
      propuestas.filter((p) => p.status === "publicado").length === publishedCount;
  }
  if (condicion.includes("document_data_proposals")) {
    const [fileId, generation] = binds;
    return !estado.proposals.some(
      (p) => p.fileId === fileId && p.generation === generation && p.status === "pendiente",
    );
  }
  if (condicion.includes("file_reviews") && condicion.includes("request_key")) {
    const [fileId, requestKey, action, eventId] = binds;
    return estado.reviews.some((review) =>
      review.fileId === fileId && review.requestKey === requestKey && review.action === action &&
      (eventId === undefined || review.publicationRevision === eventId));
  }
  if (condicion.includes("file_reviews")) {
    const [reservationId, fileId, action, eventId] = binds;
    return estado.reviews.some((review) =>
      review.id === reservationId && review.fileId === fileId && review.action === action &&
      (condicion.includes("publication_revision IS NULL")
        ? review.publicationRevision === null
        : review.publicationRevision === eventId));
  }
  if (condicion.includes("live_data_events")) {
    return estado.events.some((event) => event.id === binds[0] && event.status === "published");
  }
  throw new Error(`Invariante no simulado: ${condicion}`);
}

function aplicar(estado, sql, binds) {
  const texto = sql.replace(/\s+/g, " ");
  if (texto.startsWith("INSERT INTO document_data_proposals (id, file_id, generation, key, value_json, value_type, status)")) {
    estado.proposals.push({
      id: binds[0], fileId: binds[1], generation: binds[2], key: "__cierre_sin_publicacion__",
      status: "centinela", notes: "",
    });
    return;
  }
  if (texto.startsWith("INSERT INTO document_data_proposals (id, file_id, generation, key, value_json, value_type) SELECT")) {
    const condicion = texto.slice(texto.indexOf("WHERE NOT (") + "WHERE NOT (".length, -1);
    if (!evaluarInvariante(estado, condicion, binds.slice(3))) {
      throw new Error("UNIQUE constraint failed: document_data_proposals.id");
    }
    return;
  }
  if (texto.startsWith("INSERT INTO live_data_events (id, actor_email, actor_name)")) {
    const condicion = texto.slice(texto.indexOf("WHERE NOT (") + "WHERE NOT (".length, -1);
    if (!evaluarInvariante(estado, condicion, binds.slice(1))) {
      throw new Error("UNIQUE constraint failed: live_data_events.id");
    }
    return;
  }
  if (texto.startsWith("INSERT INTO live_data_history")) {
    const [eventId, , , , payload] = binds;
    for (const item of JSON.parse(payload)) estado.history.push({ eventId, key: item.key });
    return;
  }
  if (texto.startsWith("WITH updates AS")) {
    const [payload, eventId, email, name, updatedAt] = binds;
    for (const item of JSON.parse(payload)) {
      const point = estado.points.get(item.key);
      if (point && item.expectedRevision !== null && point.revision === item.expectedRevision) {
        Object.assign(point, {
          valueJson: item.valueJson, valueType: item.valueType, area: item.area,
          sourceFileId: item.sourceFileId, sourceName: item.sourceName,
          sourceCurrency: item.sourceCurrency, cutoff: item.cutoff, revision: eventId,
          updatedByEmail: email, updatedByName: name, updatedAt,
        });
      }
    }
    return;
  }
  if (texto.startsWith("INSERT OR IGNORE INTO live_data_points")) {
    const [eventId, email, name, updatedAt, payload] = binds;
    for (const item of JSON.parse(payload)) {
      if (item.expectedRevision === null && !estado.points.has(item.key)) {
        estado.points.set(item.key, {
          key: item.key, valueJson: item.valueJson, valueType: item.valueType, area: item.area,
          sourceFileId: item.sourceFileId, sourceName: item.sourceName,
          sourceCurrency: item.sourceCurrency, cutoff: item.cutoff, revision: eventId,
          updatedByEmail: email, updatedByName: name, updatedAt,
        });
      }
    }
    return;
  }
  if (texto.startsWith("WITH files AS")) {
    const [payload, summary, email, name, reviewedAt, eventId, publishedAt, updatedAt] = binds;
    for (const item of JSON.parse(payload)) {
      const file = estado.files.get(item.id);
      if (file && file.deletedAt === "" &&
        (file.publicationRevision ?? null) === item.expectedPublicationRevision &&
        file.updatedAt === item.expectedUpdatedAt) {
        Object.assign(file, {
          status: "integrado", processingStage: "sincronizado", processingProgress: 100,
          processingSummary: summary, requiresReview: false, reviewStatus: "aprobado",
          reviewedByEmail: email, reviewedByName: name, reviewedAt,
          publicationRevision: eventId, publishedAt, updatedAt,
        });
      }
    }
    return;
  }
  if (texto.startsWith("INSERT INTO file_activity") && texto.includes("json_each")) {
    const [message, email, name, createdAt, payload] = binds;
    const eventType = texto.includes("'datos_descartados'") ? "datos_descartados" : "datos_publicados";
    for (const item of JSON.parse(payload)) {
      estado.activity.push({ fileId: item.id, eventType, message, actorEmail: email, actorName: name, createdAt });
    }
    return;
  }
  if (texto.startsWith("INSERT INTO file_activity")) {
    const [fileId, message, email, name, createdAt] = binds;
    estado.activity.push({ fileId, eventType: "datos_descartados", message, actorEmail: email, actorName: name, createdAt });
    return;
  }
  if (texto.startsWith("UPDATE document_data_proposals AS propuesta")) {
    const [updatedAt, payload, fileId, generation] = binds;
    for (const nota of JSON.parse(payload)) {
      const propuesta = estado.proposals.find(
        (p) => p.fileId === fileId && p.generation === generation && p.key === nota.clave && p.status === "pendiente",
      );
      if (propuesta) { propuesta.notes = nota.nota; propuesta.updatedAt = updatedAt; }
    }
    return;
  }
  if (texto.startsWith("UPDATE document_data_proposals SET status = CASE")) {
    const [publishedKeysJson, updatedAt, fileId, generation] = binds;
    const publicadas = new Set(JSON.parse(publishedKeysJson));
    for (const propuesta of estado.proposals) {
      if (propuesta.fileId === fileId && propuesta.generation === generation && propuesta.status === "pendiente") {
        propuesta.status = publicadas.has(propuesta.key) ? "publicado" : "descartado_automatico";
        propuesta.updatedAt = updatedAt;
      }
    }
    return;
  }
  if (texto.startsWith("UPDATE document_data_proposals SET status = 'descartado_automatico'")) {
    const [updatedAt, fileId, generation] = binds;
    for (const propuesta of estado.proposals) {
      if (propuesta.fileId === fileId && propuesta.generation === generation && propuesta.status === "pendiente") {
        propuesta.status = "descartado_automatico";
        propuesta.updatedAt = updatedAt;
      }
    }
    return;
  }
  if (texto.startsWith("UPDATE file_reviews")) {
    const sinPublicacion = texto.includes("publication_revision = NULL");
    const [action, note, count, cuarto, quinto, sexto, septimo] = binds;
    const reservationId = sinPublicacion ? cuarto : quinto;
    const fileId = sinPublicacion ? quinto : sexto;
    const processingAction = sinPublicacion ? sexto : septimo;
    const review = estado.reviews.find(
      (r) => r.id === reservationId && r.fileId === fileId && r.action === processingAction,
    );
    if (review) {
      review.action = action;
      review.note = note;
      review.proposalCount = count;
      review.publicationRevision = sinPublicacion ? null : cuarto;
    }
    return;
  }
  if (texto.startsWith("INSERT OR IGNORE INTO file_reviews")) {
    const sinPublicacion = texto.includes("?, NULL, ?");
    const [fileId, action, note, count, quinto, sexto, septimo, octavo, noveno] = binds;
    const requestKey = sinPublicacion ? quinto : sexto;
    if (!estado.reviews.some((r) => r.requestKey === requestKey)) {
      estado.reviews.push({
        id: estado.reviews.length + 1, fileId, action, note, proposalCount: count,
        publicationRevision: sinPublicacion ? null : quinto, requestKey,
        actorEmail: sinPublicacion ? sexto : septimo,
        actorName: sinPublicacion ? septimo : octavo,
        createdAt: sinPublicacion ? octavo : noveno,
      });
    }
    return;
  }
  if (texto.startsWith("UPDATE uploaded_files SET status = 'integrado'")) {
    const [summary, email, name, reviewedAt, updatedAt, fileId, expectedRevision, expectedUpdatedAt] = binds;
    const file = estado.files.get(fileId);
    if (file && file.deletedAt === "" &&
      (file.publicationRevision ?? null) === expectedRevision &&
      file.updatedAt === expectedUpdatedAt) {
      Object.assign(file, {
        status: "integrado", processingStage: "sincronizado", processingProgress: 100,
        processingSummary: summary, requiresReview: false,
        reviewStatus: "aprobado_con_alertas", reviewedByEmail: email,
        reviewedByName: name, reviewedAt, updatedAt,
      });
    }
    return;
  }
  if (texto.startsWith("UPDATE live_data_events SET status = 'published'")) {
    const event = estado.events.find((e) => e.id === binds[0]);
    if (event && event.status === "preparing") event.status = "published";
    return;
  }
  if (texto.startsWith("DELETE FROM document_data_proposals")) {
    estado.proposals = estado.proposals.filter((p) => p.id !== binds[0]);
    return;
  }
  throw new Error(`Sentencia no simulada: ${texto.slice(0, 120)}`);
}

async function transpilar(ruta) {
  const source = await readFile(new URL(ruta, import.meta.url), "utf8");
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}

async function loadPublisher() {
  const contractModule = { exports: {} };
  const semilla = {
    monthlyPlan: [
      { month: "jun 25", planned: 0, actual: 0 },
      { month: "jul", planned: 1, actual: null },
    ],
    projectSnapshot: { overallProgress: 10, plannedProgress: 20 },
    advances: [],
  };
  vm.runInNewContext(await transpilar("../lib/live-data-contract.ts"), {
    module: contractModule,
    exports: contractModule.exports,
    require: (specifier) => {
      if (specifier === "server-only") return {};
      if (specifier === "./dashboard-bootstrap") return { buildDashboardBootstrap: () => ({ semilla }) };
      if (specifier === "./live-data") return liveData;
      if (specifier === "./live-data-schema") return { LIVE_DATA_SCHEMA };
      throw new Error(`Unexpected import: ${specifier}`);
    },
    console, Date, JSON, Map, Number, Object, RegExp, Set,
  });

  const publisherModule = { exports: {} };
  vm.runInNewContext(await transpilar("../lib/publish-live-data.ts"), {
    module: publisherModule,
    exports: publisherModule.exports,
    require: (specifier) => {
      if (specifier === "cloudflare:workers") {
        return { env: { DB: {
          prepare: (sql) => holder.estado.d1.prepare(sql),
          batch: (statements) => holder.estado.d1.batch(statements),
        } } };
      }
      if (specifier === "drizzle-orm") {
        return { and: (...args) => args, eq: (a, b) => ({ a, b }), sql: (strings, ...values) => ({ strings, values }) };
      }
      if (specifier === "../db") return { getDb: () => holder.estado.db };
      if (specifier === "../db/schema") {
        return {
          liveDataEvents: tabla("live_data_events"),
          liveDataPoints: tabla("live_data_points"),
          uploadedFiles: tabla("uploaded_files"),
        };
      }
      if (specifier === "./effective-live-data") {
        return { readEffectiveLiveData: async () => ({
          values: holder.estado.values,
          points: [...holder.estado.points.values()],
          latestEvent: null,
          revision: 0,
        }) };
      }
      if (specifier === "./live-data-publication-recovery") return recovery;
      if (specifier === "./live-data") return liveData;
      if (specifier === "./live-data-contract") return contractModule.exports;
      if (specifier === "./accumulating-series") return accumulatingSeries;
      if (specifier === "./post-publish-verification") {
        return { verifyPublishedLiveData: async ({ eventId, updates }) => ({
          status: "passed", revision: eventId, checkedKeys: updates.length,
          visibleKeys: updates.length, affectedViews: [], issues: [], checkedAt: "",
        }) };
      }
      throw new Error(`Unexpected import: ${specifier}`);
    },
    console, Date, JSON, Map, Number, Object, RegExp, Set, TextEncoder, AggregateError,
  });
  return publisherModule.exports;
}

const actor = { email: "persona@example.com", displayName: "Persona", financeAccess: false };

function dato(key, value, extra = {}) {
  return {
    area: "obra", cutoff: "2026-12-01", key, sourceCurrency: "DOP",
    sourceFileId: "", sourceName: "Informe de obra",
    valueJson: JSON.stringify(value),
    valueType: Array.isArray(value) ? "array" : typeof value,
    ...extra,
  };
}

function conCorteVigente(estado) {
  estado.events.push({ id: 7, status: "published", createdAt: "2026-12-01T00:00:00.000Z" });
  estado.points.set("monthlyPlan.0.actual", {
    key: "monthlyPlan.0.actual", valueJson: "5", valueType: "number", area: "planificacion",
    sourceFileId: "", sourceName: "Informe de obra", sourceCurrency: "DOP",
    cutoff: "2026-12-01", revision: 7, updatedByEmail: actor.email,
    updatedByName: actor.displayName, updatedAt: "2026-12-01T00:00:00.000Z",
  });
  estado.values = { "monthlyPlan.0.actual": 5 };
}

function conArchivoYPropuestas(estado, claves) {
  estado.files.set("archivo-1", {
    id: "archivo-1", deletedAt: "", area: "obra", documentType: "informe",
    proposalGeneration: "gen-1", publicationRevision: null,
    updatedAt: "2026-12-01T00:00:00.000Z", status: "pendiente_revision",
    reviewStatus: "listo_revision",
  });
  estado.proposals = claves.map((key, indice) => ({
    id: `propuesta-${indice}`, fileId: "archivo-1", generation: "gen-1",
    key, status: "pendiente", notes: "",
  }));
}

const cierre = {
  mode: "insert", fileId: "archivo-1", proposalGeneration: "gen-1",
  requestKey: "auto:archivo-1", completedAction: "aprobado_automatico",
  note: "Publicación automática por grupos.", proposalCount: 2,
};

test("corte anterior + válida: publica la válida y aparta la antigua con motivo", async () => {
  const { publishLiveDataUpdates } = await loadPublisher();
  holder.estado = nuevoEstado();
  conCorteVigente(holder.estado);
  const resultado = await publishLiveDataUpdates({
    normalized: [
      dato("monthlyPlan.0.actual", 6, { cutoff: "2026-11-01" }),
      dato("projectSnapshot.overallProgress", 50),
    ],
    actor,
  });
  assert.deepEqual(Array.from(resultado.publicadas), ["projectSnapshot.overallProgress"]);
  assert.equal(resultado.rechazadas.length, 1);
  assert.equal(resultado.rechazadas[0].clave, "monthlyPlan.0.actual");
  assert.equal(resultado.rechazadas[0].codigo, "corte_anterior");
  assert.match(resultado.rechazadas[0].motivo, /corte es anterior/);
  assert.equal(resultado.changeCount, 1);
  assert.equal(holder.estado.points.get("projectSnapshot.overallProgress").revision, resultado.id);
  assert.equal(holder.estado.points.get("monthlyPlan.0.actual").valueJson, "5");
});

test("inválida + válida: publica la válida con el motivo del contrato", async () => {
  const { publishLiveDataUpdates } = await loadPublisher();
  holder.estado = nuevoEstado();
  const resultado = await publishLiveDataUpdates({
    normalized: [
      dato("projectSnapshot.plannedProgress", 101),
      dato("projectSnapshot.overallProgress", 50),
    ],
    actor,
  });
  assert.deepEqual(Array.from(resultado.publicadas), ["projectSnapshot.overallProgress"]);
  assert.equal(resultado.rechazadas[0].codigo, "porcentaje_fuera_de_rango");
  assert.match(resultado.rechazadas[0].motivo, /projectSnapshot\.plannedProgress/);
  assert.equal(resultado.changeCount, 1);
});

test("todas rechazadas: no se crea evento y vuelven todos los motivos", async () => {
  const { publishLiveDataUpdates } = await loadPublisher();
  holder.estado = nuevoEstado();
  conCorteVigente(holder.estado);
  const eventosAntes = holder.estado.events.length;
  const resultado = await publishLiveDataUpdates({
    normalized: [
      dato("monthlyPlan.0.actual", 6, { cutoff: "2026-11-01" }),
      dato("projectSnapshot.plannedProgress", 101),
    ],
    actor,
  });
  assert.equal(resultado.id, null);
  assert.equal(resultado.status, "sin_publicacion");
  assert.equal(resultado.changeCount, 0);
  assert.deepEqual(Array.from(resultado.publicadas), []);
  assert.deepEqual(
    Array.from(resultado.rechazadas, (r) => r.codigo),
    ["corte_anterior", "porcentaje_fuera_de_rango"],
  );
  assert.equal(holder.estado.events.length, eventosAntes);
  assert.equal(holder.estado.batches.length, 0);
});

test("duplicado y financiera sin permiso apartan sólo su clave", async () => {
  const { publishLiveDataUpdates, normalizeLiveDataUpdates } = await loadPublisher();
  holder.estado = nuevoEstado();
  // La normalización ya no tumba el lote por duplicados.
  const normalizados = normalizeLiveDataUpdates({
    updates: [
      { key: "projectSnapshot.overallProgress", value: 50 },
      { key: "projectSnapshot.overallProgress", value: 51 },
    ],
  });
  assert.equal(normalizados.length, 2);
  const resultado = await publishLiveDataUpdates({
    normalized: [
      dato("projectSnapshot.overallProgress", 50),
      dato("projectSnapshot.overallProgress", 51),
      dato("advances", [], { area: "finanzas" }),
      dato("projectSnapshot.plannedProgress", 30),
    ],
    actor,
  });
  assert.deepEqual(
    Array.from(resultado.publicadas),
    ["projectSnapshot.overallProgress", "projectSnapshot.plannedProgress"],
  );
  assert.deepEqual(
    Array.from(resultado.rechazadas, (r) => `${r.clave}:${r.codigo}`),
    ["projectSnapshot.overallProgress:clave_duplicada", "advances:sin_permiso_financiero"],
  );
  assert.equal(holder.estado.points.get("projectSnapshot.overallProgress").valueJson, "50");
});

test("antepasado e hija: se conserva una representación y la otra se aparta", async () => {
  const { publishLiveDataUpdates } = await loadPublisher();
  holder.estado = nuevoEstado();
  const resultado = await publishLiveDataUpdates({
    normalized: [
      dato("monthlyPlan", [
        { month: "jun 25", planned: 0, actual: 0 },
        { month: "jul", planned: 1, actual: null },
      ]),
      dato("monthlyPlan.0.actual", 2),
    ],
    actor,
  });
  assert.deepEqual(Array.from(resultado.publicadas), ["monthlyPlan"]);
  assert.equal(resultado.rechazadas[0].codigo, "ruta_en_conflicto");
});

test("lote válido: igual que hoy, un evento y el batch de nueve sentencias", async () => {
  const { publishLiveDataUpdates } = await loadPublisher();
  holder.estado = nuevoEstado();
  const resultado = await publishLiveDataUpdates({
    normalized: [
      dato("projectSnapshot.overallProgress", 50),
      dato("projectSnapshot.plannedProgress", 30),
    ],
    actor,
  });
  assert.equal(resultado.status, "published");
  assert.equal(resultado.changeCount, 2);
  assert.deepEqual(Array.from(resultado.rechazadas), []);
  assert.equal(resultado.verification.status, "passed");
  assert.deepEqual(holder.estado.batches, [9]);
  assert.equal(holder.estado.history.length, 2);
});

test("cierre de revisión parcial: motivo en notes y diagnóstico en actividad", async () => {
  const { publishLiveDataUpdates } = await loadPublisher();
  holder.estado = nuevoEstado();
  conArchivoYPropuestas(holder.estado, ["projectSnapshot.overallProgress", "projectSnapshot.plannedProgress"]);
  const resultado = await publishLiveDataUpdates({
    normalized: [
      dato("projectSnapshot.overallProgress", 50, { sourceFileId: "archivo-1" }),
      dato("projectSnapshot.plannedProgress", 101, { sourceFileId: "archivo-1" }),
    ],
    actor,
    sourceFileId: "archivo-1",
    reviewClosure: cierre,
  });
  assert.deepEqual(Array.from(resultado.publicadas), ["projectSnapshot.overallProgress"]);
  const [publicada, descartada] = holder.estado.proposals;
  assert.equal(publicada.status, "publicado");
  assert.equal(descartada.status, "descartado_automatico");
  assert.match(descartada.notes, /porcentaje/);
  assert.equal(holder.estado.reviews[0].publicationRevision, resultado.id);
  assert.match(holder.estado.reviews[0].note, /projectSnapshot\.plannedProgress/);
  const diagnostico = holder.estado.activity.find((a) => a.eventType === "datos_descartados");
  assert.ok(diagnostico, "debe quedar diagnóstico datos_descartados");
  assert.match(diagnostico.message, /projectSnapshot\.plannedProgress/);
  assert.equal(holder.estado.files.get("archivo-1").status, "integrado");
});

test("cierre sin publicación: propuestas descartadas con motivo y sin evento", async () => {
  const { publishLiveDataUpdates } = await loadPublisher();
  holder.estado = nuevoEstado();
  conArchivoYPropuestas(holder.estado, ["projectSnapshot.plannedProgress"]);
  const resultado = await publishLiveDataUpdates({
    normalized: [dato("projectSnapshot.plannedProgress", 101, { sourceFileId: "archivo-1" })],
    actor,
    sourceFileId: "archivo-1",
    reviewClosure: { ...cierre, proposalCount: 1 },
  });
  assert.equal(resultado.id, null);
  assert.equal(holder.estado.events.length, 0);
  assert.equal(holder.estado.proposals.length, 1, "el centinela no queda");
  assert.equal(holder.estado.proposals[0].status, "descartado_automatico");
  assert.match(holder.estado.proposals[0].notes, /porcentaje/);
  assert.equal(holder.estado.reviews[0].publicationRevision, null);
  const file = holder.estado.files.get("archivo-1");
  assert.equal(file.status, "integrado");
  assert.equal(file.reviewStatus, "aprobado_con_alertas");
  const diagnostico = holder.estado.activity.find((a) => a.eventType === "datos_descartados");
  assert.ok(diagnostico);
  assert.match(diagnostico.message, /projectSnapshot\.plannedProgress/);
});
