#!/usr/bin/env node
// Lector fijo de PDF: saca con pdf.js las posiciones del texto de un PDF ya
// subido y lo reprocesa con ellas, para que el Worker lo lea con su lector
// fijo (sin IA) y dé siempre el mismo resultado. Hoy lo usa el reporte
// semanal de Seguridad (lib/safety-weekly-report.ts).
//
// Fase 3: el tipo se decide por el CONTENIDO (el título que el propio
// reporte imprime), no por el nombre: un reporte renombrado a neutro se lee
// igual con su lector fijo, y un PDF que no es el reporte se deja tal como
// se leyó. Con SOLO_COMPROBAR=1 sólo dice si puede tener lector fijo (es un
// PDF: para no instalar dependencias cuando no hace falta); la decisión de
// verdad se toma tras descargar y mirar el texto.

import { appendFileSync } from "node:fs";

// PANEL_API_URL: el Worker que corre en GitHub (scripts/worker-en-github.mjs).
const PRODUCTION_URL = process.env.PANEL_API_URL || "https://araya-centro-control.grupobricket.workers.dev";
const SOLO_COMPROBAR = process.env.SOLO_COMPROBAR === "1";
const ESPERA_MAXIMA_MS = 25 * 60 * 1000;
let FILE_ID = String(process.env.FILE_ID ?? "").trim();
const email = process.env.DEPLOY_VERIFY_EMAIL;
const pin = process.env.DEPLOY_VERIFY_PIN;
if (!email || !pin || !FILE_ID) {
  console.error("✖ Faltan DEPLOY_VERIFY_EMAIL / DEPLOY_VERIFY_PIN / FILE_ID.");
  process.exit(1);
}
const salida = (clave, valor) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${clave}=${valor}\n`);
};

const login = await fetch(`${PRODUCTION_URL}/api/auth/login`, {
  method: "POST",
  body: new URLSearchParams({ email, pin }),
  redirect: "manual",
});
const session = login.headers.get("set-cookie")?.match(/araya_session=([^;]+)/);
if (!session) {
  console.error("✖ El login no devolvió cookie de sesión.");
  process.exit(1);
}
const Cookie = `araya_session=${session[1]}`;
const { files = [] } = await (await fetch(`${PRODUCTION_URL}/api/files?limit=200`, { headers: { Cookie } })).json();
const vigentes = files.filter((file) => !file.deletedAt && !file.supersededAt && !file.supersededByFileId);
const archivo = /^[0-9a-f-]{36}$/i.test(FILE_ID)
  ? vigentes.find((file) => file.id === FILE_ID)
  : (() => {
      const coincidencias = vigentes.filter((file) => String(file.originalName ?? "").toLowerCase().includes(FILE_ID.toLowerCase()));
      return coincidencias.length === 1 ? coincidencias[0] : undefined;
    })();
const esPdf = Boolean(archivo && String(archivo.extension).toLowerCase() === "pdf");
salida("aplica", esPdf ? "1" : "0");
if (!esPdf) {
  console.log("Este archivo no es un PDF; no tiene lector fijo y se verifica tal como se leyó.");
  process.exit(0);
}
if (SOLO_COMPROBAR) {
  console.log(`PDF: se comprobará por contenido si es el reporte semanal de Seguridad (${archivo.originalName}).`);
  process.exit(0);
}
FILE_ID = archivo.id;

// Espera a que termine la primera lectura: el reproceso no puede solaparse.
const inicio = Date.now();
for (;;) {
  const respuesta = await fetch(`${PRODUCTION_URL}/api/files/verification`, {
    method: "POST",
    headers: { Cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ fileId: FILE_ID, notify: false, note: "", extraChecks: [] }),
  });
  const estado = await respuesta.json().catch(() => ({}));
  if (estado.verdict !== "pendiente" || Date.now() - inicio > ESPERA_MAXIMA_MS) break;
  await new Promise((resolver) => setTimeout(resolver, 20_000));
}

const descarga = await fetch(`${PRODUCTION_URL}/api/files?download=${encodeURIComponent(FILE_ID)}`, { headers: { Cookie } });
if (!descarga.ok) {
  console.error(`✖ No se pudo descargar el original (${descarga.status}).`);
  process.exit(1);
}
const bytes = await descarga.arrayBuffer();
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
const tarea = getDocument({ data: new Uint8Array(bytes.slice(0)), useSystemFonts: true, verbosity: 0 });
const documento = await tarea.promise;
const paginas = [];
for (let numero = 1; numero <= documento.numPages; numero += 1) {
  const contenido = await (await documento.getPage(numero)).getTextContent();
  paginas.push(contenido.items
    .filter((item) => "str" in item && item.str.trim())
    .map((item) => [
      Math.round(item.transform[4] * 10) / 10,
      Math.round(item.transform[5] * 10) / 10,
      Math.round(item.width * 10) / 10,
      Math.round(item.height * 10) / 10,
      item.str,
    ]));
}
await tarea.destroy();
const trozos = paginas.reduce((total, pagina) => total + pagina.length, 0);
console.log(`Texto extraído con pdf.js: ${paginas.length} páginas, ${trozos} trozos.`);
if (!trozos) {
  console.error("✖ El PDF no contiene texto (es una imagen); el lector fijo no puede leerlo.");
  process.exit(1);
}
// Decisión por contenido: sin el título del reporte no es Seguridad,
// se llame como se llame, y se verifica tal como se leyó al subirlo.
const { hasWeeklySafetyReportTitle } = await import("../lib/safety-weekly-report.ts");
if (!hasWeeklySafetyReportTitle(paginas)) {
  console.log(`«${archivo.originalName}» no es el reporte semanal de Seguridad (sin su título); se verifica tal como se leyó.`);
  process.exit(0);
}
console.log(`Lector fijo «Reporte semanal de Seguridad»: ${archivo.originalName} (${archivo.id})`);

const form = new FormData();
form.set("file", new File([bytes], archivo.originalName, { type: archivo.mimeType || "application/pdf" }));
form.set("autoPublish", "true");
form.set("reprocess", "true");
form.set("reprocessFileId", FILE_ID);
form.set("pdfItemsJson", JSON.stringify(paginas));
if (archivo.area) form.set("area", archivo.area);
if (archivo.declaredCutoff) form.set("declaredCutoff", archivo.declaredCutoff);
if (archivo.sourceCurrency) form.set("sourceCurrency", archivo.sourceCurrency);
form.set("description", `Lectura con el lector fijo (${new Date().toISOString().slice(0, 10)}).`);
const subida = await fetch(`${PRODUCTION_URL}/api/files`, { method: "POST", headers: { Cookie }, body: form });
const cuerpo = await subida.json().catch(() => ({}));
if (!subida.ok) {
  console.error(`✖ ${archivo.originalName}: la lectura con el lector fijo devolvió ${subida.status} · ${cuerpo.error ?? ""}`);
  process.exit(1);
}
console.log(`✔ ${archivo.originalName}: ${cuerpo.message ?? cuerpo.processingSummary ?? "leído con el lector fijo"}`);
