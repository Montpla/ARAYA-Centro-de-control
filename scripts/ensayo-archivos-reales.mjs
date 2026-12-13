#!/usr/bin/env node
// Ensayo con archivos reales (se ejecuta con tsx: `npx tsx scripts/ensayo-archivos-reales.mjs`).
//
// Antes de desplegar, relee con el código de ESTA rama el último archivo real
// ya publicado de cada tipo recurrente (lib/document-profiles.ts) y comprueba
// que su lector sigue funcionando. No publica nada y los archivos no salen de
// producción: se descargan, se leen en memoria y se descartan.
//
// Fallos que detienen el despliegue (el código nuevo rompería una carga real):
//   · el lector lanza un error,
//   · no saca ningún dato de un archivo que ya estaba publicado,
//   · rechaza por autocomprobación un archivo que ya estaba publicado,
//   · emite claves fuera de la ficha de su tipo.
// Además avisa (sin detener) de cada clave cuyo valor vigente en el panel
// viene de ese mismo archivo y que ahora se leería distinto.
//
// Sólo imprime nombres de archivo y de clave y recuentos, nunca valores.
// Si producción no responde, el ensayo se salta con un aviso: nunca bloquea
// un despliegue por un problema de red.
//
// ARCHIVOS_LOCALES='[{"ruta":"…","nombre":"…","area":"obra","corte":"2026-10-31"}]'
// ensaya archivos del disco en vez de producción (para probar el script).

import { appendFile, readFile } from "node:fs/promises";

import { DOCUMENT_PROFILES, documentProfileFor } from "../lib/document-profiles";
import { documentProfilesAllowKey, resolveDocumentProfiles } from "../lib/document-fingerprint";
import { mergeExecutiveReport, readExecutiveReportFixed } from "../lib/fixed-office-readers";
import { hasFixedPdfReader, readWithFixedPdfReader } from "../lib/fixed-pdf-readers";
import { extractStructuredUpdates } from "../lib/ingestion";
import { findNamedEntityIndex, materializeLiveRoot, namingToken } from "../lib/live-data";
import { buildings, cubicacionCaratula, urbanismAreas } from "../app/demo-data";
import { constructionDisciplines, urbanismReportAreas } from "../app/june-report-data";

const PRODUCTION_URL = "https://araya-centro-control.grupobricket.workers.dev";
// Extensiones que cada tipo sabe leer sin IA.
const LEGIBLES = new Set(["pdf", "pptx", "xlsx", "xml", "html", "htm"]);
const SOLO_AVISA = process.env.ENSAYO_SOLO_AVISA === "1";

const resumen = [];
const anotar = (linea) => {
  console.log(linea);
  resumen.push(linea);
};

async function terminar(codigo) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Ensayo con archivos reales\n\n\`\`\`\n${resumen.join("\n")}\n\`\`\`\n`).catch(() => {});
  }
  process.exit(codigo);
}

const grupoDe = (clave) => String(clave).split(".")
  .map((segmento, indice) => indice > 0 && !/^[a-z][A-Za-z0-9]*$/.test(segmento) ? "N" : segmento).join(".");

function resumirGrupos(claves) {
  const grupos = new Map();
  for (const clave of claves) grupos.set(grupoDe(clave), (grupos.get(grupoDe(clave)) ?? 0) + 1);
  return [...grupos.entries()].map(([grupo, n]) => n > 1 ? `${grupo}×${n}` : grupo).join(", ");
}

// Listas base del modelo cuyas entradas se nombran en las claves.
const bases = { buildings, cubicacionCaratula, urbanismAreas, constructionDisciplines, urbanismReportAreas };

/** «urbanismReportAreas.VIALIDAD.progress» → «urbanismReportAreas.3.progress». */
function claveVigente(clave, valores) {
  const partes = String(clave).split(".");
  if (partes.length < 2 || /^\d+$/.test(partes[1]) || /^[a-z][A-Za-z0-9]*$/.test(partes[1])) return clave;
  if (!(partes[0] in bases)) return clave;
  const lista = materializeLiveRoot(partes[0], bases[partes[0]], valores);
  if (!Array.isArray(lista)) return clave;
  const indice = findNamedEntityIndex(lista, partes[1]);
  return indice >= 0 ? [partes[0], String(indice), ...partes.slice(2)].join(".") : clave;
}

const redondo = (valor) => typeof valor === "number" ? Math.round(valor * 100) / 100
  : Array.isArray(valor) ? valor.map(redondo)
    : valor && typeof valor === "object" ? Object.fromEntries(Object.keys(valor).sort().map((k) => [k, redondo(valor[k])]))
      : valor;
