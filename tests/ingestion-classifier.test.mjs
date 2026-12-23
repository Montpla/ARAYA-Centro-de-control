import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile("lib/ingestion.ts", "utf8");

// Este fichero se evalúa como data URL, que no resuelve rutas relativas, así
// que los imports locales se sustituyen por sustitutos. Aquí sólo se prueba el
// clasificador documental, que no usa ninguno de ellos.
//
// La sustitución mira el módulo y no la lista de nombres importados: escribirla
// contra la lista exacta hacía que añadir un lector nuevo —o una función más a
// uno existente— dejara el import intacto, y el fallo aparecía como un volcado
// de base64 ilegible en vez de decir qué faltaba.
const sustitutos = {
  "./gantt-html": "const readGanttHtml = () => null;",
  "./document-fingerprint.ts": "const mergeDetectedProfiles = (...listas) => listas.flatMap((lista) => lista ?? []);",
  "./urbanism-disciplines": "const urbanismDisciplineInText = () => null; const urbanismDisciplineLabel = (id) => id; const findUrbanismDisciplineIndex = () => -1;",
  "./live-data": "const isLiveDataKey = () => true;",
  "./ooxml-tables": [
    "const readOfficeTables = async () => [];",
    "const readPptxSlideShapes = async () => [];",
  ].join("\n"),
  "./xlsx-reader": [
    "const readXlsxSheets = async () => [];",
    "const readZipEntries = async () => [];",
    "const rowsToRecords = () => ({ headerRow: -1, records: [] });",
  ].join("\n"),
  "./project-xml": [
    "const isProjectXml = () => false;",
    'const buildingCodeFromTaskName = () => "";',
    'const extractProjectXmlUpdates = () => ({ updates: [], warnings: [], summary: "", taskCount: 0 });',
  ].join("\n"),
  "./pdf-text": [
    'const readPdfText = async () => ({ text: "", streams: 0, scanned: false });',
    "const findBuildingProgress = () => [];",
  ].join("\n"),
  "./pptx-curva-s": [
    "const CURVA_S_MONTH_COUNT = 27;",
    "const readPptxCurvaS = async () => null;",
    "const curvaSUpdates = () => [];",
  ].join("\n"),
  "./progress-model": [
    "const PHASE_WEIGHTS = [];",
    "const buildingProgressFromPhases = () => 0;",
  ].join("\n"),
};

