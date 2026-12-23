import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  MAX_INTENTOS_COLA,
  claveIdempotencia,
  colaDurableActiva,
  decidirTrasFallo,
  esConflictoCas,
  esConversionPesada,
  expedienteEnAlcanceCola,
  esEstadoFinal,
  esTransicionValida,
  esperaReintentoMs,
  leaseHasta,
  puedeReclamarse,
  salidaAutomatica,
  tipoEnColaDurable,
  TRANSICIONES,
} from "../lib/cola-durable.ts";
import { listarTodosLosArchivos } from "../scripts/listar-archivos.mjs";

test("toda transición declarada es válida y los finales no tienen salida", () => {
  for (const [desde, destinos] of Object.entries(TRANSICIONES)) {
    for (const hasta of destinos) assert.ok(esTransicionValida(desde, hasta), `${desde}->${hasta}`);
    if (esEstadoFinal(desde)) assert.equal(destinos.length, 0);
    else assert.ok(destinos.length > 0, `${desde} debe tener salida`);
  }
  assert.equal(esTransicionValida("completado", "pendiente"), false);
  assert.equal(esTransicionValida("pendiente", "completado"), false);
});

test("backoff exponencial con techo de una hora", () => {
  assert.equal(esperaReintentoMs(1), 30_000);
  assert.equal(esperaReintentoMs(2), 60_000);
  assert.equal(esperaReintentoMs(3), 120_000);
  assert.equal(esperaReintentoMs(20), 60 * 60 * 1_000);
});

test("fallo transitorio reintenta con hora; determinista y presupuesto agotado fallan con motivo", () => {
  const ahora = new Date("2026-12-13T10:00:00.000Z");
  const reintento = decidirTrasFallo({ intentos: 1, motivo: "D1 ocupado", transitorio: true, ahora });
  assert.equal(reintento.estado, "reintentando");
  assert.equal(reintento.proximoIntentoEn, "2026-12-13T10:00:30.000Z");

  const determinista = decidirTrasFallo({ intentos: 1, motivo: "Contrato rechazado", transitorio: false, ahora });
  assert.equal(determinista.estado, "fallido");
  assert.match(determinista.motivo, /Contrato/);

  const agotado = decidirTrasFallo({
    intentos: MAX_INTENTOS_COLA,
    motivo: "timeout",
    transitorio: true,
    ahora,
  });
  assert.equal(agotado.estado, "fallido");
  assert.match(agotado.motivo, /Sin presupuesto/);
});

test("el conflicto CAS es transitorio", () => {
  assert.ok(esConflictoCas("CONFLICT: el expediente cambió durante la extracción."));
  assert.ok(!esConflictoCas("La publicación no coincide con el contrato"));
});

test("reclamo: pendiente sí, reintento vencido sí, lease vivo no, lease caducado sí, final no", () => {
  const ahora = new Date("2026-12-13T10:00:00.000Z");
  const base = { proximoIntentoEn: "", leaseDueno: "", leaseExpiraEn: "" };
  assert.ok(puedeReclamarse({ ...base, estado: "pendiente" }, ahora));
  assert.ok(puedeReclamarse({ ...base, estado: "reintentando", proximoIntentoEn: "2026-12-13T09:59:00.000Z" }, ahora));
  assert.ok(!puedeReclamarse({ ...base, estado: "reintentando", proximoIntentoEn: "2026-12-13T10:30:00.000Z" }, ahora));
  assert.ok(!puedeReclamarse({ ...base, estado: "en_curso", leaseExpiraEn: leaseHasta(ahora) }, ahora));
  assert.ok(puedeReclamarse({ ...base, estado: "en_curso", leaseExpiraEn: "2026-12-13T09:00:00.000Z" }, ahora));
  assert.ok(!puedeReclamarse({ ...base, estado: "completado" }, ahora));
  assert.ok(!puedeReclamarse({ ...base, estado: "fallido" }, ahora));
});

test("salida automática: contraste y observado dejan de ser estados sin salida", () => {
  const ahora = new Date("2026-12-13T12:00:00.000Z");
  const comun = { status: "pendiente_revision", retryWorthy: null, autoPublish: true, updatedAt: "2026-12-13T11:00:00.000Z", ahora };
  assert.equal(salidaAutomatica({ ...comun, processingStage: "contraste", discrepancyCount: 0 }).accion, "encolar");
  assert.equal(salidaAutomatica({ ...comun, processingStage: "contraste", discrepancyCount: 2 }).accion, "esperar_persona");
  assert.equal(salidaAutomatica({ ...comun, processingStage: "observado", status: "observado", discrepancyCount: 0, retryWorthy: true }).accion, "encolar");
  assert.equal(salidaAutomatica({ ...comun, processingStage: "observado", status: "observado", discrepancyCount: 0, retryWorthy: false }).accion, "esperar_persona");
  assert.equal(salidaAutomatica({ ...comun, processingStage: "recibido", discrepancyCount: 0 }).accion, "encolar");
  assert.equal(salidaAutomatica({
    ...comun,
    processingStage: "extraccion_en_curso",
    discrepancyCount: 0,
    updatedAt: "2026-12-13T11:59:00.000Z",
  }).accion, "ninguna");
  assert.equal(salidaAutomatica({ ...comun, processingStage: "sincronizado", discrepancyCount: 0 }).accion, "ninguna");
});

