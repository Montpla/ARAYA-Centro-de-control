import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile("lib/ingestion-change-set.ts", "utf8");
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const changeSet = await import(
  `data:text/javascript;base64,${Buffer.from(transpiled).toString("base64")}`
);

test("unchanged facts do not create another live revision", () => {
  assert.equal(
    changeSet.liveValueJsonEquals('{"b":2,"a":{"y":4,"x":3}}', '{"a":{"x":3,"y":4},"b":2}'),
    true,
  );
  const result = changeSet.partitionChangedLiveUpdates([
    { key: "projectSnapshot.overallProgress", valueJson: "22.71" },
    { key: "projectSnapshot.plannedProgress", valueJson: "26.61" },
    { key: "safetyMetrics.accidentCount", valueJson: "0" },
  ], [
    { key: "projectSnapshot.overallProgress", valueJson: "22.71" },
    { key: "projectSnapshot.plannedProgress", valueJson: "26.60" },
  ]);
  assert.deepEqual(result.unchanged.map((item) => item.key), ["projectSnapshot.overallProgress"]);
  assert.deepEqual(result.changed.map((item) => item.key), [
    "projectSnapshot.plannedProgress",
    "safetyMetrics.accidentCount",
  ]);
});

test("confidence follows the fact after identity resolution and filtering", () => {
  const confidences = changeSet.resolveNormalizedUpdateConfidences([
    { key: "buildings.76.progress", valueJson: "8.33" },
    { key: "buildings.75.progress", valueJson: "8.04" },
    { key: "discoveredSections.3", valueJson: '{"title":"Tema"}' },
  ], [
    { key: "buildings.75.progress", valueJson: "8.04", confidence: 0.91 },
    { key: "discoveredSections.3", valueJson: '{"title":"Tema"}', confidence: 0.84 },
    { key: "buildings.76.progress", valueJson: "8.33", confidence: 0.97 },
  ]);
  assert.deepEqual(confidences, [0.97, 0.91, 0.84]);
});

test("recurring dynamic concepts update their existing visual section", () => {
  const slots = changeSet.planDynamicSectionSlots([
    { title: "Actos seguros", area: "seguridad" },
    { title: "Nueva métrica", area: "obra" },
    { title: "Nueva métrica", area: "obra" },
  ], {
    "discoveredSections.2": {
      id: "seguridad-actos",
      title: "ACTOS SEGUROS",
      area: "seguridad",
    },
  });
  assert.deepEqual(slots, [
    { key: "discoveredSections.2", existingId: "seguridad-actos" },
    { key: "discoveredSections.3", existingId: "" },
    { key: "discoveredSections.3", existingId: "" },
  ]);
});

test("un reproceso puede descubrir otro concepto sin reutilizar el identificador del anterior", () => {
  const slots=changeSet.planDynamicSectionSlots([{title:"Concepto nuevo",area:"seguridad"},{title:"Tema anterior",area:"seguridad"}],{
    "discoveredSections.0":{id:"descubierto-informe-0",title:"Tema anterior",area:"seguridad"},
  });
  assert.notEqual(changeSet.dynamicSectionSlotId("informe",slots[0]),"descubierto-informe-0");
  assert.equal(changeSet.dynamicSectionSlotId("informe",slots[1]),"descubierto-informe-0");
});

test("los bloques recurrentes de Seguridad actualizan siempre la misma sección", async () => {
  const { canonicalSectionTitle, planDynamicSectionSlots, dedupeDiscoveredSections } = await import("../lib/ingestion-change-set.ts");
  // Caso real del 04/12/2026: «Tema», «Tema» y «Charlas SST» eran la misma sección.
  assert.equal(canonicalSectionTitle("Tema"), "Charlas de seguridad (SST)");
  assert.equal(canonicalSectionTitle("Charlas SST"), "Charlas de seguridad (SST)");
  assert.equal(canonicalSectionTitle("ACTOS SEGUROS"), "Actos seguros");
  assert.equal(canonicalSectionTitle("Retenciones por Contratista"), "Retenciones por Contratista");
  const vigentes = {
    discoveredSections: [
      { id: "julio-actos", title: "ACTOS SEGUROS", area: "seguridad", detectedAt: "2026-08-22T15:55:44Z" },
      { id: "julio-tema", title: "Tema", area: "seguridad", detectedAt: "2026-08-22T12:00:00Z" },
    ],
    "discoveredSections.3": { id: "nov-actos", title: "ACTOS SEGUROS", area: "seguridad", detectedAt: "2026-12-04T14:25:40Z" },
    "discoveredSections.11": { id: "nov-charlas", title: "Charlas SST", area: "seguridad", detectedAt: "2026-12-04T14:25:40Z" },
  };
  const huecos = planDynamicSectionSlots([
    { title: "Tema", area: "seguridad" },
    { title: "Actos seguros", area: "seguridad" },
  ], vigentes);
  assert.deepEqual(huecos.map((h) => h.key), ["discoveredSections.11", "discoveredSections.3"]);
  const visibles = dedupeDiscoveredSections([
    vigentes.discoveredSections[0], vigentes.discoveredSections[1],
    vigentes["discoveredSections.3"], vigentes["discoveredSections.11"],
    { id: "otra", title: "Retenciones por Contratista", area: "finanzas", detectedAt: "2026-11-19" },
  ]);
  assert.deepEqual(visibles.map((s) => s.id), ["nov-actos", "nov-charlas", "otra"]);
});

test("una propuesta de una semana anterior queda superada, no pendiente", async () => {
  const { readFile } = await import("node:fs/promises");
  const route = await readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8");
  assert.match(route, /status: materialized \? "adaptado" : superseded \? "superado" : "pendiente"/);
  assert.match(route, /title: canonicalSectionTitle\(candidato\.label\)/);
});
