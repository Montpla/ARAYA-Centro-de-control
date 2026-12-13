import * as ganttHtml from "../lib/gantt-html.ts";
import * as documentFingerprint from "../lib/document-fingerprint.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as liveData from "../lib/live-data.ts";
import * as projectXml from "../lib/project-xml.ts";
import * as xlsxReader from "../lib/xlsx-reader.ts";
import * as pdfText from "../lib/pdf-text.ts";
import * as progressModel from "../lib/progress-model.ts";
import * as urbanismDisciplines from "../lib/urbanism-disciplines.ts";

// Las hojas de prueba se generan con scripts/generar-fixtures-xlsx.py y tienen
// la forma de las reales: un título de la oficina encima, la cabecera más
// abajo, celdas vacías y una fila que no nombra ningún edificio.
// La Curva S de PowerPoint tiene su propio test (tests/pptx-curva-s.test.mjs).
const pptxCurvaS = { CURVA_S_MONTH_COUNT: 27, readPptxCurvaS: async () => null, curvaSUpdates: () => [] };

async function leerFixture(nombre) {
  const buffer = await readFile(new URL(`./fixtures/${nombre}`, import.meta.url));
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

async function loadIngestion() {
  const ooxml = await cargarOoxmlTables();
  const source = await readFile(new URL("../lib/ingestion.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const compiledModule = { exports: {} };
  const require = (specifier) => {
    if (specifier === "./live-data") return liveData;
    if (specifier === "./project-xml") return projectXml;
    if (specifier === "./xlsx-reader") return xlsxReader;
    if (specifier === "./ooxml-tables") return ooxml;
    if (specifier === "./pdf-text") return pdfText;
    if (specifier === "./pptx-curva-s") return pptxCurvaS;
    if (specifier === "./progress-model") return progressModel;
    if (specifier === "./urbanism-disciplines") return urbanismDisciplines;
    if (specifier === "./gantt-html") return ganttHtml;
    if (specifier === "./document-fingerprint.ts") return documentFingerprint;
    throw new Error(`Import inesperado: ${specifier}`);
  };
  vm.runInNewContext(output, {
    module: compiledModule,
    exports: compiledModule.exports,
    require,
    console,
    JSON,
    Map,
    Set,
    Number,
    Object,
    Array,
    TextDecoder,
    Promise,
  });
  return compiledModule.exports;
}

// ooxml-tables importa a xlsx-reader por ruta relativa sin extensión, que Node
// no resuelve al cargar el .ts directamente, así que se compila igual que el
// resto de módulos del proyecto.
async function cargarOoxmlTables() {
  const source = await readFile(new URL("../lib/ooxml-tables.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(output, {
    module: compiled,
    exports: compiled.exports,
    require: (specifier) => {
      if (specifier === "./xlsx-reader") return xlsxReader;
      throw new Error(`Import inesperado: ${specifier}`);
    },
    console, JSON, Map, Set, Number, Object, Array, String, Promise, TextDecoder,
  });
  return compiled.exports;
}

const defaults = {
  area: "obra",
  cutoff: "2026-07-31",
  sourceCurrency: "DOP",
  sourceName: "avance.xlsx",
  knownBuildingTokens: new Set(["14", "3", "7"]),
};

test("abre un .xlsx y devuelve sus celdas", async () => {
  const filas = await xlsxReader.readXlsxRows(await leerFixture("plantilla-avance.xlsx"));
  assert.ok(filas.length >= 4, "debe leer todas las filas con contenido");
  // Las cadenas van en una tabla compartida aparte dentro del archivo: si no se
  // resolviera, aquí aparecerían números en vez de texto.
  assert.equal(filas[2].A, "clave");
  assert.equal(filas[3].A, "buildings.TH-14.progress");
  assert.equal(filas[3].B, "62.5");
});

test("encuentra la cabecera aunque haya un título encima", async () => {
  const filas = await xlsxReader.readXlsxRows(await leerFixture("plantilla-avance.xlsx"));
  const { headerRow, records } = xlsxReader.rowsToRecords(filas, ["clave"]);
  assert.equal(headerRow, 2, "la cabecera está en la tercera fila, tras el membrete");
  assert.equal(records.length, 3);
  assert.equal(records[0].clave, "buildings.TH-14.progress");
});

test("una plantilla en Excel publica lo mismo que en CSV", async () => {
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("plantilla-avance.xlsx"),
    "xlsx",
    defaults,
  );
  assert.equal(resultado.warnings.length, 0, resultado.warnings.join(" · "));
  // Tres filas, pero la de TH-03 tiene el valor vacío: no se toca.
  assert.equal(resultado.updates.length, 2);
  const claves = resultado.updates.map((update) => update.key);
  assert.deepEqual([...claves].sort(), ["buildings.TH-07.progress", "buildings.TH-14.progress"]);
  assert.equal(resultado.updates.find((u) => u.key === "buildings.TH-14.progress").value, 62.5);
});

test("lee una tabla de obra corriente, sin claves técnicas", async () => {
  // El caso que ahorra el trabajo de convertir: la hoja que ya mantiene la
  // oficina, con una columna de edificio y otra de porcentaje.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("tabla-obra.xlsx"),
    "xlsx",
    defaults,
  );
  assert.equal(resultado.updates.length, 2, "TH-14 y TH-03; la zona común queda fuera");
  const th14 = resultado.updates.find((update) => update.key === "buildings.TH-14.progress");
  assert.equal(th14.value, 62.5);
  assert.match(resultado.summary, /2 edificios actualizados/);
  assert.ok(resultado.warnings.some((aviso) => /no nombran un edificio/.test(aviso)));
});

test("readXlsxSheets devuelve todas las hojas del libro, no solo la primera", async () => {
  const hojas = await xlsxReader.readXlsxSheets(await leerFixture("flujo-con-cubicacion.xlsx"));
  assert.equal(hojas.length, 2, "el libro tiene dos hojas");
  assert.equal(hojas[0][0].A, "Categoría", "la primera es el detalle por categoría");
  assert.equal(hojas[1][0].A, "Edificio", "la segunda es la matriz de cubicación");
});

test("la matriz de cubicación se lee aunque esté en la segunda hoja", async () => {
  // El flujo de finanzas trae el detalle delante y el dato que importa detrás.
  // Antes se leía sólo la primera hoja y ese dato se perdía.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("flujo-con-cubicacion.xlsx"),
    "xlsx",
    { ...defaults, knownBuildingTokens: new Set(["3", "11"]) },
  );
  const porClave = new Map(resultado.updates.map((u) => [u.key, u.value]));
  assert.equal(porClave.get("buildings.TH-03.progress"), 60.3);
  assert.equal(porClave.get("buildings.TH-11.progress"), 28.1);
  assert.equal(porClave.get("buildings.TH-03.phases.0.progress"), 100);
  assert.equal(
    resultado.updates.find((update) => update.key === "buildings.TH-03.progress").area,
    "obra",
  );
  assert.match(resultado.summary, /por disciplina/);
});

