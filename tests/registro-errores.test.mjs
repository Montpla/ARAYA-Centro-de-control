import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

// Carga un módulo TypeScript de lib/ transpilándolo, como el resto de la
// batería, sin necesitar compilación previa.
async function cargarModulo(ruta, reemplazos = []) {
  let source = await readFile(ruta, "utf8");
  for (const [patron, sustituto] of reemplazos) source = source.replace(patron, sustituto);
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(transpiled).toString("base64")}`);
}

const registro = await cargarModulo("lib/registro-errores.ts");
const metricas = await cargarModulo("lib/metricas-expedientes.ts");
globalThis.__registrarError = registro.registrarError;

let recordedActivity = [];
let insertFalla = false;
globalThis.__mockDb = {
  insert: () => ({
    values: (value) => {
      if (insertFalla) return Promise.reject(new Error("la base de datos no respondió"));
      recordedActivity.push(value);
      return Promise.resolve();
    },
  }),
};

const reemplazosTrigger = [
  [/import \{ getRequestExecutionContext \} from "vinext\/shims\/request-context";/,
    "const getRequestExecutionContext = () => undefined;"],
  [/import \{ getDb \} from "\.\.\/db";/,
    "const getDb = () => globalThis.__mockDb;"],
  [/import \{ fileActivity \} from "\.\.\/db\/schema";/,
    'const fileActivity = "fileActivity";'],
  [/import \{ registrarError \} from "\.\/registro-errores";/,
    "const registrarError = globalThis.__registrarError;"],
];

const disparos = [
  ["lib/deferred-upload-retry-trigger.ts", "triggerDeferredUploadRetry", "reintento_subida_diferida_disparado"],
  ["lib/upload-verification-trigger.ts", "triggerUploadVerification", "verificacion_no_disparada"],
  ["lib/pdf-compression-trigger.ts", "triggerPdfCompression", "compresion_pdf_disparada"],
  ["lib/xls-conversion-trigger.ts", "triggerXlsConversion", "conversion_xls_disparada"],
  ["lib/mpp-conversion-trigger.ts", "triggerMppConversion", "conversion_mpp_disparada"],
];
const modulosDisparo = [];
for (const [ruta, funcion, eventType] of disparos) {
  modulosDisparo.push({ funcion, eventType, mod: await cargarModulo(ruta, reemplazosTrigger) });
}

const originalFetch = globalThis.fetch;
const originalToken = process.env.GITHUB_ACTIONS_TOKEN;
const originalConsoleError = console.error;
after(() => {
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;
  if (originalToken === undefined) delete process.env.GITHUB_ACTIONS_TOKEN;
  else process.env.GITHUB_ACTIONS_TOKEN = originalToken;
  delete globalThis.__mockDb;
  delete globalThis.__registrarError;
});

// Captura las líneas [araya-error] emitidas mientras corre `fn`.
async function capturandoErrores(fn) {
  const lineas = [];
  console.error = (...args) => lineas.push(args.join(" "));
  try {
    await fn();
  } finally {
    console.error = originalConsoleError;
  }
  return lineas.map((linea) => {
    assert.match(linea, /^\[araya-error\] \{.*\}$/);
    return JSON.parse(linea.slice("[araya-error] ".length));
  });
}

test("registrarError emite una línea JSON con fileId, etapa, motivo y hora, y devuelve undefined", async () => {
  let resultado = "sin asignar";
  const errores = await capturandoErrores(() => {
    resultado = registro.registrarError({
      fileId: "expediente-1",
      etapa: "etapa_de_prueba",
      motivo: new Error("algo falló"),
      hora: new Date("2026-12-13T10:00:00.000Z"),
    });
  });
  assert.equal(resultado, undefined);
  assert.deepEqual(errores, [{
    fileId: "expediente-1",
    etapa: "etapa_de_prueba",
    motivo: "algo falló",
    hora: "2026-12-13T10:00:00.000Z",
  }]);
});

test("sanearMotivo tacha posibles tokens, aplana saltos de línea y trunca", () => {
  const conBearer = registro.sanearMotivo(new Error("falló con Bearer abc123falso en la cabecera"));
  assert.equal(conBearer, "falló con Bearer [tachado] en la cabecera");
  assert.doesNotMatch(registro.sanearMotivo("token=abc123falso"), /abc123falso/);
  assert.equal(registro.sanearMotivo("línea uno\nlínea   dos"), "línea uno línea dos");
  const largo = registro.sanearMotivo("x".repeat(500));
  assert.equal(largo.length, 301);
  assert.match(largo, /…$/);
  assert.equal(registro.sanearMotivo(null), "sin detalle");
  assert.equal(registro.sanearMotivo(new Error("")), "sin detalle");
});

for (const { funcion, eventType, mod } of modulosDisparo) {
  test(`${funcion} sin token no llama a GitHub, pero queda registrado y en fileActivity`, async () => {
    delete process.env.GITHUB_ACTIONS_TOKEN;
    recordedActivity = [];
    insertFalla = false;
    let llamadas = 0;
    globalThis.fetch = async () => {
      llamadas += 1;
      throw new Error("fetch no debería ejecutarse sin token");
    };
    const errores = await capturandoErrores(async () => {
      await mod[funcion]("expediente-sin-token");
    });
    assert.equal(llamadas, 0);
    assert.equal(errores.length, 1);
    assert.equal(errores[0].fileId, "expediente-sin-token");
    assert.match(errores[0].etapa, /_sin_token$/);
    assert.match(errores[0].motivo, /GITHUB_ACTIONS_TOKEN/);
    assert.ok(!Number.isNaN(Date.parse(errores[0].hora)));
    assert.equal(recordedActivity.length, 1);
    assert.equal(recordedActivity[0].fileId, "expediente-sin-token");
    assert.equal(recordedActivity[0].eventType, eventType);
    assert.match(recordedActivity[0].message, /GITHUB_ACTIONS_TOKEN/);
  });

  test(`${funcion} sin token y con el insert en fileActivity fallando también deja registro`, async () => {
    delete process.env.GITHUB_ACTIONS_TOKEN;
    recordedActivity = [];
    insertFalla = true;
    const errores = await capturandoErrores(async () => {
      await assert.doesNotReject(() => mod[funcion]("expediente-sin-token-ni-bd"));
    });
    insertFalla = false;
    assert.equal(recordedActivity.length, 0);
    assert.equal(errores.length, 2);
    assert.match(errores[0].etapa, /_sin_token$/);
    assert.match(errores[1].etapa, /_sin_token_registro_actividad$/);
    assert.match(errores[1].motivo, /la base de datos no respondió/);
  });
}

test("metricasPorEstado cuenta por estado, da el más antiguo y los atascados >48 h", () => {
  const ahora = new Date("2026-12-13T12:00:00.000Z");
  const resultado = metricas.metricasPorEstado([
    { processingStage: "recibido", createdAt: "2026-12-10T12:00:00.000Z", updatedAt: "2026-12-10T12:00:00.000Z" },
    { processingStage: "recibido", createdAt: "2026-12-13T11:00:00.000Z", updatedAt: "2026-12-13T11:00:00.000Z" },
    { processingStage: "contraste", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-11T11:59:59.000Z" },
    { processingStage: "observado", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-11T12:00:00.000Z" },
    { processingStage: "sincronizado", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-02T00:00:00.000Z" },
    { processingStage: "historico", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-03T00:00:00.000Z" },
    { processingStage: "extraccion_en_curso", createdAt: "2026-12-13T10:00:00.000Z" },
    { processingStage: "recibido", createdAt: "fecha no válida", updatedAt: "" },
  ], ahora);

  assert.equal(resultado.total, 8);
  assert.equal(resultado.generadoEn, "2026-12-13T12:00:00.000Z");
  assert.deepEqual(resultado.porEstado.recibido, {
    cantidad: 3,
    masAntiguo: "2026-12-10T12:00:00.000Z",
    masDe48h: 1,
  });
  assert.equal(resultado.porEstado.contraste.masDe48h, 1);
  // Exactamente 48 h no es «más de 48 h».
  assert.equal(resultado.porEstado.observado.masDe48h, 0);
  // Los estados finales nunca cuentan como atascados, por viejos que sean.
  assert.equal(resultado.porEstado.sincronizado.masDe48h, 0);
  assert.equal(resultado.porEstado.historico.masDe48h, 0);
  assert.equal(resultado.porEstado.extraccion_en_curso.cantidad, 1);
  assert.equal(resultado.noFinalesMasDe48h, 2);
});

test("metricasPorEstado con la lista vacía devuelve ceros", () => {
  const resultado = metricas.metricasPorEstado([], new Date("2026-12-13T12:00:00.000Z"));
  assert.equal(resultado.total, 0);
  assert.deepEqual(resultado.porEstado, {});
  assert.equal(resultado.noFinalesMasDe48h, 0);
});
