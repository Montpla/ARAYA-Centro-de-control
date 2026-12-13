import * as ganttData from "../lib/gantt-data.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as demoData from "../app/demo-data.ts";
import * as liveData from "../lib/live-data.ts";
import * as urbanismDisciplines from "../lib/urbanism-disciplines.ts";
import { LIVE_DATA_SCHEMA } from "../lib/live-data-schema.ts";

async function loadSpatialIdentityResolver() {
  const source = await readFile(new URL("../lib/spatial-identity-upsert.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const compiledModule = { exports: {} };
  const require = (specifier) => {
    if (specifier === "./live-data") return liveData;
    if (specifier === "../app/demo-data") return demoData;
    if (specifier === "./urbanism-disciplines") return urbanismDisciplines;
    throw new Error(`Unexpected import: ${specifier}`);
  };
  vm.runInNewContext(output, {
    module: compiledModule,
    exports: compiledModule.exports,
    require,
    console,
    JSON,
    Map,
    Set,
  });
  return compiledModule.exports.resolveSpatialIdentityUpdates;
}

async function loadCore() {
  const source = await readFile(new URL("../lib/effective-live-data.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const compiledModule = { exports: {} };
  const schemaStub = new Proxy({}, { get: () => ({}) });
  const accumulatingSeries = await import("../lib/accumulating-series.ts");
  const narrativeScope = await import("../lib/narrative-update-scope.ts");
  const documentFingerprint = await import("../lib/document-fingerprint.ts");
  const accumulatingSections = await import("../lib/accumulating-sections.ts");
  const require = (specifier) => {
    if (specifier === "./accumulating-sections") return accumulatingSections;
    if (specifier === "./live-data") return liveData;
    if (specifier === "./accumulating-series") return accumulatingSeries;
    if (specifier === "./narrative-update-scope") return narrativeScope;
    if (specifier === "./document-fingerprint.ts") return documentFingerprint;
    if (specifier === "drizzle-orm") return { desc: (value) => value, eq: () => ({}), sql: () => ({}) };
    if (specifier === "../db") return { getDb: () => { throw new Error("DB not used in core test"); } };
    if (specifier === "../db/schema") return schemaStub;
    throw new Error(`Unexpected import: ${specifier}`);
  };
  vm.runInNewContext(output, {
    module: compiledModule,
    exports: compiledModule.exports,
    require,
    console,
    JSON,
    Map,
    Set,
  });
  return compiledModule.exports;
}

async function loadRecoveryCore() {
  const source = await readFile(new URL("../lib/live-data-publication-recovery.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const compiledModule = { exports: {} };
  vm.runInNewContext(output, {
    module: compiledModule,
    exports: compiledModule.exports,
    console,
    Date,
    Map,
    Number,
    Set,
  });
  return compiledModule.exports;
}

async function loadLifecycleRecoveryCore() {
  const source = await readFile(new URL("../lib/file-lifecycle-recovery.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const compiledModule = { exports: {} };
  vm.runInNewContext(output, {
    module: compiledModule,
    exports: compiledModule.exports,
    console,
    Date,
    Number,
  });
  return compiledModule.exports;
}

async function loadContractCore() {
  const source = await readFile(new URL("../lib/live-data-contract.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const compiledModule = { exports: {} };
  const bootstrap = {
    schedules: { ganttSchedules: ganttData.ganttSchedules },
    operations: {
      projectSnapshot: {
        overallProgress: 18,
        status: "en_curso",
        cutoff: "2026-06-30",
      },
      apartments: [
        { id: "TH-01", progress: 10, status: "en_curso" },
        { id: "TH-02", progress: 20, status: "terminado" },
      ],
      monthlyPlan: [
        { month: "jun 26", planned: 21.24, actual: 18.23 },
        { month: "ago 26", planned: 40.78, actual: null },
      ],
      buildings: [{
        id: "edificio-1",
        name: "Edificio 1",
        shortName: "1",
        progress: 20,
        planProgress: null,
        deviationDays: 0,
        forecastFinish: "2027-05-31",
        phases: [
          { id: "comun", name: "Obra común", progress: 100 },
          { id: "superestructura", name: "Superestructura", progress: 90 },
        ],
        units: [{
          id: "1-101",
          code: "1-101",
          floor: 1,
          progress: 20,
          status: "en_curso",
          phase: "Superestructura",
          deviationDays: 0,
          responsible: "Obra",
          lastUpdated: "2026-08-11",
          source: "Informe",
          disciplines: [],
          issues: [],
        }],
      }],
      urbanismAreas: [{
        id: "urban-roads",
        name: "Viales",
        category: "Infraestructura",
        progress: 10,
        planned: 12,
        status: "integrado",
        source: "Informe",
        detail: "Viales interiores",
        pendingFields: [],
      }],
      discoveredSections: [],
      safetyWeeklySeries: [],
    },
  };
  const require = (specifier) => {
    if (specifier === "server-only") return {};
    if (specifier === "./live-data-schema") return { LIVE_DATA_SCHEMA };
    if (specifier === "./dashboard-bootstrap") {
      return { buildDashboardBootstrap: () => bootstrap };
    }
    if (specifier === "./live-data") {
      return {
        LIVE_DATA_ROOTS: [
          "projectSnapshot",
          "ganttSchedules",
          "apartments",
          "monthlyPlan",
          "buildings",
          "urbanismAreas",
          "discoveredSections",
          "safetyWeeklySeries",
        ],
        materializeLiveRoot: liveData.materializeLiveRoot,
      };
    }
    throw new Error(`Unexpected import: ${specifier}`);
  };
  vm.runInNewContext(output, {
    module: compiledModule,
    exports: compiledModule.exports,
    require,
    console,
    Date,
    JSON,
    Map,
    Number,
    Object,
    RegExp,
    Set,
  });
  return compiledModule.exports;
}

function row(overrides = {}) {
  return {
    historyId: 1,
    eventId: 1,
    key: "projectSnapshot.overallProgress",
    valueJson: "10",
    valueType: "number",
    area: "obra",
    sourceFileId: "legacy-source",
    sourceName: "Fuente legacy",
    sourceCurrency: "DOP",
    cutoff: "2026-06-30",
    actorEmail: "obra@example.com",
    actorName: "Obra",
    createdAt: "2026-07-01T00:00:00.000Z",
    eventSourceFileId: "legacy-source",
    eventSourceName: "Fuente legacy",
    eventArea: "obra",
    eventCutoff: "2026-06-30",
    eventChangeCount: 1,
    eventMessage: "Dato publicado",
    eventStatus: "published",
    eventActorName: "Obra",
    eventCreatedAt: "2026-07-01T00:00:00.000Z",
    linkedFileId: null,
    linkedFileDeletedAt: null,
    linkedFileArea: null,
    linkedFileDocumentType: null,
    ...overrides,
  };
}

test("effective live view ignores uncommitted revisions and reverses delete/restore", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const olderLegacy = row();
  const deletedWinner = row({
    historyId: 2,
    eventId: 2,
    valueJson: "20",
    sourceFileId: "file-1",
    linkedFileId: "file-1",
    linkedFileDeletedAt: "2026-08-11T10:00:00.000Z",
  });
  const preparing = row({
    historyId: 3,
    eventId: 3,
    valueJson: "30",
    sourceFileId: "",
    linkedFileId: null,
    eventStatus: "preparing",
  });

  const afterDelete = deriveEffectiveLiveDataSnapshot(
    [preparing, deletedWinner, olderLegacy],
    true,
  );
  assert.equal(afterDelete.values[olderLegacy.key], 10);
  assert.equal(afterDelete.revision, 1);

  const restoredWinner = { ...deletedWinner, linkedFileDeletedAt: "" };
  const afterRestore = deriveEffectiveLiveDataSnapshot(
    [preparing, restoredWinner, olderLegacy],
    true,
  );
  assert.equal(afterRestore.values[olderLegacy.key], 20);
  assert.equal(afterRestore.revision, 2);
});

test("effective live view orders revisions by business cutoff before upload order", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const latestPeriod = row({
    historyId: 20,
    eventId: 20,
    key: "safetyMetrics",
    valueJson: JSON.stringify([{ label: "Horas-persona", value: "192", detail: "Semana 4" }]),
    cutoff: "2026-07-27",
    eventCutoff: "2026-07-27",
  });
  const reprocessedOlderPeriod = row({
    historyId: 61,
    eventId: 61,
    key: "safetyMetrics",
    valueJson: JSON.stringify([{ label: "Horas-persona", value: "96", detail: "Semana 2" }]),
    cutoff: "2026-07-13",
    eventCutoff: "2026-07-13",
  });

  const snapshot = deriveEffectiveLiveDataSnapshot(
    [reprocessedOlderPeriod, latestPeriod],
    true,
  );
  assert.deepEqual(snapshot.values.safetyMetrics, [
    { label: "Horas-persona", value: "192", detail: "Semana 4" },
  ]);

  const correctedSamePeriod = row({
    ...latestPeriod,
    historyId: 62,
    eventId: 62,
    valueJson: JSON.stringify([{ label: "Horas-persona", value: "193", detail: "CorrecciÃ³n" }]),
  });
  const corrected = deriveEffectiveLiveDataSnapshot(
    [latestPeriod, correctedSamePeriod],
    true,
  );
  assert.deepEqual(corrected.values.safetyMetrics, [
    { label: "Horas-persona", value: "193", detail: "CorrecciÃ³n" },
  ]);
});

test("non-finance snapshots redact commercial data and protected provenance", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const operational = row({ key: "monthlyPlan", valueJson: "[]" });
  const commercial = row({
    historyId: 2,
    eventId: 2,
    key: "salesModels",
    valueJson: "[]",
    area: "comercial",
    eventArea: "comercial",
  });
  const mixed = row({
    historyId: 3,
    eventId: 3,
    key: "juneReport",
    valueJson: JSON.stringify({ safety: { accidents: 0 }, sales: { reservations: 12 } }),
    sourceFileId: "finance-file",
    linkedFileId: "finance-file",
    linkedFileDeletedAt: "",
    linkedFileArea: "finanzas",
    linkedFileDocumentType: "estado_financiero",
  });

  const publicSnapshot = deriveEffectiveLiveDataSnapshot([mixed, commercial, operational], false);
  const publicValues = JSON.parse(JSON.stringify(publicSnapshot.values));
  assert.deepEqual(publicValues.monthlyPlan, []);
  assert.deepEqual(publicValues.juneReport, { safety: { accidents: 0 } });
  assert.equal(publicValues.salesModels, undefined);
  assert.equal(publicSnapshot.latestEvent.sourceName, "Actualizacion protegida");
  assert.equal(publicSnapshot.points.find((point) => point.key === "juneReport").sourceFileId, "");

  const financeSnapshot = deriveEffectiveLiveDataSnapshot([mixed, commercial, operational], true);
  assert.deepEqual(JSON.parse(JSON.stringify(financeSnapshot.values.salesModels)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(financeSnapshot.values.juneReport.sales)), { reservations: 12 });
});

test("provisional sections are visible by their published area, not by a global root gate", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const operational = row({
    historyId: 10,
    eventId: 10,
    key: "discoveredSections.0",
    valueJson: JSON.stringify({ id: "obra-nueva", title: "Ensayo de hormigón", area: "obra" }),
    area: "obra",
    eventArea: "obra",
  });
  const financial = row({
    historyId: 11,
    eventId: 11,
    key: "discoveredSections.1",
    valueJson: JSON.stringify({ id: "coste-nuevo", title: "Proyección reservada", area: "finanzas" }),
    area: "finanzas",
    eventArea: "finanzas",
  });

  const publicSnapshot = deriveEffectiveLiveDataSnapshot([financial, operational], false);
  assert.equal(publicSnapshot.values["discoveredSections.0"].title, "Ensayo de hormigón");
  assert.equal(publicSnapshot.values["discoveredSections.1"], undefined);

  const financeSnapshot = deriveEffectiveLiveDataSnapshot([financial, operational], true);
  assert.equal(financeSnapshot.values["discoveredSections.0"].title, "Ensayo de hormigón");
  assert.equal(financeSnapshot.values["discoveredSections.1"].title, "Proyección reservada");
});

test("published history excludes preparing/compensated and protects commercial rows", async () => {
  const { sanitizePublishedHistoryRows } = await loadCore();
  const operational = row();
  const commercial = row({
    historyId: 2,
    eventId: 2,
    key: "salesLocations",
    valueJson: "[]",
    area: "comercial",
    eventArea: "comercial",
  });
  const compensated = row({
    historyId: 3,
    eventId: 3,
    eventStatus: "compensated",
  });
  const visible = sanitizePublishedHistoryRows([compensated, commercial, operational], false);
  assert.deepEqual(visible.map((item) => item.historyId), [1]);
});

test("a legacy neutral mixed event stays provenance-protected after its financial sibling is overwritten", async () => {
  const {
    deriveEffectiveLiveDataSnapshot,
    sanitizePublishedHistoryRows,
  } = await loadCore();
  const mixedOperational = row({
    historyId: 20,
    eventId: 20,
    key: "monthlyPlan",
    valueJson: "[]",
    sourceName: "Balance confidencial.xlsx",
    actorEmail: "finanzas@example.com",
    actorName: "Responsable Finanzas",
    eventSourceName: "Balance confidencial.xlsx",
    eventMessage: "Balance y avance operativo publicados",
    eventActorName: "Responsable Finanzas",
  });
  const protectedSibling = row({
    ...mixedOperational,
    historyId: 21,
    key: "advances",
    valueJson: "[]",
    area: "finanzas",
  });
  const laterFinancialWinner = row({
    historyId: 22,
    eventId: 22,
    key: "advances",
    valueJson: "[]",
    area: "finanzas",
    eventArea: "finanzas",
  });

  // The SQL reader annotates the remaining exact winner from all sibling
  // history, even though the financial sibling is no longer a current winner.
  const snapshot = deriveEffectiveLiveDataSnapshot([
    laterFinancialWinner,
    { ...mixedOperational, eventContainsProtectedHistory: true },
  ], false);
  const point = snapshot.points.find((item) => item.key === "monthlyPlan");
  assert.equal(point.sourceName, "Actualizacion protegida");
  assert.equal(point.updatedByEmail, "");
  assert.equal(point.updatedByName, "Usuario autorizado");
  assert.equal(snapshot.latestEvent.message.includes("Balance"), false);
  assert.equal(snapshot.latestEvent.actorName, "Usuario autorizado");

  const history = sanitizePublishedHistoryRows([
    laterFinancialWinner,
    protectedSibling,
    mixedOperational,
  ], false);
  const publicMixedRow = history.find((item) => item.historyId === 20);
  assert.equal(publicMixedRow.sourceName, "Actualizacion protegida");
  assert.equal(publicMixedRow.actorEmail, "");
  assert.equal(publicMixedRow.actorName, "Usuario autorizado");
  assert.equal(publicMixedRow.eventSourceName, "Actualizacion protegida");
  assert.equal(publicMixedRow.eventMessage.includes("Balance"), false);
  assert.equal(publicMixedRow.eventActorName, "Usuario autorizado");
});

test("latest published event remains monotonic for delete/restore lifecycle events", async () => {
  const { selectLatestVisiblePublishedEvent } = await loadCore();
  const lifecycleEvent = {
    id: 9,
    sourceFileId: "file-1",
    sourceName: "Avance de obra.xlsx",
    area: "obra",
    cutoff: "2026-08-11",
    changeCount: 4,
    message: "Archivo retirado y cuatro claves recalculadas.",
    actorName: "DirecciÃ³n",
    createdAt: "2026-08-11T12:00:00.000Z",
    status: "published",
    linkedFileArea: "obra",
    linkedFileDocumentType: "avance_obra",
  };
  const protectedEvent = {
    ...lifecycleEvent,
    id: 10,
    area: "comercial",
    linkedFileArea: "comercial",
    linkedFileDocumentType: "ventas_cobranza",
  };
  const legacyNeutralEventWithProtectedHistory = {
    ...lifecycleEvent,
    id: 11,
    sourceFileId: "legacy-missing-file",
    sourceName: "Balance confidencial.xlsx",
    area: "direccion",
    linkedFileArea: null,
    linkedFileDocumentType: null,
    containsProtectedHistory: true,
  };

  assert.equal(
    selectLatestVisiblePublishedEvent([
      legacyNeutralEventWithProtectedHistory,
      protectedEvent,
      lifecycleEvent,
    ], false).id,
    9,
  );
  assert.equal(
    selectLatestVisiblePublishedEvent([
      legacyNeutralEventWithProtectedHistory,
      protectedEvent,
      lifecycleEvent,
    ], true).id,
    11,
  );
});

test("central redactor inspects source records and notes plus issue detail", () => {
  const sources = [
    {
      id: "source-june-consolidated",
      kind: "Informe mensual",
      file: "informe-general.pptx",
      records: "Resumen consolidado",
      notes: ["Fuente mixta protegida"],
    },
    {
      id: "source-hidden-records",
      kind: "Informe mensual",
      file: "informe-general.pptx",
      records: "37 laminas con ventas y finanzas",
      notes: ["Incluye presupuesto reservado"],
    },
    {
      id: "source-june-works",
      kind: "Informe de obra",
      file: "obra-junio.pptx",
      records: "Avance y seguridad",
      notes: ["Sin importes"],
    },
  ];
  const issues = [
    { title: "Conciliacion", detail: "Diferencia en cuentas por pagar" },
    { title: "Plan fisico", detail: "Diferencia de tres puntos de avance" },
  ];

  const publicSources = liveData.redactFinancialFields("dataSources", sources);
  const publicIssues = liveData.redactFinancialFields("juneDataQualityIssues", issues);
  assert.deepEqual(JSON.parse(JSON.stringify(publicSources)), [sources[2]]);
  // Las conciliaciones conservan el título (para que el contador coincida
  // con la Sala operativa) y pierden el detalle económico.
  assert.deepEqual(JSON.parse(JSON.stringify(publicIssues)), [
    {
      title: "Conciliacion",
      detail: "La incidencia está registrada. El detalle económico requiere permiso de Finanzas.",
    },
    issues[1],
  ]);
});

test("a newer complete root invalidates an older child override", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const olderChild = row({
    historyId: 9,
    eventId: 9,
    key: "projectSnapshot.overallProgress",
    valueJson: "18",
  });
  const newerRoot = row({
    historyId: 10,
    eventId: 10,
    key: "projectSnapshot",
    valueJson: JSON.stringify({ overallProgress: 20, status: "en curso" }),
  });

  const snapshot = deriveEffectiveLiveDataSnapshot([olderChild, newerRoot], true);
  assert.equal(snapshot.values[olderChild.key], undefined);
  const materialized = liveData.materializeLiveRoot("projectSnapshot", {}, snapshot.values);
  assert.equal(materialized.overallProgress, 20);
});

test("a newer child remains an intentional patch over an older complete root", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const olderRoot = row({
    historyId: 9,
    eventId: 9,
    key: "projectSnapshot",
    valueJson: JSON.stringify({ overallProgress: 20, status: "en curso" }),
  });
  const newerChild = row({
    historyId: 10,
    eventId: 10,
    key: "projectSnapshot.overallProgress",
    valueJson: "22",
  });

  const snapshot = deriveEffectiveLiveDataSnapshot([newerChild, olderRoot], true);
  const materialized = liveData.materializeLiveRoot("projectSnapshot", {}, snapshot.values);
  assert.equal(materialized.overallProgress, 22);
  assert.equal(materialized.status, "en curso");
});

test("an undated correction over a dated root is not discarded as stale", async () => {
  // Un parche puntual sin periodo declarado (la pantalla de avance manual, o
  // un POST directo a /api/live-data sin "cutoff") no es "más viejo" que una
  // raíz completa con fecha sólo porque una cadena vacía ordene por debajo de
  // cualquier fecha real -no pertenece a ningún periodo, así que el cutoff no
  // debería decidir nada aquí. Comparado por cutoff, la raíz vieja con fecha
  // ganaba a la corrección nueva sin fecha: el dato se persistía en
  // live_data_points pero desaparecía del snapshot vivo sin ningún aviso (el
  // fallo real que corrigió esto, visto el 09/09/2026 con urbanismReportAreas).
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const olderRootWithCutoff = row({
    historyId: 50,
    eventId: 50,
    key: "projectSnapshot",
    cutoff: "2026-07-31",
    eventCutoff: "2026-07-31",
    valueJson: JSON.stringify({ overallProgress: 20, status: "en curso" }),
  });
  const newerUndatedChild = row({
    historyId: 103,
    eventId: 103,
    key: "projectSnapshot.overallProgress",
    cutoff: "",
    eventCutoff: "",
    valueJson: "72.76",
  });

  const snapshot = deriveEffectiveLiveDataSnapshot([newerUndatedChild, olderRootWithCutoff], true);
  const materialized = liveData.materializeLiveRoot("projectSnapshot", {}, snapshot.values);
  assert.equal(materialized.overallProgress, 72.76);
  assert.equal(materialized.status, "en curso");
});

test("delete and restore re-evaluate root-child recency deterministically", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const olderChild = row({
    historyId: 9,
    eventId: 9,
    key: "projectSnapshot.overallProgress",
    valueJson: "18",
  });
  const root = row({
    historyId: 10,
    eventId: 10,
    key: "projectSnapshot",
    valueJson: JSON.stringify({ overallProgress: 20 }),
    sourceFileId: "root-file",
    linkedFileId: "root-file",
    linkedFileDeletedAt: "2026-08-11T12:00:00.000Z",
  });

  const afterDelete = deriveEffectiveLiveDataSnapshot([root, olderChild], true);
  assert.equal(
    liveData.materializeLiveRoot("projectSnapshot", {}, afterDelete.values).overallProgress,
    18,
  );

  const afterRestore = deriveEffectiveLiveDataSnapshot([
    { ...root, linkedFileDeletedAt: "" },
    olderChild,
  ], true);
  assert.equal(
    liveData.materializeLiveRoot("projectSnapshot", {}, afterRestore.values).overallProgress,
    20,
  );
});

test("spatial target arrays remove holes and reconcile objects by stable identity", () => {
  const base = { id: "base", progress: 0 };
  const appendedA = { id: "A", progress: 10 };
  const appendedB = { id: "B", progress: 20 };
  const appendedC = { id: "C", progress: 30 };
  const target = [base];
  const targets = { buildings: target };

  liveData.applyLiveValuesToTargets({
    "buildings.1": appendedA,
    "buildings.2": appendedB,
  }, targets);
  const selectedA = target.find((item) => item.id === "A");
  const selectedB = target.find((item) => item.id === "B");
  assert.deepEqual(target.map((item) => item.id), ["base", "A", "B"]);

  liveData.applyLiveValuesToTargets({ "buildings.2": appendedB }, targets);
  assert.deepEqual(target.map((item) => item.id), ["base", "B"]);
  assert.equal(selectedA.id, "A");
  assert.equal(target.includes(selectedA), false);
  assert.equal(target.find((item) => item.id === "B"), selectedB);

  liveData.applyLiveValuesToTargets({
    "buildings.2": appendedB,
    "buildings.3": appendedC,
  }, targets);
  assert.deepEqual(target.map((item) => item.id), ["base", "B", "C"]);
  assert.equal(selectedA.id, "A", "a removed object must never be aliased into C");

  liveData.applyLiveValuesToTargets({
    "buildings.1": appendedA,
    "buildings.2": appendedB,
    "buildings.3": appendedC,
  }, targets);
  const restoredA = target.find((item) => item.id === "A");
  assert.deepEqual(target.map((item) => item.id), ["base", "A", "B", "C"]);
  assert.notEqual(restoredA, selectedA);
  assert.equal(target.find((item) => item.id === "B"), selectedB);

  liveData.applyLiveValuesToTargets({
    "buildings.1": appendedA,
    "buildings.2": appendedB,
  }, targets);
  assert.deepEqual(target.map((item) => item.id), ["base", "A", "B"]);
  assert.equal(target.length, 3);
});

test("live target application rolls every root back when derived synchronization fails", () => {
  const project = { overallProgress: 10 };
  const areas = [{ id: "urban-general", progress: 10 }];
  const targets = { projectSnapshot: project, urbanismAreas: areas };
  let derivedProgress = project.overallProgress;
  let synchronizationRuns = 0;

  assert.throws(() => liveData.applyLiveValuesToTargets({
    "projectSnapshot.overallProgress": 22.71,
    "urbanismAreas.0.progress": 21.25,
  }, targets, () => {
    synchronizationRuns += 1;
    derivedProgress = project.overallProgress;
    if (synchronizationRuns === 1) throw new Error("derived view failed");
  }), /derived view failed/);

  assert.deepEqual(project, { overallProgress: 10 });
  assert.deepEqual(areas, [{ id: "urban-general", progress: 10 }]);
  assert.equal(derivedProgress, 10);
  assert.equal(synchronizationRuns, 2);
});

test("stale preparing cache revisions are rebuilt from the published winner", async () => {
  const { planStalePublicationRecovery } = await loadRecoveryCore();
  const canonical = {
    key: "projectSnapshot.overallProgress",
    revision: 11,
    valueJson: "18",
    valueType: "number",
    area: "obra",
    sourceFileId: "file-11",
    sourceName: "Avance publicado.xlsx",
    sourceCurrency: "DOP",
    cutoff: "2026-08-10",
    updatedByEmail: "obra@example.com",
    updatedByName: "Obra",
    updatedAt: "2026-08-10T10:00:00.000Z",
  };
  const plan = planStalePublicationRecovery({
    points: [{ key: canonical.key, revision: 12 }],
    events: [{
      id: 12,
      status: "preparing",
      createdAt: "2026-08-11T09:50:00.000Z",
    }],
    canonicalPoints: [canonical],
    nowMs: Date.parse("2026-08-11T10:00:00.000Z"),
  });

  assert.equal(plan.blocked.length, 0);
  assert.equal(plan.repairs.length, 1);
  assert.equal(plan.repairs[0].replacement.revision, 11);
  assert.deepEqual([...plan.staleEventIds], [12]);
});

test("a fresh preparing lease is not stolen by recovery", async () => {
  const { planStalePublicationRecovery } = await loadRecoveryCore();
  const plan = planStalePublicationRecovery({
    points: [{ key: "projectSnapshot.overallProgress", revision: 12 }],
    events: [{
      id: 12,
      status: "preparing",
      createdAt: "2026-08-11T09:59:00.000Z",
    }],
    canonicalPoints: [],
    nowMs: Date.parse("2026-08-11T10:00:00.000Z"),
  });

  assert.equal(plan.repairs.length, 0);
  assert.equal(plan.blocked[0].revision, 12);
});

test("file lifecycle retry is idempotent after commit and reconciles a stale crash", async () => {
  const { decideFileLifecycleRetry } = await loadLifecycleRecoveryCore();
  const marker = "2026-08-11T10:00:00.000Z";
  const nowMs = Date.parse("2026-08-11T10:10:00.000Z");

  assert.equal(decideFileLifecycleRetry({
    desiredStateApplied: false,
    stateMarker: "",
    nowMs,
  }), "apply");
  assert.equal(decideFileLifecycleRetry({
    desiredStateApplied: true,
    stateMarker: marker,
    latestPublishedAt: marker,
    nowMs,
  }), "idempotent");
  assert.equal(decideFileLifecycleRetry({
    desiredStateApplied: true,
    stateMarker: marker,
    latestPreparingAt: "2026-08-11T10:09:00.000Z",
    nowMs,
  }), "wait");
  assert.equal(decideFileLifecycleRetry({
    desiredStateApplied: true,
    stateMarker: marker,
    latestPreparingAt: "2026-08-11T10:00:00.000Z",
    nowMs,
  }), "reconcile");
});

test("central publication contract rejects invalid manual or reviewed domain values", async () => {
  const { validateLiveDataContract } = await loadContractCore();
  assert.equal(validateLiveDataContract("projectSnapshot.overallProgress", "50").valid, true);
  assert.equal(validateLiveDataContract("projectSnapshot.overallProgress", "101").valid, false);
  assert.equal(validateLiveDataContract("projectSnapshot.declaredCutoff", '"2026-08-11"').valid, true);
  assert.equal(validateLiveDataContract("projectSnapshot.declaredCutoff", '"11/08/2026"').valid, false);
  assert.equal(validateLiveDataContract("projectSnapshot.declaredCutoff", '"2026-02-31"').valid, false);
  assert.equal(validateLiveDataContract("buildings.0.units.0.status", '"inventado"').valid, false);
  assert.equal(validateLiveDataContract("monthlyPlan.0.actual", "100").valid, true);
  assert.equal(validateLiveDataContract("monthlyPlan.0.actual", "100.01").valid, false);
  assert.equal(validateLiveDataContract("apartments.9.progress", "30").valid, false);
  assert.equal(validateLiveDataContract("apartments", JSON.stringify([
    { id: "TH-01", progress: 10, status: "en_curso" },
    { id: "TH-01", progress: 20, status: "terminado" },
  ])).valid, false);

  const [publisher, manualRoute, reviewRoute] = await Promise.all([
    readFile(new URL("../lib/publish-live-data.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/live-data/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/files/review/route.ts", import.meta.url), "utf8"),
  ]);
  assert.match(publisher, /particionarPublicacion\(\{/);
  assert.match(publisher, /validateLiveDataContract\(update\.key, update\.valueJson, workingValues\)/);
  assert.match(manualRoute, /publishLiveDataUpdates\(/);
  assert.match(reviewRoute, /publishLiveDataUpdates\(/);
});

test("el contrato admite el avance por fase de un edificio y lo acota a 0-100", async () => {
  const { validateLiveDataContract } = await loadContractCore();
  assert.equal(validateLiveDataContract("buildings.0.phases.1.progress", "96.5").valid, true);
  assert.equal(validateLiveDataContract("buildings.0.phases.1.progress", "100.5").valid, false);
  assert.equal(validateLiveDataContract("buildings.0.phases.1.progress", '"alto"').valid, false);
});

test("el desglose de oficios se resuelve por edificio y valida cada porcentaje", async () => {
  const resolve = await loadSpatialIdentityResolver();
  const { validateLiveDataContract } = await loadContractCore();
  const current = { buildings: [{ ...demoData.buildings[0], id: "edificio-1", name: "Edificio 1", shortName: "1" }] };
  const detail = [{ name: "Superestructura", progress: 84.59 }, { name: "Carpintería", progress: 0 }];
  const updates = resolve([{ key: "buildings.TH-01.constructionDisciplines", value: detail, area: "obra" }], current);
  assert.equal(updates[0].key, "buildings.0.constructionDisciplines");
  assert.equal(validateLiveDataContract(updates[0].key, JSON.stringify(detail)).valid, true);
  assert.equal(validateLiveDataContract(updates[0].key, JSON.stringify([{ name: "Superestructura", progress: -1 }])).valid, false);
  assert.equal(validateLiveDataContract(updates[0].key, JSON.stringify([{ name: "Superestructura", progress: 101 }])).valid, false);
  const materialized = liveData.materializeLiveRoot("buildings", current.buildings, { [updates[0].key]: detail });
  assert.equal(materialized[0].constructionDisciplines[0].progress, 84.59);
});

test("un mes de la Curva S sin ejecutado todavía admite su primer avance real", async () => {
  // Antes de esta prueba, publicar "monthlyPlan.<mes>.actual" para un mes que
  // aún no tenía avance (null en la fila de ese mes) se rechazaba siempre,
  // aunque el mismo mes aceptara su "planned" (siempre numérico) o el mismo
  // cambio publicado como el array monthlyPlan completo: expectedAtPath
  // resolvía el tipo esperado indexando directamente en esa fila, así que el
  // null literal de un mes sin corte todavía se exigía para siempre. Este es
  // justo el caso real de la Curva S: el mes de agosto no tiene "actual"
  // hasta que se sube el Excel del corte de agosto.
  const { validateLiveDataContract } = await loadContractCore();
  assert.equal(validateLiveDataContract("monthlyPlan.1.actual", "27.9").valid, true);
  assert.equal(validateLiveDataContract("monthlyPlan.1.actual", "101").valid, false);
  assert.equal(validateLiveDataContract("monthlyPlan.1.actual", '"27.9"').valid, false);
  assert.equal(validateLiveDataContract("monthlyPlan.1.planned", "45.58").valid, true);
});

test("a legacy discovered section can gain values and visualization without changing identity", async () => {
  const { validateLiveDataContract } = await loadContractCore();
  const legacy = {
    id: "stable-security-section",
    title: "Tema",
    description: "Resumen semanal",
    area: "seguridad",
    evidence: "Semana 1",
    confidence: 0.95,
    sourceName: "Semana 1.pptx",
    detectedAt: "2026-08-15T10:00:00.000Z",
    values: [],
  };
  const currentValues = { "discoveredSections.0": legacy };
  const upgraded = {
    ...legacy,
    evidence: "Semana 2",
    sourceName: "Semana 2.pptx",
    detectedAt: "2026-08-22T10:00:00.000Z",
    values: [{ label: "Valor", value: "Protección de manos y alturas" }],
    visualization: "list",
    unit: "",
    series: [],
  };
  assert.equal(
    validateLiveDataContract("discoveredSections.0", JSON.stringify(upgraded), currentValues).valid,
    true,
  );
  assert.equal(
    validateLiveDataContract("discoveredSections.0", JSON.stringify({ ...upgraded, id: "replacement-id" }), currentValues).valid,
    false,
  );
});

test("varios bloques nuevos se validan en orden sin apoyar un alta en otra rechazada", async () => {
  const {selectContractSafeUpdates}=await loadContractCore();
  const block=(id)=>({id,title:"Tema",description:"Detalle",area:"seguridad",evidence:"Informe",confidence:1,sourceName:"Informe.pptx",detectedAt:"2026-10-31T00:00:00.000Z",values:[{label:"Indicador",value:"Dato"}],visualization:"table",unit:"",series:[]});
  const current={"discoveredSections.0":block("anterior")};
  const updates=[{key:"discoveredSections.2",valueJson:JSON.stringify(block("segundo"))},{key:"discoveredSections.1",valueJson:JSON.stringify(block("primero"))}];
  assert.deepEqual(Array.from(selectContractSafeUpdates(updates,current,()=>true),u=>u.key),["discoveredSections.1","discoveredSections.2"]);
  assert.equal(selectContractSafeUpdates(updates,current,u=>u.key!=="discoveredSections.1").length,0);
  assert.equal(selectContractSafeUpdates([{key:"discoveredSections.1",valueJson:JSON.stringify(block("anterior"))},updates[0]],current,()=>true).length,0);
});

test("los nombres cortos de oficios del informe resuelven la disciplina existente", async () => {
  const resolve=await loadSpatialIdentityResolver();
  const updates=resolve([{key:"constructionDisciplines.Instalaciones.progress",value:20},{key:"constructionDisciplines.Revestimientos.progress",value:30}],{}, {constructionDisciplines:[{name:"Inst. eléctricas, sanitarias y gas",progress:0},{name:"Revestimientos y cerámica",progress:0}]});
  assert.equal(updates[0].key,"constructionDisciplines.0.progress");
  assert.equal(updates[1].key,"constructionDisciplines.1.progress");
});

test("controlled live append supports repeated buildings, apartments and urbanism without gaps", async () => {
  const {
    assertLiveDataContracts,
    matchesAutomaticLiveDataContract,
    validateLiveDataContract,
  } = await loadContractCore();
  const building = (number, coordinate = 20) => ({
    id: `edificio-${number}`,
    name: `Edificio ${number}`,
    shortName: String(number),
    progress: 0,
    planProgress: null,
    deviationDays: 0,
    forecastFinish: "2027-06-30",
    units: [{
      id: `${number}-101`,
      code: `${number}-101`,
      floor: 1,
      progress: 0,
      status: "en_curso",
      phase: "Superestructura",
      deviationDays: 0,
      responsible: "Obra",
      lastUpdated: "2026-08-11",
      source: "Informe",
      disciplines: [],
      issues: [],
    }],
    mapCoordinates: {
      visual: { x: coordinate, y: 30 },
      technical: { x: 40, y: 50 },
    },
  });
  const apartment = (number) => ({
    id: `1-${number}`,
    code: `1-${number}`,
    floor: 2,
    progress: 0,
    status: "en_curso",
    phase: "Superestructura",
    deviationDays: 0,
    responsible: "Obra",
    lastUpdated: "2026-08-11",
    source: "Informe",
    disciplines: [],
    issues: [],
  });
  const urbanism = (number) => ({
    id: `urban-${number}`,
    name: `Zona ${number}`,
    category: "Infraestructura",
    progress: 0,
    planned: 0,
    status: "integrado",
    source: "Informe",
    detail: "Zona incorporada",
    pendingFields: [],
    mapCoordinates: {
      visual: { x: 20, y: 30, short: `U${number}` },
      technical: { x: 40, y: 50, short: `U${number}` },
    },
  });
  const values = {};
  for (let index = 1; index <= 3; index += 1) {
    const buildingKey = `buildings.${index}`;
    const buildingValue = JSON.stringify(building(index + 1));
    assert.equal(validateLiveDataContract(buildingKey, buildingValue, values).valid, true);
    values[buildingKey] = building(index + 1);

    const apartmentKey = `buildings.0.units.${index}`;
    const apartmentValue = JSON.stringify(apartment(101 + index));
    assert.equal(validateLiveDataContract(apartmentKey, apartmentValue, values).valid, true);
    values[apartmentKey] = apartment(101 + index);

    const urbanismKey = `urbanismAreas.${index}`;
    const urbanismValue = JSON.stringify(urbanism(index));
    assert.equal(validateLiveDataContract(urbanismKey, urbanismValue, values).valid, true);
    values[urbanismKey] = urbanism(index);
  }

  assert.equal(validateLiveDataContract("buildings.4", JSON.stringify(building(2)), values).valid, false);
  assert.equal(validateLiveDataContract("buildings.2", JSON.stringify(building(99)), values).valid, false);
  assert.equal(validateLiveDataContract("buildings.5", JSON.stringify(building(6)), values).valid, false);
  assert.equal(validateLiveDataContract("buildings.4", JSON.stringify(building(5, 101)), values).valid, false);
  assert.equal(validateLiveDataContract("buildings.4", JSON.stringify({
    ...building(5),
    forecastFinish: "30/06/2027",
  }), values).valid, false);
  assert.equal(validateLiveDataContract("buildings.0.units.0.lastUpdated", '"11/08/2026"', values).valid, false);
  assert.equal(matchesAutomaticLiveDataContract(
    "buildings.4",
    JSON.stringify(building(5)),
    values,
  ), true);

  const afterDelete = { ...values };
  delete afterDelete["buildings.2"];
  assert.equal(validateLiveDataContract("buildings.4", JSON.stringify(building(5)), afterDelete).valid, false);
  assert.equal(validateLiveDataContract("buildings.2", JSON.stringify(building(3)), afterDelete).valid, false, JSON.stringify(validateLiveDataContract("buildings.2", JSON.stringify(building(3)), afterDelete)));
  // Restore is a lifecycle recomputation of the original stable key, not a new
  // publication allowed to reuse its reserved slot.
  afterDelete["buildings.2"] = building(3);
  assert.equal(validateLiveDataContract("buildings.4", JSON.stringify(building(5)), afterDelete).valid, true);

  const batchState = assertLiveDataContracts([
    { key: "buildings.1", valueJson: JSON.stringify(building(2)) },
    { key: "buildings.3", valueJson: JSON.stringify(building(4)) },
    { key: "buildings.2", valueJson: JSON.stringify(building(3)) },
  ], {});
  assert.equal(batchState["buildings.3"].id, "edificio-4");
});

test("natural spatial identities resolve to stable slots across repeated extraction and lifecycle", async () => {
  const resolveSpatialIdentityUpdates = await loadSpatialIdentityResolver();
  const values = {};
  const published = [];
  for (let sequence = 0; sequence < 3; sequence += 1) {
    const number = 80 + sequence;
    const updates = resolveSpatialIdentityUpdates([
      {
        key: `buildings.edificio${number}`,
        value: { id: `edificio-${number}`, name: `Edificio ${number}`, shortName: String(number), progress: sequence },
      },
      {
        key: `buildings.edificio${number}.units.apartamento${number}101`,
        value: { id: `${number}-101`, code: `${number}-101`, progress: sequence },
      },
      {
        key: `urbanismAreas.zona${number}`,
        value: { id: `zona-${number}`, name: `Zona ${number}`, progress: sequence },
      },
    ], values);
    for (const update of updates) {
      values[update.key] = update.value;
      published.push(update);
    }
  }

  assert.deepEqual(
    published.filter((update) => /^buildings\.\d+$/.test(update.key)).map((update) => update.key),
    ["buildings.77", "buildings.78", "buildings.79"],
  );
  assert.deepEqual(
    published.filter((update) => update.key.includes(".units.")).map((update) => update.key),
    ["buildings.77.units.0", "buildings.78.units.0", "buildings.79.units.0"],
  );
  assert.deepEqual(
    published.filter((update) => update.key.startsWith("urbanismAreas.")).map((update) => update.key),
    ["urbanismAreas.6", "urbanismAreas.7", "urbanismAreas.8"],
  );

  const sameIdentity = resolveSpatialIdentityUpdates([{
    key: "buildings.edificio81",
    value: { id: "edificio-81", progress: 55 },
  }], values)[0];
  assert.equal(sameIdentity.key, "buildings.78");
  assert.equal(sameIdentity.value.progress, 55);

  const deletedValue = values["buildings.78"];
  delete values["buildings.78"];
  const afterDelete = resolveSpatialIdentityUpdates([{
    key: "buildings.edificio83",
    value: { id: "edificio-83", name: "Edificio 83", shortName: "83" },
  }], values)[0];
  assert.equal(afterDelete.key, "buildings.80", "a deleted stable slot must never be reused");
  values[afterDelete.key] = afterDelete.value;
  values["buildings.78"] = deletedValue;
  const restoredIdentity = resolveSpatialIdentityUpdates([{
    key: "buildings.edificio81",
    value: { id: "edificio-81", progress: 60 },
  }], values)[0];
  assert.equal(restoredIdentity.key, "buildings.78");
});

test("one publication cannot contain both an ancestor and its child", async () => {
  const { publicationKeyConflict } = await loadRecoveryCore();
  assert.equal(publicationKeyConflict([
    "projectSnapshot",
    "projectSnapshot.overallProgress",
  ]).ancestor, "projectSnapshot");
  assert.equal(publicationKeyConflict([
    "projectSnapshot.overallProgress",
    "apartments.0.progress",
  ]), null);
});

test("central redactor preserves operational suppliers but removes their amounts", () => {
  const suppliers = [
    {
      id: "supplier-1",
      name: "Hormigones Caribe",
      category: "Hormigón",
      contact: "Obra",
      status: "al_dia",
      score: 92,
      nextDelivery: "2026-08-12",
      amount: "DOP 1,250,000",
    },
  ];
  const root = liveData.redactFinancialFields("projectSnapshot", {
    overallProgress: 18.23,
    suppliers,
  });
  const nested = liveData.redactFinancialFields("projectSnapshot.suppliers", suppliers);

  assert.deepEqual(JSON.parse(JSON.stringify(root)), {
    overallProgress: 18.23,
    suppliers: [{
      id: "supplier-1",
      name: "Hormigones Caribe",
      category: "Hormigón",
      contact: "Obra",
      status: "al_dia",
      score: 92,
      nextDelivery: "2026-08-12",
    }],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(nested)), JSON.parse(JSON.stringify(root.suppliers)));
  assert.equal(
    liveData.redactFinancialFields("projectSnapshot.suppliers.0.amount", "DOP 1,250,000"),
    undefined,
  );
});

test("un dato suelto nombrando el edificio de obra llega a su posición real", async () => {
  const resolveSpatialIdentityUpdates = await loadSpatialIdentityResolver();
  // TH-14 es el edificio de shortName "14", que vive en la posición 13: si la
  // traducción se saltara, el contrato rechazaría la clave por no pertenecer al
  // modelo, o peor, "14" se leería como posición y el avance entraría en TH-13.
  const [update] = resolveSpatialIdentityUpdates(
    [{ key: "buildings.TH-14.progress", value: 62.5 }],
    {},
  );
  assert.equal(update.key, "buildings.13.progress");
  assert.equal(update.value, 62.5);
});

test("un dato suelto de apartamento traduce edificio y unidad a la vez", async () => {
  const resolveSpatialIdentityUpdates = await loadSpatialIdentityResolver();
  const [update] = resolveSpatialIdentityUpdates(
    [{ key: "buildings.TH-14.units.14-101.progress", value: 35 }],
    {},
  );
  assert.equal(update.key, "buildings.13.units.0.progress");
});

test("el alias E del informe señala al edificio existente, sin inventar altas ni índices", async () => {
  const resolve = await loadSpatialIdentityResolver();
  const updates=resolve([{key:"buildings.E14.progress",value:62.5},{key:"buildings.E99.progress",value:10}],{});
  assert.equal(updates[0].key,"buildings.13.progress");
  assert.equal(updates[1].key,"buildings.E99.progress");
});

test("una clave que ya viene por posición no se toca", async () => {
  const resolveSpatialIdentityUpdates = await loadSpatialIdentityResolver();
  const [update] = resolveSpatialIdentityUpdates(
    [{ key: "buildings.13.progress", value: 70 }],
    {},
  );
  assert.equal(update.key, "buildings.13.progress");
});

test("un edificio inexistente conserva su clave en vez de inventar una posición", async () => {
  const resolveSpatialIdentityUpdates = await loadSpatialIdentityResolver();
  // Se deja tal cual a propósito: la validación posterior la rechazará con
  // aviso, que es preferible a escribir el dato en un edificio cualquiera.
  const [update] = resolveSpatialIdentityUpdates(
    [{ key: "buildings.TH-99.progress", value: 100 }],
    {},
  );
  assert.equal(update.key, "buildings.TH-99.progress");
});

test("la consulta de D1 no descarta una corrección sin corte posterior a la ganadora fechada", async () => {
  // Caso real del 18/11/2026: el Project de urbanismo (rev 114) quedó con el
  // corte del día de carga y una corrección manual sin corte (rev 117) llevó
  // Vialidad de 7 a 20,4. compareEffectiveRevision() da la razón a la 117,
  // pero la consulta ordenaba todas las filas de la clave por corte (vacío al
  // final) y sólo devolvía la primera: la 117 nunca llegaba a compararse.
  const { DatabaseSync } = await import("node:sqlite");
  const source = await readFile(new URL("../lib/effective-live-data.ts", import.meta.url), "utf8");
  const query = source.match(/async function readEffectivePublishedRows\(\)[\s\S]*?sql`([\s\S]*?)`\);/)[1];
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE live_data_events (id INTEGER PRIMARY KEY, source_file_id TEXT, source_name TEXT, area TEXT, cutoff TEXT,
      change_count INTEGER, message TEXT, status TEXT, actor_name TEXT, created_at TEXT);
    CREATE TABLE live_data_history (id INTEGER PRIMARY KEY, event_id INTEGER, key TEXT, value_json TEXT, value_type TEXT,
      area TEXT, source_file_id TEXT, source_name TEXT, source_currency TEXT, cutoff TEXT, actor_email TEXT, actor_name TEXT, created_at TEXT);
    CREATE TABLE uploaded_files (id TEXT PRIMARY KEY, deleted_at TEXT, superseded_by_file_id TEXT, area TEXT, document_type TEXT, detected_profiles_json TEXT);
  `);
  const event = db.prepare("INSERT INTO live_data_events VALUES (?, '', ?, 'urbanismo', ?, 1, '', 'published', '', '')");
  const history = db.prepare("INSERT INTO live_data_history VALUES (?, ?, 'urbanismReportAreas.6.progress', ?, 'number', 'urbanismo', '', ?, 'DOP', ?, '', '', '')");
  event.run(111, "Informe Ejecutivo", "2026-10-31");
  history.run(1, 111, "6.8", "Informe Ejecutivo", "2026-10-31");
  event.run(114, "Project de urbanismo", "2026-11-18");
  history.run(2, 114, "7", "Project de urbanismo", "2026-11-18");
  event.run(117, "Actualización manual", "");
  history.run(3, 117, "20.4", "Actualización manual", "");

  const rows = db.prepare(query).all().map((fila) => ({ ...fila }));
  // Fase 3: vuelven hasta 5 candidatos por partición (fechada/sin corte),
  // no sólo el ganador de cada una, para poder pasar al siguiente válido.
  assert.deepEqual(rows.map((fila) => fila.eventId).sort(), [111, 114, 117], "candidatas fechadas y la sin corte");

  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const snapshot = deriveEffectiveLiveDataSnapshot(rows, true);
  assert.equal(snapshot.values["urbanismReportAreas.6.progress"], 20.4);
});

test("el contrato de los cronogramas completos admite tareas y conserva sus límites de dominio", async () => {
  const { validateLiveDataContract } = await loadContractCore();
  const value = { title: "Gantt", sourceName: "gantt.html", cutoff: "2026-10-31", scope: "Proyecto P1", tasks: [{ ...ganttData.ganttTaskTemplate, code: "EDI-1", name: "Ventanería", progress: 50, originalData: "{}" }] };
  assert.equal(validateLiveDataContract("ganttSchedules.buildings", JSON.stringify(value)).valid, true);
  value.tasks[0].progress = 101;
  assert.equal(validateLiveDataContract("ganttSchedules.buildings", JSON.stringify(value)).valid, false);
  value.tasks[0].progress = 50; value.tasks.push({ ...value.tasks[0] });
  assert.equal(validateLiveDataContract("ganttSchedules.buildings", JSON.stringify(value)).valid, false, "los códigos de tarea no se duplican");
});

test("el plan reprogramado de la Curva S se publica mes a mes como campo opcional", async () => {
  // Reproceso del Informe Ejecutivo de octubre (18/11/2026): el lector de la
  // Curva S sacó 12 meses de "Plan reprogramado" y el contrato los rechazó,
  // porque el campo era null en todas las filas de la línea base y un null
  // común se exige para siempre. Es un campo opcional numérico.
  const { validateLiveDataContract } = await loadContractCore();
  for (const field of ["reprogrammedBuildingsProgress", "reprogrammedUrbanismProgress", "originalDocumentProgress"]) {
    assert.equal(validateLiveDataContract(`monthlyPlan.1.${field}`, "43.29").valid, true);
    assert.equal(validateLiveDataContract(`monthlyPlan.1.${field}`, "101").valid, false);
    assert.equal(validateLiveDataContract(`monthlyPlan.1.${field}`, "-1").valid, false);
  }
  assert.equal(validateLiveDataContract("monthlyPlan.1.reprogrammed", "39.8").valid, true);
  assert.equal(validateLiveDataContract("monthlyPlan.1.reprogrammed", "140").valid, false, "sigue siendo un porcentaje");
  assert.equal(validateLiveDataContract("monthlyPlan.1.planned", "57.48").valid, true);
  assert.equal(
    validateLiveDataContract("monthlyPlan", JSON.stringify([
      { month: "jun 26", planned: 21.24, actual: 18.23 },
      { month: "jul 26", planned: 40.78, actual: null, reprogrammed: 39.8 },
    ])).valid,
    true,
    "también en una publicación del array entero",
  );
});

test("el ganador de una clave no depende del orden de las filas (sin ciclos)", async () => {
  // Historia real de Vialidad (urbanismReportAreas.6.progress) el 18/11/2026.
  // La comparación "corte si ambos lo tienen; si no, publicación" no es
  // transitiva, y ordenar todas las filas con ella devolvía 7 % (rev 114)
  // según el orden de llegada. Gana la última publicación sin corte (rev 117)
  // frente a la mejor fechada (rev 114), en cualquier orden.
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const key = "urbanismReportAreas.6.progress";
  const filas = [
    row({ historyId: 1, eventId: 111, key, cutoff: "2026-10-31", eventCutoff: "2026-10-31", valueJson: "6.8" }),
    row({ historyId: 2, eventId: 114, key, cutoff: "2026-11-18", eventCutoff: "2026-11-18", valueJson: "7" }),
    row({ historyId: 3, eventId: 116, key, cutoff: "2026-10-31", eventCutoff: "2026-10-31", valueJson: "20.4" }),
    row({ historyId: 4, eventId: 117, key, cutoff: "", eventCutoff: "", valueJson: "20.4" }),
    row({ historyId: 5, eventId: 118, key, cutoff: "2026-10-31", eventCutoff: "2026-10-31", valueJson: "20.4" }),
    row({ historyId: 6, eventId: 118, key: "urbanismReportAreas.7.progress", cutoff: "2026-10-31", eventCutoff: "2026-10-31", valueJson: "6.8" }),
  ];
  const ordenes = [filas, [...filas].reverse(), [filas[1], filas[5], filas[3], filas[0], filas[4], filas[2]]];
  for (const orden of ordenes) {
    assert.equal(deriveEffectiveLiveDataSnapshot(orden, true).values[key], 20.4);
  }
  // Sin la corrección sin corte, manda la fechada más reciente.
  assert.equal(deriveEffectiveLiveDataSnapshot(filas.filter((fila) => fila.eventId !== 117), true).values[key], 7);
});

test("el valor vigente de la serie semanal une las semanas de todos los reportes activos", async () => {
  const core = await loadCore();
  const snapshot = {
    values: { safetyWeeklySeries: [{ week: "S4", cutoff: "2026-11-28", personnel: 254 }] },
    points: [{ key: "safetyWeeklySeries", valueJson: "[]" }],
    latestEvent: null,
    revision: 144,
  };
  const filas = [
    { key: "safetyWeeklySeries", eventId: 132, historyId: 1, valueJson: JSON.stringify([{ cutoff: "2026-10-24", personnel: 220 }, { cutoff: "2026-10-31", personnel: 230 }]) },
    { key: "safetyWeeklySeries", eventId: 144, historyId: 2, valueJson: JSON.stringify([{ week: "S4", cutoff: "2026-11-28", personnel: 254 }]) },
  ];
  core.applyAccumulatingSeries(snapshot, filas);
  assert.deepEqual(snapshot.values.safetyWeeklySeries.map((row) => row.cutoff), ["2026-10-24", "2026-10-31", "2026-11-28"]);
  assert.equal(JSON.parse(snapshot.points[0].valueJson).length, 3);
});

test("la serie semanal de seguridad admite eventsWeek null aunque la vigente sólo tenga números", async () => {
  const { validateLiveDataContract } = await loadContractCore();
  const fila = (week, cutoff, eventsWeek) => ({
    week, startDate: "2026-11-09", endDate: cutoff, cutoff, eventsWeek, eventsCumulative: 0,
    personnel: 250, hoursWeek: 10, hoursCumulative: 20, observationsWeek: 1, observationsCumulative: 2,
    meetingsWeek: 1, meetingsCumulative: 2, inspectionsWeek: 1, inspectionsCumulative: 2, openActions: 1,
  });
  const vigente = { safetyWeeklySeries: [fila("S4", "2026-11-28", 0)] };
  const serie = [fila("S2", "2026-11-14", null), fila("S4", "2026-11-28", 0)];
  const r = validateLiveDataContract("safetyWeeklySeries", JSON.stringify(serie), vigente); assert.equal(r.valid, true, r.reason);
  assert.equal(validateLiveDataContract("safetyWeeklySeries.1", JSON.stringify(fila("S2", "2026-11-14", null)), vigente).valid, true);
  assert.equal(validateLiveDataContract("safetyWeeklySeries.0.eventsWeek", "null", vigente).valid, true);
  assert.equal(validateLiveDataContract("safetyWeeklySeries", JSON.stringify([fila("S2", "2026-11-14", "x")]), vigente).valid, false);
});

test("un reporte de Seguridad no fija el corte de la obra aunque su semana sea posterior", async () => {
  // 04/12/2026: el reporte de la semana 23–28/11 movió el corte al 28/11 y el
  // resumen comparó el ejecutado de octubre con el plan de noviembre.
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const informe = row({ historyId: 111, eventId: 111, key: "projectSnapshot.declaredCutoff", valueJson: JSON.stringify("2026-10-31"), cutoff: "2026-10-31", eventCutoff: "2026-10-31", area: "planificacion", sourceName: "Informe_Ejecutivo_ARAYA_Octubre_Definitivo_v5.pptx" });
  const seguridad = row({ historyId: 144, eventId: 144, key: "projectSnapshot.declaredCutoff", valueJson: JSON.stringify("2026-11-28"), cutoff: "2026-11-28", eventCutoff: "2026-11-28", area: "seguridad", sourceName: "ARAYA - Reporte Semanal de Indicadores de Seguridad - Semana No.4  23-11-2026  al  28-11-2026 (comprimido).pdf" });
  assert.equal(deriveEffectiveLiveDataSnapshot([informe, seguridad], true).values["projectSnapshot.declaredCutoff"], "2026-10-31");
});

test("siguiente candidato válido: JSON corrupto del ganador no deja la semilla", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const anterior = row({ historyId: 1, eventId: 1, valueJson: "10", cutoff: "2026-09-30", eventCutoff: "2026-09-30" });
  const ganadorCorrupto = row({ historyId: 2, eventId: 2, valueJson: "{corrupto", cutoff: "2026-10-31", eventCutoff: "2026-10-31" });
  const snapshot = deriveEffectiveLiveDataSnapshot([ganadorCorrupto, anterior], true);
  assert.equal(snapshot.values[anterior.key], 10);
  assert.equal(snapshot.points.find((point) => point.key === anterior.key).revision, 1);
});

test("siguiente candidato válido: ganador excluido por corte deja paso al anterior", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  // Un reporte de Seguridad no fija el corte de la obra aunque su semana sea
  // posterior; antes la clave desaparecía si sólo llegaba el ganador.
  const informe = row({ historyId: 111, eventId: 111, key: "projectSnapshot.declaredCutoff", valueJson: JSON.stringify("2026-10-31"), cutoff: "2026-10-31", eventCutoff: "2026-10-31", area: "planificacion", sourceName: "Informe_Ejecutivo_ARAYA_Octubre_Definitivo_v5.pptx" });
  const seguridad = row({ historyId: 144, eventId: 144, key: "projectSnapshot.declaredCutoff", valueJson: JSON.stringify("2026-11-28"), cutoff: "2026-11-28", eventCutoff: "2026-11-28", area: "seguridad", sourceName: "Reporte Semanal de Seguridad.pdf" });
  assert.equal(deriveEffectiveLiveDataSnapshot([seguridad, informe], true).values["projectSnapshot.declaredCutoff"], "2026-10-31");
});

test("siguiente candidato válido: área protegida/redacción para el lector sin Finanzas", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const anterior = row({ historyId: 1, eventId: 1, valueJson: "10", area: "obra", cutoff: "2026-09-30", eventCutoff: "2026-09-30" });
  const ganadorFinanzas = row({ historyId: 2, eventId: 2, valueJson: "20", area: "finanzas", eventArea: "finanzas", cutoff: "2026-10-31", eventCutoff: "2026-10-31" });
  // Sin acceso a Finanzas gana el anterior visible, no desaparece la clave.
  assert.equal(deriveEffectiveLiveDataSnapshot([ganadorFinanzas, anterior], false).values[anterior.key], 10);
  // Con acceso sigue ganando el de Finanzas: el filtro es por lector.
  assert.equal(deriveEffectiveLiveDataSnapshot([ganadorFinanzas, anterior], true).values[anterior.key], 20);
});

test("siguiente candidato válido: fuente retirada del ganador deja paso al anterior", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const anterior = row({ historyId: 1, eventId: 1, valueJson: "10", cutoff: "2026-09-30", eventCutoff: "2026-09-30" });
  const retirado = row({
    historyId: 2, eventId: 2, valueJson: "20", cutoff: "2026-10-31", eventCutoff: "2026-10-31",
    sourceFileId: "file-1", linkedFileId: "file-1", linkedFileDeletedAt: "2026-12-01T00:00:00.000Z",
    linkedFileSupersededByFileId: "",
  });
  assert.equal(deriveEffectiveLiveDataSnapshot([retirado, anterior], true).values[anterior.key], 10);
});

test("ancestro inválido: el hijo revive en vez de quedar suprimido", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const hijo = row({ historyId: 9, eventId: 9, key: "projectSnapshot.overallProgress", valueJson: "18", cutoff: "2026-09-30", eventCutoff: "2026-09-30" });
  const raizCorrupta = row({ historyId: 10, eventId: 10, key: "projectSnapshot", valueJson: "{corrupto", cutoff: "2026-10-31", eventCutoff: "2026-10-31" });
  const snapshot = deriveEffectiveLiveDataSnapshot([raizCorrupta, hijo], true);
  assert.equal(snapshot.values["projectSnapshot.overallProgress"], 18);
  assert.equal(
    liveData.materializeLiveRoot("projectSnapshot", { overallProgress: 0 }, snapshot.values).overallProgress,
    18,
  );
  // Y si la raíz tiene un candidato válido anterior, el hijo más nuevo sigue
  // siendo un parche sobre ella (la supresión va tras elegir válidos).
  const raizValidaAnterior = row({ historyId: 8, eventId: 8, key: "projectSnapshot", valueJson: JSON.stringify({ overallProgress: 12, status: "en curso" }), cutoff: "2026-08-31", eventCutoff: "2026-08-31" });
  const conRaiz = deriveEffectiveLiveDataSnapshot([raizCorrupta, hijo, raizValidaAnterior], true);
  const materialized = liveData.materializeLiveRoot("projectSnapshot", {}, conRaiz.values);
  assert.equal(materialized.overallProgress, 18);
  assert.equal(materialized.status, "en curso");
});

test("ningún candidato válido: la clave queda ausente y manda la semilla", async () => {
  const { deriveEffectiveLiveDataSnapshot } = await loadCore();
  const corrupto1 = row({ historyId: 1, eventId: 1, key: "projectSnapshot", valueJson: "{corrupto", cutoff: "2026-09-30", eventCutoff: "2026-09-30" });
  const corrupto2 = row({ historyId: 2, eventId: 2, key: "projectSnapshot", valueJson: "no-json", cutoff: "2026-10-31", eventCutoff: "2026-10-31" });
  const snapshot = deriveEffectiveLiveDataSnapshot([corrupto1, corrupto2], true);
  assert.equal(snapshot.values.projectSnapshot, undefined);
  assert.deepEqual(
    liveData.materializeLiveRoot("projectSnapshot", { overallProgress: 5 }, snapshot.values),
    { overallProgress: 5 },
  );
});

test("la consulta de D1 devuelve hasta 5 candidatos por partición y clave", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const source = await readFile(new URL("../lib/effective-live-data.ts", import.meta.url), "utf8");
  assert.match(source, /WHERE winnerRank <= 5/);
  const query = source.match(/async function readEffectivePublishedRows\(\)[\s\S]*?sql`([\s\S]*?)`\);/)[1];
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE live_data_events (id INTEGER PRIMARY KEY, source_file_id TEXT, source_name TEXT, area TEXT, cutoff TEXT,
      change_count INTEGER, message TEXT, status TEXT, actor_name TEXT, created_at TEXT);
    CREATE TABLE live_data_history (id INTEGER PRIMARY KEY, event_id INTEGER, key TEXT, value_json TEXT, value_type TEXT,
      area TEXT, source_file_id TEXT, source_name TEXT, source_currency TEXT, cutoff TEXT, actor_email TEXT, actor_name TEXT, created_at TEXT);
    CREATE TABLE uploaded_files (id TEXT PRIMARY KEY, deleted_at TEXT, superseded_by_file_id TEXT, area TEXT, document_type TEXT, detected_profiles_json TEXT);
  `);
  const event = db.prepare("INSERT INTO live_data_events VALUES (?, '', 'Fuente', 'obra', ?, 1, '', 'published', '', '')");
  const history = db.prepare("INSERT INTO live_data_history VALUES (?, ?, 'projectSnapshot.overallProgress', ?, 'number', 'obra', '', 'Fuente', 'DOP', ?, '', '', '')");
  // 7 fechadas (cortes crecientes) y 7 sin corte: vuelven 5 + 5, las mejores
  // de cada partición, no sólo las dos ganadoras.
  for (let i = 1; i <= 7; i += 1) {
    const cutoff = `2026-0${i}-28`;
    event.run(i, cutoff);
    history.run(i, i, String(i), cutoff);
  }
  for (let i = 8; i <= 14; i += 1) {
    event.run(i, "");
    history.run(i, i, String(i), "");
  }
  const rows = db.prepare(query).all().map((fila) => ({ ...fila }));
  assert.equal(rows.length, 10);
  assert.deepEqual(
    rows.filter((fila) => fila.cutoff).map((fila) => fila.eventId).sort((a, b) => a - b),
    [3, 4, 5, 6, 7],
  );
  assert.deepEqual(
    rows.filter((fila) => !fila.cutoff).map((fila) => fila.eventId).sort((a, b) => a - b),
    [10, 11, 12, 13, 14],
  );
});
