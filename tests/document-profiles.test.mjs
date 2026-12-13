import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { documentProfileAllowsKey, documentProfileFor } from "../lib/document-profiles.ts";

// Nombres reales de archivos subidos por la oficina y las claves que cada uno
// publicó en producción (revisiones 24–173; `detalle=claves`).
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
  ["Informe_Ejecutivo_ARAYA_Octubre_Definitivo_v8.pptx", "informe-ejecutivo",
    ["projectSnapshot.declaredCutoff", "projectSnapshot.overallProgress", "projectSnapshot.plannedProgress", "projectSnapshot.urbanismProgress",
      "projectSnapshot.activeBuildingsProgress", "projectSnapshot.cubicacionesMeasured", "projectSnapshot.deviationPoints", "projectSnapshot.currency",
      "projectSnapshot.lastUpdated", "constructionDisciplines.4.progress", "urbanismReportAreas.3.progress", "monthlyPlan.15.actual",
      "monthlyPlan.20.reprogrammed", "monthlyPlan.3.planned", "reprogrammedFlowMonths.11.currentDop", "reprogrammedFlowMonths.11.originalDop",
      "discoveredSections.8",
      // Lo que emite el lector fijo, con las claves dirigidas por nombre.
      "urbanismReportAreas.MOVIMIENTO DE TIERRA.progress", "constructionDisciplines.Inst eléctricas, sanitarias y gas.progress",
      "buildings.TH-14.constructionDisciplines", "buildings.TH-14.phases.2.progress"]],
  ["Informe_Ejecutivo_ARAYA_Julio_FINAL.pptx", "informe-ejecutivo",
    ["buildings.11.progress", "constructionDisciplines", "projectSnapshot.deviationDays", "safetyFindings", "safetyMetrics", "structuralDelay",
      "urbanismAreas.0.progress", "urbanismReportAreas", "juneReport.sales.active", "juneReport.contracts.signing"]],
  ["01 GRAFICOS ARAYA FASE II COMPLETO MODIFICADO AGOSTO.xlsx", "excel-maestro", ["monthlyPlan.26.actual", "monthlyPlan.0.planned"]],
  ["01 - GRAFICOS ARAYA FASE II COMPLETO MODIFICADO JULIO.xls", "excel-maestro",
    ["cubicaciones", "monthlyPlan", "projectSnapshot.cubicacionesAccounting", "projectSnapshot.cubicacionesMeasured"]],
  ["Araya 26 edificios  CORTE 30-10-2026 CAMBIO EDIFICIOS AFI (convertido de MPP).xml", "plan-project",
    ["buildings.3.phases.2.progress", "buildings.3.progress", "projectSnapshot.forecastFinish", "projectSnapshot.scheduleProgress"]],
  ["Urbanismo fase I MOD ACTUALIZADO AJUSTADO FLUJO ENERO MODIFICADO CORTE 30-08-2026.mpp", "plan-project", ["urbanismReportAreas.2.progress"]],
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
  // El Informe Ejecutivo no escribe la serie semanal de Seguridad, ni la
  // carátula de la cubicación, ni el estado del flujo reprogramado.
  const informe = "Informe_Ejecutivo_ARAYA_Noviembre.pptx";
  assert.equal(documentProfileAllowsKey(informe, "safetyWeeklySeries"), false);
  assert.equal(documentProfileAllowsKey(informe, "cubicacionCaratula"), false);
  assert.equal(documentProfileAllowsKey(informe, "reprogrammedFlowMonths.11.status"), false);
  assert.equal(documentProfileAllowsKey(informe, "monthlyPlan.17.cubicacionProgress"), false);
  assert.equal(documentProfileAllowsKey(informe, "ganttSchedules.buildings"), false);
  // También en PDF, que se lee con IA: mismo terreno.
  assert.equal(documentProfileFor("Informe Ejecutivo ARAYA Noviembre.pdf")?.id, "informe-ejecutivo");
  // El Excel maestro sólo trae el plan operativo y el ejecutado de la curva.
  const maestro = "01 GRAFICOS ARAYA FASE II COMPLETO MODIFICADO AGOSTO.xlsx";
  assert.equal(documentProfileAllowsKey(maestro, "monthlyPlan.16.reprogrammed"), false);
  assert.equal(documentProfileAllowsKey(maestro, "buildings.3.progress"), false);
  assert.equal(documentProfileAllowsKey(maestro, "projectSnapshot.overallProgress"), false);
  // Un plan de Project no fija el avance global, la curva ni el urbanismo total.
  const plan = "Araya 26 edificios  CORTE 30-10-2026 CAMBIO EDIFICIOS AFI (convertido de MPP).xml";
  assert.equal(documentProfileAllowsKey(plan, "projectSnapshot.overallProgress"), false);
  assert.equal(documentProfileAllowsKey(plan, "monthlyPlan.16.actual"), false);
  assert.equal(documentProfileAllowsKey(plan, "projectSnapshot.urbanismProgress"), false);
  assert.equal(documentProfileAllowsKey(plan, "buildings.3.constructionDisciplines"), false);
});

test("un archivo sin ficha no se restringe y la cubicación se reconoce sólo por su libro", () => {
  assert.equal(documentProfileFor("Acta de comité de obra noviembre.docx"), null);
  assert.equal(documentProfileAllowsKey("Acta de comité de obra noviembre.docx", "safetyMetrics"), true);
  // Un .xml suelto puede ser una plantilla de clave y valor: sin ficha.
  assert.equal(documentProfileFor("actualizacion-noviembre.xml"), null);
  assert.equal(documentProfileFor("informe-cubicacion.pptx"), null);
  assert.equal(documentProfileFor("flujo-con-cubicacion.xlsx"), null);
});

test("la carga aplica la ficha antes de publicar y deja constancia de lo que ignora", async () => {
  const route = await readFile(new URL("../app/api/files/route.ts", import.meta.url), "utf8");
  // La ficha sale de la huella de contenido (Fase 3), no del nombre.
  assert.match(route, /resolveDocumentProfiles\(candidate\.name, detectedProfiles\)/);
  assert.match(route, /\.filter\(\(update\) => documentProfilesAllowKey\(resolvedProfiles\.profiles, update\.key\)\)/);
  assert.match(route, /quedan fuera del ámbito de «/);
});
