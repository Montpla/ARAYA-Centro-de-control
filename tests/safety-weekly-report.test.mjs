import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { parseWeeklySafetyReport } from "../lib/safety-weekly-report.ts";
import { hasFixedPdfReader, readWithFixedPdfReader } from "../lib/fixed-pdf-readers.ts";

// Posiciones de texto reales (pdf.js) de reportes de la oficina, sin los
// nombres de las personas: noviembre (PDF comprimido con Ghostscript),
// octubre (PDF original, con cifras partidas como «2» + «30») y la
// maquetación anterior de julio y agosto.
const leer = async (nombre) => JSON.parse(await readFile(new URL(`./fixtures/seguridad-semanal-${nombre}.json`, import.meta.url), "utf8")).pages;
const NOMBRE_NOV = "ARAYA - Reporte Semanal de Indicadores de Seguridad - Semana No.4  23-11-2026  al  28-11-2026 (comprimido).pdf";
const NOMBRE_OCT = "ARAYA - Reporte Semanal de Indicadores de Seguridad - Semana No.4  26-10-2026  al  31-10-2026.pdf";

test("el reporte de noviembre se lee entero y cuadra con sus propios totales", async () => {
  const resultado = parseWeeklySafetyReport(await leer("noviembre-s4"), NOMBRE_NOV);
  assert.equal(resultado.ok, true, resultado.reason);
  const { report } = resultado;
  assert.equal(report.weekNumber, 4);
  assert.deepEqual([report.startDate, report.endDate], ["2026-11-23", "2026-11-28"]);
  // Una fila por cada semana del mes, con sus fechas.
  assert.deepEqual(report.rows.map((row) => [row.week, row.cutoff]), [
    ["S1 (2-7 nov)", "2026-11-07"], ["S2 (9-14 nov)", "2026-11-14"], ["S3 (16-21 nov)", "2026-11-21"], ["S4 (23-28 nov)", "2026-11-28"],
  ]);
  assert.deepEqual(report.rows.map((row) => row.personnel), [231, 231, 254, 254]);
  assert.deepEqual(report.rows.map((row) => row.hoursWeek), [13800, 13800, 13800, 13800]);
  assert.equal(report.rows[3].hoursCumulative, 55200);
  assert.deepEqual(report.rows.map((row) => row.observationsWeek), [11, 11, 10, 10]);
  assert.equal(report.rows[3].observationsCumulative, 42);
  assert.equal(report.rows[3].inspectionsCumulative, 20);
  assert.equal(report.rows[3].openActions, 4);
  assert.equal(report.rows[0].openActions, null);
  assert.deepEqual(report.metrics.map((metric) => `${metric.label}=${metric.value}`), [
    "Accidentes=0", "Personal=254", "Horas-persona=13800", "Observaciones=10", "Reuniones=5", "Inspecciones=5", "Acciones=4",
  ]);
  assert.equal(report.findings.length, 12);
  assert.equal(report.findings[3], "Malas condiciones eléctricas");
  assert.match(report.findings[6], /^Personal sin EPP adecuados .* anticaída \(arnés\)\.$/);
  assert.equal(report.safeActs.length, 6);
  assert.equal(report.safeActs[5], "Colocación de enchufes a las extensiones y sanciones para el personal que realice dicho acto.");
  assert.match(report.talksTopic, /^Instalaciones eléctricas, .* orden y limpieza\.$/);
});

test("el reporte original de octubre une las cifras partidas y da lo que dice el documento", async () => {
  const resultado = parseWeeklySafetyReport(await leer("octubre-s4"), NOMBRE_OCT);
  assert.equal(resultado.ok, true, resultado.reason);
  const { rows } = resultado.report;
  assert.deepEqual(rows.map((row) => row.cutoff), ["2026-10-10", "2026-10-17", "2026-10-24", "2026-10-31"]);
  // «228 228 228 2 30» en el PDF: la última cifra viene partida.
  assert.deepEqual(rows.map((row) => row.personnel), [228, 228, 228, 230]);
  // El documento dice 49 horas por semana y 196 en total: es lo que se publica.
  assert.deepEqual(rows.map((row) => row.hoursWeek), [49, 49, 49, 49]);
  assert.equal(rows[3].hoursCumulative, 196);
  assert.deepEqual(rows.map((row) => row.inspectionsWeek), [5, 5, 5, 7]);
  assert.deepEqual(rows.map((row) => row.eventsWeek), [5, 0, 0, 0]);
});

