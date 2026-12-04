import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { documentProfileAllowsKey, documentProfileFor } from "../lib/document-profiles.ts";

// Nombres reales de archivos subidos por la oficina y las claves que cada uno
// publicó en producción (revisiones 134–153).
const reales = [
  ["ARAYA - Reporte Semanal de Indicadores de Seguridad - Semana No.4  23-11-2026  al  28-11-2026 (comprimido).pdf", "seguridad-semanal",
    ["safetyMetrics", "safetyWeeklySeries", "safetyFindings", "discoveredSections.11"]],
  ["Cubicacion_12_Araya_Nov.xlsx", "cubicacion",
    ["buildings.0.progress", "buildings.0.constructionDisciplines", "constructionDisciplines.7.progress", "urbanismAreas.1.progress",
      "urbanismReportAreas.10", "urbanismReportAreas.0.progress", "projectSnapshot.urbanismProgress", "cubicacionCaratula", "monthlyPlan.17.cubicacionProgress"]],
  ["Cubicacion 8 Araya Jul.xlsx", "cubicacion", ["buildings.24.progress"]],
  ["Curva repogramada Araya.xlsx", "curva-reprogramada",
    ["monthlyPlan.16.reprogrammed", "monthlyPlan.16.originalDocumentProgress", "monthlyPlan.16.actual", "projectSnapshot.overallProgress"]],
  ["gantt_31-10- corte Edificaciones.html", "gantt-html", ["ganttSchedules.buildings"]],
  ["Gantt_Urbanismo_Araya_corte-31-oct-2026.html", "gantt-html", ["ganttSchedules.urbanism"]],
  ["ARAYA_Flujo_I_reprogramado_Oct2026_v4.xlsx", "flujo-reprogramado",
    ["reprogrammedFlowAudit.cutoff", "reprogrammedFlowMonths.11.status", "reprogrammedFlowScopes"]],
];

test("cada archivo recurrente de la oficina tiene su ficha y publica lo que ya publicaba", () => {
  for (const [nombre, ficha, claves] of reales) {
    assert.equal(documentProfileFor(nombre)?.id, ficha, nombre);
    for (const clave of claves) assert.equal(documentProfileAllowsKey(nombre, clave), true, `${nombre} → ${clave}`);
  }
});

test("ningún archivo recurrente escribe fuera de su terreno", () => {
  const seguridad = reales[0][0];
  // 04/12/2026: un reporte de Seguridad cambió el corte de toda la obra.
  assert.equal(documentProfileAllowsKey(seguridad, "projectSnapshot.declaredCutoff"), false);
  assert.equal(documentProfileAllowsKey(seguridad, "buildings.3.progress"), false);
  // La cubicación no fija la Curva S ni el avance global, ni toca Seguridad.
  assert.equal(documentProfileAllowsKey("Cubicacion_12_Araya_Nov.xlsx", "monthlyPlan.17.actual"), false);
  assert.equal(documentProfileAllowsKey("Cubicacion_12_Araya_Nov.xlsx", "projectSnapshot.overallProgress"), false);
  assert.equal(documentProfileAllowsKey("Cubicacion_12_Araya_Nov.xlsx", "safetyMetrics"), false);
  // La curva no toca edificios ni el plan operativo del Excel maestro.
  assert.equal(documentProfileAllowsKey("Curva repogramada Araya.xlsx", "buildings.3.progress"), false);
  assert.equal(documentProfileAllowsKey("Curva repogramada Araya.xlsx", "monthlyPlan.16.planned"), false);
  assert.equal(documentProfileAllowsKey("gantt_31-10- corte Edificaciones.html", "projectSnapshot.forecastFinish"), false);
});

test("un archivo sin ficha no se restringe y la cubicación se reconoce sólo por su libro", () => {
  assert.equal(documentProfileFor("Informe_Ejecutivo_ARAYA_Octubre_Definitivo_v8.pptx"), null);
  assert.equal(documentProfileAllowsKey("Informe_Ejecutivo_ARAYA_Octubre_Definitivo_v8.pptx", "safetyMetrics"), true);
  assert.equal(documentProfileFor("01 GRAFICOS ARAYA FASE II COMPLETO MODIFICADO AGOSTO (convertido a xlsx).xlsx"), null);
  assert.equal(documentProfileFor("informe-cubicacion.pptx"), null);
  assert.equal(documentProfileFor("flujo-con-cubicacion.xlsx"), null);
});

test("la carga aplica la ficha antes de publicar y deja constancia de lo que ignora", async () => {
  const route = await readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8");
  assert.match(route, /\.filter\(\(update\) => documentProfileAllowsKey\(candidate\.name, update\.key\)\)/);
  assert.match(route, /quedan fuera del ámbito de «/);
});
