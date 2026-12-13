import assert from "node:assert/strict";
import test from "node:test";
import { projectSnapshot } from "../app/demo-data.ts";
import { prepareNarrativeUpdate, complementaryNarrativeUpdateAllowed, executiveSafetySummary } from "../lib/narrative-update-scope.ts";

test("el informe mixto conserva Seguridad y traduce sólo el alias conocido del corte", () => {
  assert.deepEqual(prepareNarrativeUpdate({key:"safetyMetrics",value:[],area:"sin_clasificar"}), {key:"safetyMetrics",value:[],area:"seguridad"});
  const cutoff=prepareNarrativeUpdate({key:"projectSnapshot.cutoff",value:"31/10/2026",cutoff:"2026-10-31"});
  assert.equal(cutoff.key,"projectSnapshot.declaredCutoff");
  assert.equal(cutoff.value,"2026-10-31");
  assert.equal(Object.hasOwn(projectSnapshot,cutoff.key.split(".")[1]),true);
  const financial={key:"reprogrammedFlowAudit.cutoff",value:"2026-10-31",area:"finanzas"};
  assert.deepEqual(prepareNarrativeUpdate(financial),financial);
});

test("los indicadores mensuales conservan su alcance y no se confunden con el reporte semanal", () => {
  const updates=[{key:"safetyMetrics",value:[{label:"Observaciones en octubre",value:"43",detail:"Periodo mensual"}],cutoff:"2026-10-31"}];
  assert.deepEqual(executiveSafetySummary(updates,"Informe_Ejecutivo_Octubre.pptx"),{metrics:updates[0].value,cutoff:"2026-10-31"});
  assert.equal(executiveSafetySummary(updates,"Reporte semanal S4.pptx"),null);
});

test("el resumen mensual no reemplaza semanas, pero los reportes semanales conservan su circuito", () => {
  assert.equal(complementaryNarrativeUpdateAllowed("safetyWeeklySeries","Informe_Ejecutivo_Octubre.pptx",["safetyMetrics"]),false);
  assert.equal(complementaryNarrativeUpdateAllowed("safetyWeeklySeries.3","Informe_Ejecutivo_Octubre.pptx",["safetyMetrics"]),false);
  assert.equal(complementaryNarrativeUpdateAllowed("safetyWeeklySeries","Reporte semanal S4.pdf",[]),true);
  assert.equal(complementaryNarrativeUpdateAllowed("safetyFindings","Informe_Ejecutivo_Octubre.pptx",["safetyMetrics"]),true);
});

test("el corte de la obra no lo fija un reporte de Seguridad", async () => {
  const { projectCutoffSourceAllowed } = await import("../lib/narrative-update-scope.ts");
  assert.equal(projectCutoffSourceAllowed("projectSnapshot.declaredCutoff", "seguridad", "Reporte Semanal.pdf"), false);
  assert.equal(projectCutoffSourceAllowed("projectSnapshot.declaredCutoff", "planificacion", "Reporte Semanal de Indicadores de Seguridad.pdf"), false);
  assert.equal(projectCutoffSourceAllowed("projectSnapshot.declaredCutoff", "planificacion", "Informe_Ejecutivo_ARAYA_Noviembre.pptx"), true);
  assert.equal(projectCutoffSourceAllowed("safetyMetrics", "seguridad", "Reporte Semanal.pdf"), true);
});

test("cada fila de la serie semanal toma la forma exacta del contrato", async () => {
  const { normalizeSafetyWeeklyRow, prepareNarrativeUpdate: prepare } = await import("../lib/narrative-update-scope.ts");
  const fila = normalizeSafetyWeeklyRow({ week: "S3", startDate: "2026-11-16", endDate: "2026-11-21", cutoff: "2026-11-21", personnel: "250", hoursWeek: "13,800", observationsWeek: 9, notas: "extra" });
  assert.equal(fila.personnel, 250);
  assert.equal(fila.hoursWeek, 13800);
  assert.equal(fila.eventsWeek, null);
  assert.equal(fila.openActions, null);
  assert.ok(!("notas" in fila));
  const update = prepare({ key: "safetyWeeklySeries", value: [{ cutoff: "2026-11-21", hoursWeek: "13.800" }], area: "seguridad", cutoff: "2026-11-21", sourceCurrency: "DOP", sourceName: "x" });
  assert.equal(update.value[0].hoursWeek, 13800);
});

test("el alcance narrativo sigue al tipo detectado, no al nombre", async () => {
  const { projectCutoffSourceAllowed } = await import("../lib/narrative-update-scope.ts");
  // Informe renombrado: su Seguridad mensual sigue siendo resumen mensual
  // y no sustituye la serie semanal.
  const updates = [{ key: "safetyMetrics", value: [{ label: "Observaciones", value: "43", detail: "Periodo mensual" }], cutoff: "2026-10-31" }];
  assert.deepEqual(
    executiveSafetySummary(updates, "documento-octubre.pptx", ["informe-ejecutivo"]),
    { metrics: updates[0].value, cutoff: "2026-10-31" },
  );
  assert.equal(complementaryNarrativeUpdateAllowed("safetyWeeklySeries", "documento.pptx", ["safetyMetrics"], ["informe-ejecutivo"]), false);
  // Reporte de Seguridad renombrado: tampoco fija el corte de la obra.
  assert.equal(projectCutoffSourceAllowed("projectSnapshot.declaredCutoff", "planificacion", "documento.pdf", ["seguridad-semanal"]), false);
  assert.equal(projectCutoffSourceAllowed("projectSnapshot.declaredCutoff", "planificacion", "documento.pptx", ["informe-ejecutivo"]), true);
});
