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
  // Mismo documento con pdf.js: líneas reconstruidas por página y posición.
  try {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const tarea = getDocument({ data: new Uint8Array(bytes.slice(0)), useSystemFonts: true, verbosity: 0 });
    const documento = await tarea.promise;
    console.log(`\n=== [pdf.js] ${archivo.originalName} · ${documento.numPages} páginas ===`);
    let impresas = 0;
    for (let numero = 1; numero <= documento.numPages && impresas < MAX_LINEAS; numero += 1) {
      const pagina = await documento.getPage(numero);
      const contenido = await pagina.getTextContent();
      if (process.env.ELEMENTOS === "1") {
        // Posición exacta de cada trozo de texto: x, y, ancho, alto, texto.
        const elementos = contenido.items.filter((item) => "str" in item && item.str.trim())
          .map((item) => [Math.round(item.transform[4] * 10) / 10, Math.round(item.transform[5] * 10) / 10,
            Math.round(item.width * 10) / 10, Math.round(item.height * 10) / 10, item.str]);
        console.log(`ELEMENTOS|${archivo.id}|${numero}|${JSON.stringify(elementos)}`);
        continue;
      }
      const porLinea = new Map();
      for (const item of contenido.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const y = Math.round(item.transform[5] / 3) * 3;
        if (!porLinea.has(y)) porLinea.set(y, []);
        porLinea.get(y).push({ x: item.transform[4], texto: item.str });
      }
      const lineasPagina = [...porLinea.entries()].sort((a, b) => b[0] - a[0])
        .map(([, trozos]) => trozos.sort((a, b) => a.x - b.x).map((t) => t.texto).join(" ").replace(/\s+/g, " ").trim());
      console.log(`--- página ${numero} (${lineasPagina.length} líneas) ---`);
      for (const linea of lineasPagina.slice(0, 70)) {
        console.log(`   ${linea.replace(/\d{7,}/g, "#").slice(0, 200)}`);
        impresas += 1;
      }
    }
    await tarea.destroy();
  } catch (error) {
    console.log(`✖ pdf.js no pudo leerlo: ${String(error?.message ?? error).slice(0, 200)}`);
  }
  const lectura = await readPdfText(bytes);
  const lineas = lectura.text.split(/\r?\n/).map((linea) => linea.replace(/\s+/g, " ").trim()).filter(Boolean);
  console.log(`\n=== ${archivo.originalName} (${archivo.id}) · ${(bytes.byteLength / 1048576).toFixed(1)} MB · escaneado: ${lectura.scanned} · ${lineas.length} líneas ===`);
  for (const [indice, linea] of lineas.slice(0, 12).entries()) {
    console.log(`${String(indice + 1).padStart(4)}| ${linea.replace(/\d{7,}/g, "#").slice(0, 220)}`);
  }
}