test("la cubicación de TH-76 y TH-77 admite carátula larga y cabeceras reales", async () => {
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-76-77.xlsx"),
    "xlsx",
    {
      ...defaults,
      area: "finanzas",
      sourceName: "Cubicacion 8 Araya Jul.xlsx",
      knownBuildingTokens: new Set(["76", "77"]),
    },
  );
  const porClave = new Map(resultado.updates.map((update) => [update.key, update]));
  assert.equal(porClave.get("buildings.TH-76.progress").value, 8.25);
  assert.equal(porClave.get("buildings.TH-77.progress").value, 6.5);
  assert.equal(porClave.get("buildings.TH-76.progress").area, "obra");
  assert.deepEqual([...resultado.expectedBuildingCodes].sort(), ["TH-76", "TH-77"]);
});

test("un avance único y explícito del alcance actualiza TH-76 y TH-77", async () => {
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-alcance-76-77.xlsx"),
    "xlsx",
    {
      ...defaults,
      area: "finanzas",
      sourceName: "Cubicacion 8 Araya Jul.xlsx",
      knownBuildingTokens: new Set(["76", "77"]),
    },
  );
  const porClave = new Map(resultado.updates.map((update) => [update.key, update.value]));
  assert.equal(porClave.get("buildings.TH-76.progress"), 18.45);
  assert.equal(porClave.get("buildings.TH-77.progress"), 18.45);
  assert.match(resultado.summary, /2 edificios actualizados/);
});

test("la carátula de cubicación actualiza edificios y urbanismo, pero no la Curva S ni el avance global", async () => {
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-caratula-acumulado.xlsx"),
    "xlsx",
    {
      ...defaults,
      area: "finanzas",
      sourceName: "Cubicacion 8 Araya Jul.xlsx",
      knownBuildingTokens: new Set(["76", "77"]),
    },
  );
  const porClave = new Map(resultado.updates.map((update) => [update.key, update]));
  assert.equal(porClave.get("buildings.TH-76.progress").value, 8);
  assert.equal(porClave.get("buildings.TH-77.progress").value, 9);
  assert.equal(porClave.get("urbanismAreas.0.progress").value, 25);
  assert.equal(porClave.get("projectSnapshot.urbanismProgress").value, 25);
  // Norma de la oficina (25/11/2026): el avance global y el ejecutado de la
  // Curva S los fija el Excel de la curva; la cubicación sólo los cita.
  assert.ok(!porClave.has("projectSnapshot.overallProgress"));
  assert.ok(!resultado.updates.some((update) => /^monthlyPlan\.\d+\.actual$/.test(update.key)));
  assert.match(resultado.summary, /Total ponderado de la cubicación: 14 %/);
  // El total se guarda en su mes (julio 2026 = índice 13) sólo como
  // referencia para el avance provisional.
  assert.equal(porClave.get("monthlyPlan.13.cubicacionProgress").value, 14);
  assert.equal(porClave.get("monthlyPlan.13.cubicacionProgress").area, "obra");
  assert.deepEqual([...resultado.expectedBuildingCodes].sort(), ["TH-76", "TH-77"]);
});

