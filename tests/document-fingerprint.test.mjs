import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as ganttHtml from "../lib/gantt-html.ts";
import * as documentFingerprint from "../lib/document-fingerprint.ts";
import * as liveData from "../lib/live-data.ts";
import * as projectXml from "../lib/project-xml.ts";
import * as xlsxReader from "../lib/xlsx-reader.ts";
import * as pdfText from "../lib/pdf-text.ts";
import * as progressModel from "../lib/progress-model.ts";
import * as urbanismDisciplines from "../lib/urbanism-disciplines.ts";

import {
  documentProfilesAllowKey,
  mergeDetectedProfiles,
  parseDetectedProfiles,
  resolveDocumentProfiles,
  serializeDetectedProfiles,
  strongProfileIds,
} from "../lib/document-fingerprint.ts";
// lib/ingestion.ts importa sin extensión: se compila como en el resto de
// pruebas de lectores (tests/xlsx-reader.test.mjs).
const pptxCurvaS = { CURVA_S_MONTH_COUNT: 27, readPptxCurvaS: async () => null, curvaSUpdates: () => [] };
async function compilar(ruta, requerir) {
  const source = await readFile(new URL(ruta, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(output, {
    module: compiled, exports: compiled.exports, require: requerir,
    console, JSON, Map, Set, Number, Object, Array, String, Promise, TextDecoder, Date,
  });
  return compiled.exports;
}
async function cargarIngestion() {
  const ooxml = await compilar("../lib/ooxml-tables.ts", (especificador) => {
    if (especificador === "./xlsx-reader") return xlsxReader;
    throw new Error(`Import inesperado: ${especificador}`);
  });
  return compilar("../lib/ingestion.ts", (especificador) => {
    if (especificador === "./live-data") return liveData;
    if (especificador === "./project-xml") return projectXml;
    if (especificador === "./xlsx-reader") return xlsxReader;
    if (especificador === "./ooxml-tables") return ooxml;
    if (especificador === "./pdf-text") return pdfText;
    if (especificador === "./pptx-curva-s") return pptxCurvaS;
    if (especificador === "./progress-model") return progressModel;
    if (especificador === "./urbanism-disciplines") return urbanismDisciplines;
    if (especificador === "./gantt-html") return ganttHtml;
    if (especificador === "./document-fingerprint.ts") return documentFingerprint;
    throw new Error(`Import inesperado: ${especificador}`);
  });
}
const { extractStructuredUpdates } = await cargarIngestion();

// Huella de contenido (Fase 3): la ficha y la prioridad salen de lo que el
// documento trae, no de su nombre. El nombre es el fallback sin señal
// fuerte, y los 13 nombres reales siguen pasando por él (ver
// tests/document-profiles.test.mjs).

const fuerte = (id) => ({ id, strength: "fuerte", evidence: "ancla de prueba" });
const debil = (id) => ({ id, strength: "debil", evidence: "forma genérica" });
const defaults = { area: "obra", cutoff: "2026-11-30", sourceCurrency: "DOP", sourceName: "documento.xlsx" };
const leerFixture = async (nombre) => {
  const contenido = await readFile(new URL(`./fixtures/${nombre}`, import.meta.url));
  return contenido.buffer.slice(contenido.byteOffset, contenido.byteOffset + contenido.byteLength);
};

test("la ficha es la unión de los tipos con señal fuerte (multipropósito)", () => {
  const resuelto = resolveDocumentProfiles("documento.xlsx", [fuerte("cubicacion"), fuerte("flujo-reprogramado")]);
  assert.equal(resuelto.source, "contenido");
  assert.deepEqual(resuelto.profiles.map((perfil) => perfil.id), ["cubicacion", "flujo-reprogramado"]);
  // Puede publicar lo de cada uno; lo de un tercer tipo sigue fuera.
  assert.equal(documentProfilesAllowKey(resuelto.profiles, "buildings.TH-03.progress"), true);
  assert.equal(documentProfilesAllowKey(resuelto.profiles, "reprogrammedFlowMonths.11.currentDop"), true);
  assert.equal(documentProfilesAllowKey(resuelto.profiles, "safetyMetrics"), false);
  assert.match(resuelto.warnings.join(" "), /varios tipos por contenido/);
});

test("contenido fuerte que contradice el nombre: manda el contenido y se avisa", () => {
  const resuelto = resolveDocumentProfiles("Curva repogramada Araya.xlsx", [fuerte("cubicacion")]);
  assert.deepEqual(resuelto.profiles.map((perfil) => perfil.id), ["cubicacion"]);
  assert.match(resuelto.warnings.join(" "), /El contenido es «Cubicación» aunque el nombre sugiere «Excel de la curva reprogramada»; manda el contenido/);
});

test("sin señal fuerte manda el nombre; sin nada, sin restricción y con aviso", () => {
  const porNombre = resolveDocumentProfiles("Cubicacion_12_Araya_Nov.xlsx", [debil("avance-edificios")]);
  assert.equal(porNombre.source, "nombre");
  assert.deepEqual(porNombre.profiles.map((perfil) => perfil.id), ["cubicacion"]);
  assert.deepEqual(porNombre.warnings, []);

  const ninguno = resolveDocumentProfiles("acta-comite.docx", [debil("avance-edificios")]);
  assert.equal(ninguno.source, "ninguno");
  assert.deepEqual(ninguno.profiles, []);
  assert.equal(documentProfilesAllowKey(ninguno.profiles, "safetyMetrics"), true);
  assert.match(ninguno.warnings.join(" "), /Tipo no reconocido por contenido ni por nombre/);
});

test("la huella se une, se guarda y se relee; lo raro se trata como histórico", () => {
  const unidos = mergeDetectedProfiles([debil("cubicacion")], [fuerte("cubicacion"), fuerte("curva-reprogramada")]);
  assert.deepEqual(unidos.map((perfil) => [perfil.id, perfil.strength]),
    [["cubicacion", "fuerte"], ["curva-reprogramada", "fuerte"]]);
  assert.deepEqual(strongProfileIds(unidos), ["cubicacion", "curva-reprogramada"]);
  assert.deepEqual(parseDetectedProfiles(serializeDetectedProfiles(unidos)), unidos);
  assert.deepEqual(parseDetectedProfiles(""), []);
  assert.deepEqual(parseDetectedProfiles("no es json"), []);
  assert.deepEqual(parseDetectedProfiles('[{"id":7}]'), []);
  assert.equal(serializeDetectedProfiles([]), "");
});

test("la extracción delata el tipo aunque el nombre sea neutro", async () => {
  const cubicacion = await extractStructuredUpdates(
    await leerFixture("cubicacion-monto-y-caratula.xlsx"), "xlsx", defaults);
  assert.deepEqual(strongProfileIds(cubicacion.detectedProfiles), ["cubicacion"]);
  assert.ok(cubicacion.updates.length > 0);
  assert.ok(cubicacion.updates.every((update) => update.detectedProfileId === "cubicacion"));

  const flujo = await extractStructuredUpdates(
    await leerFixture("flujo-finanzas.xlsx"), "xlsx", { ...defaults, area: "finanzas" });
  assert.deepEqual(strongProfileIds(flujo.detectedProfiles), ["flujo-reprogramado"]);
  assert.ok(flujo.updates.every((update) => update.detectedProfileId === "flujo-reprogramado"));

  const maestro = await extractStructuredUpdates(
    await leerFixture("curva-s.xlsx"), "xlsx", defaults);
  assert.deepEqual(strongProfileIds(maestro.detectedProfiles), ["excel-maestro"]);
  assert.ok(maestro.updates.every((update) => update.detectedProfileId === "excel-maestro"));
});

test("la forma genérica es señal débil: no decide ficha ni prioridad", async () => {
  const tabla = await extractStructuredUpdates(
    await leerFixture("tabla-obra.xlsx"), "xlsx",
    { ...defaults, knownBuildingTokens: new Set(["3", "14"]) });
  assert.ok(tabla.updates.length > 0);
  assert.deepEqual(strongProfileIds(tabla.detectedProfiles), []);
  assert.equal(tabla.detectedProfiles[0].strength, "debil");
});

test("Gantt y Project se reconocen por su estructura, no por el nombre", async () => {
  const gantt = await extractStructuredUpdates(
    new TextEncoder().encode(
      '<html><script id="gantt-data" type="application/json">' +
      '{"corte":"2026-10-31","reinicio":"2026-01-01","meta":"2027-01-01","limite":"2027-06-01",' +
      '"rows":[{"name":"Urbanismo","grp":"Fase I","pct":0.5}]}</script></html>',
    ).buffer,
    "html", { ...defaults, sourceName: "cronograma.html" });
  assert.deepEqual(strongProfileIds(gantt.detectedProfiles), ["gantt-html"]);
  assert.equal(gantt.updates[0].detectedProfileId, "gantt-html");

  const plan = await extractStructuredUpdates(
    new TextEncoder().encode(
      '<Project xmlns="http://schemas.microsoft.com/project"><Tasks>' +
      "<Task><Name>Edificio 3</Name><PercentComplete>40</PercentComplete></Task>" +
      "</Tasks></Project>",
    ).buffer,
    "xml", { ...defaults, sourceName: "plan.xml" });
  assert.deepEqual(strongProfileIds(plan.detectedProfiles), ["plan-project"]);
  assert.ok(plan.updates.every((update) => update.detectedProfileId === "plan-project"));
});

test("la ruta guarda la huella y decide ficha y prioridad con ella", async () => {
  const route = await readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8");
  assert.match(route, /detectedProfilesJson: detectedProfiles\.length/);
  assert.match(route, /incomingProfiles: incomingProfile \? \[incomingProfile\] : strongIds\.length \? strongIds : undefined/);
  assert.match(route, /liveProfiles: liveProfiles\.length \? liveProfiles : undefined/);
  const bulk = await readFile(new URL("../lib/d1-json-bulk.ts", import.meta.url), "utf8");
  assert.match(bulk, /LEFT JOIN uploaded_files AS file ON file\.id = point\.source_file_id/);
  assert.match(bulk, /detected_profiles_json/);
});
