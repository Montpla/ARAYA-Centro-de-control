#!/usr/bin/env node
// Sólo lectura: vuelca el texto que el lector propio (lib/pdf-text.ts) saca de
// un PDF ya subido, para escribir o depurar un lector fijo contra su
// estructura real. Pensado para reportes de Seguridad, que no llevan importes;
// aun así, cualquier número de más de seis cifras se oculta.

const PRODUCTION_URL = "https://araya-centro-control.grupobricket.workers.dev";
const FILTRO = String(process.env.FILTRO ?? "").toLowerCase().trim();
const MAX_LINEAS = Number(process.env.MAX_LINEAS ?? 400);
const email = process.env.DEPLOY_VERIFY_EMAIL;
const pin = process.env.DEPLOY_VERIFY_PIN;
if (!email || !pin) {
  console.error("✖ Faltan DEPLOY_VERIFY_EMAIL / DEPLOY_VERIFY_PIN en el entorno.");
  process.exit(1);
}
if (!FILTRO) {
  console.error("✖ Indica en «plan» parte del nombre del PDF.");
  process.exit(1);
}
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
const candidatos = files
  .filter((f) => !f.deletedAt && !f.supersededByFileId && String(f.extension).toLowerCase() === "pdf" &&
    String(f.originalName).toLowerCase().includes(FILTRO))
  .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
if (!candidatos.length) {
  console.log(`Ningún PDF activo contiene «${FILTRO}».`);
  process.exit(0);
}
const { readPdfText } = await import("../lib/pdf-text.ts");
for (const archivo of candidatos.slice(0, 2)) {
  const respuesta = await fetch(`${PRODUCTION_URL}/api/files?download=${encodeURIComponent(archivo.id)}`, { headers: { Cookie } });
  if (!respuesta.ok) {
    console.log(`✖ ${archivo.originalName}: descarga ${respuesta.status}`);
    continue;
  }
  const bytes = await respuesta.arrayBuffer();
  const lectura = await readPdfText(bytes);
  const lineas = lectura.text.split(/\r?\n/).map((linea) => linea.replace(/\s+/g, " ").trim()).filter(Boolean);
  console.log(`\n=== ${archivo.originalName} (${archivo.id}) · ${(bytes.byteLength / 1048576).toFixed(1)} MB · escaneado: ${lectura.scanned} · ${lineas.length} líneas ===`);
  for (const [indice, linea] of lineas.slice(0, MAX_LINEAS).entries()) {
    console.log(`${String(indice + 1).padStart(4)}| ${linea.replace(/\d{7,}/g, "#").slice(0, 220)}`);
  }
}
