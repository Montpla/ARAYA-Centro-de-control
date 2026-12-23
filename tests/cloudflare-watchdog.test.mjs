import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { dueSweeps, pendingSweeps, watchdogTime } from "../lib/cloudflare-watchdog.ts";

const AHORA = Date.parse("2026-12-05T10:00:00Z");
const haceMin = (minutos) => new Date(AHORA - minutos * 60_000).toISOString().replace("T", " ").slice(0, 19);
const archivo = (extra = {}) => ({
  id: "a", originalName: "Cubicacion_12_Araya_Nov.xlsx", extension: "xlsx", sizeBytes: 500_000, processingStage: "completado",
  createdAt: haceMin(120), updatedAt: haceMin(115), derivedFromFileId: "", automationKind: "", supersededAt: "", publicationRevision: 150, verified: true, ...extra,
});
const ids = (files) => pendingSweeps(files, AHORA).map((sweep) => sweep.id);

test("las fechas de D1 (UTC, sin zona) y las ISO se leen igual", () => {
  assert.equal(watchdogTime("2026-12-05 10:00:00"), AHORA);
  assert.equal(watchdogTime("2026-12-05T10:00:00.000Z"), AHORA);
  assert.ok(Number.isNaN(watchdogTime("")));
});

test("sin nada atascado el vigilante no pide ningún barrido", () => {
  assert.deepEqual(pendingSweeps([archivo(), archivo({ id: "b", extension: "pdf", sizeBytes: 2_000_000 })], AHORA), []);
});

test("una subida a medias pide el reintento, pasada su gracia", () => {
  assert.deepEqual(ids([archivo({ processingStage: "recibido", createdAt: haceMin(1), verified: false })]), []);
  assert.deepEqual(ids([archivo({ processingStage: "recibido", createdAt: haceMin(4), verified: false })]), ["subidas"]);
  // Una extracción en curso sólo se reclama cuando vence su plazo.
  assert.deepEqual(ids([archivo({ processingStage: "extraccion_en_curso", updatedAt: haceMin(3), verified: false })]), []);
  const [barrido] = pendingSweeps([archivo({ processingStage: "extraccion_en_curso", updatedAt: haceMin(9), verified: false })], AHORA);
  assert.deepEqual([barrido.workflow, barrido.inputs, barrido.count], ["procesar-cola.yml", {}, 1]);
});

test("un .mpp, un .xls o un PDF grande sin su derivado piden su conversión", () => {
  const mpp = archivo({ id: "m", originalName: "Araya 26 edificios CORTE 30-11-2026.mpp", extension: "mpp", publicationRevision: null, verified: false });
  assert.deepEqual(ids([mpp]), ["mpp"]);
  // Ya convertido (relación explícita o nombre de la conversión): no se pide.
  assert.deepEqual(ids([mpp, archivo({ id: "x", extension: "xml", derivedFromFileId: "m", automationKind: "mpp_to_xml" })]), []);
  assert.deepEqual(ids([mpp, archivo({ id: "x", extension: "xml", originalName: "Araya 26 edificios CORTE 30-11-2026 (convertido de MPP).xml", createdAt: haceMin(100) })]), []);

  const xls = archivo({ id: "l", originalName: "01 GRAFICOS ARAYA NOVIEMBRE.xls", extension: "xls", publicationRevision: null, verified: false });
  assert.deepEqual(ids([xls]), ["xls"]);
  assert.deepEqual(ids([xls, archivo({ id: "c", derivedFromFileId: "l", automationKind: "xls_to_xlsx" })]), []);

  const pdf = archivo({ id: "p", originalName: "Reporte.pdf", extension: "pdf", sizeBytes: 20 * 1024 * 1024, publicationRevision: null, verified: false });
  const [barrido] = pendingSweeps([pdf], AHORA);
  assert.deepEqual([barrido.id, barrido.workflow, barrido.inputs], ["pdf", "comprimir-pdf.yml", { aplicar: "1" }]);
  assert.deepEqual(ids([pdf, archivo({ id: "q", extension: "pdf", derivedFromFileId: "p", automationKind: "pdf_compress" })]), []);
  // Un PDF grande que ya se publicó o que se sustituyó no se toca.
  assert.deepEqual(ids([{ ...pdf, publicationRevision: 12, verified: true }]), []);
  assert.deepEqual(ids([{ ...pdf, supersededAt: haceMin(10) }]), []);
});

test("una carga procesada sin verificación registrada pide verificarla, con margen", () => {
  assert.deepEqual(ids([archivo({ verified: false, updatedAt: haceMin(10) })]), []);
  assert.deepEqual(ids([archivo({ verified: false, updatedAt: haceMin(45) })]), ["verificaciones"]);
  // Los originales que se verifican a través de su derivado no cuentan.
  assert.deepEqual(ids([archivo({ id: "m", extension: "mpp", originalName: "Plan.mpp", verified: false, updatedAt: haceMin(45) }),
    archivo({ id: "x", extension: "xml", derivedFromFileId: "m", automationKind: "mpp_to_xml", verified: true })]), []);
});

