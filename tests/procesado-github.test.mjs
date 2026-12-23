import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const leer = (ruta) => readFile(new URL(`../${ruta}`, import.meta.url), "utf8");

test("con la lectura en GitHub el Worker publicado sólo recibe, encola y avisa", async () => {
  const cola = await leer("lib/cola-durable-run.ts");
  // Encolar avisa a GitHub en vez de a Queues; ni el cron ni la cola procesan.
  assert.match(cola, /if \(procesadoEnGithub\(\)\) \{\s*if \(creado\) await avisarProcesadoEnGithub\(input\.fileId\);\s*return/);
  assert.equal(cola.match(/if \(!colaDurableEncendida\(\) \|\| procesadoEnGithub\(\)\) return 0;/g)?.length, 2);
  const ruta = await leer("app/api/files/route.ts");
  assert.match(ruta, /formData\.get\("processNow"\) !== "true" \|\| procesadoEnGithub\(\)/);
  assert.match(ruta, /source === "dashboard" \|\| procesadoEnGithub\(\)/);
  const worker = await leer("worker/index.ts");
  assert.match(worker, /PROCESADO_EN_GITHUB === "1"\) return;/);
  assert.match(await leer("wrangler.deploy.jsonc"), /"PROCESADO_EN_GITHUB": "1"/);
});

test("la ruta que vacía la cola sólo existe dentro de GitHub y con el secreto del arranque", async () => {
  const ruta = await leer("app/api/cola/procesar/route.ts");
  assert.match(ruta, /if \(!procesadoLocal\(\) \|\| !token \|\| request\.headers\.get\("x-araya-cola-interna"\) !== token\) \{\s*return Response\.json\(\{ error: "No existe\." \}, \{ status: 404 \}\);/);
  for (const archivo of ["wrangler.deploy.jsonc", "wrangler.staging.jsonc"]) assert.doesNotMatch(await leer(archivo), /PROCESADO_LOCAL/);
  const arranque = await leer("scripts/worker-en-github.mjs");
  assert.match(arranque, /PROCESADO_EN_GITHUB: "0", PROCESADO_LOCAL: "1"/);
  assert.match(arranque, /randomBytes\(32\)/);
  // El secreto se enmascara antes de pasarlo a los pasos siguientes.
  assert.ok(arranque.indexOf("::add-mask::") < arranque.indexOf("COLA_INTERNA_TOKEN=${token}"));
  // Sin claves de envío, los avisos quedan pendientes para el publicado.
  const avisos = await leer("lib/notifications.ts");
  assert.equal(avisos.match(/if \(sinEnvioDeAvisos\(\)\) return/g)?.length, 2);
});

test("un expediente recién recibido no tumba el barrido de rescate", async () => {
  const cola = await leer("lib/cola-durable-run.ts");
  const consulta = cola.match(/retryWorthy: sql<number \| null>`([^`]+)`/)[1].replaceAll("${uploadedFiles.processingReceiptJson}", "recibo");
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE f (id INTEGER, recibo TEXT); INSERT INTO f VALUES (1, ''), (2, '{\"retryWorthy\":true}'), (3, '{}')");
  assert.deepEqual(db.prepare(`SELECT ${consulta} AS v FROM f ORDER BY id`).all().map((fila) => fila.v), [null, 1, null]);
});

test("los workflows que procesan archivos arrancan el Worker en el runner", async () => {
  const pesados = ["reprocesar.mjs", "reprocesar-obsoletos.mjs", "lector-fijo-pdf.mjs", "convertir-mpp.mjs", "convertir-xls.mjs", "convertir-dwg.mjs", "comprimir-pdf.mjs", "subir-lote.mjs", "reintentar-subida.mjs", "aprobar.mjs", "restaurar.mjs", "auditar-produccion.mjs"];
  for (const script of pesados) assert.match(await leer(`scripts/${script}`), /const PRODUCTION_URL = process\.env\.PANEL_API_URL \|\| /, script);
  for (const nombre of await readdir(new URL("../.github/workflows", import.meta.url))) {
    const texto = await leer(`.github/workflows/${nombre}`);
    if (!pesados.some((script) => texto.includes(`node scripts/${script}`))) continue;
    const arranque = texto.search(/uses: \.\/\.github\/actions\/worker-local|node scripts\/worker-en-github\.mjs/);
    const primero = Math.min(...pesados.map((script) => texto.indexOf(`node scripts/${script}`)).filter((i) => i >= 0));
    assert.ok(arranque > 0 && arranque < primero, `${nombre} procesa contra Cloudflare`);
    assert.match(texto, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/, nombre);
  }
});

test("abrir el panel no recalcula el centro de automatización", async () => {
  const guia = await leer("app/onboarding-assistant.tsx");
  assert.match(guia, /void fetch\("\/api\/automation-center\?parte=bienvenida"/);
  const ruta = await leer("app/api/automation-center/route.ts");
  assert.ok(ruta.indexOf('=== "bienvenida"') < ruta.indexOf("await ensureCurrentReportingPeriods("));
});
