import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

import * as demoData from "../app/demo-data.ts";
import * as juneData from "../app/june-report-data.ts";
import * as antonelyData from "../app/antonely-finance-data.ts";
import * as procurementData from "../app/procurement-data.ts";
import * as reprogrammedData from "../app/reprogrammed-flow-data.ts";
import * as fiduciaryData from "../app/fiduciary-statements-data.ts";
import * as ganttData from "../lib/gantt-data.ts";
import * as liveData from "../lib/live-data.ts";
import { LIVE_DATA_SCHEMA } from "../lib/live-data-schema.ts";

// La semilla vigente, raíz a raíz, tal como la monta el bootstrap.
function semillaVigente() {
  const modulos = [demoData, juneData, antonelyData, procurementData, reprogrammedData, fiduciaryData, ganttData];
  const semilla = {};
  for (const raiz of liveData.LIVE_DATA_ROOTS) {
    for (const modulo of modulos) {
      if (raiz in modulo) { semilla[raiz] = modulo[raiz]; break; }
    }
  }
  // Raíz sin semilla en el bootstrap: una fila con la forma declarada en su
  // tipo (PayableInvoiceLine), sin importes.
  semilla.antonelyPayableInvoiceLines = [{
    vendorName: "Proveedor", invoiceDate: "2026-01-01", dueDate: "2026-01-01",
    reference: null, category: "Categoría", amountDop: 0, agingIndex: 0,
    sourceRow: 1, documentUrl: null,
  }];
  return semilla;
}

