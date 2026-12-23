import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import test from "node:test";

// Fase 5 (limpieza): lo retirado no vuelve sin querer, todo workflow que
// queda está documentado en docs/operacion.md, y la guía de operación
// cubre la pila completa (fusión, migraciones, encendido y reversión).

const leer = (ruta) => readFile(new URL(`../${ruta}`, import.meta.url), "utf8");
const existe = async (ruta) => {
  try {
    await access(new URL(`../${ruta}`, import.meta.url));
    return true;
  } catch {
    return false;
  }
};

const RETIRADOS = [
  ".github/workflows/corregir-urbanismo-electrica.yml",
  "scripts/corregir-urbanismo-electrica.mjs",
  ".github/workflows/corregir-descubiertas-tema-semana4.yml",
  "scripts/corregir-descubiertas-y-tema-semana4-2026-08-24.sql",
  ".github/workflows/reponer-raiz-discoveredsections.yml",
  "scripts/reponer-raiz-discoveredsections-2026-08-24.sql",
  ".github/workflows/ver-discovered-points.yml",
  "scripts/ver-discovered-points.mjs",
  ".github/workflows/cerrar-historico-junio.yml",
  "scripts/cerrar-historico-junio.mjs",
];

test("las correcciones puntuales retiradas en la Fase 5 ya no están", async () => {
  for (const ruta of RETIRADOS) {
    assert.equal(await existe(ruta), false, `${ruta} debería estar retirado`);
  }
});

test("todo workflow que queda está documentado en docs/operacion.md", async () => {
  const workflows = (await readdir(new URL("../.github/workflows", import.meta.url)))
    .filter((nombre) => nombre.endsWith(".yml"))
    .sort();
  const operacion = await leer("docs/operacion.md");
  // 36 workflows antes de la Fase 5, 31 después: si la lista crece, que
  // sea a propósito y documentada.
  // + procesar-cola.yml: la lectura de archivos pasa a GitHub (23/12/2026).
  assert.equal(workflows.length, 32);
  for (const workflow of workflows) {
    assert.ok(operacion.includes(`\`${workflow}\``), `${workflow} sin documentar en docs/operacion.md`);
  }
});

test("migrate-d1 sigue manual con confirmación y el hueco de staging está documentado", async () => {
  const workflow = await leer(".github/workflows/migrate-d1.yml");
  // La confirmación escrita sigue siendo obligatoria.
  assert.match(workflow, /Escribe exactamente: aplicar/);
  // La entrada entorno para staging no pudo subirse por la integración
  // (403 al crear/actualizar workflows): la guía debe decirlo y dar la
  // alternativa, no fingir que el workflow ya la tiene.
  const operacion = await leer("docs/operacion.md");
  assert.match(operacion, /Hueco conocido/);
  assert.match(operacion, /araya-centro-control-d1-staging/);
});

test("la guía de operación cubre pila, migraciones, encendido y reversión", async () => {
  const operacion = await leer("docs/operacion.md");
  for (const fragmento of [
    "#330", "#331", "#332", "#333", "#334",
    "0031_cola_durable_outbox.sql",
    "0032_auto_publish_expediente.sql",
    "0033_perfiles_detectados.sql",
    "0034_corte_explicito.sql",
    "0035_subida_directa_r2.sql",
    "COLA_INTERNA_TOKEN",
    "COLA_DURABLE_TIPOS",
    "SUBIDA_DIRECTA_R2",
    "auto_publish=1",
    "[araya-error]",
    "file_processing_jobs",
  ]) {
    assert.ok(operacion.includes(fragmento), `docs/operacion.md debería mencionar ${fragmento}`);
  }
});