const executableSource = source.replace(
  /import \{[^}]*\} from "(\.\/[^"]+)";/g,
  (_linea, modulo) => {
    const sustituto = sustitutos[modulo];
    if (!sustituto) {
      throw new Error(
        `lib/ingestion.ts importa "${modulo}" y esta prueba no tiene un sustituto para él. ` +
          "Añádelo al mapa `sustitutos` de tests/ingestion-classifier.test.mjs.",
      );
    }
    return sustituto;
  },
);
const transpiled = ts.transpileModule(executableSource, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const ingestion = await import(`data:text/javascript;base64,${Buffer.from(transpiled).toString("base64")}`);
const cases = JSON.parse(await readFile("tests/fixtures/ingestion-eval-cases.json", "utf8"));

test("deterministic ingestion classifier passes the 24-document evaluation set", () => {
  assert.ok(cases.length >= 20);
  for (const item of cases) {
    const result = ingestion.analyzeDocument({
      fileName: item.fileName,
      description: item.description,
      extension: item.extension,
      declaredCutoff: "",
      area: item.area,
      classificationConfidence: 0.9,
    });
    assert.equal(result.documentType, item.expectedType, item.fileName);
    assert.equal(result.detectedPeriod, item.expectedPeriod, item.fileName);
  }
});

test("structured CSV prepares model updates without publishing them", async () => {
  const bytes = new TextEncoder().encode(
    "key,value,area,cutoff,moneda\nprojectSnapshot.overallProgress,18.9,obra,2026-07-30,DOP",
  ).buffer;
  const result = await ingestion.extractStructuredUpdates(bytes, "csv", {
    area: "obra",
    cutoff: "2026-07-30",
    sourceCurrency: "DOP",
    sourceName: "avance.csv",
  });
  assert.equal(result.updates.length, 1);
  assert.equal(result.updates[0].key, "projectSnapshot.overallProgress");
  assert.equal(result.updates[0].value, 18.9);
  assert.match(result.summary, /preparados para contraste/);
});

test("semicolon CSV preserves decimal commas", async () => {
  const bytes = new TextEncoder().encode(
    "clave;valor;area;corte;moneda\nprojectSnapshot.overallProgress;18,23;obra;2026-06-30;DOP",
  ).buffer;
  const result = await ingestion.extractStructuredUpdates(bytes, "csv", {
    area: "obra",
    cutoff: "2026-06-30",
    sourceCurrency: "DOP",
    sourceName: "avance-europeo.csv",
  });
  assert.equal(result.updates[0].value, 18.23);
});

// Seguridad y Salud leída del informe de obra real.
//
// Es el área que nunca se actualizaba sola: sus indicadores no están en
// ninguna tabla, sino en cuadros de texto sueltos (el número en uno, su
// etiqueta en el siguiente), y de un PowerPoint sólo se leían tablas. La
// prueba se hace contra el .pptx de junio que está en el repositorio, porque
// lo que hay que garantizar es que ese documento —el que se sube cada mes—
// rellena el área sin intervención.
// ooxml-tables.ts es el único de estos módulos con una importación local, y
// evaluado sin empaquetador no se resuelve sin extensión: se transpila igual
// que ingestion.ts, enchufándole el lector de ZIP de verdad (hace falta el
// real, porque un .pptx es un ZIP y aquí se abre uno auténtico).
globalThis.__xlsxReader = await import("../lib/xlsx-reader.ts");
const ooxmlSource = (await readFile("lib/ooxml-tables.ts", "utf8")).replace(
  /import \{[^}]*\} from "\.\/xlsx-reader";/,
  "const { decodeXml, readZipEntries } = globalThis.__xlsxReader;",
);
const ooxmlTranspiled = ts.transpileModule(ooxmlSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { readPptxSlideShapes } = await import(
  `data:text/javascript;base64,${Buffer.from(ooxmlTranspiled).toString("base64")}`
);

test("el informe de obra rellena seguridad sin intervención", async () => {
  const bytes = await readFile("historical/data-center/junio-2026/informe-obra-araya-junio-2026.pptx");
  const laminas = await readPptxSlideShapes(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
  const updates = ingestion.extractSafetyUpdates(laminas, {
    area: "obra_seguridad",
    cutoff: "30/06/2026",
    sourceCurrency: "DOP",
    sourceName: "informe-obra-araya-junio-2026.pptx",
  });

  // Sin área y corte, la publicación automática descarta el dato y se queda
  // esperando una revisión manual que nadie sabe que tiene pendiente.
  for (const update of updates) {
    assert.equal(update.area, "obra_seguridad", update.key);
    assert.equal(update.cutoff, "30/06/2026", update.key);
  }

  const metricas = updates.find((update) => update.key === "safetyMetrics");
  assert.ok(metricas, "no se leyeron los indicadores de seguridad del informe");
  assert.ok(metricas.value.length >= 5, `sólo se leyeron ${metricas.value.length} indicadores`);

  const accidentes = metricas.value.find((metrica) => /accidente/i.test(metrica.label));
  assert.ok(accidentes, "falta el indicador de accidentes");
  assert.equal(accidentes.value, "0");

  const personal = metricas.value.find((metrica) => /personal/i.test(metrica.label));
  assert.equal(personal.value, "120");

  // El número de diapositiva del pie no puede colarse como indicador.
  assert.ok(
    !metricas.value.some((metrica) => /fideicomiso|punta cana/i.test(metrica.label)),
    "el pie de página se coló como indicador",
  );

  const hallazgos = updates.find((update) => update.key === "safetyFindings");
  assert.ok(hallazgos, "no se leyeron los hallazgos de campo");
  assert.ok(hallazgos.value.some((linea) => /EPP/i.test(linea)), "falta el hallazgo de EPP");
  assert.ok(hallazgos.value.length >= 4, `sólo se leyeron ${hallazgos.value.length} hallazgos`);
});

test("una lámina sin seguridad no inventa indicadores", () => {
  const updates = ingestion.extractSafetyUpdates([
    [["Resumen financiero"], ["1.234.567"], ["Coste acumulado"], ["Junio 2026"]],
  ], { area: "finanzas", cutoff: "30/06/2026", sourceCurrency: "DOP", sourceName: "x.pptx" });
  assert.deepEqual(updates, []);
});

// Matriz de obligaciones del préstamo con IFC.
//
// Estaba escrita a mano en el código: el informe se podía abrir desde el panel,
// pero sustituirlo no cambiaba nada de lo que se veía. La prueba va contra el
// PDF real porque su dificultad está en el propio documento: titula las
// secciones dibujando cada letra por separado y separa la primera letra de
// algunas palabras para ajustar el espaciado.
const pdfTextReal = await import("../lib/pdf-text.ts");

test("el informe IFC rellena la matriz de obligaciones", async () => {
  const bytes = await readFile("historical/data-center/julio-2026/informe-analisis-ifc-2026-07-29.pdf");
  const lectura = await pdfTextReal.readPdfText(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
  const updates = ingestion.extractIfcCommitments(lectura.text, {
    area: "finanzas",
    cutoff: "29/07/2026",
    sourceCurrency: "DOP",
    sourceName: "informe-analisis-ifc-2026-07-29.pdf",
  });
  assert.equal(updates[0].area, "finanzas");
  assert.equal(updates.length, 1);
  const grupos = updates[0].value;
  assert.ok(grupos.length >= 5, `sólo ${grupos.length} bloques`);

  const titulos = grupos.map((grupo) => grupo.title);
  assert.ok(titulos.includes("Compromisos Afirmativos"), titulos.join(" | "));
  // Los conectores se recomponen sin partir la palabra anterior.
  assert.ok(titulos.includes("Requisitos de Información"), titulos.join(" | "));
  assert.ok(titulos.includes("Cláusula de Nación Más Favorecida"), titulos.join(" | "));
  // La introducción es contexto, no una obligación.
  assert.ok(!titulos.some((titulo) => /introducci/i.test(titulo)), titulos.join(" | "));

  const afirmativos = grupos.find((grupo) => grupo.title === "Compromisos Afirmativos");
  // El primer compromiso perdía su primera palabra cuando el título se leía
  // carácter a carácter en vez de por piezas.
  assert.ok(
    afirmativos.items.some((item) => item.startsWith("Existencia y Conducción del Negocio:")),
    afirmativos.items[0],
  );

  const negativos = grupos.find((grupo) => grupo.title === "Compromisos Negativos");
  // El PDF dibuja "T ransacciones" para ajustar el espaciado.
  assert.ok(negativos.items.some((item) => item.startsWith("Transacciones de Derivados:")), negativos.items.join(" | "));

  // Y nada de los datos de la fuente incrustada que van tras el texto.
  for (const grupo of grupos) {
    for (const item of grupo.items) {
      assert.match(item, /^[\p{L}\p{N}][\p{L}\p{N} ,.;:%()¿?¡!'"·/-]*$/u, item);
    }
  }
});

test("un PDF cualquiera no genera matriz de obligaciones", () => {
  assert.deepEqual(ingestion.extractIfcCommitments("Informe de obra de junio. El edificio TH-14 va por el 60%.", { area: "obra", cutoff: "30/06/2026", sourceCurrency: "DOP", sourceName: "x.pdf" }), []);
});

// Informe de ventas: el PowerPoint de prosa que la IA leía a medias.
//
// La IA extraía cobranza y contratos pero se dejaba el mix de producto y las
// reservas por fase, así que esos gráficos no se movían. El lector determinista
// los saca de las frases fijas del informe. La prueba va contra el informe de
// junio del repositorio, que es el mismo formato mensual que el de julio.
test("el informe de ventas se lee entero sin IA", async () => {
  const bytes = await readFile("historical/data-center/junio-2026/informe-ventas-araya-junio-2026.pptx");
  const laminas = await readPptxSlideShapes(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
  const texto = laminas.map((formas) => formas.map((forma) => forma.join(" ")).join(" ")).join(" ");
  const updates = ingestion.extractSalesReport(texto, {
    area: "comercial", cutoff: "30/06/2026", sourceCurrency: "USD", sourceName: "informe-ventas.pptx",
  });
  const mapa = Object.fromEntries(updates.map((u) => [u.key, u.value]));

  // Reservas y fases.
  assert.equal(mapa["juneReport.sales.reservations"], 279);
  assert.equal(mapa["juneReport.sales.active"], 228);
  assert.equal(mapa["juneReport.sales.phaseOneActive"], 136);
  assert.equal(mapa["juneReport.sales.withdrawn"], 51);
  // Pipeline de contratos.
  assert.equal(mapa["juneReport.contracts.reviewed"], 198);
  assert.equal(mapa["juneReport.contracts.awaitingDocuments"], 24);
  // Cobranza, que es lo que ya salía bien pero ahora sin depender de la IA.
  assert.equal(mapa["juneReport.collections.contracts"], 172);
  assert.equal(mapa["juneReport.collections.current"], 106);
  assert.equal(mapa["juneReport.collections.overdueUsd"], 148281.58);
  assert.equal(mapa["juneReport.collections.cutoff"], "06/07/2026");
  // Mix de producto: justo lo que la IA se dejaba. Va por nombre; el resolver
  // lo lleva a su posición.
  assert.equal(mapa["salesModels.Sunset.value"], 32);
  assert.equal(mapa["salesModels.Garden.value"], 28);
  // Metas de recaudación.
  assert.equal(mapa["collectionTargets.Fase I.targetUsd"], 22100000);
  assert.equal(mapa["collectionTargets.Fase II.targetUsd"], 25200000);
});

// Las dos frases que el informe declara en prosa (no en tabla): el techo de
// morosidad y el recaudo logrado frente a lo proyectado. Antes se quedaban como
// «propuesta de sección nueva» sin llegar al panel; ahora el lector los saca del
// texto como cualquier otro dato mensual.
test("el lector de ventas saca la morosidad y el recaudo declarados en frase", () => {
  const texto =
    "Informe de ventas ARAYA. Reservas activas 228. " +
    "La morosidad no supera el 1% de la cartera. " +
    "Se ha logrado el recaudo de más del 92% de lo proyectado según ventas formalizadas.";
  const updates = ingestion.extractSalesReport(texto, {
    area: "comercial", cutoff: "30/07/2026", sourceCurrency: "USD", sourceName: "informe-ventas.pptx",
  });
  const mapa = Object.fromEntries(updates.map((u) => [u.key, u.value]));
  assert.equal(mapa["juneReport.collections.arrearsMaxPercent"], 1);
  assert.equal(mapa["juneReport.collections.collectedVsProjectedPercent"], 92);
});

test("el lector de ventas saca el ritmo mensual de reservas por modelo", () => {
  const texto =
    "Informe de ventas ARAYA. Reservas por Modelos. " +
    "Balcony – 6.3 Unidades / Mes; Garden - 4,9 Unidades/Mes; " +
    "Sunset — 6.8 Unidades / Mes; Flex - 3.8 Unidades / Mes.";
  const updates = ingestion.extractSalesReport(texto, {
    area: "comercial", cutoff: "31/07/2026", sourceCurrency: "USD", sourceName: "informe-ventas.pptx",
  });
  const mapa = Object.fromEntries(updates.map((u) => [u.key, u.value]));

  assert.equal(mapa["juneReport.sales.reservationsByModel.Balcony"], 6.3);
  assert.equal(mapa["juneReport.sales.reservationsByModel.Garden"], 4.9);
  assert.equal(mapa["juneReport.sales.reservationsByModel.Sunset"], 6.8);
  assert.equal(mapa["juneReport.sales.reservationsByModel.Flex"], 3.8);
});

test("un PowerPoint que no es de ventas no dispara el lector", () => {
  assert.deepEqual(
    ingestion.extractSalesReport("Informe de obra. Avance físico del edificio TH-14.", {
      area: "obra", cutoff: "30/06/2026", sourceCurrency: "DOP", sourceName: "x.pptx",
    }),
    [],
  );
});

test("el corte sale del nombre del archivo, no de la fecha de conversión de la descripción", () => {
  const periodo = (fileName, description = "") => ingestion.analyzeDocument({
    fileName,
    description,
    extension: "xml",
    declaredCutoff: "",
    area: "obra",
    classificationConfidence: 0.9,
  }).detectedPeriod;
  assert.equal(
    periodo(
      "Urbanismo fase I MOD ACTUALIZADO AJUSTADO FLUJO ENERO MODIFICADO CORTE 30-10-2026 (convertido de MPP).xml",
      "Convertido de Urbanismo fase I CORTE 30-10-2026.mpp con MPXJ (2026-11-18).",
    ),
    "2026-10-30",
  );
  // Un rango semanal se corta en su fecha final.
  assert.equal(
    periodo("ARAYA - Reporte Semanal de Indicadores de Seguridad - Semana No.3  19-10-2026  al  24-10-2026.pdf"),
    "2026-10-24",
  );
  // "CORTE" manda sobre otras fechas del nombre.
  assert.equal(periodo("Plan 2026-09-01 CORTE 15-10-2026 revisado 2026-11-02.xml"), "2026-10-15");
  // Sin fecha en el nombre, se mira la descripción.
  assert.equal(periodo("Informe de obra.pdf", "Corte al 31/10/2026"), "2026-10-31");
  assert.equal(periodo("Informe de obra.pdf", ""), "");
  // Una fecha imposible no es un corte.
  assert.equal(periodo("Lote 45-13-2026.pdf"), "");
});

test("un mes sin año es el último con ese nombre que no queda en el futuro", () => {
  const noviembre2026 = new Date(Date.UTC(2026, 10, 18));
  assert.equal(ingestion.detectPeriod("Cubicacion_11_Araya_Oct.xlsx", "", "", noviembre2026), "2026-10-31");
  assert.equal(ingestion.detectPeriod("Informe_Ejecutivo_ARAYA_Octubre_Definitivo_v5.pptx", "", "", noviembre2026), "2026-10-31");
  assert.equal(ingestion.detectPeriod("Avance febrero.pdf", "", "", noviembre2026), "2026-02-28");
  assert.equal(ingestion.detectPeriod("Avance diciembre.pdf", "", "", noviembre2026), "2025-12-31");
  // Una fecha completa sigue mandando sobre el nombre del mes.
  assert.equal(ingestion.detectPeriod("Flujo ENERO CORTE 30-10-2026.xml", "", "", noviembre2026), "2026-10-30");
  // Palabras que contienen un mes no cuentan.
  assert.equal(ingestion.detectPeriod("Octavio mayorga marzano.pdf", "", "", noviembre2026), "");
});

test("el corte declarado se normaliza a ISO en todos los formatos del formulario", () => {
  // El placeholder del formulario es «30/06/2026» y ese valor se guardaba tal
  // cual: el ranking sólo entiende ISO, así que contaba como sin corte.
  assert.equal(ingestion.detectPeriod("Informe.pdf", "30/06/2026"), "2026-06-30");
  assert.equal(ingestion.detectPeriod("Informe.pdf", "30-06-2026"), "2026-06-30");
  assert.equal(ingestion.detectPeriod("Informe.pdf", "2026-06-30"), "2026-06-30");
  assert.equal(ingestion.detectPeriod("Informe.pdf", "junio 2026"), "2026-06");
  assert.equal(ingestion.detectPeriod("Informe.pdf", "30 de junio de 2026"), "2026-06-30");
  assert.equal(ingestion.detectPeriod("Informe.pdf", "30/06/26"), "2026-06-30");
  assert.deepEqual(ingestion.normalizeDeclaredCutoff("30/06/2026"), { cutoff: "2026-06-30", invalid: false });
  assert.deepEqual(ingestion.normalizeDeclaredCutoff(""), { cutoff: "", invalid: false });
});

test("un corte declarado inválido deja motivo visible y no se usa tal cual", () => {
  const analisis = ingestion.analyzeDocument({
    fileName: "Informe octubre 2026.pdf",
    description: "",
    extension: "pdf",
    declaredCutoff: "31/02/2026",
    area: "obra",
    classificationConfidence: 0.9,
  });
  // No es una fecha real: manda el nombre y el motivo queda a la vista.
  assert.equal(analisis.detectedPeriod, "2026-10");
  assert.equal(analisis.cutoffSource, "nombre");
  assert.match(analisis.cutoffReason, /no es una fecha válida/);
  assert.ok(analisis.reviewReasons.some((reason) => /no es una fecha válida/.test(reason)));
  assert.deepEqual(ingestion.normalizeDeclaredCutoff("ayer"), { cutoff: "", invalid: true });
});

test("precedencia del corte: declarado > contenido > nombre > descripción > sin_corte", () => {
  const base = {
    fileName: "Informe noviembre 2026.pdf",
    description: "Corte al 30/09/2026",
    provisionalCutoff: "2026-11",
  };
  assert.deepEqual(
    ingestion.resolveDocumentCutoff({ ...base, declaredCutoff: "30/06/2026", contentCutoffs: ["2026-10-31"] }),
    { cutoff: "2026-06-30", source: "declarado", declaredInvalid: false, reason: "" },
  );
  // El contenido (portada de octubre) manda sobre el nombre (noviembre): el
  // expediente y el evento dicen octubre, no el mes del nombre ni hoy.
  const contenido = ingestion.resolveDocumentCutoff({
    ...base,
    contentCutoffs: ["2026-10-31", "2026-10-31", "2026-11-28"],
  });
  assert.equal(contenido.cutoff, "2026-10-31", "moda del contenido, no el mayor suelto");
  assert.equal(contenido.source, "contenido");
  // Empate de moda: gana el mayor (series donde cada fila trae su fecha).
  assert.equal(
    ingestion.resolveDocumentCutoff({ ...base, contentCutoffs: ["2026-09-30", "2026-10-31"] }).cutoff,
    "2026-10-31",
  );
  // Sin contenido que difiera del provisional, manda el nombre sobre la descripción.
  const nombre = ingestion.resolveDocumentCutoff({ ...base, contentCutoffs: ["2026-11"] });
  assert.deepEqual([nombre.cutoff, nombre.source], ["2026-11", "nombre"]);
  const descripcion = ingestion.resolveDocumentCutoff({
    fileName: "Informe.pdf",
    description: "Corte al 30/09/2026",
  });
  assert.deepEqual([descripcion.cutoff, descripcion.source], ["2026-09-30", "descripcion"]);
});

test("sin fecha en ningún sitio el corte es vacío con motivo, nunca hoy", () => {
  const analisis = ingestion.analyzeDocument({
    fileName: "Informe de obra.pdf",
    description: "",
    extension: "pdf",
    declaredCutoff: "",
    area: "obra",
    classificationConfidence: 0.9,
  });
  assert.equal(analisis.detectedPeriod, "");
  assert.equal(analisis.cutoffSource, "sin_corte");
  assert.match(analisis.cutoffReason, /No se ha identificado un periodo o fecha de corte/);
});

test("el corte de fila de un CSV en formato español entra en ISO", async () => {
  const bytes = new TextEncoder().encode(
    "clave;valor;area;corte;moneda\nprojectSnapshot.overallProgress;18,23;obra;30/06/2026;DOP",
  ).buffer;
  const result = await ingestion.extractStructuredUpdates(bytes, "csv", {
    area: "obra",
    cutoff: "",
    sourceCurrency: "DOP",
    sourceName: "avance.csv",
  });
  assert.equal(result.updates[0].cutoff, "2026-06-30");
});