test("una cubicación sin periodo propio no toca la Curva S", async () => {
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-caratula-acumulado.xlsx"),
    "xlsx",
    {
      ...defaults,
      // Fase 3: sin periodo propio el corte provisional es "" (antes la ruta
      // lo sustituía por el día de carga y el lector lo detectaba así).
      cutoff: "",
      sourceName: "Cubicacion.xlsx",
      knownBuildingTokens: new Set(["76", "77"]),
    },
  );
  assert.ok(!resultado.updates.some((update) => update.key === "projectSnapshot.overallProgress"));
  assert.ok(!resultado.updates.some((update) => update.key.startsWith("monthlyPlan.")));
});

test("el detalle de partidas de la cubicación actualiza el avance por oficio (Albañilería, Instalaciones...)", async () => {
  // La oficina reportó que "los porcentajes de los apartamentos" no se movían
  // aunque la cubicación traía avance real: la carátula sólo trae el % por
  // edificio, nunca el % por oficio del que cuelga Albañilería/Instalaciones
  // en cada apartamento (lib/unit-progress.ts). Este es el fixture reducido
  // de la hoja de detalle real (Cubicación Nº9) que hizo evidente el hueco.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-detalle-partidas.xlsx"),
    "xlsx",
    {
      ...defaults,
      sourceName: "Cubicacion 9 Araya Agos.xlsx",
    },
  );
  const porClave = new Map(resultado.updates.map((update) => [update.key, update]));
  // Superestructura suma dos edificios: (800+500+500)/(1000+500+500) = 90%.
  assert.equal(porClave.get("constructionDisciplines.Superestructura.progress").value, 90);
  assert.equal(porClave.get("constructionDisciplines.Superestructura.progress").area, "obra");
  // Albañilería: 600/1200 = 50%.
  assert.equal(porClave.get("constructionDisciplines.Albañilería.progress").value, 50);
  // El nombre canónico ("Inst. eléctricas, sanitarias y gas") lleva un punto:
  // la clave no puede traerlo tal cual porque partiría la ruta en un
  // segmento de más. 150/300 = 50%.
  assert.equal(porClave.get("constructionDisciplines.Inst eléctricas, sanitarias y gas.progress").value, 50);
  assert.match(resultado.summary, /3 oficio\(s\) de construcción actualizados/);
});

test("el detalle de partidas de la cubicación no confunde un subgrupo con el cierre del oficio", async () => {
  // "Hormigón." (subgrupo dentro de SUPERESTRUCTURA) y "ARAYA-E02 EDIFICIO 2"
  // (encabezado de edificio) no son ninguno de los 9 oficios: no deben cerrar
  // el oficio en curso ni colarse como uno nuevo.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-detalle-partidas.xlsx"),
    "xlsx",
    { ...defaults, sourceName: "Cubicacion 9 Araya Agos.xlsx" },
  );
  const claves = resultado.updates.map((update) => update.key);
  assert.equal(claves.length, 3);
  assert.ok(!claves.some((key) => /hormigon|edificio/i.test(key)));
});

test("es real si lo dice el Excel: los oficios reproducen la cubicación de octubre", async () => {
  // Caso real (Cubicación Nº11): los acumulados con tres decimales se leían
  // como miles (500.125 → 500125) y Revestimientos salía al 100 % cuando el
  // Excel decía un 25-28 %; además se saltaba la partida «2.» y la hoja de
  // ~6.000 filas se cortaba en la 5.000.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-detalle-octubre.xlsx"),
    "xlsx",
    { ...defaults, sourceName: "Cubicacion_11_Araya_Oct.xlsx" },
  );
  const porClave = new Map(resultado.updates.map((update) => [update.key, update]));
  // (500.125 + 250.5 + 0) / 3000 = 25,02 %.
  assert.equal(porClave.get("constructionDisciplines.Revestimientos y cerámica.progress").value, 25.02);
  assert.ok(!resultado.warnings.some((aviso) => /autocomprobación/i.test(aviso)));
});

test("si los oficios no cuadran con el total del propio Excel, no se publican", async () => {
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-detalle-descuadre.xlsx"),
    "xlsx",
    { ...defaults, sourceName: "Cubicacion_11_Araya_Oct.xlsx" },
  );
  assert.ok(!resultado.updates.some((update) => update.key.startsWith("constructionDisciplines.")));
  assert.match(resultado.summary, /Autocomprobación fallida/);
});

test("un número de Excel con tres decimales no se toma como miles", async () => {
  const ingestion = await loadIngestion();
  assert.equal(ingestion.numeroDeCelda("53771.928"), 53771.928);
  assert.equal(ingestion.numeroDeCelda("0.31891109856590744"), 0.31891109856590744);
  // Formato español de verdad: coma decimal o varios grupos de miles.
  assert.equal(ingestion.numeroDeCelda("1.234.567,89"), 1234567.89);
  assert.equal(ingestion.numeroDeCelda("1.234,5"), 1234.5);
  assert.equal(ingestion.numeroDeCelda("12,5%"), 12.5);
  assert.equal(ingestion.numeroDeCelda("1.234.567"), 1234567);
});

