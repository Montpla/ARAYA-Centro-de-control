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
