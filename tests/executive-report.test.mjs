import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { parseExecutiveReport, readExecutiveSlides } from "../lib/executive-report.ts";
import { isExecutiveReportFile, mergeExecutiveReport, readExecutiveReportFixed } from "../lib/fixed-office-readers.ts";

// Informe de prueba con la estructura del real y todas las cifras inventadas
// (tests/fixtures/crear-informe-ejecutivo.py).
const NOMBRE = "Informe_Ejecutivo_ARAYA_Octubre_Definitivo.pptx";
async function bytes() {
  const contenido = await readFile(new URL("./fixtures/informe-ejecutivo.pptx", import.meta.url));
  return contenido.buffer.slice(contenido.byteOffset, contenido.byteOffset + contenido.byteLength);
}
const laminas = async () => readExecutiveSlides(await bytes());
const conTitulo = (slides, patron) => slides.find((slide) => patron.test(slide.shapes[0]?.[0] ?? ""));

test("el Informe Ejecutivo se lee por los títulos de sus láminas", async () => {
  const resultado = parseExecutiveReport(await laminas());
  assert.equal(resultado.ok, true, resultado.reason);
  const { report } = resultado;
  assert.equal(report.cutoff, "2026-10-31");
  assert.deepEqual([report.overall, report.reprogrammed, report.urbanismReal, report.buildingsReal], [24, 30.5, 21.4, 25.2]);
  // Urbanismo y edificios por capítulo, cada uno por su nombre canónico.
  assert.equal(report.urbanismChapters.length, 9);
  assert.deepEqual(report.urbanismChapters.find((c) => c.id === "hidrosanitarias"), { id: "hidrosanitarias", label: "HIDROSANITARIAS", real: 44.4, expected: 80 });
  assert.equal(report.buildingChapters.length, 9);
  assert.deepEqual(report.buildingChapters.find((c) => c.id === "instalaciones"), { id: "instalaciones", label: "Inst eléctricas, sanitarias y gas", executed: 19.1, planned: 65 });
  assert.equal(report.buildingCount, 26);
  assert.deepEqual(report.sections.map((section) => section.label), [
    "Frentes de urbanismo atrasados", "Urbanismo: avance por calle", "Edificios: avance por terrazas", "Edificios: avance por proyecto",
    "Partidas en ruta crítica", "Materiales con orden vencida", "Retenciones por contratista",
  ]);
  // Las tablas partidas en dos se leen enteras.
  const materiales = report.sections.find((section) => section.label === "Materiales con orden vencida");
  assert.equal(materiales.values.length, 7);
  assert.equal(materiales.values[0].value, "límite 2026-09-10 · 40 días vencido · entrega 2 sem.");
  assert.deepEqual(resultado.warnings, []);
});

test("si el informe no coincide consigo mismo, no se publica nada", async () => {
  // El avance del resumen no es el último punto de la Curva S.
  let slides = await laminas();
  const resumen = conTitulo(slides, /^Resumen Ejecutivo/);
  resumen.shapes[resumen.shapes.findIndex((shape) => shape[0] === "24.00%")] = ["26.00%"];
  let fallo = parseExecutiveReport(slides);
  assert.equal(fallo.ok, false);
  assert.match(fallo.reason, /resumen dice 26 %.*Curva S dice 24 %/);

  // Un capítulo de urbanismo distinto en sus dos gráficos.
  slides = await laminas();
  conTitulo(slides, /^Cronograma de Urbanismo/).charts[0].series[0].points[3].value = 50;
  fallo = parseExecutiveReport(slides);
  assert.equal(fallo.ok, false);
  assert.match(fallo.reason, /VIALIDAD.*18\.2 %.*50 %/);

  // El recuento de materiales vencidos no es el de su tabla.
  slides = await laminas();
  conTitulo(slides, /Materiales con Orden Vencida/).tables[1].pop();
  fallo = parseExecutiveReport(slides);
  assert.equal(fallo.ok, false);
  assert.match(fallo.reason, /dice 7 materiales.*tabla trae 6/);

  // Las retenciones no suman su total; el motivo no lleva importes.
  slides = await laminas();
  conTitulo(slides, /^Retenciones por Contratista/).tables[0][1][3] = "9,999";
  fallo = parseExecutiveReport(slides);
  assert.equal(fallo.ok, false);
  assert.doesNotMatch(fallo.reason, /\d/);

  assert.equal(parseExecutiveReport([{ shapes: [["Comité de obra"]], tables: [], charts: [] }]).ok, false);
});

test("un informe sin alguna lámina se lee igual y lo avisa", async () => {
  const slides = (await laminas()).filter((slide) => !/Avance por Capítulo|Ruta Crítica/.test(slide.shapes[0]?.[0] ?? ""));
  const resultado = parseExecutiveReport(slides);
  assert.equal(resultado.ok, true, resultado.reason);
  assert.equal(resultado.report.urbanismChapters.length, 0);
  assert.equal(resultado.report.buildingChapters.length, 0);
  assert.equal(resultado.report.sections.some((section) => section.label === "Partidas en ruta crítica"), false);
  assert.equal(resultado.warnings.length, 2);
});