test("los números de la oficina de Dominicana se leen con coma de miles y punto decimal", async () => {
  const ingestion = await loadIngestion();
  assert.equal(ingestion.numeroDeCelda("1,234,567.89"), 1234567.89);
  assert.equal(ingestion.numeroDeCelda("1,234.5"), 1234.5);
  assert.equal(ingestion.numeroDeCelda("45,000"), 45000);
  assert.equal(ingestion.numeroDeCelda("45.5%"), 45.5);
  assert.equal(ingestion.numeroDeCelda("-2,500.75"), -2500.75);
  // El formato español y el de máquina siguen leyéndose bien.
  assert.equal(ingestion.numeroDeCelda("12,5"), 12.5);
  assert.equal(ingestion.numeroDeCelda("1.234.567,89"), 1234567.89);
  assert.equal(ingestion.numeroDeCelda("53771.928"), 53771.928);
  assert.equal(ingestion.numeroDeCelda("texto"), null);
});

test("el lector de Excel lee hojas de más de 5.000 filas", () => {
  assert.ok(xlsxReader.XLSX_MAX_ROWS >= 20_000);
});

test("distingue coma decimal de agrupación y no inventa separadores ausentes", async () => {
  const ingestion = await loadIngestion();
  assert.equal(ingestion.parseLocalizedNumber("31,891%"), 31.891);
  assert.equal(ingestion.parseLocalizedNumber("31,891", { decimalSeparator: "," }), 31.891);
  assert.equal(ingestion.parseLocalizedNumber("0,318"), 0.318);
  assert.equal(ingestion.parseLocalizedNumber("31891"), 31891);
  assert.equal(ingestion.parseLocalizedNumber("3.1891e-1"), 0.31891);
  assert.equal(ingestion.parseLocalizedNumber("(2,5)"), -2.5);
  assert.equal(ingestion.parseLocalizedNumber("1,23,4.5"), null);
  assert.equal(ingestion.parseLocalizedNumber("1.23.4,5"), null);
});

const cabeceraDetalle = { A: "N° Partida.", B: "Descripción de partida:", F: "Total", H: "MONTO", K: "MONTO" };

function curvaReprogramadaSintetica() {
  const serial = (date) => String((Date.parse(date) - Date.UTC(1899, 11, 30)) / 86_400_000);
  return [
    { B: "Concepto", D: serial("2026-09-30"), E: serial("2026-10-31") },
    { B: "Reprogramado" },
    { A: "0.6", B: "Edificios", D: "0.2", E: "40,125%" },
    { A: "0,4", B: "Urbanismo", D: "0.1", E: "20,125%" },
    { B: "Conjunto", D: "0.16", E: "32,125%" },
    { B: "EJECUTADOS MES OCTUBRE" },
    { B: "Edificios", D: "0.1" }, { B: "Urbanismo", D: "0.1" }, { B: "Conjunto", D: "0.1" },
    { B: "Original", D: "0.5", E: "0.7" },
    { D: "0.9", E: "0.99" },
  ];
}

test("la curva reprogramada conserva cuatro series, toma su ejecutado del mes y no sustituye el plan operativo", async () => {
  const ingestion = await loadIngestion();
  const result = ingestion.extractReprogrammedCurve(curvaReprogramadaSintetica(), { ...defaults, area: "planificacion" });
  assert.equal(result.warnings.length, 0);
  assert.equal(result.updates.length, 10);
  const values = new Map(result.updates.map((u) => [u.key, u.value]));
  assert.equal(values.get("monthlyPlan.16.reprogrammed"), 32.125);
  assert.equal(values.get("monthlyPlan.16.reprogrammedBuildingsProgress"), 40.125);
  assert.equal(values.get("monthlyPlan.16.reprogrammedUrbanismProgress"), 20.125);
  assert.equal(values.get("monthlyPlan.16.originalDocumentProgress"), 70);
  assert.ok(result.updates.every((u) => u.cutoff === "2026-10-31"));
  assert.ok(result.updates.every((u) => u.area === "planificacion"), "el clasificador y las series deben compartir el área para permitir su publicación");
  assert.ok(result.updates.every((u) => !/\.planned$/.test(u.key)));
  // Decisión de la oficina (25/11/2026): el ejecutado de la Curva S sale del
  // bloque «EJECUTADOS MES OCTUBRE» de este Excel, fechado en octubre.
  assert.equal(values.get("monthlyPlan.16.actual"), 10);
  assert.equal(values.get("projectSnapshot.overallProgress"), 10);
  assert.ok(!result.updates.some((u) => /^monthlyPlan\.15\.actual$/.test(u.key)));
  assert.match(result.summary, /Ejecutado real del conjunto en octubre: 10 %/);
});

