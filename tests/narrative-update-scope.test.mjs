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