const igual = (a, b) => JSON.stringify(redondo(a)) === JSON.stringify(redondo(b));

async function textoPdf(bytes) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const tarea = getDocument({ data: new Uint8Array(bytes.slice(0)), useSystemFonts: true, verbosity: 0 });
  const documento = await tarea.promise;
  const paginas = [];
  for (let numero = 1; numero <= documento.numPages; numero += 1) {
    const contenido = await (await documento.getPage(numero)).getTextContent();
    paginas.push(contenido.items.filter((item) => "str" in item && item.str.trim())
      .map((item) => [Math.round(item.transform[4] * 10) / 10, Math.round(item.transform[5] * 10) / 10,
        Math.round(item.width * 10) / 10, Math.round(item.height * 10) / 10, item.str]));
  }
  await tarea.destroy();
  return paginas;
}

/** Lee un archivo como lo haría la carga, sin IA y sin publicar. */
async function leer(archivo, bytes, valores) {
  const extension = String(archivo.extension).toLowerCase();
  const comunes = { sourceName: archivo.originalName, sourceCurrency: "DOP" };
  if (hasFixedPdfReader(archivo.originalName, extension)) {
    return readWithFixedPdfReader({ ...comunes, extension, pdfPages: await textoPdf(bytes), reprocess: true });
  }
  const edificios = materializeLiveRoot("buildings", bases.buildings, valores);
  const tokens = new Set();
  for (const edificio of Array.isArray(edificios) ? edificios : []) {
    for (const campo of ["shortName", "id", "code"]) {
      if (edificio && typeof edificio[campo] === "string" && edificio[campo]) tokens.add(namingToken(edificio[campo]));
    }
  }
  const directa = await extractStructuredUpdates(bytes, extension, {
    ...comunes,
    sourceFileId: archivo.id,
    area: archivo.area,
    cutoff: archivo.detectedPeriod ?? "",
    knownBuildingTokens: tokens,
    currentUrbanismReportAreas: materializeLiveRoot("urbanismReportAreas", bases.urbanismReportAreas, valores),
    currentCubicacionCaratula: materializeLiveRoot("cubicacionCaratula", bases.cubicacionCaratula, valores),
  });
  const informe = await readExecutiveReportFixed({ ...comunes, bytes, extension, area: archivo.area });
  return informe ? { ...mergeExecutiveReport(directa, informe), sections: informe.sections } : directa;
}

async function ensayar(archivo, bytes, valores, procedencia) {
  const fallos = [];
  let lectura;
  try {
    lectura = await leer(archivo, bytes, valores);
  } catch (error) {
    return { fallos: [`el lector lanzó un error: ${String(error?.message ?? error).replace(/\d[\d.,]*/g, "#").slice(0, 160)}`], avisos: [], claves: [] };
  }
  const updates = lectura?.updates ?? [];
  const secciones = lectura?.sections ?? [];
  if (/^Autocomprobación fallida/.test(lectura?.summary ?? "")) fallos.push("el lector rechaza por autocomprobación un archivo que ya estaba publicado");
  else if (!updates.length && !secciones.length) fallos.push("el lector no saca ningún dato de un archivo que ya estaba publicado");
  // La ficha sale del contenido, como en la carga (Fase 3).
  const resueltos = resolveDocumentProfiles(archivo.originalName, lectura?.detectedProfiles);
  const fuera = updates.filter((update) => !documentProfilesAllowKey(resueltos.profiles, update.key)).map((update) => update.key);
  if (fuera.length) fallos.push(`emite ${fuera.length} clave(s) fuera de su ficha: ${resumirGrupos(fuera)}`);
  // Valores que hoy fija este mismo archivo en el panel: deben leerse igual.
  const distintas = [];
  let comparadas = 0;
  for (const update of updates) {
    const clave = claveVigente(update.key, valores);
    if (procedencia[clave]?.sourceName !== archivo.originalName || !(clave in valores)) continue;
    // Las series y secciones acumuladas unen varios archivos: no son comparables.
    if (/^(safetyWeeklySeries|discoveredSections)(\.|$)/.test(clave)) continue;
    comparadas += 1;
    if (!igual(valores[clave], update.value)) distintas.push(clave);
  }
  const avisos = distintas.length
    ? [`${distintas.length} de ${comparadas} clave(s) vigentes de este archivo se leerían distinto: ${distintas.slice(0, 8).join(", ")}${distintas.length > 8 ? "…" : ""}`]
    : [];
  return { fallos, avisos, claves: updates.map((update) => update.key), secciones: secciones.length, comparadas };
}

let archivos = [];
let valores = {};
let procedencia = {};
let descargar;