test("la curva reprogramada hereda el área del archivo para no ser descartada por área distinta", async () => {
  const ingestion = await loadIngestion();
  const result = ingestion.extractReprogrammedCurve(curvaReprogramadaSintetica(), { ...defaults, area: "planificacion" });
  assert.ok(result.updates.length > 0);
  assert.ok(result.updates.every((u) => u.area === "planificacion"));
});

test("la curva reprogramada rechaza ponderaciones, meses y series inconsistentes sin publicar parcialmente", async () => {
  const ingestion = await loadIngestion();
  for (const mutate of [
    (rows) => { rows[2].A = "0.7"; },
    (rows) => { rows[4].E = "0.8"; },
    (rows) => { delete rows[3].E; },
    (rows) => { rows[2].E = "101%"; },
    (rows) => { rows[0].E = rows[0].D; },
  ]) {
    const rows = curvaReprogramadaSintetica(); mutate(rows);
    const result = ingestion.extractReprogrammedCurve(rows, defaults);
    assert.equal(result.updates.length, 0);
    assert.ok(result.warnings.length > 0);
  }
});

test("los ajustes negativos concilian el oficio y su desglose por edificio", async () => {
  const ingestion = await loadIngestion();
  // Pesos sintéticos normalizados: no contienen datos económicos de la obra.
  const result = ingestion.extractCubicacionDisciplineProgress([
    cabeceraDetalle,
    { A: "CAP", B: "CAPITULO: EDIFICIOS", F: "5", K: "2.5" },
    { A: "ARAYA-E01", B: "EDIFICIO 1" },
    { A: "SUPERESTRUCTURA." },
    { A: "1", F: "4", K: "3" },
    { A: "2.", F: "1", K: "-0.5" },
  ], { ...defaults, knownBuildingTokens: new Set(["1"]) });
  assert.equal(result.warnings.length, 0);
  assert.equal(result.updates.find((u) => u.key === "constructionDisciplines.Superestructura.progress").value, 50);
  const detail = result.updates.find((u) => u.key === "buildings.TH-01.constructionDisciplines");
  assert.equal(detail.value.length, 1);
  assert.equal(detail.value[0].name, "Superestructura");
  assert.equal(detail.value[0].progress, 50);
  assert.ok(!result.updates.some((u) => /\.units\./.test(u.key)));
});

test("un acumulado inválido se avisa y nunca se recorta al cien por ciento", async () => {
  const ingestion = await loadIngestion();
  const result = ingestion.extractCubicacionDisciplineProgress([
    cabeceraDetalle, { A: "SUPERESTRUCTURA." }, { A: "1", F: "1", K: "2" },
  ], defaults);
  assert.equal(result.updates.length, 0);
  assert.ok(result.warnings.some((text) => /fuera del intervalo/.test(text)));
});

test("el cierre de partidas respeta las centésimas sin ocultar un exceso visible", async () => {
  const ingestion = await loadIngestion();
  for (const [acumulado, valido] of [["1.000011725", true], ["1.0001", false]]) {
    const result = ingestion.extractCubicacionDisciplineProgress([
      cabeceraDetalle, { B: "EDIFICIO 1" }, { A: "INFRAESTRUCTURA." },
      { A: "1", F: "1", K: acumulado },
    ], { ...defaults, knownBuildingTokens: new Set(["1"]) });
    const detalle = result.updates.find((u) => u.key === "buildings.TH-01.constructionDisciplines");
    assert.equal(Boolean(detalle), valido);
    if (valido) assert.equal(detalle.value[0].progress, 100);
    else assert.ok(result.warnings.length > 0);
  }
});

test("urbanismo toma el acumulado por nombre y mantiene la corrección del plano", async () => {
  const ingestion = await loadIngestion();
  const result = ingestion.extractCubicacionUrbanismProgress([
    cabeceraDetalle,
    { A: "URB", B: "URBANISMO" },
    { A: "OP", B: "OBRAS PRELIMINARES", F: "1", K: "1" },
    { A: "VIAL", B: "VIALIDAD", F: "4", K: "1", I: "449,26%" },
    { A: "PAIS", B: "PAISAJISMO", F: "10", K: "1,25" },
    { A: "1", B: "Partida de instalaciones de gas", F: "1", K: "1" },
    { A: "CAP", B: "CAPITULO: EDIFICIOS", F: "1", K: "1" },
  ], { ...defaults, currentUrbanismReportAreas: [{ name: "Paisajismo", progress: 80 }, { name: "Vialidad", progress: 80 }] });
  const byKey = new Map(result.updates.map((u) => [u.key, u.value]));
  assert.equal(byKey.get("urbanismReportAreas.VIALIDAD.progress"), 25);
  assert.equal(byKey.get("urbanismReportAreas.PAISAJISMO.progress"), 12.5);
  assert.equal(byKey.get("urbanismAreas.urban-roads.progress"), 25);
  assert.equal(byKey.get("urbanismAreas.urban-landscape.progress"), 12.5);
  assert.equal(byKey.get("urbanismReportAreas.2").name, "OBRAS PRELIMINARES");
  assert.equal(byKey.get("urbanismReportAreas.2").progress, 100);
  assert.ok(!result.updates.some((u) => /GAS/.test(u.key)));
});

