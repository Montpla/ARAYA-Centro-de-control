import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Optimización para el plan gratuito de Cloudflare (18/12/2026): el panel
// sondea cada 5 s y cada sondeo reconstruía el estado vivo desde todo el
// historial (12-17 M filas leídas/día en D1, límite gratuito 5 M/día), y los
// barridos del cron escaneaban tablas sin índice útil. Estas pruebas fijan
// la caché con sello de revisión y que la migración 0036 crea los índices
// que usan esos barridos, sin borrar ninguna tabla.

test("el estado vivo se cachea con sello y se clona al devolverlo", async () => {
  const source = await readFile(new URL("../lib/effective-live-data.ts", import.meta.url), "utf8");
  assert.match(source, /readLiveDataStamp/);
  assert.match(source, /MAX\(id\), 0\) FROM live_data_events/);
  assert.match(source, /MAX\(id\), 0\) FROM live_data_history/);
  assert.match(source, /structuredClone\(cached\.snapshot\)/);
  assert.match(source, /effectiveInFlight/);
});

test("la migración 0036 crea los índices del cron y no borra tablas", async () => {
  const sql = await readFile(
    new URL("../drizzle/0036_indices_cloudflare_free.sql", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(sql, /DROP TABLE/i);
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE uploaded_files (
      id TEXT PRIMARY KEY, processing_stage TEXT, updated_at TEXT,
      deleted_at TEXT DEFAULT '', storage_key TEXT
    );
    CREATE TABLE file_activity (id INTEGER PRIMARY KEY, file_id TEXT, event_type TEXT);
    CREATE TABLE file_processing_jobs (
      id TEXT PRIMARY KEY, status TEXT, updated_at TEXT
    );
    CREATE TABLE direct_upload_sessions (
      id TEXT PRIMARY KEY, expires_at TEXT, cleaned_at TEXT DEFAULT ''
    );
  `);
  for (const statement of sql.split("--> statement-breakpoint")) {
    const trimmed = statement.trim();
    if (trimmed) db.exec(trimmed);
  }
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all()
    .map((row) => row.name);
  for (const expected of [
    "uploaded_files_stage_updated_idx",
    "uploaded_files_storage_key_idx",
    "file_activity_file_event_idx",
    "file_processing_jobs_vivos_updated_idx",
    "direct_upload_sessions_limpieza_idx",
  ]) {
    assert.ok(indexes.includes(expected), `falta el índice ${expected}`);
  }
  // El barrido de atascados debe resolver por índice, no escaneando la tabla.
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT id FROM uploaded_files
       WHERE deleted_at = '' AND processing_stage IN ('contraste', 'observado')
       ORDER BY updated_at ASC, id ASC LIMIT 200`,
    )
    .all()
    .map((row) => row.detail)
    .join(" ");
  assert.match(plan, /uploaded_files_stage_updated_idx/);
  db.close();
});

test("el drenado filtra vencidos en SQL y el barrido no trae la fila entera", async () => {
  const source = await readFile(new URL("../lib/cola-durable-run.ts", import.meta.url), "utf8");
  assert.match(source, /lte\(fileProcessingJobs\.nextRetryAt, ahoraIso\)/);
  assert.match(source, /json_extract\(\$\{uploadedFiles\.processingReceiptJson\}/);
  assert.match(source, /if \(cola && creado\)/);
});