test("los reportes de julio (día sin cero, «Total, de empleados», «Tema:» en línea) también se leen", async () => {
  const nombre = "ARAYA - Reporte Semanal de Indicadores de Seguridad - Semana No.1  06-07-2026  al  11-07-2026.pdf";
  const resultado = parseWeeklySafetyReport(await leer("julio-s1"), nombre);
  assert.equal(resultado.ok, true, resultado.reason);
  const { report } = resultado;
  // «6/07/2026 al 11/07/2026» en el documento, «06-07-2026» en el nombre.
  assert.deepEqual([report.weekNumber, report.startDate, report.endDate], [1, "2026-07-06", "2026-07-11"]);
  assert.deepEqual(report.rows.map((row) => [row.week, row.personnel, row.hoursWeek, row.eventsWeek, row.openActions]), [
    ["S1 (6-11 jul)", 134, 48, 2, 3],
  ]);
  assert.match(report.talksTopic, /^Identificación de riesgos, trabajos en alturas/);
  assert.equal(report.safeActs.length, 4);
  assert.deepEqual(resultado.warnings, []);
});

test("un desliz de suma del propio reporte se publica con aviso; un descuadre grande, no", async () => {
  const nombre = "ARAYA - Reporte Semanal de Indicadores de Seguridad - Semana No.2 10-08-2026 al 15-08-2026.pdf";
  const paginas = await leer("agosto-s2");
  const resultado = parseWeeklySafetyReport(paginas, nombre);
  assert.equal(resultado.ok, true, resultado.reason);
  // El documento dice 49 y 57 horas y «105.00» en total: mandan las semanas.
  assert.deepEqual(resultado.report.rows.map((row) => [row.cutoff, row.hoursWeek, row.hoursCumulative, row.personnel]), [
    ["2026-08-08", 49, 49, 135], ["2026-08-15", 57, 106, 135],
  ]);
  assert.equal(resultado.warnings.length, 1);
  assert.match(resultado.warnings[0], /horas trabajadas.*suman 106.*dice 105/);
  // El aviso llega al resumen de la carga.
  const lectura = readWithFixedPdfReader({ extension: "pdf", sourceName: nombre, sourceCurrency: "DOP", pdfPages: paginas, reprocess: true });
  assert.equal(lectura.updates.length, 3);
  assert.match(lectura.warnings.join(" "), /suman 106/);
  // Con un total que se aleja más de un 1 % ya no es un desliz: no se publica.
  const descuadradas = paginas.map((pagina) => pagina.map((item) => item[4] === "105.00" ? [...item.slice(0, 4), "120.00"] : item));
  const fallo = parseWeeklySafetyReport(descuadradas, nombre);
  assert.equal(fallo.ok, false);
  assert.match(fallo.reason, /horas trabajadas.*suma 106.*120/);
});

test("si el documento no cuadra consigo mismo, no se publica nada", async () => {
  const paginas = await leer("noviembre-s4");
  // Se altera el total de horas (55,200) que imprime el propio reporte.
  const alteradas = paginas.map((pagina) => pagina.map((item) => item[4] === "55,200" ? [...item.slice(0, 4), "60,000"] : item));
  const resultado = parseWeeklySafetyReport(alteradas, NOMBRE_NOV);
  assert.equal(resultado.ok, false);
  assert.match(resultado.reason, /horas trabajadas.*suma 55200.*60000/);
  // El nombre dice otra semana que el documento: manda el documento y
  // queda un aviso (Fase 3), no se rechaza el reporte.
  const otraSemana = parseWeeklySafetyReport(paginas, NOMBRE_NOV.replace("28-11-2026", "21-11-2026"));
  assert.equal(otraSemana.ok, true, otraSemana.reason);
  assert.match(otraSemana.warnings.join(" "), /nombre del archivo dice que la semana termina el 2026-11-21.*manda el documento/);
  assert.equal(parseWeeklySafetyReport([[[10, 10, 50, 12, "Factura"]]], "x.pdf").ok, false);
});