if (process.env.ARCHIVOS_LOCALES) {
  archivos = JSON.parse(process.env.ARCHIVOS_LOCALES).map((entrada, indice) => ({
    id: `local-${indice}`, originalName: entrada.nombre, extension: entrada.nombre.split(".").pop(), area: entrada.area ?? "obra",
    detectedPeriod: entrada.corte ?? "", ruta: entrada.ruta,
  }));
  descargar = async (archivo) => {
    const contenido = await readFile(archivo.ruta);
    return contenido.buffer.slice(contenido.byteOffset, contenido.byteOffset + contenido.byteLength);
  };
} else {
  const email = process.env.DEPLOY_VERIFY_EMAIL;
  const pin = process.env.DEPLOY_VERIFY_PIN;
  if (!email || !pin) {
    anotar("⚠ Ensayo con archivos reales omitido: faltan DEPLOY_VERIFY_EMAIL / DEPLOY_VERIFY_PIN.");
    await terminar(0);
  }
  try {
    const login = await fetch(`${PRODUCTION_URL}/api/auth/login`, { method: "POST", body: new URLSearchParams({ email, pin }), redirect: "manual" });
    const sesion = login.headers.get("set-cookie")?.match(/araya_session=([^;]+)/);
    if (!sesion) throw new Error("el login no devolvió sesión");
    const Cookie = `araya_session=${sesion[1]}`;
    const pedir = async (ruta) => {
      const respuesta = await fetch(`${PRODUCTION_URL}${ruta}`, { headers: { Cookie } });
      if (!respuesta.ok) throw new Error(`${ruta} devolvió ${respuesta.status}`);
      return respuesta;
    };
    const lista = await (await pedir("/api/files?limit=200")).json();
    const vivo = await (await pedir("/api/live-data")).json();
    valores = vivo.values ?? {};
    procedencia = vivo.provenance ?? {};
    const vigentes = (lista.files ?? [])
      .filter((f) => !f.deletedAt && !f.supersededByFileId && f.publicationRevision && LEGIBLES.has(String(f.extension).toLowerCase()))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    // El último archivo publicado de cada tipo con ficha.
    for (const ficha of DOCUMENT_PROFILES) {
      const archivo = vigentes.find((f) => documentProfileFor(f.originalName)?.id === ficha.id);
      if (archivo) archivos.push(archivo);
      else anotar(`· ${ficha.label}: sin archivo publicado que ensayar.`);
    }
    descargar = async (archivo) => (await pedir(`/api/files?download=${encodeURIComponent(archivo.id)}`)).arrayBuffer();
  } catch (error) {
    anotar(`⚠ Ensayo con archivos reales omitido: producción no responde (${String(error?.message ?? error).slice(0, 120)}).`);
    await terminar(0);
  }
}

anotar(`=== Ensayo con archivos reales: ${archivos.length} archivo(s) ===`);
let conFallo = 0;
for (const archivo of archivos) {
  const ficha = documentProfileFor(archivo.originalName);
  let bytes;
  try {
    bytes = await descargar(archivo);
  } catch (error) {
    anotar(`⚠ ${archivo.originalName}: no se pudo descargar (${String(error?.message ?? error).slice(0, 80)}); se omite.`);
    continue;
  }
  const resultado = await ensayar(archivo, bytes, valores, procedencia);
  const icono = resultado.fallos.length ? "✖" : resultado.avisos.length ? "⚠" : "✔";
  anotar(`${icono} ${ficha?.label ?? "Sin ficha"} · ${archivo.originalName}`);
  if (resultado.claves.length || resultado.secciones) {
    anotar(`   ${resultado.claves.length} dato(s)${resultado.secciones ? ` y ${resultado.secciones} sección(es)` : ""}: ${resumirGrupos(resultado.claves) || "—"}`);
    if (resultado.comparadas) anotar(`   ${resultado.comparadas} clave(s) vigentes de este archivo comparadas con el panel.`);
  }
  for (const fallo of resultado.fallos) anotar(`   FALLO: ${fallo}`);
  for (const aviso of resultado.avisos) anotar(`   aviso: ${aviso}`);
  if (resultado.fallos.length) conFallo += 1;
}
if (conFallo) {
  anotar(`\n✖ ${conFallo} tipo(s) de archivo dejarían de leerse con este código.${SOLO_AVISA ? " (ENSAYO_SOLO_AVISA=1: no se detiene.)" : ""}`);
  await terminar(SOLO_AVISA ? 0 : 1);
}
anotar("\n✔ Todos los archivos reales ensayados se siguen leyendo.");
await terminar(0);
