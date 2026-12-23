import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { pendingSweeps, WATCHDOG_LARGE_PDF_BYTES } from "../lib/cloudflare-watchdog.ts";
import { pasadaSinTrabajo } from "../lib/vigilante-rapido.ts";

const AHORA = new Date("2026-12-23T12:00:00.000Z");
const CLAVE = "vigilante-cloudflare:latido";
const haceMin = (minutos) => new Date(AHORA.getTime() - minutos * 60_000).toISOString().replace("T", " ").slice(0, 19);
const isoHaceMin = (minutos) => new Date(AHORA.getTime() - minutos * 60_000).toISOString();

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE uploaded_files (id TEXT, original_name TEXT, extension TEXT, size_bytes INTEGER, processing_stage TEXT, created_at TEXT, updated_at TEXT,
    derived_from_file_id TEXT, automation_kind TEXT, superseded_at TEXT, publication_revision INTEGER, deleted_at TEXT);
  CREATE TABLE file_activity (file_id TEXT, event_type TEXT);
  CREATE TABLE file_processing_jobs (status TEXT, updated_at TEXT, next_retry_at TEXT, lease_expires_at TEXT);
  CREATE TABLE automation_runs (idempotency_key TEXT, status TEXT, summary TEXT, metrics_json TEXT, started_at TEXT, completed_at TEXT);