test("salida automática: contraste en revisión manual (autoPublish=false) espera a una persona", () => {
  const ahora = new Date("2026-12-13T12:00:00.000Z");
  const comun = { status: "pendiente_revision", retryWorthy: null, updatedAt: "2026-12-13T11:00:00.000Z", ahora };
  // Sin discrepancias pero con revisión manual deliberada: NO se encola.
  const manual = salidaAutomatica({ ...comun, processingStage: "contraste", discrepancyCount: 0, autoPublish: false });
  assert.equal(manual.accion, "esperar_persona");
  assert.match(manual.motivo, /revisión manual deliberada \(autoPublish=false\)/);
  // Con publicación automática pedida y sin discrepancias: se encola.
  assert.equal(
    salidaAutomatica({ ...comun, processingStage: "contraste", discrepancyCount: 0, autoPublish: true }).accion,
    "encolar",
  );
  // autoPublish=false no bloquea la extracción ni el reintento transitorio:
  // el reproceso viaja con «false» y vuelve a contraste sin publicar.
  assert.equal(
    salidaAutomatica({ ...comun, processingStage: "recibido", discrepancyCount: 0, autoPublish: false }).accion,
    "encolar",
  );
  assert.equal(
    salidaAutomatica({ ...comun, processingStage: "observado", status: "observado", discrepancyCount: 0, retryWorthy: true, autoPublish: false }).accion,
    "encolar",
  );
});

test("interruptor apagado por defecto y migración por tipo de archivo", () => {
  assert.equal(colaDurableActiva({}), false);
  assert.equal(colaDurableActiva({ COLA_DURABLE: "0" }), false);
  assert.equal(tipoEnColaDurable({ COLA_DURABLE: "0" }, "csv"), false);
  assert.equal(tipoEnColaDurable({ COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "csv,xlsx" }, "csv"), true);
  assert.equal(tipoEnColaDurable({ COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "csv,xlsx" }, "pdf"), false);
  assert.equal(tipoEnColaDurable({ COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "" }, "pdf"), true);
});

test("las conversiones pesadas siguen en GitHub", () => {
  assert.ok(esConversionPesada("mpp", 10, 15_000_000));
  assert.ok(esConversionPesada("dwg", 10, 15_000_000));
  assert.ok(esConversionPesada("xls", 10, 15_000_000));
  assert.ok(esConversionPesada("pdf", 20_000_000, 15_000_000));
  assert.ok(!esConversionPesada("pdf", 1_000, 15_000_000));
  assert.ok(!esConversionPesada("xlsx", 20_000_000, 15_000_000));
});

test("clave de idempotencia estable por expediente", () => {
  assert.equal(claveIdempotencia("abc"), "procesar_archivo:abc");
});

test("listado completo: sigue el cursor más allá de los 200 recientes", async () => {
  const paginas = [
    { files: [{ id: "1" }, { id: "2" }], hasMore: true, nextCursor: "c1" },
    { files: [{ id: "3" }], hasMore: true, nextCursor: "c2" },
    { files: [{ id: "4" }], hasMore: false, nextCursor: null },
  ];
  const urls = [];
  const archivos = await listarTodosLosArchivos({
    baseUrl: "https://ejemplo.invalid",
    cookie: "araya_session=x",
    fetchImpl: async (url) => {
      urls.push(String(url));
      return { ok: true, json: async () => paginas[urls.length - 1] };
    },
  });
  assert.deepEqual(archivos.map((a) => a.id), ["1", "2", "3", "4"]);
  assert.match(urls[1], /cursor=c1/);
  assert.match(urls[2], /cursor=c2/);
});

