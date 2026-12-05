import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

// El volcado de diagnóstico (reprocesar.yml con debug=1) acaba en el registro
// de GitHub Actions: no puede llevar importes. Se conservan porcentajes,
// cantidades pequeñas, años y fechas de Excel.
test("el volcado de estructura de un XLSX no imprime importes", () => {
  const salida = execFileSync("python3", ["scripts/diagnosticar-xlsx.py", "tests/fixtures/flujo-finanzas.xlsx"], { encoding: "utf8" });
  assert.match(salida, /\[hoja\]/);
  const importes = salida.match(/(?<![A-Za-z$\d.])[-+]?\d[\d,]*(?:\.\d+)?/g)?.filter((token) => {
    const numero = Number(token.replace(/,/g, ""));
    return Math.abs(numero) > 100 && !(Number.isInteger(numero) && ((numero >= 36526 && numero <= 73050) || (numero >= 1900 && numero <= 2100)));
  }) ?? [];
  assert.deepEqual(importes, []);
});

// Las secciones descubiertas pueden llevar importes (retenciones, presupuesto):
// los diagnósticos que acaban en el registro de Actions los ocultan o no
// imprimen valores.
test("los volcados de secciones descubiertas no imprimen importes", async () => {
  const { readFile } = await import("node:fs/promises");
  const volcado = await readFile(new URL("../scripts/ver-seccion-descubierta.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(volcado, /\$\{valor\.value\}|\$\{punto\.value\}/);
  assert.match(volcado, /sinImportes\(valor\.value\)/);
  assert.match(volcado, /sinImportes\(punto\.value\)/);
  const publicaciones = await readFile(new URL("../scripts/ver-publicaciones-seccion.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(publicaciones, /\.value\b/);
});

test("ocultarImportes deja porcentajes, fechas y recuentos pequeños, y nada más", async () => {
  const { ocultarImportes } = await import("../scripts/ocultar-importes.mjs");
  assert.equal(ocultarImportes("Avance 32.06 % al 31/10/2026"), "Avance 32.06 % al 31/10/2026");
  assert.equal(ocultarImportes("29 de 66 materiales vencidos"), "29 de 66 materiales vencidos");
  assert.equal(ocultarImportes("Total RD$ 5,278,078.50"), "Total RD$ #");
  assert.equal(ocultarImportes("Retenciones 12 contratistas 3.5%"), "Retenciones # contratistas 3.5%");
  assert.equal(ocultarImportes("1,234"), "#");
  assert.equal(ocultarImportes("45.3"), "#");
  assert.equal(ocultarImportes("12"), "12");
  // Un número suelto junto a una etiqueta de dinero se oculta aunque sea pequeño.
  assert.equal(ocultarImportes("12", true), "#");
  assert.equal(ocultarImportes("Plan 2026-11 54.46%", true), "Plan 2026-11 54.46%");
});

test("el volcado del Informe Ejecutivo sólo imprime textos pasados por ocultarImportes", async () => {
  const { readFile } = await import("node:fs/promises");
  const fuente = await readFile(new URL("../scripts/ver-estructura-informe.mjs", import.meta.url), "utf8");
  // Cada console.log con contenido del documento usa ocultarImportes o sólo recuentos.
  const lineas = fuente.split("\n").filter((linea) => /console\.log\(/.test(linea) && /\$\{/.test(linea));
  const sinOcultar = lineas.filter((linea) => /\$\{(parrafo\b|celda\b|titulo\b|nombre\b|valores\.join|categorias\.join|fila\.join)/.test(linea));
  assert.deepEqual(sinOcultar, []);
  assert.match(fuente, /ocultos\)/);
});

test("el volcado del Informe Ejecutivo funciona con un archivo local", () => {
  const salida = execFileSync("node", ["scripts/ver-estructura-informe.mjs"], { encoding: "utf8", env: { ...process.env, ARCHIVO_LOCAL: "tests/fixtures/informe-cubicacion.pptx" } });
  assert.match(salida, /--- lámina 1 ---/);
  assert.match(salida, /Edif\. 3 \| 100% \| 100% \| 34\.7%/);
});

test("un gráfico sólo enseña valores si todo su contexto es de porcentajes", () => {
  // Caso real: en un gráfico de flujo en millones la serie «Real» no lleva la
  // palabra dinero y salía sin ocultar. Cifras del archivo de prueba inventadas.
  const salida = execFileSync("node", ["scripts/ver-estructura-informe.mjs"], { encoding: "utf8", env: { ...process.env, ARCHIVO_LOCAL: "tests/fixtures/informe-graficos.pptx" } });
  for (const importe of ["61.5", "72.25", "33.75", "44.5", "18.75", "27.5"]) assert.ok(!salida.includes(importe), `se ve ${importe}`);
  assert.match(salida, /serie «Real»[\s\S]*?# × 2 \(ocultos\)/);
  // Los porcentajes de avance sí se ven.
  assert.match(salida, /valores: 20\.4, 8\.3/);
});

test("el diagnóstico de claves por archivo no lee ni imprime valores", async () => {
  const { readFile } = await import("node:fs/promises");
  const fuente = await readFile(new URL("../scripts/ver-claves-por-archivo.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(fuente, /value_json|\.value\b/);
});
