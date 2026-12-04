#!/usr/bin/env node
// Sólo lectura: estructura de un Informe Ejecutivo (.pptx) ya subido, lámina a
// lámina (formas de texto, tablas y gráficos), para escribir su lector fijo
// contra el documento real. El informe lleva importes: todo número pasa por
// scripts/ocultar-importes.mjs y sólo se ven porcentajes, fechas y recuentos
// pequeños fuera de un contexto de dinero.
//
// Con CLOUDFLARE_API_TOKEN lista además qué claves publicó cada Informe
// Ejecutivo en producción (nombres de clave, nunca valores).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DINERO, ocultarImportes } from "./ocultar-importes.mjs";

const PRODUCTION_URL = "https://araya-centro-control.grupobricket.workers.dev";
const FILTRO = String(process.env.FILTRO || "informe_ejecutivo").toLowerCase().trim();
const email = process.env.DEPLOY_VERIFY_EMAIL;
const pin = process.env.DEPLOY_VERIFY_PIN;
if (!email || !pin) {
  console.error("✖ Faltan DEPLOY_VERIFY_EMAIL / DEPLOY_VERIFY_PIN en el entorno.");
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
  .filter((f) => !f.deletedAt && String(f.extension).toLowerCase() === "pptx" && String(f.originalName).toLowerCase().includes(FILTRO))
  .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
console.log(`=== ${candidatos.length} presentación(es) con «${FILTRO}» ===`);
for (const f of candidatos) {
  console.log(`  ${f.createdAt} · ${f.originalName} · ${f.reviewStatus}${f.supersededByFileId ? " · sustituido" : ""} · rev ${f.publicationRevision ?? "—"} · corte ${f.detectedPeriod || "—"}`);
}
const archivo = candidatos.find((f) => !f.supersededByFileId) ?? candidatos[0];
if (!archivo) process.exit(0);

const { decodeXml, readZipEntries } = await import("../lib/xlsx-reader.ts");
const { extractPptxShapes, extractPptxTables } = await import("../lib/ooxml-tables.ts");
const descarga = await fetch(`${PRODUCTION_URL}/api/files?download=${encodeURIComponent(archivo.id)}`, { headers: { Cookie } });
if (!descarga.ok) {
  console.error(`✖ La descarga devolvió ${descarga.status}.`);
  process.exit(1);
}
const bytes = await descarga.arrayBuffer();
const entradas = await readZipEntries(bytes, (name) => /^ppt\/(slides\/(_rels\/)?slide\d+\.xml(\.rels)?|charts\/chart\d+\.xml)$/.test(name));
const texto = new Map(entradas.map((entrada) => [entrada.name, new TextDecoder().decode(entrada.data)]));
const laminas = [...texto.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
  .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
console.log(`\n=== ${archivo.originalName} · ${laminas.length} láminas · ${(bytes.byteLength / 1048576).toFixed(1)} MB ===`);

const esNumero = (valor) => /^[\s\-+]*[\d.,]+\s*%?\s*$/.test(valor) && /\d/.test(valor);

function volcarGrafico(xml) {
  const titulo = [...(xml.match(/<c:title>([\s\S]*?)<\/c:title>/)?.[1] ?? "").matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => decodeXml(m[1])).join(" ");
  const tipo = xml.match(/<c:(bar|line|pie|doughnut|area|scatter)Chart>/)?.[1] ?? "?";
  console.log(`   [gráfico ${tipo}] ${ocultarImportes(titulo) || "(sin título)"}`);
  const dineroGrafico = DINERO.test(titulo);
  for (const [, serie] of xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)) {
    const nombre = decodeXml(serie.match(/<c:tx>[\s\S]*?<c:v>([^<]*)<\/c:v>/)?.[1] ?? "");
    const puntos = (bloque) => [...bloque.matchAll(/<c:pt idx="(\d+)">\s*<c:v>([^<]*)<\/c:v>/g)].map((m) => decodeXml(m[2]));
    const categorias = puntos(serie.match(/<c:cat>([\s\S]*?)<\/c:cat>/)?.[1] ?? "");
    const valores = puntos(serie.match(/<c:val>([\s\S]*?)<\/c:val>/)?.[1] ?? "").map(Number);
    const porcentajes = !dineroGrafico && !DINERO.test(nombre) && valores.length > 0 && valores.every((v) => Number.isFinite(v) && v >= 0 && v <= 100);
    console.log(`      serie «${ocultarImportes(nombre)}» · ${valores.length} puntos · categorías: ${categorias.slice(0, 30).map((c) => ocultarImportes(c)).join(", ")}`);
    console.log(`         valores: ${porcentajes ? valores.map((v) => Math.round(v * 10000) / 10000).join(", ") : `# × ${valores.length} (ocultos)`}`);
  }
}

for (const nombre of laminas) {
  const numero = nombre.match(/(\d+)\.xml$/)[1];
  const xml = texto.get(nombre);
  console.log(`\n--- lámina ${numero} ---`);
  const formas = extractPptxShapes(xml);
  formas.forEach((parrafos, indice) => {
    // Un número suelto hereda el contexto de dinero de su forma y sus vecinas.
    const vecinas = [formas[indice - 1], parrafos, formas[indice + 1]].filter(Boolean).flat().join(" ");
    const dinero = DINERO.test(vecinas);
    const visibles = parrafos.map((parrafo) => ocultarImportes(parrafo, esNumero(parrafo) ? dinero : false).slice(0, 160));
    console.log(`   [forma ${indice}] ${visibles.join(" ¶ ").slice(0, 600)}`);
  });
  for (const [t, tabla] of extractPptxTables(xml).entries()) {
    console.log(`   [tabla ${t}] ${tabla.length} filas × ${Math.max(...tabla.map((fila) => fila.length))} columnas`);
    const cabecera = tabla[0] ?? [];
    for (const [f, fila] of tabla.slice(0, 45).entries()) {
      const dineroFila = DINERO.test(fila[0] ?? "");
      const celdas = fila.map((celda, c) => ocultarImportes(celda, f > 0 && esNumero(celda) && (dineroFila || DINERO.test(cabecera[c] ?? ""))).slice(0, 48));
      console.log(`      ${String(f).padStart(2)}| ${celdas.join(" | ")}`);
    }
  }
  const relaciones = texto.get(`ppt/slides/_rels/slide${numero}.xml.rels`) ?? "";
  for (const [, destino] of relaciones.matchAll(/Target="\.\.\/charts\/(chart\d+\.xml)"/g)) {
    const grafico = texto.get(`ppt/charts/${destino}`);
    if (grafico) volcarGrafico(grafico);
  }
}

if (process.env.CLOUDFLARE_API_TOKEN) {
  const consulta = `
    SELECT e.id AS rev, e.source_name AS fuente, e.area AS area, e.cutoff AS corte, GROUP_CONCAT(h.key, ' ') AS claves
    FROM live_data_events e INNER JOIN live_data_history h ON h.event_id = e.id
    WHERE e.status = 'published' AND lower(e.source_name) LIKE '%informe%ejecutivo%'
    GROUP BY e.id ORDER BY e.id;`;
  const { stdout } = await promisify(execFile)("npx", [
    "wrangler", "d1", "execute", "araya-centro-control-d1",
    "--remote", "--config", "wrangler.deploy.jsonc", "--json", "--command", consulta,
  ], { maxBuffer: 64 * 1024 * 1024 });
  const filas = JSON.parse(stdout)?.[0]?.results ?? [];
  console.log(`\n=== ${filas.length} publicación(es) de Informes Ejecutivos (sólo nombres de clave) ===`);
  for (const fila of filas) {
    const claves = String(fila.claves ?? "").split(" ").filter(Boolean);
    const grupos = new Map();
    for (const clave of claves) {
      const grupo = clave.replace(/\.\d+(?=\.|$)/g, ".N");
      grupos.set(grupo, (grupos.get(grupo) ?? 0) + 1);
    }
    console.log(`rev ${fila.rev} · ${String(fila.fuente).slice(0, 70)} · área ${fila.area} · corte ${fila.corte || "—"} · ${claves.length} claves`);
    console.log(`   ${[...grupos.entries()].map(([grupo, n]) => n > 1 ? `${grupo}×${n}` : grupo).join(", ").slice(0, 900)}`);
  }
}