test("una celda vacía-con-estilo no le roba el valor a la celda siguiente", async () => {
  // Bug real encontrado con "Costo Ago-26.xlsx": el patrón `<c r="X" s="1"/>`
  // -una celda vacía pero con estilo, la forma real en que Excel escribe una
  // celda sin contenido dentro de una tabla con formato- se emparejaba con el
  // `</c>` de la SIGUIENTE celda en vez de reconocerse como autocontenida,
  // porque `[^>]*` no excluye "/". El valor de la celda de después migraba
  // entero a la vacía anterior y esa celda desaparecía sin avisar. Terreno
  // (fila de "1-1-1 Terreno" en el fixture) reproduce el caso: la columna C
  // vacía justo antes de D con el valor.
  const filas = await xlsxReader.readXlsxRows(await leerFixture("costo-por-categoria.xlsx"));
  const terreno = filas.find((fila) => fila.A === "1-1-1 Terreno");
  assert.equal(terreno.C, undefined, "la celda vacía-con-estilo no debe tener valor");
  assert.equal(terreno.D, "1000", "el valor de la celda siguiente debe quedarse en su propia columna");
});

test("el desglose de costos por partida se agrupa por el capítulo contable (1/2/3)", async () => {
  // costBreakdown del panel sólo tiene tres categorías (Construcción,
  // Operación, Otros); el propio código de partida ya las agrupa así (1 =
  // obra, 2 = comercialización y fiduciaria, 3 = legal y financiero), así
  // que no hace falta inventar un criterio de reparto.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("costo-por-categoria.xlsx"),
    "xlsx",
    { ...defaults, sourceName: "Costo Ago-26.xlsx" },
  );
  const porClave = new Map(resultado.updates.map((update) => [update.key, update]));
  // Construcción suma Terreno (1000, sin movimiento en agosto) + Urbanismo
  // (700 acumulado, 200 de movimiento): 1700 acumulado, 200 de movimiento.
  assert.equal(porClave.get("costBreakdown.Construcción.cumulative").value, 1700);
  assert.equal(porClave.get("costBreakdown.Construcción.june").value, 200);
  assert.equal(porClave.get("costBreakdown.Construcción.cumulative").area, "finanzas");
  // Fase 3: la columna «Corte Agosto 2026» fecha los datos (fin de mes), no
  // el corte provisional del nombre ni el día de carga.
  assert.equal(porClave.get("costBreakdown.Construcción.cumulative").cutoff, "2026-08-31");
  assert.equal(porClave.get("costBreakdown.Operación.cumulative").value, 350);
  assert.equal(porClave.get("costBreakdown.Operación.june").value, 50);
  assert.equal(porClave.get("costBreakdown.Otros.cumulative").value, 110);
  assert.equal(porClave.get("costBreakdown.Otros.june").value, 10);
  // La fila "Total" no tiene código de capítulo: no debe generar una cuarta clave.
  assert.equal(resultado.updates.length, 6);
});

test("el monto certificado de la cubicación se añade a la carátula sin perder otras cubicaciones", async () => {
  // "Avance edificio.xlsx" (Cubicación 9) trae, en otra hoja, el monto
  // certificado del periodo -el número financiero real de la cubicación
  // mensual- que ni la carátula de avance físico ni el detalle de partidas
  // leían. cubicacionCaratula es una lista con una entrada por cubicación:
  // como cada mes trae un número nuevo, la entrada anterior (Cubicación
  // Nº8, de un mes distinto) debe seguir intacta en el resultado.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-monto-resumen.xlsx"),
    "xlsx",
    {
      ...defaults,
      sourceName: "Avance edificio.xlsx",
      currentCubicacionCaratula: [
        { label: "Cubicación Nº8", montoDop: 33639335.59, cutoff: "2026-07-31" },
      ],
    },
  );
  assert.equal(resultado.updates.length, 1);
  const [update] = resultado.updates;
  assert.equal(update.key, "cubicacionCaratula");
  // El área del DATO tiene que ser la del ARCHIVO ("obra": la cubicación es
  // ante todo avance físico), no "finanzas" a secas: bug real encontrado al
  // verificar contra la app desplegada. updateIsAutoPublishable
  // (app/api/files/route.ts) sólo exime del área del archivo a datos NO
  // financieros; con area:"finanzas" fijo, este dato financiero se aislaba
  // en silencio en cada carga real porque nunca coincidía con "obra".
  // cubicacionCaratula ya está en financialRootSet, así que la vista de
  // Finanzas lo protege igual sin necesidad de esa etiqueta.
  assert.equal(update.area, defaults.area);
  // vm.runInNewContext produce objetos de otro realm: deepEqual los rechaza
  // por prototipo aunque su contenido sea idéntico, así que se compara la
  // forma serializada.
  assert.equal(JSON.stringify(update.value), JSON.stringify([
    { label: "Cubicación Nº8", montoDop: 33639335.59, cutoff: "2026-07-31" },
    { label: "Cubicación Nº9", montoDop: 28030340.5, cutoff: "2026-07-31" },
  ]));
});