async function loadContract() {
  const source = await readFile(new URL("../lib/live-data-contract.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const compiledModule = { exports: {} };
  const semilla = semillaVigente();
  const require = (specifier) => {
    if (specifier === "server-only") return {};
    if (specifier === "./dashboard-bootstrap") {
      return { buildDashboardBootstrap: () => ({ semilla }) };
    }
    if (specifier === "./live-data") return liveData;
    if (specifier === "./live-data-schema") return { LIVE_DATA_SCHEMA };
    throw new Error(`Unexpected import: ${specifier}`);
  };
  vm.runInNewContext(output, {
    module: compiledModule, exports: compiledModule.exports, require,
    console, Date, JSON, Map, Number, Object, RegExp, Set,
  });
  return compiledModule.exports;
}

test("toda raíz viva tiene esquema declarado y versión", () => {
  assert.equal(liveData.LIVE_DATA_ROOTS.length, 61);
  for (const raiz of liveData.LIVE_DATA_ROOTS) {
    const registro = LIVE_DATA_SCHEMA[raiz];
    assert.ok(registro, `falta el esquema de ${raiz}`);
    assert.ok(Number.isInteger(registro.version) && registro.version >= 1, `${raiz} sin versión`);
    assert.ok(registro.esquema, `${raiz} sin esquema`);
  }
  assert.deepEqual(
    Object.keys(LIVE_DATA_SCHEMA).sort(),
    [...liveData.LIVE_DATA_ROOTS].sort(),
    "el registro no declara raíces fuera del modelo vivo",
  );
});

test("la semilla vigente valida contra el registro declarado", async () => {
  const { validateLiveDataContract } = await loadContract();
  const semilla = semillaVigente();
  for (const raiz of liveData.LIVE_DATA_ROOTS) {
    const resultado = validateLiveDataContract(raiz, JSON.stringify(semilla[raiz]), {});
    assert.equal(resultado.valid, true, `${raiz}: ${resultado.reason}`);
  }
});

test("monthlyPlan crece con un mes nuevo por clave hija y por lista entera", async () => {
  const { validateLiveDataContract } = await loadContract();
  const semilla = semillaVigente();
  const meses = semilla.monthlyPlan;
  // La semilla termina en ago-27: el mes nuevo es sep, aunque «sep» ya
  // exista en años anteriores (la identidad es el mes en su secuencia).
  const nuevo = { month: "sep", planned: 100, actual: null };
  const porHija = validateLiveDataContract(`monthlyPlan.${meses.length}`, JSON.stringify(nuevo), {});
  assert.equal(porHija.valid, true, porHija.reason);
  const entera = validateLiveDataContract("monthlyPlan", JSON.stringify([...meses, nuevo]), {});
  assert.equal(entera.valid, true, entera.reason);
  // actualProvisional es opcional explícito y booleano.
  const provisional = validateLiveDataContract(
    `monthlyPlan.${meses.length}`,
    JSON.stringify({ ...nuevo, actual: 99.5, actualProvisional: true, cubicacionProgress: 99.5 }),
    {},
  );
  assert.equal(provisional.valid, true, provisional.reason);
  const provisionalMalo = validateLiveDataContract(
    `monthlyPlan.${meses.length}`,
    JSON.stringify({ ...nuevo, actualProvisional: "sí" }),
    {},
  );
  assert.equal(provisionalMalo.valid, false);
  assert.equal(provisionalMalo.motivos[0].codigo, "tipo_incorrecto");
  assert.match(provisionalMalo.motivos[0].ruta, /actualProvisional$/);
});

test("un mes repetido se rechaza como mes_duplicado por hija y por lista entera", async () => {
  const { validateLiveDataContract } = await loadContract();
  const meses = semillaVigente().monthlyPlan;
  const repetido = { month: meses.at(-1).month, planned: 1, actual: null };
  const porHija = validateLiveDataContract(`monthlyPlan.${meses.length}`, JSON.stringify(repetido), {});
  assert.equal(porHija.valid, false);
  assert.equal(porHija.motivos[0].codigo, "mes_duplicado");
  const entera = validateLiveDataContract("monthlyPlan", JSON.stringify([...meses, repetido]), {});
  assert.equal(entera.valid, false);
  assert.ok(entera.motivos.some((motivo) => motivo.codigo === "mes_duplicado"));
  // Saltarse el orden también se rechaza, con su propio código.
  const saltado = validateLiveDataContract(
    `monthlyPlan.${meses.length}`,
    JSON.stringify({ month: "dic", planned: 100, actual: null }),
    {},
  );
  assert.equal(saltado.valid, false);
  assert.equal(saltado.motivos[0].codigo, "mes_fuera_de_secuencia");
  // Renombrar el mes de una fila existente también se rechaza.
  const renombrado = validateLiveDataContract("monthlyPlan.0.month", JSON.stringify("otro mes"), {});
  assert.equal(renombrado.valid, false);
  assert.equal(renombrado.motivos[0].codigo, "identidad_cambiada");
});

test("campo de más, requerido ausente y opcional ausente tienen motivos propios", async () => {
  const { validateLiveDataContract } = await loadContract();
  const meses = semillaVigente().monthlyPlan;
  const deMas = validateLiveDataContract(
    `monthlyPlan.${meses.length}`,
    JSON.stringify({ month: "sep", planned: 100, actual: null, inventado: 1 }),
    {},
  );
  assert.equal(deMas.valid, false);
  assert.equal(deMas.motivos[0].codigo, "campo_desconocido");
  assert.match(deMas.motivos[0].ruta, /\.inventado$/);

  const sinRequerido = validateLiveDataContract(
    `monthlyPlan.${meses.length}`,
    JSON.stringify({ month: "sep", actual: null }),
    {},
  );
  assert.equal(sinRequerido.valid, false);
  assert.equal(sinRequerido.motivos[0].codigo, "campo_requerido_ausente");
  assert.match(sinRequerido.motivos[0].ruta, /\.planned$/);

  // Los opcionales pueden faltar todos: ya lo prueba el mes nuevo de arriba.
  // Y los motivos se acumulan: de más + requerido ausente en la misma clave.
  const ambos = validateLiveDataContract(
    `monthlyPlan.${meses.length}`,
    JSON.stringify({ month: "sep", inventado: 1 }),
    {},
  );
  assert.equal(ambos.valid, false);
  assert.deepEqual(
    Array.from(ambos.motivos, (motivo) => motivo.codigo).sort(),
    ["campo_desconocido", "campo_requerido_ausente", "campo_requerido_ausente"],
  );
  for (const motivo of ambos.motivos) {
    assert.ok(motivo.ruta.startsWith(`monthlyPlan.${meses.length}`));
    assert.ok(motivo.mensaje.length > 0);
  }
  // Envoltorio compatible: reason es el primer motivo.
  assert.equal(ambos.reason, ambos.motivos[0].mensaje);
});

test("los bloques descubiertos admiten campos libres y el resto no", async () => {
  const { validateLiveDataContract } = await loadContract();
  const bloque = {
    id: "bloque-nuevo", title: "Tema", description: "Detalle", area: "seguridad",
    evidence: "Informe", confidence: 0.9, sourceName: "Informe.pptx",
    detectedAt: "2026-10-31T00:00:00.000Z",
    values: [{ label: "Indicador", value: "Dato" }],
    visualization: "table", unit: "", series: [],
    detalleLibre: { anidado: [1, 2, 3] },
  };
  const resultado = validateLiveDataContract("discoveredSections.0", JSON.stringify(bloque), {});
  assert.equal(resultado.valid, true, resultado.reason);
  // visualization es enum cerrado: elige el gráfico del panel.
  const malaVisualizacion = validateLiveDataContract(
    "discoveredSections.0",
    JSON.stringify({ ...bloque, visualization: "circular" }),
    {},
  );
  assert.equal(malaVisualizacion.valid, false);
  assert.equal(malaVisualizacion.motivos[0].codigo, "enum_no_catalogado");
});

test("enum cerrado rechaza el valor nuevo y extensible lo acepta", async () => {
  const { validateLiveDataContract } = await loadContract();
  // Cerrado: currency y status de unidad alimentan lógica.
  const moneda = validateLiveDataContract("projectSnapshot.currency", JSON.stringify("EUR"), {});
  assert.equal(moneda.valid, false);
  assert.equal(moneda.motivos[0].codigo, "enum_no_catalogado");
  assert.equal(validateLiveDataContract("projectSnapshot.currency", JSON.stringify("USD"), {}).valid, true);
  const estado = validateLiveDataContract("buildings.0.units.0.status", JSON.stringify("inventado"), {});
  assert.equal(estado.valid, false);
  assert.equal(estado.motivos[0].codigo, "enum_no_catalogado");
  // Valores del tipo que la semilla aún no muestra: ya están catalogados.
  assert.equal(validateLiveDataContract("buildings.0.units.0.status", JSON.stringify("bloqueada"), {}).valid, true);
  assert.equal(validateLiveDataContract("buildings.0.units.0.status", JSON.stringify("terminada"), {}).valid, true);
  // Extensible: phase se pinta como texto; un valor nuevo entra.
  const fase = validateLiveDataContract("buildings.0.units.0.phase", JSON.stringify("Fase nueva de obra"), {});
  assert.equal(fase.valid, true, fase.reason);
  const permiso = validateLiveDataContract("permits.0.status", JSON.stringify("En revisión municipal"), {});
  assert.equal(permiso.valid, true, permiso.reason);
});

test("porcentaje, fecha y ruta no autorizada llevan código y ruta", async () => {
  const { validateLiveDataContract } = await loadContract();
  const porcentaje = validateLiveDataContract("projectSnapshot.overallProgress", "101", {});
  assert.equal(porcentaje.valid, false);
  assert.equal(porcentaje.motivos[0].codigo, "porcentaje_fuera_de_rango");
  assert.equal(porcentaje.motivos[0].ruta, "projectSnapshot.overallProgress");

  const fecha = validateLiveDataContract("projectSnapshot.declaredCutoff", JSON.stringify("31/10/2026"), {});
  assert.equal(fecha.valid, false);
  assert.equal(fecha.motivos[0].codigo, "fecha_no_iso");
  assert.equal(
    validateLiveDataContract("projectSnapshot.declaredCutoff", JSON.stringify("2026-10-31"), {}).valid,
    true,
  );
  // El valor legado de la semilla se puede republicar tal cual.
  const legado = semillaVigente().projectSnapshot.declaredCutoff;
  assert.equal(
    validateLiveDataContract("projectSnapshot.declaredCutoff", JSON.stringify(legado), {}).valid,
    true,
  );

  const ruta = validateLiveDataContract("projectSnapshot.campoInventado", "1", {});
  assert.equal(ruta.valid, false);
  assert.equal(ruta.motivos[0].codigo, "ruta_no_autorizada");
  const raiz = validateLiveDataContract("raizInventada", "1", {});
  assert.equal(raiz.valid, false);
  assert.equal(raiz.motivos[0].codigo, "ruta_no_autorizada");
});

test("la raíz que faltaba en la semilla ya tiene contrato", async () => {
  const { validateLiveDataContract } = await loadContract();
  const fila = semillaVigente().antonelyPayableInvoiceLines[0];
  assert.equal(
    validateLiveDataContract("antonelyPayableInvoiceLines", JSON.stringify([fila]), {}).valid,
    true,
  );
  const mala = validateLiveDataContract(
    "antonelyPayableInvoiceLines",
    JSON.stringify([{ ...fila, invoiceDate: "01/01/2026" }]),
    {},
  );
  assert.equal(mala.valid, false);
  assert.equal(mala.motivos[0].codigo, "fecha_no_iso");
});