test("un archivo atascado desde hace días ya no se reclama cada cuarto de hora", () => {
  assert.deepEqual(ids([archivo({ processingStage: "recibido", createdAt: haceMin(60 * 72), verified: false })]), []);
});

test("el mismo barrido no se vuelve a pedir antes de su cadencia", () => {
  const pendientes = pendingSweeps([
    archivo({ processingStage: "recibido", createdAt: haceMin(40), verified: false }),
    archivo({ id: "v", verified: false, updatedAt: haceMin(45) }),
  ], AHORA);
  assert.deepEqual(pendientes.map((sweep) => sweep.id), ["subidas", "verificaciones"]);
  const hace = (minutos) => new Date(AHORA - minutos * 60_000).toISOString();
  // Nada pedido antes: se piden los dos.
  assert.deepEqual(dueSweeps(pendientes, {}, AHORA).map((sweep) => sweep.id), ["subidas", "verificaciones"]);
  // La subida se reclama en cada pasada; la verificación, cada tres horas
  // (si no, un archivo que no se deja verificar avisaría al móvil cada cuarto de hora).
  assert.deepEqual(dueSweeps(pendientes, { subidas: hace(15), verificaciones: hace(15) }, AHORA).map((sweep) => sweep.id), ["subidas"]);
  assert.deepEqual(dueSweeps(pendientes, { subidas: hace(5), verificaciones: hace(200) }, AHORA).map((sweep) => sweep.id), ["verificaciones"]);
});

test("el Worker ejecuta el vigilante cada 15 minutos sólo en producción", async () => {
  const leer = (ruta) => readFile(new URL(`../${ruta}`, import.meta.url), "utf8");
  const produccion = JSON.parse(await leer("wrangler.deploy.jsonc"));
  assert.deepEqual(produccion.triggers, { crons: ["*/15 * * * *"] });
  // El entorno de pruebas no debe pedir barridos sobre producción.
  assert.doesNotMatch(await leer("wrangler.staging.jsonc"), /"triggers"|"crons"/);
  const worker = await leer("worker/index.ts");
  assert.match(worker, /async scheduled\([^)]*\): Promise<void> \{\s*ctx\.waitUntil\(runCloudflareWatchdog\(\)\);/);
  const ejecucion = await leer("lib/cloudflare-watchdog-run.ts");
  // Una sola fila en el centro de automatización, y nunca nombres de archivo.
  assert.match(ejecucion, /WATCHDOG_RUN_KEY = "vigilante-cloudflare:latido"/);
  assert.doesNotMatch(ejecucion, /originalName\b(?! AS|,)/);
  // Cada barrido que pide el vigilante existe y admite sus entradas.
  assert.match(await leer(".github/workflows/procesar-cola.yml"), /workflow_dispatch: \{\}/);
  for (const [workflow, entrada] of [["reintentar-subida-diferida.yml", "fileId"], ["convertir-mpp.yml", "aplicar"], ["convertir-xls.yml", "aplicar"], ["comprimir-pdf.yml", "aplicar"], ["reintentar-verificaciones.yml", "aplicar"]]) {
    const contenido = await leer(`.github/workflows/${workflow}`);
    assert.match(contenido, /workflow_dispatch:/, workflow);
    assert.match(contenido, new RegExp(`\\n\\s+${entrada}:`), workflow);
  }
});

test("Fase 5: con la cola durable encendida para un tipo, el vigilante no pide su barrido de subidas", () => {
  const atascado = archivo({ processingStage: "recibido", createdAt: haceMin(40), verified: false });
  const idsCon = (env, files = [atascado]) => pendingSweeps(files, AHORA, env).map((sweep) => sweep.id);
  // Interruptor apagado (estado de producción hoy): como hasta ahora.
  assert.deepEqual(idsCon({ COLA_DURABLE: "0", COLA_DURABLE_TIPOS: "" }), ["subidas"]);
  assert.deepEqual(idsCon({}), ["subidas"]);
  // Encendida sólo para csv: el .xlsx atascado sigue necesitando el barrido.
  assert.deepEqual(idsCon({ COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "csv" }), ["subidas"]);
  // Encendida para xlsx (o para todos): el rescate es del outbox y del
  // barrido de atascados del cron; pedir también GitHub competiría con el
  // consumidor por el mismo expediente.
  assert.deepEqual(idsCon({ COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "xlsx" }), []);
  assert.deepEqual(idsCon({ COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "" }), []);
  // Las conversiones pesadas no las toca la cola: su barrido se sigue
  // pidiendo aunque el interruptor esté encendido para todo.
  const mppAtascado = archivo({
    id: "m", originalName: "Plan.mpp", extension: "mpp",
    processingStage: "recibido", createdAt: haceMin(40), verified: false,
  });
  assert.ok(idsCon({ COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "" }, [mppAtascado]).includes("subidas"));
  // Y los demás barridos (verificaciones) no dependen de la cola.
  const sinVerificar = archivo({ verified: false, updatedAt: haceMin(45) });
  assert.deepEqual(idsCon({ COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "" }, [sinVerificar]), ["verificaciones"]);
});