test("una corrección del monto de una cubicación reemplaza la entrada anterior, no la duplica", async () => {
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-monto-resumen.xlsx"),
    "xlsx",
    {
      ...defaults,
      sourceName: "Avance edificio.xlsx",
      currentCubicacionCaratula: [
        { label: "Cubicación Nº8", montoDop: 33639335.59, cutoff: "2026-07-31" },
        { label: "Cubicación Nº9", montoDop: 1, cutoff: "2026-06-30" },
      ],
    },
  );
  assert.equal(JSON.stringify(resultado.updates[0].value), JSON.stringify([
    { label: "Cubicación Nº8", montoDop: 33639335.59, cutoff: "2026-07-31" },
    { label: "Cubicación Nº9", montoDop: 28030340.5, cutoff: "2026-07-31" },
  ]));
});

test("el monto certificado no se roba la carátula de avance físico que sigue en la misma hoja", async () => {
  // Bug real encontrado al verificar contra la app desplegada: "Avance
  // edificio.xlsx" trae el resumen de "Monto Cubicación" y la carátula de
  // avance físico por edificio en la MISMA hoja (el resumen arriba, la tabla
  // de edificios debajo). Como extractCubicacionMontoResumen se probaba
  // DESPUÉS de extractCubicacionCoverProgress y éste ya "cerraba" la hoja
  // con `continue`, el monto nunca llegaba a leerse. Tras moverlo al frente
  // sin consumir la hoja, ambos deben convivir en el mismo resultado.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("cubicacion-monto-y-caratula.xlsx"),
    "xlsx",
    { ...defaults, area: "obra", knownBuildingTokens: new Set(["76", "77"]) },
  );
  const porClave = new Map(resultado.updates.map((update) => [update.key, update]));
  assert.equal(JSON.stringify(porClave.get("cubicacionCaratula")?.value), JSON.stringify([
    { label: "Cubicación Nº9", montoDop: 28030340.5, cutoff: "2026-07-31" },
  ]));
  assert.equal(porClave.get("buildings.TH-76.progress")?.value, 8);
  assert.equal(porClave.get("buildings.TH-77.progress")?.value, 9);
});

test("el flujo incorpora la previsión futura de ambos ámbitos y no mezcla meses cerrados", async () => {
  const ingestion = await loadIngestion();
  // Pesos normalizados para comprobar la agregación, ajenos a cifras de la obra.
  const result = ingestion.extractReprogrammedFlowUpdates([
    [{ A: "Mes", B: "Total Real", C: "Urb Real", D: "Edi Real", E: "Total Presupuestado" }, { A: "Oct-26", B: "3", C: "1", D: "2", E: "4" }],
    [{ A: "URBANISMO" }, { A: "Mes", B: "Presupuesto Original", C: "Presupuesto Reprogramado" }, { A: "Oct-26", B: "8", C: "9" }, { A: "Nov-26", B: "4", C: "5" },
      { A: "EDIFICIOS" }, { A: "Mes", B: "Presupuesto Original", C: "Presupuesto Reprogramado" }, { A: "Nov-26", B: "6", C: "8" }],
  ], defaults);
  const values = new Map(result.updates.map((u) => [u.key, u.value]));
  assert.equal(values.get("reprogrammedFlowMonths.10.status"), "actual");
  assert.equal(values.get("reprogrammedFlowMonths.10.currentDop"), 3);
  assert.equal(values.get("reprogrammedFlowMonths.11.status"), "forecast");
  assert.equal(values.get("reprogrammedFlowMonths.11.currentDop"), 13);
  assert.equal(values.get("reprogrammedFlowMonths.11.originalDop"), 10);
  assert.equal(values.get("reprogrammedFlowMonths.11.varianceDop"), 3);
  assert.ok(result.updates.every((u) => u.cutoff === "2026-10-31"));
});

test("el Excel de finanzas actualiza el flujo reprogramado mes a mes", async () => {
  // El flujo mensual (hoja Comparación Mensual) es la parte que cambia cada mes.
  // Se lee y se traduce cada mes a su posición en la línea temporal del flujo.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("flujo-finanzas.xlsx"),
    "xlsx",
    { ...defaults, area: "finanzas", knownBuildingTokens: new Set([]) },
  );
  const porClave = new Map(resultado.updates.map((u) => [u.key, u.value]));
  // jul-26 es el índice 7 de la línea temporal.
  assert.equal(porClave.get("reprogrammedFlowMonths.7.currentDop"), 31735296.71);
  assert.equal(porClave.get("reprogrammedFlowMonths.7.urbanismDop"), 8125258.55);
  assert.equal(porClave.get("reprogrammedFlowMonths.7.buildingsDop"), 23610038.16);
  // dic-25 es el índice 0.
  assert.equal(porClave.get("reprogrammedFlowMonths.0.currentDop"), 16398543.68);
  assert.match(resultado.summary, /flujo reprogramado/);
  // La fila TOTAL no es un mes: no genera clave.
  assert.ok(![...porClave.keys()].some((k) => k.includes("NaN")));
});