test("contrato de encendido: cola declarada en wrangler y consumer en el worker", async () => {
  const deploy = JSON.parse(await readFile(new URL("../wrangler.deploy.jsonc", import.meta.url), "utf8"));
  assert.equal(deploy.vars.COLA_DURABLE, "1");
  assert.equal(deploy.queues.producers[0].queue, "araya-archivos");
  assert.equal(deploy.queues.consumers[0].dead_letter_queue, "araya-archivos-dlq");
  const worker = await readFile(new URL("../worker/index.ts", import.meta.url), "utf8");
  assert.match(worker, /async queue\(/);
  assert.match(worker, /drenarColaDurable/);
  const migracion = await readFile(
    new URL("../drizzle/0031_cola_durable_outbox.sql", import.meta.url),
    "utf8",
  );
  assert.match(migracion, /CREATE TABLE `file_processing_jobs`/);
  assert.match(migracion, /file_processing_jobs_vivo_idx/);
  assert.doesNotMatch(migracion, /DROP|DELETE FROM|UPDATE /);
});

test("migración 0032: auto_publish aditiva, con snapshot y journal en cadena", async () => {
  const migracion = await readFile(
    new URL("../drizzle/0032_auto_publish_expediente.sql", import.meta.url),
    "utf8",
  );
  assert.match(
    migracion,
    /ALTER TABLE `uploaded_files` ADD `auto_publish` integer DEFAULT 1 NOT NULL;/,
  );
  // Solo aditiva: ni borra tablas ni reescribe datos existentes. En
  // particular no arrastra el DROP de weekly_summary_snapshots que
  // drizzle-kit propone por deriva previa entre esquema y snapshot.
  assert.doesNotMatch(migracion, /DROP|DELETE FROM|UPDATE /);
  assert.equal(migracion.trim().split("\n").length, 1);

  const journal = JSON.parse(
    await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"),
  );
  const entrada = journal.entries.find((e) => e.tag === "0032_auto_publish_expediente");
  assert.equal(entrada.idx, 32);
  assert.equal(journal.entries[31].tag, "0031_cola_durable_outbox");

  const snapshot = JSON.parse(
    await readFile(new URL("../drizzle/meta/0032_snapshot.json", import.meta.url), "utf8"),
  );
  const anterior = JSON.parse(
    await readFile(new URL("../drizzle/meta/0031_snapshot.json", import.meta.url), "utf8"),
  );
  assert.equal(snapshot.prevId, anterior.id);
  assert.deepEqual(snapshot.tables.uploaded_files.columns.auto_publish, {
    name: "auto_publish",
    type: "integer",
    primaryKey: false,
    notNull: true,
    autoincrement: false,
    default: true,
  });
  // La tabla que la migración no toca sigue en el snapshot.
  assert.ok(snapshot.tables.weekly_summary_snapshots);

  const esquema = await readFile(new URL("../db/schema.ts", import.meta.url), "utf8");
  assert.match(
    esquema,
    /autoPublish: integer\("auto_publish", \{ mode: "boolean" \}\)\.notNull\(\)\.default\(true\)/,
  );
});

test("contrato autoPublish: se persiste al subir y la cola lee el valor guardado", async () => {
  const rutaArchivos = await readFile(
    new URL("../app/api/files/route.ts", import.meta.url),
    "utf8",
  );
  // Insert del expediente nuevo y reclamo de reproceso: ambos persisten lo
  // que pide la petición.
  const persistencias = rutaArchivos.match(/autoPublish: automaticPublicationRequested/g) ?? [];
  assert.ok(persistencias.length >= 2, `persistencias de autoPublish: ${persistencias.length}`);

  const consumidor = await readFile(
    new URL("../lib/cola-durable-run.ts", import.meta.url),
    "utf8",
  );
  // procesarTrabajo envía el valor persistido, nunca un «true» fijo.
  assert.match(consumidor, /form\.set\("autoPublish", String\(archivo\.autoPublish\)\)/);
  assert.doesNotMatch(consumidor, /form\.set\("autoPublish", "true"\)/);
  // El barrido pasa el valor persistido a salidaAutomatica.
  assert.match(consumidor, /autoPublish: fila\.autoPublish/);

  const revision = await readFile(
    new URL("../app/api/files/review/route.ts", import.meta.url),
    "utf8",
  );
  // prepare deja el expediente en contraste con auto_publish = 0.
  assert.match(revision, /requires_review = 1, auto_publish = 0, updated_at = \?/);
  // observe/reopen ponen 0; reject conserva el valor previo.
  assert.match(revision, /requires_review = \?, auto_publish = \?, review_status = \?/);
  assert.match(revision, /rejected \? \(file\.autoPublish \? 1 : 0\) : 0/);
});

test("Fase 5: el alcance de la cola respeta tipos migrados y conversiones pesadas", () => {
  const grande = 15 * 1024 * 1024;
  // Apagada: nada está en alcance, el barrido no encola.
  assert.equal(expedienteEnAlcanceCola({ COLA_DURABLE: "0" }, "csv", 100, grande), false);
  // Encendida sólo para csv: un contraste histórico xlsx no entra.
  const soloCsv = { COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "csv" };
  assert.equal(expedienteEnAlcanceCola(soloCsv, "csv", 100, grande), true);
  assert.equal(expedienteEnAlcanceCola(soloCsv, "xlsx", 100, grande), false);
  // Encendida para todo: las conversiones pesadas siguen fuera.
  const todo = { COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "" };
  assert.equal(expedienteEnAlcanceCola(todo, "xlsx", 100, grande), true);
  assert.equal(expedienteEnAlcanceCola(todo, "mpp", 100, grande), false);
  assert.equal(expedienteEnAlcanceCola(todo, "xls", 100, grande), false);
  assert.equal(expedienteEnAlcanceCola(todo, "pdf", grande + 1, grande), false);
  assert.equal(expedienteEnAlcanceCola(todo, "pdf", 100, grande), true);
});

test("Fase 5: el barrido de atascados aplica el alcance antes de encolar", async () => {
  const run = await readFile(new URL("../lib/cola-durable-run.ts", import.meta.url), "utf8");
  assert.match(run, /expedienteEnAlcanceCola\(entorno\(\), fila\.extension, fila\.sizeBytes/);
});
