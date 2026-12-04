import assert from "node:assert/strict";
import test from "node:test";

import { accumulatingSectionIssue, applyAccumulatingSections } from "../lib/accumulating-sections.ts";

const seccion = (title, valores, extra = {}) => ({ id: extra.id ?? title, title, area: "seguridad", detectedAt: extra.detectedAt ?? "", values: valores.map((value, i) => ({ label: `Dato ${i + 1}`, value })) });
const publicacion = (key, valor, eventId, cutoff) => ({ key, valueJson: JSON.stringify(valor), eventId, historyId: eventId, cutoff });

test("las secciones con el mismo nombre suman lo nuevo de cada archivo, primero lo más reciente", () => {
  // Decisión del dueño (04/12/2026): lo nuevo de un archivo se añade a la
  // sección del mismo nombre; nada se pierde por ser de otra semana.
  const julio = seccion("ACTOS SEGUROS", ["Colocación de arnés", "Señalización de registros"]);
  const noviembre = seccion("Actos seguros", ["Uso correcto de EPP", "Colocación de arnés"]);
  const charlasJulio = seccion("Tema", ["Protección de manos"]);
  const charlasNov = seccion("Charlas SST", ["Trabajos en altura"]);
  const values = {
    discoveredSections: [julio, charlasJulio],
    "discoveredSections.3": noviembre,
    "discoveredSections.11": charlasNov,
  };
  const points = Object.keys(values).map((key) => ({ key, valueJson: "" }));
  applyAccumulatingSections(values, points, [
    publicacion("discoveredSections", [julio, charlasJulio], 85, "2026-08-01"),
    publicacion("discoveredSections.3", noviembre, 144, "2026-11-28"),
    publicacion("discoveredSections.11", charlasNov, 144, "2026-11-28"),
    // Una semana anterior publicada después: se añade, no se pierde.
    publicacion("discoveredSections.3", seccion("Actos seguros", ["Orden y limpieza"]), 150, "2026-11-14"),
  ]);
  const actos = values["discoveredSections.3"];
  assert.equal(actos.title, "Actos seguros");
  assert.deepEqual(actos.values.map((v) => v.value), ["Uso correcto de EPP", "Colocación de arnés", "Orden y limpieza", "Señalización de registros"]);
  assert.match(actos.values[0].label, /^28\/11\/2026 · /);
  assert.deepEqual(values.discoveredSections[0].values, actos.values, "la copia de julio muestra la misma sección acumulada");
  assert.equal(values["discoveredSections.11"].title, "Charlas de seguridad (SST)");
  assert.deepEqual(values["discoveredSections.11"].values.map((v) => v.value), ["Trabajos en altura", "Protección de manos"]);
  assert.equal(JSON.parse(points.find((p) => p.key === "discoveredSections.3").valueJson).values.length, 4);
});

test("tras publicar, lo que trae el archivo debe estar en la sección acumulada", () => {
  const vigente = [seccion("Actos seguros", ["Uso correcto de EPP", "Orden y limpieza"])];
  assert.equal(accumulatingSectionIssue({ valueJson: JSON.stringify(seccion("ACTOS SEGUROS", ["Orden y limpieza"])) }, vigente), null);
  assert.match(accumulatingSectionIssue({ valueJson: JSON.stringify(seccion("Actos seguros", ["Algo nuevo"])) }, vigente), /no aparecen/);
});

test("releer un archivo sustituye lo que ese archivo aportó a la sección", () => {
  const values = { "discoveredSections.3": seccion("Actos seguros", ["Texto del lector fijo"]) };
  const points = [{ key: "discoveredSections.3", valueJson: "" }];
  applyAccumulatingSections(values, points, [
    // Primera lectura (asistida) y relectura (lector fijo) del mismo archivo.
    { ...publicacion("discoveredSections.3", seccion("ACTOS SEGUROS", ["Texto parecido de la IA"]), 160, "2026-12-05"), sourceFileId: "archivo-1" },
    { ...publicacion("discoveredSections.3", seccion("Actos seguros", ["Texto del lector fijo"]), 161, "2026-12-05"), sourceFileId: "archivo-1" },
    { ...publicacion("discoveredSections.3", seccion("Actos seguros", ["De otra semana"]), 150, "2026-11-28"), sourceFileId: "archivo-2" },
  ]);
  assert.deepEqual(values["discoveredSections.3"].values.map((v) => v.value), ["Texto del lector fijo", "De otra semana"]);
});

test("una copia sin archivo se retira cuando un archivo vuelve a publicar la sección", () => {
  // Caso real: una corrección antigua copió «Tema» con el texto de la lectura
  // asistida; al releer los reportes con el lector fijo, la copia sobraba.
  const values = {
    discoveredSections: [seccion("Tema", ["Texto parecido de la IA"]), seccion("Certificaciones", ["Tres"])],
    "discoveredSections.5": seccion("Charlas de seguridad (SST)", ["Tema exacto del reporte"]),
  };
  const points = Object.keys(values).map((key) => ({ key, valueJson: "" }));
  const copia = publicacion("discoveredSections", values.discoveredSections, 91, "2026-08-24");
  const delArchivo = { ...publicacion("discoveredSections.5", values["discoveredSections.5"], 165, "2026-07-18"), sourceFileId: "reporte-julio" };
  applyAccumulatingSections(values, points, [copia, delArchivo]);
  assert.deepEqual(values["discoveredSections.5"].values.map((v) => v.value), ["Tema exacto del reporte"]);
  assert.deepEqual(values.discoveredSections[0].values.map((v) => v.value), ["Tema exacto del reporte"]);
  // Una sección que sólo existe en la copia se conserva tal cual.
  assert.deepEqual(values.discoveredSections[1].values.map((v) => v.value), ["Tres"]);

  // Una corrección sin archivo posterior a la última lectura sí cuenta.
  const posteriores = { "discoveredSections.5": seccion("Charlas de seguridad (SST)", ["Tema exacto del reporte"]) };
  applyAccumulatingSections(posteriores, [{ key: "discoveredSections.5", valueJson: "" }], [
    delArchivo,
    publicacion("discoveredSections.5", seccion("Charlas de seguridad (SST)", ["Añadido a mano"]), 170, "2026-07-18"),
  ]);
  assert.deepEqual(posteriores["discoveredSections.5"].values.map((v) => v.value).sort(), ["Añadido a mano", "Tema exacto del reporte"]);
});