test("un archivo que no es una hoja de cálculo se rechaza con una indicación", async () => {
  const ingestion = await loadIngestion();
  const basura = new TextEncoder().encode("esto no es un xlsx").buffer;
  const resultado = await ingestion.extractStructuredUpdates(basura, "xlsx", defaults);
  assert.equal(resultado.updates.length, 0);
  assert.ok(resultado.warnings.length > 0);
  assert.match(resultado.warnings[0], /\.xlsx/);
});

test("la Curva S del Excel maestro actualiza el plan y lo ejecutado mes a mes", async () => {
  // jun-25 es el mes 0 del calendario de monthlyPlan; los dos ultimos meses de
  // "EJECUTADO REAL" en el fixture son ceros de formula (aun no ocurrieron) y
  // se publican tal cual, igual que hace Excel.
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("curva-s.xlsx"),
    "xlsx",
    defaults,
  );
  assert.equal(resultado.warnings.length, 0, resultado.warnings.join(" · "));
  const porClave = new Map(resultado.updates.map((update) => [update.key, update.value]));
  assert.equal(porClave.get("monthlyPlan.0.planned"), 0);
  assert.equal(porClave.get("monthlyPlan.0.actual"), 0);
  assert.equal(porClave.get("monthlyPlan.1.planned"), 5);
  assert.equal(porClave.get("monthlyPlan.1.actual"), 4);
  assert.equal(porClave.get("monthlyPlan.3.planned"), 15);
  assert.equal(porClave.get("monthlyPlan.3.actual"), 13);
  assert.equal(porClave.get("monthlyPlan.5.planned"), 25);
  assert.equal(porClave.get("monthlyPlan.5.actual"), 0);
  assert.equal(resultado.updates.length, 12);
  assert.match(resultado.summary, /Curva S actualizada: 6 meses/);
  assert.equal(
    resultado.updates.find((update) => update.key === "monthlyPlan.1.planned").area,
    "obra",
  );
});

test("un edificio que no existe no entra desde una tabla", async () => {
  const ingestion = await loadIngestion();
  const resultado = await ingestion.extractStructuredUpdates(
    await leerFixture("tabla-obra.xlsx"),
    "xlsx",
    { ...defaults, knownBuildingTokens: new Set(["14"]) },
  );
  assert.equal(resultado.updates.length, 1, "sólo TH-14, porque TH-03 no está en la lista");
});

// Disposición real del Excel de octubre: el ejecutado del conjunto está en la
// columna del mes anterior y el título dice «OCTUBRE»; manda el título.
function curvaConDisposicionReal({ primeraFecha = "2026-09-30" } = {}) {
  const serial = (date) => String((Date.parse(date) - Date.UTC(1899, 11, 30)) / 86_400_000);
  const segunda = new Date(Date.parse(primeraFecha) + 31 * 86_400_000).toISOString().slice(0, 10);
  return [
    { B: "Concepto", D: serial(primeraFecha), E: serial(segunda) },
    { B: "Reprogramado" },
    { A: "0.6861", B: "Edificios", D: "0.3581", E: "0.4329" },
    { A: "0.3139", B: "Urbanismo", D: "0.2681", E: "0.3216" },
    { B: "Conjunto", D: String(0.3581 * 0.6861 + 0.2681 * 0.3139), E: String(0.4329 * 0.6861 + 0.3216 * 0.3139) },
    { B: "EJECUTADOS MES OCTUBRE" },
    { B: "Edificios", D: "0.335" }, { B: "Urbanismo", D: "0.289" }, { B: "Conjunto", D: "0.3205606" },
    { C: "Brecha", D: "0.0774" },
  ];
}

test("el ejecutado de la curva se fecha con el mes de su título (disposición real de octubre)", async () => {
  const ingestion = await loadIngestion();
  const result = ingestion.extractReprogrammedCurve(curvaConDisposicionReal(), { ...defaults, area: "planificacion", sourceName: "Curva repogramada Araya.xlsx" });
  const values = new Map(result.updates.map((u) => [u.key, u]));
  assert.equal(values.get("monthlyPlan.16.actual").value, 32.06);
  assert.equal(values.get("monthlyPlan.16.actual").cutoff, "2026-10-31");
  assert.equal(values.get("projectSnapshot.overallProgress").value, 32.06);
  assert.ok(!values.has("monthlyPlan.15.actual"));
});

test("el ejecutado se lee aunque la cabecera empiece después de su mes", async () => {
  const ingestion = await loadIngestion();
  const result = ingestion.extractReprogrammedCurve(curvaConDisposicionReal({ primeraFecha: "2026-11-30" }), { ...defaults, area: "planificacion", sourceName: "Curva reprogramada Araya Nov.xlsx" });
  const values = new Map(result.updates.map((u) => [u.key, u]));
  assert.equal(values.get("monthlyPlan.16.actual").value, 32.06);
  assert.equal(values.get("monthlyPlan.16.actual").cutoff, "2026-10-31");
});