test("la carga usa el lector fijo: publica lo del reporte y no lo completa con IA", async () => {
  const lectura = readWithFixedPdfReader({ extension: "pdf", sourceName: NOMBRE_NOV, sourceCurrency: "DOP", pdfPages: await leer("noviembre-s4"), reprocess: true });
  assert.equal(lectura.complete, true);
  assert.deepEqual(lectura.updates.map((update) => update.key), ["safetyMetrics", "safetyWeeklySeries", "safetyFindings"]);
  assert.ok(lectura.updates.every((update) => update.area === "seguridad" && update.cutoff === "2026-11-28"));
  assert.deepEqual(lectura.sections.map((section) => section.label), ["Actos seguros", "Charlas de seguridad (SST)"]);
  assert.match(lectura.summary, /Los totales del propio reporte cuadran/);

  // Sin posiciones de texto: la primera subida sigue el camino general; una
  // relectura no vuelve a la IA, espera al lector fijo.
  assert.equal(readWithFixedPdfReader({ extension: "pdf", sourceName: NOMBRE_NOV, sourceCurrency: "DOP", reprocess: false }), null);
  const espera = readWithFixedPdfReader({ extension: "pdf", sourceName: NOMBRE_NOV, sourceCurrency: "DOP", reprocess: true });
  assert.equal(espera.updates.length, 0);
  assert.match(espera.summary, /lector fijo/);
  assert.equal(readWithFixedPdfReader({ extension: "xlsx", sourceName: "Cubicacion_12_Araya_Nov.xlsx", sourceCurrency: "DOP", reprocess: true }), null);
  assert.equal(hasFixedPdfReader(NOMBRE_OCT, "pdf"), true);

  const alterada = (await leer("noviembre-s4")).map((pagina) => pagina.map((item) => item[4] === "42" ? [...item.slice(0, 4), "99"] : item));
  const fallida = readWithFixedPdfReader({ extension: "pdf", sourceName: NOMBRE_NOV, sourceCurrency: "DOP", pdfPages: alterada, reprocess: true });
  assert.equal(fallida.updates.length, 0);
  assert.match(fallida.summary, /^Autocomprobación fallida en el reporte semanal de Seguridad: /);
});

test("el lector fijo decide por contenido: renombrado se lee, no-reporte sigue el flujo", async () => {
  const paginas = await leer("noviembre-s4");
  // Renombrado a neutro: el título del documento manda.
  const renombrado = readWithFixedPdfReader({ extension: "pdf", sourceName: "documento-noviembre.pdf", sourceCurrency: "DOP", pdfPages: paginas, reprocess: true });
  assert.deepEqual(renombrado.updates.map((update) => update.key), ["safetyMetrics", "safetyWeeklySeries", "safetyFindings"]);
  assert.deepEqual(renombrado.detectedProfiles.map((perfil) => [perfil.id, perfil.strength]), [["seguridad-semanal", "fuerte"]]);
  // Un PDF que no es el reporte: null, sigue el flujo general/IA.
  assert.equal(readWithFixedPdfReader({
    extension: "pdf", sourceName: "acta.pdf", sourceCurrency: "DOP",
    pdfPages: [[[10, 10, 50, 12, "Acta de comité"]]], reprocess: true,
  }), null);
  // Es el reporte pero no cuadra: fallo aunque el nombre sea neutro.
  const alterada = paginas.map((pagina) => pagina.map((item) => item[4] === "55,200" ? [...item.slice(0, 4), "60,000"] : item));
  const descuadrado = readWithFixedPdfReader({ extension: "pdf", sourceName: "documento.pdf", sourceCurrency: "DOP", pdfPages: alterada, reprocess: true });
  assert.equal(descuadrado.updates.length, 0);
  assert.match(descuadrado.summary, /^Autocomprobación fallida en el reporte semanal de Seguridad: /);
  assert.equal(descuadrado.detectedProfiles[0].id, "seguridad-semanal");
  // Sin posiciones, la huella guardada también pide la relectura fija.
  const espera = readWithFixedPdfReader({
    extension: "pdf", sourceName: "documento.pdf", sourceCurrency: "DOP",
    reprocess: true, knownProfileIds: ["seguridad-semanal"],
  });
  assert.match(espera.summary, /lector fijo de Seguridad/);
  assert.equal(hasFixedPdfReader("documento.pdf", "pdf", ["seguridad-semanal"]), true);
  assert.equal(hasFixedPdfReader("documento.pdf", "pdf"), false);
});

test("la ruta y el circuito de GitHub están conectados al lector fijo", async () => {
  const route = await readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8");
  assert.match(route, /const lecturaFija = readWithFixedPdfReader\(/);
  assert.match(route, /lecturaFija \?\? await extractStructuredUpdates\(/);
  assert.match(route, /if \(lecturaFija\) aiDocuments = \[\];/);
  assert.match(route, /unmappedCandidates: lecturaFija\?\.sections \?\? \[\]/);
  const workflow = await readFile(new URL("../.github/workflows/verificar-carga.yml", import.meta.url), "utf8");
  assert.match(workflow, /Leer con el lector fijo[\s\S]*node scripts\/lector-fijo-pdf\.mjs[\s\S]*Esperar al procesamiento y verificar/);
  const reproceso = await readFile(new URL("../scripts/reprocesar.mjs", import.meta.url), "utf8");
  assert.match(reproceso, /hasFixedPdfReader\(f\.originalName/);
});