test("la carga publica lo del informe con sus claves y secciones, sin IA", async () => {
  assert.equal(isExecutiveReportFile(NOMBRE, "pptx"), true);
  assert.equal(isExecutiveReportFile("Informe_Ejecutivo_ARAYA_Octubre.pdf", "pdf"), false);
  // Fase 3: renombrado a neutro se lee igual, por su contenido.
  const renombrado = await readExecutiveReportFixed({ bytes: await bytes(), extension: "pptx", sourceName: "documento-octubre.pptx", sourceCurrency: "DOP", area: "obra" });
  assert.equal(renombrado.ok, true);
  assert.deepEqual(renombrado.detectedProfiles.map((perfil) => [perfil.id, perfil.strength]), [["informe-ejecutivo", "fuerte"]]);
  assert.ok(renombrado.updates.every((update) => update.detectedProfileId === "informe-ejecutivo"));
  // Una presentación que no es el informe: null, sigue el flujo general/IA.
  const comite = await readFile(new URL("./fixtures/comite-obra.pptx", import.meta.url));
  assert.equal(await readExecutiveReportFixed({
    bytes: comite.buffer.slice(comite.byteOffset, comite.byteOffset + comite.byteLength),
    extension: "pptx", sourceName: "comite-obra.pptx", sourceCurrency: "DOP", area: "obra",
  }), null);
  // Basura con nombre neutro: no se sabe si es el informe, sigue el flujo.
  assert.equal(await readExecutiveReportFixed({ bytes: new ArrayBuffer(64), extension: "pptx", sourceName: "documento.pptx", sourceCurrency: "DOP", area: "obra" }), null);

  const lectura = await readExecutiveReportFixed({ bytes: await bytes(), extension: "pptx", sourceName: NOMBRE, sourceCurrency: "DOP", area: "planificacion" });
  assert.equal(lectura.ok, true);
  assert.ok(lectura.updates.every((update) => update.cutoff === "2026-10-31" && update.area === "planificacion" && update.sourceName === NOMBRE));
  const valores = Object.fromEntries(lectura.updates.map((update) => [update.key, update.value]));
  assert.equal(valores["projectSnapshot.overallProgress"], 24);
  assert.equal(valores["projectSnapshot.plannedProgress"], 30.5);
  assert.equal(valores["projectSnapshot.urbanismProgress"], 21.4);
  assert.equal(valores["projectSnapshot.activeBuildingsProgress"], 25.2);
  assert.equal(valores["urbanismReportAreas.MOVIMIENTO DE TIERRA.progress"], 88.8);
  assert.equal(valores["constructionDisciplines.Herrería.progress"], 9.9);
  // «Inst.» va sin punto: el punto separa los segmentos de la clave.
  assert.equal(valores["constructionDisciplines.Inst eléctricas, sanitarias y gas.progress"], 19.1);
  assert.equal(lectura.updates.length, 22);
  assert.match(lectura.summary, /lector fijo \(corte 2026-10-31\): avance del conjunto 24 % frente a 30\.5 % reprogramado/);
  const retenciones = lectura.sections.find((section) => section.label === "Retenciones por contratista");
  assert.equal(retenciones.suggestedArea, "finanzas");
  assert.deepEqual(JSON.parse(retenciones.valueJson).slice(0, 3), [
    { label: "Total retenido", value: "RD$ 4,250.75" },
    { label: "Total por derecho laboral", value: "RD$ 3,000.5" },
    { label: "Total por fiel cumplimiento", value: "RD$ 1,250.25" },
  ]);

  // Una presentación que no se abre: no se publica nada.
  const roto = await readExecutiveReportFixed({ bytes: new ArrayBuffer(64), extension: "pptx", sourceName: NOMBRE, sourceCurrency: "DOP", area: "obra" });
  assert.equal(roto.ok, false);
  assert.match(roto.summary, /^Autocomprobación fallida en el Informe Ejecutivo/);
});

test("la lectura directa y el lector fijo se unen sin repetir claves", async () => {
  const lectura = await readExecutiveReportFixed({ bytes: await bytes(), extension: "pptx", sourceName: NOMBRE, sourceCurrency: "DOP", area: "obra" });
  const directa = {
    updates: [{ key: "projectSnapshot.overallProgress", value: 24, area: "obra", cutoff: "2026-10-31", sourceCurrency: "DOP", sourceName: NOMBRE }, { key: "monthlyPlan.16.actual", value: 24, area: "obra", cutoff: "2026-10-31", sourceCurrency: "DOP", sourceName: NOMBRE }],
    summary: "2 datos de la Curva S.",
    warnings: [],
    expectedBuildingCodes: ["TH-01"],
  };
  const unida = mergeExecutiveReport(directa, lectura);
  assert.equal(unida.updates.filter((update) => update.key === "projectSnapshot.overallProgress").length, 1);
  assert.equal(unida.updates.length, 2 + 21);
  assert.deepEqual(unida.expectedBuildingCodes, ["TH-01"]);
  assert.match(unida.summary, /lector fijo.*Lectura directa: 2 datos de la Curva S\./);
  const fallida = mergeExecutiveReport(directa, { ok: false, cutoff: "", updates: [], sections: [], summary: "Autocomprobación fallida en el Informe Ejecutivo: x.", warnings: ["a"] });
  assert.deepEqual(fallida.updates, []);
  assert.match(fallida.summary, /^Autocomprobación fallida/);
});

test("la ruta de subida usa el lector fijo del Informe Ejecutivo y no lo completa con IA", async () => {
  const route = await readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8");
  assert.match(route, /const lecturaInforme = lecturaFija \? null : await readExecutiveReportFixed\(/);
  assert.match(route, /const deterministicExtraction = lecturaInforme \? mergeExecutiveReport\(lecturaDirecta, lecturaInforme\) : lecturaDirecta;/);
  assert.match(route, /if \(lecturaInforme\) \{\s*aiDocuments = \[\];\s*extraction = \{ \.\.\.extraction, unmappedCandidates: lecturaInforme\.sections \};/);
});
