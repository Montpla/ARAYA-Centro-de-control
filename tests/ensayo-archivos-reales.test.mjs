import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

// El ensayo relee archivos reales con el código de la rama antes de desplegar.
// Aquí se prueba con archivos de prueba del disco (ARCHIVOS_LOCALES).
function ensayar(archivos, extra = {}) {
  const proceso = spawnSync("npx", ["tsx", "scripts/ensayo-archivos-reales.mjs"], {
    encoding: "utf8",
    env: { ...process.env, DEPLOY_VERIFY_EMAIL: "", DEPLOY_VERIFY_PIN: "", GITHUB_STEP_SUMMARY: "", ARCHIVOS_LOCALES: JSON.stringify(archivos), ...extra },
  });
  return { codigo: proceso.status, salida: `${proceso.stdout}${proceso.stderr}` };
}
const informe = { ruta: "tests/fixtures/informe-ejecutivo.pptx", nombre: "Informe_Ejecutivo_ARAYA_Octubre.pptx", area: "obra", corte: "2026-10-31" };
const cubicacion = { ruta: "tests/fixtures/cubicacion-monto-y-caratula.xlsx", nombre: "Cubicacion_12_Araya_Nov.xlsx", area: "obra", corte: "2026-11-30" };

test("el ensayo pasa cuando cada archivo se lee y sólo emite claves de su ficha", () => {
  const { codigo, salida } = ensayar([informe, cubicacion]);
  assert.equal(codigo, 0, salida);
  assert.match(salida, /✔ Informe Ejecutivo · Informe_Ejecutivo_ARAYA_Octubre\.pptx/);
  assert.match(salida, /constructionDisciplines\.N\.progress×9/);
  assert.match(salida, /✔ Cubicación · Cubicacion_12_Araya_Nov\.xlsx/);
  assert.match(salida, /Todos los archivos reales ensayados se siguen leyendo/);
});

test("el ensayo detiene el despliegue si un archivo ya publicado dejaría de leerse", () => {
  // Una presentación que no es el informe, con nombre de Informe Ejecutivo.
  const roto = { ...informe, ruta: "tests/fixtures/comite-obra.pptx" };
  const fallo = ensayar([informe, roto]);
  assert.equal(fallo.codigo, 1, fallo.salida);
  assert.match(fallo.salida, /FALLO: el lector rechaza por autocomprobación un archivo que ya estaba publicado/);
  // Fase 3: una cubicación con nombre de curva se ensaya con la ficha de
  // su contenido, no la del nombre, y ya no detiene el despliegue.
  const renombrada = ensayar([{ ...cubicacion, nombre: "Curva repogramada Araya.xlsx" }]);
  assert.equal(renombrada.codigo, 0, renombrada.salida);
  // Con ENSAYO_SOLO_AVISA=1 informa pero no detiene.
  assert.equal(ensayar([roto], { ENSAYO_SOLO_AVISA: "1" }).codigo, 0);
});

test("sin credenciales de producción el ensayo se omite sin bloquear", () => {
  const proceso = spawnSync("npx", ["tsx", "scripts/ensayo-archivos-reales.mjs"], {
    encoding: "utf8",
    env: { ...process.env, DEPLOY_VERIFY_EMAIL: "", DEPLOY_VERIFY_PIN: "", GITHUB_STEP_SUMMARY: "", ARCHIVOS_LOCALES: "" },
  });
  assert.equal(proceso.status, 0);
  assert.match(proceso.stdout, /omitido: faltan DEPLOY_VERIFY_EMAIL/);
});

test("el ensayo no imprime valores", async () => {
  const fuente = await readFile(new URL("../scripts/ensayo-archivos-reales.mjs", import.meta.url), "utf8");
  // Lo único que se anota son nombres, recuentos y motivos sin cifras.
  assert.doesNotMatch(fuente, /anotar\([^)]*update\.value/);
  assert.doesNotMatch(fuente, /console\.log\([^)]*valores\[/);
});

test("el despliegue ensaya los archivos reales después de las pruebas y antes de publicar", async () => {
  const deploy = await readFile(new URL("../scripts/deploy.mjs", import.meta.url), "utf8");
  const pruebas = deploy.indexOf('run("Pruebas"');
  const ensayo = deploy.indexOf('run("Ensayo con archivos reales", "npx tsx scripts/ensayo-archivos-reales.mjs")');
  const publicar = deploy.indexOf('run("Despliegue a Cloudflare Workers"');
  assert.ok(pruebas >= 0 && ensayo > pruebas && publicar > ensayo);
});
