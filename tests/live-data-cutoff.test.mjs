import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { isCutoffOlder } from "../lib/live-data.ts";

test("isCutoffOlder: detecta un corte anterior con granularidad de día", () => {
  assert.equal(isCutoffOlder("2026-08-15", "2026-08-31"), true);
  assert.equal(isCutoffOlder("2026-08-31", "2026-08-15"), false);
});

test("isCutoffOlder: un corte igual no es una regresión", () => {
  assert.equal(isCutoffOlder("2026-08-31", "2026-08-31"), false);
});

test("isCutoffOlder: funciona también con granularidad de mes", () => {
  assert.equal(isCutoffOlder("2026-07", "2026-08"), true);
  assert.equal(isCutoffOlder("2026-08", "2026-07"), false);
});

test("isCutoffOlder: un corte vacío o no ISO nunca autoriza el bloqueo", () => {
  assert.equal(isCutoffOlder("", "2026-08-31"), false);
  assert.equal(isCutoffOlder("2026-08-15", ""), false);
  assert.equal(isCutoffOlder("", ""), false);
  assert.equal(isCutoffOlder("corte de junio", "2026-08-31"), false);
});


test("la ruta de carga ya no sustituye el corte por el día de carga", async () => {
  const route = await readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8");
  // Contrato Fase 3: sin fecha el corte es "" (sin_corte) y va a revisión;
  // el evento se publica con el corte resuelto tras la extracción.
  assert.doesNotMatch(route, /effectiveCutoff\s*=[^;]*new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/);
  assert.match(route, /resolveDocumentCutoff\(\{/);
  assert.match(route, /contentCutoffs: extraction\.updates\.map/);
  assert.match(route, /cutoffSource: effectiveCutoffSource/);
  assert.match(route, /effectiveCutoffSource === "sin_corte"/);
  const review = await readFile(new URL("../app/api/files/review/route.ts", import.meta.url), "utf8");
  assert.match(review, /normalizeDeclaredCutoff\(String\(payload\.cutoff\)\)/);
});