`);
const db = { prepare: (sql) => ({ bind: (...valores) => ({ run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...valores).changes) } }) }) }) };
const metricas = { passes: 7, lastPassAt: "2026-12-23T11:00:00.000Z", pending: [{ id: "xls", count: 1 }], lastDispatch: { xls: "2026-12-20T10:00:00.000Z" }, history: [{ at: "2026-12-20T10:00:00.000Z" }] };
function preparar({ files = [], jobs = [], registro = JSON.stringify(metricas) } = {}) {
  sqlite.exec("DELETE FROM uploaded_files; DELETE FROM file_activity; DELETE FROM file_processing_jobs; DELETE FROM automation_runs;");
  if (registro !== null) sqlite.prepare("INSERT INTO automation_runs VALUES (?, 'observed', 'antes', ?, '', '')").run(CLAVE, registro);
  const insertar = sqlite.prepare("INSERT INTO uploaded_files VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')");
  for (const f of files) {
    insertar.run(f.id, f.originalName, f.extension, f.sizeBytes, f.processingStage, f.createdAt, f.updatedAt, f.derivedFromFileId, f.automationKind, f.supersededAt, f.publicationRevision);
    if (f.verified) sqlite.prepare("INSERT INTO file_activity VALUES (?, 'verificacion_carga')").run(f.id);
  }
  for (const j of jobs) sqlite.prepare("INSERT INTO file_processing_jobs VALUES (?, ?, ?, ?)").run(j.status, j.updatedAt ?? "", j.nextRetryAt ?? "", j.leaseExpiresAt ?? "");
}
const pasar = (base = db) => pasadaSinTrabajo(base, { clave: CLAVE, ahora: AHORA, pdfGrandeBytes: WATCHDOG_LARGE_PDF_BYTES });
const archivo = (extra = {}) => ({
  id: "a", originalName: "Cubicacion.xlsx", extension: "xlsx", sizeBytes: 500_000, processingStage: "completado", createdAt: haceMin(120), updatedAt: haceMin(110),
  derivedFromFileId: "", automationKind: "", supersededAt: "", publicationRevision: 150, verified: true, ...extra,
});

test("sin nada pendiente apunta la pasada y conserva el historial", async () => {
  preparar({ files: [archivo()] });
  assert.equal(await pasar(), true);
  const fila = sqlite.prepare("SELECT * FROM automation_runs").get();
  assert.equal(fila.status, "passed");
  assert.equal(fila.summary, "Sin trabajo pendiente.");
  assert.equal(fila.completed_at, AHORA.toISOString());
  assert.deepEqual(JSON.parse(fila.metrics_json), { ...metricas, passes: 8, lastPassAt: AHORA.toISOString(), pending: [] });
});

test("ante cualquier duda no apunta nada y deja paso al repaso completo", async () => {
  for (const caso of [{ registro: null }, { registro: "{roto" }, { files: [archivo({ processingStage: "recibido" })] }]) {
    preparar(caso);
    assert.equal(await pasar(), false);
    assert.notEqual(sqlite.prepare("SELECT status FROM automation_runs").get()?.status, "passed");
  }
  assert.equal(await pasar(undefined), false);
  assert.equal(await pasar({ prepare() { throw new Error("D1 caída"); } }), false);
});

test("una lectura vencida en la cola pide el repaso; una que aún no toca, no", async () => {
  const casos = [
    [{ status: "pendiente", updatedAt: isoHaceMin(6) }, false], [{ status: "pendiente", updatedAt: isoHaceMin(2) }, true],
    [{ status: "reintentando", nextRetryAt: isoHaceMin(1) }, false], [{ status: "reintentando", nextRetryAt: isoHaceMin(-10) }, true],
    [{ status: "en_curso", leaseExpiresAt: isoHaceMin(1) }, false], [{ status: "en_curso", leaseExpiresAt: isoHaceMin(-3) }, true],
    [{ status: "completado", updatedAt: isoHaceMin(600) }, true],
  ];
  for (const [job, esperado] of casos) {
    preparar({ jobs: [job] });
    assert.equal(await pasar(), esperado, JSON.stringify(job));
  }
});

test("nunca da por bueno algo que el repaso completo reclamaría", async () => {
  // Generador determinista: el mismo recorrido en cada ejecución.
  let semilla = 20261223;
  const azar = () => ((semilla = (semilla * 1103515245 + 12345) % 2147483648) / 2147483648);
  const uno = (lista) => lista[Math.floor(azar() * lista.length)];
  let conTrabajo = 0;
  let rapidas = 0;
  sqlite.exec("PRAGMA synchronous = OFF");
  for (let vuelta = 0; vuelta < 4000; vuelta += 1) {
    const files = Array.from({ length: 1 + Math.floor(azar() * 3) }, (_, indice) => {
      const creado = uno([1, 20, 50, 120, 1500, 2870, 2890, 5000]);
      const extension = uno(["xlsx", "XLS", "xls", "mpp", "MPP", "pdf", "PDF", "dwg", "xml"]);
      const derivado = indice > 0 && azar() < 0.6;
      return archivo({
        id: `f${indice}`, extension, sizeBytes: uno([1000, WATCHDOG_LARGE_PDF_BYTES, WATCHDOG_LARGE_PDF_BYTES + 1]),
        originalName: uno([`Plan.${extension}`, "Plan (convertido de MPP).xml"]),
        processingStage: uno(["completado", "completado", "completado", "recibido", "extraccion_en_curso", "contraste"]),
        createdAt: uno([haceMin, isoHaceMin])(creado), updatedAt: haceMin(uno([1, 10, 40, 100])),
        derivedFromFileId: derivado ? "f0" : "", automationKind: derivado ? uno(["mpp_to_xml", "xls_to_xlsx", "pdf_compress"]) : "",
        supersededAt: azar() < 0.2 ? haceMin(5) : "", publicationRevision: azar() < 0.6 ? 150 : null, verified: azar() < 0.8,
      });
    });
    preparar({ files });
    const pendientes = pendingSweeps(files, AHORA.getTime());
    const rapida = await pasar();
    if (pendientes.length) conTrabajo += 1;
    if (rapida) rapidas += 1;
    assert.ok(!(rapida && pendientes.length), `se habría saltado ${pendientes.map((s) => s.id)}: ${JSON.stringify(files)}`);
  }
  // La comparación sólo vale si el recorrido ejercita los dos lados.
  assert.ok(conTrabajo > 500 && rapidas > 500, `${conTrabajo} con trabajo, ${rapidas} rápidas`);
});

test("el vigilante prueba la pasada mínima antes que el repaso completo", async () => {
  const fuente = await readFile(new URL("../lib/cloudflare-watchdog-run.ts", import.meta.url), "utf8");
  assert.ok(fuente.indexOf("await pasadaSinTrabajo(") > 0 && fuente.indexOf("await pasadaSinTrabajo(") < fuente.indexOf("getDb().select"));
  // Es lo primero que corre en cada pasada: nada pesado.
  assert.doesNotMatch(await readFile(new URL("../lib/vigilante-rapido.ts", import.meta.url), "utf8"), /^import/m);
});
