import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { blockedByHigherPrioritySource, physicalProgressRank } from "../lib/source-precedence.ts";

const informe = "Informe_Ejecutivo_ARAYA_Octubre_Definitivo_v5.pptx";
const cubicacion = "Cubicacion_11_Araya_Oct.xlsx";

test("el Excel del flujo prevalece sobre el informe del mismo corte",()=>{
  const base={incomingSource:informe,incomingCutoff:"2026-10-31",liveSource:"ARAYA_Flujo_I_reprogramado_Oct2026_v4.xlsx",liveCutoff:"2026-10-31"};
  for(const key of ["reprogrammedFlowAudit.sourceName","reprogrammedFlowAudit.actualPeriodDop","reprogrammedFlowMonths.10.currentDop"]){
    assert.equal(blockedByHigherPrioritySource({key,...base}),true);
    assert.equal(blockedByHigherPrioritySource({key,...base,incomingSource:base.liveSource}),false);
  }
});

test("el informe conserva la línea base del maestro y la precisión del Excel reprogramado", () => {
  assert.equal(blockedByHigherPrioritySource({ key: "monthlyPlan.16.planned", incomingSource: informe, incomingCutoff: "2026-10-31", liveSource: "01 GRAFICOS ARAYA FASE II.xlsx", liveCutoff: "2026-08-31" }), true);
  assert.equal(blockedByHigherPrioritySource({ key: "monthlyPlan.16.reprogrammed", incomingSource: informe, incomingCutoff: "2026-10-31", liveSource: "Curva repogramada Araya.xlsx", liveCutoff: "2026-10-31" }), true);
  assert.equal(blockedByHigherPrioritySource({ key: "monthlyPlan.17.reprogrammed", incomingSource: "Informe Noviembre.pptx", incomingCutoff: "2026-11-30", liveSource: "Curva repogramada Araya.xlsx", liveCutoff: "2026-10-31" }), false);
});

test("el avance físico lo mandan la cubicación y los edificios", () => {
  assert.ok(physicalProgressRank(cubicacion) > physicalProgressRank("Avance edificio.xlsx"));
  assert.ok(physicalProgressRank("Avance edificio.xlsx") > physicalProgressRank("Araya 26 edificios CORTE 30-10-2026 (convertido de MPP).xml"));
  assert.ok(physicalProgressRank("Araya 26 edificios CORTE 30-10-2026 (convertido de MPP).xml") > physicalProgressRank(informe));
  assert.equal(physicalProgressRank("Datos varios.xlsx"), 0);
});

test("el Informe Ejecutivo no pisa lo que la cubicación fijó para el mismo mes", () => {
  // Caso real de octubre: el informe dejó Carpintería al 96,2 %.
  assert.equal(blockedByHigherPrioritySource({
    key: "constructionDisciplines.Carpintería.progress",
    incomingSource: informe, incomingCutoff: "2026-10-31",
    liveSource: cubicacion, liveCutoff: "2026-10-31",
  }), true);
});

test("un periodo nuevo sí entra aunque venga de una fuente de menos prioridad", () => {
  assert.equal(blockedByHigherPrioritySource({
    key: "buildings.3.progress",
    incomingSource: "Informe_Ejecutivo_ARAYA_Noviembre.pptx", incomingCutoff: "2026-11-30",
    liveSource: cubicacion, liveCutoff: "2026-10-31",
  }), false);
});

test("una fuente de más prioridad o igual siempre puede corregir", () => {
  assert.equal(blockedByHigherPrioritySource({
    key: "buildings.3.progress", incomingSource: cubicacion, incomingCutoff: "2026-10-31",
    liveSource: informe, liveCutoff: "2026-10-31",
  }), false);
  assert.equal(blockedByHigherPrioritySource({
    key: "buildings.3.progress", incomingSource: "Cubicacion_12_Araya_Oct_v2.xlsx", incomingCutoff: "2026-10-31",
    liveSource: cubicacion, liveCutoff: "2026-10-31",
  }), false);
});

test("las reglas sólo afectan al avance físico", () => {
  assert.equal(blockedByHigherPrioritySource({
    key: "safetyMetrics", incomingSource: informe, incomingCutoff: "2026-10-31",
    liveSource: cubicacion, liveCutoff: "2026-10-31",
  }), false);
  assert.equal(blockedByHigherPrioritySource({
    key: "monthlyPlan.16.reprogrammed", incomingSource: informe, incomingCutoff: "2026-10-31",
    liveSource: cubicacion, liveCutoff: "2026-10-31",
  }), false);
});

test("la publicación aparta el dato con un motivo que la verificación da por bueno", async () => {
  const route = await readFile("app/api/files/route.ts", "utf8");
  assert.match(route, /!lowerPriorityKeySet\.has\(update\.key\)/);
  assert.match(route, /una fuente con más prioridad ya fijó este dato/);
  const verification = await readFile("lib/upload-verification.ts", "utf8");
  assert.match(verification, /"una fuente con más prioridad ya fijó este dato"/);
});

test("el ejecutado de la Curva S lo manda el Excel de la curva; los edificios, la cubicación", () => {
  const curva = "Curva repogramada Araya.xlsx";
  const cubicacion = "Cubicacion_11_Araya_Oct.xlsx";
  const base = { liveCutoff: "2026-10-31", incomingCutoff: "2026-10-31" };
  assert.equal(blockedByHigherPrioritySource({ ...base, key: "monthlyPlan.16.actual", incomingSource: cubicacion, liveSource: curva }), true);
  assert.equal(blockedByHigherPrioritySource({ ...base, key: "projectSnapshot.overallProgress", incomingSource: cubicacion, liveSource: curva }), true);
  assert.equal(blockedByHigherPrioritySource({ ...base, key: "monthlyPlan.16.actual", incomingSource: curva, liveSource: cubicacion }), false);
  assert.ok(physicalProgressRank(curva, "monthlyPlan.16.actual") > physicalProgressRank(cubicacion, "monthlyPlan.16.actual"));
  assert.ok(physicalProgressRank(curva, "buildings.22.progress") < physicalProgressRank(cubicacion, "buildings.22.progress"));
});

test("la cubicación no fija el ejecutado de la Curva S ni en un mes nuevo; los edificios sí", () => {
  const cubicacion = "Cubicacion_12_Araya_Nov.xlsx";
  assert.equal(blockedByHigherPrioritySource({ key: "monthlyPlan.17.actual", incomingSource: cubicacion, incomingCutoff: "2026-11-30", liveSource: "01 GRAFICOS ARAYA FASE II COMPLETO MODIFICADO AGOSTO.xlsx", liveCutoff: "2026-08-31" }), true);
  assert.equal(blockedByHigherPrioritySource({ key: "projectSnapshot.overallProgress", incomingSource: cubicacion, incomingCutoff: "2026-11-30", liveSource: "Curva repogramada Araya.xlsx", liveCutoff: "2026-10-31" }), true);
  assert.equal(blockedByHigherPrioritySource({ key: "buildings.22.progress", incomingSource: cubicacion, incomingCutoff: "2026-11-30", liveSource: "Cubicacion_11_Araya_Oct.xlsx", liveCutoff: "2026-10-31" }), false);
  assert.equal(blockedByHigherPrioritySource({ key: "monthlyPlan.17.actual", incomingSource: "Curva reprogramada Araya Nov.xlsx", incomingCutoff: "2026-11-30", liveSource: "Curva repogramada Araya.xlsx", liveCutoff: "2026-10-31" }), false);
});

test("la prioridad sale del tipo detectado, no del nombre (renombrado neutro)", () => {
  // Cubicación renombrada: sigue mandando sobre el informe del mismo mes.
  assert.equal(physicalProgressRank("documento-noviembre.xlsx", "buildings.3.progress", ["cubicacion"]), 40);
  assert.equal(blockedByHigherPrioritySource({
    key: "buildings.3.progress",
    incomingSource: "documento-noviembre.pptx", incomingCutoff: "2026-11-30",
    incomingProfiles: ["informe-ejecutivo"],
    liveSource: "documento-octubre.xlsx", liveCutoff: "2026-11-30",
    liveProfiles: ["cubicacion"],
  }), true);
  // Y la cubicación renombrada sí corrige al informe publicado con su nombre.
  assert.equal(blockedByHigherPrioritySource({
    key: "buildings.3.progress",
    incomingSource: "documento-noviembre.xlsx", incomingCutoff: "2026-11-30",
    incomingProfiles: ["cubicacion"],
    liveSource: informe, liveCutoff: "2026-11-30",
  }), false);
  // El ejecutado de la curva renombrada manda (50); la cubicación renombrada
  // sigue sin poder fijarlo, tampoco en un mes nuevo.
  assert.equal(physicalProgressRank("documento.xlsx", "monthlyPlan.16.actual", ["curva-reprogramada"]), 50);
  assert.equal(blockedByHigherPrioritySource({
    key: "monthlyPlan.17.actual",
    incomingSource: "documento.xlsx", incomingCutoff: "2026-11-30",
    incomingProfiles: ["cubicacion"],
    liveSource: "Curva repogramada Araya.xlsx", liveCutoff: "2026-10-31",
  }), true);
});

test("multipropósito: cada clave lleva la prioridad de su tipo", () => {
  // Libro cubicación + curva: el ejecutado que salió de la curva entra;
  // el que saliera de la cubicación, no.
  const base = {
    key: "monthlyPlan.16.actual", incomingSource: "libro-mensual.xlsx",
    incomingCutoff: "2026-10-31", liveSource: "Curva repogramada Araya.xlsx", liveCutoff: "2026-10-31",
  };
  assert.equal(blockedByHigherPrioritySource({ ...base, incomingProfiles: ["curva-reprogramada"] }), false);
  assert.equal(blockedByHigherPrioritySource({ ...base, incomingProfiles: ["cubicacion"] }), true);
  // Edificios desde la parte de cubicación mandan sobre el informe; desde
  // la parte de informe, no pisan la cubicación ya publicada.
  const edificios = {
    key: "buildings.3.progress", incomingSource: "libro-mensual.xlsx",
    incomingCutoff: "2026-10-31", liveSource: cubicacion, liveCutoff: "2026-10-31",
  };
  assert.equal(blockedByHigherPrioritySource({ ...edificios, incomingProfiles: ["informe-ejecutivo"] }), true);
  assert.equal(blockedByHigherPrioritySource({ ...edificios, incomingProfiles: ["cubicacion"] }), false);
});

test("planificación y flujo por tipo detectado, con los rangos de siempre", () => {
  // Maestro renombrado conserva la línea base frente al informe.
  assert.equal(blockedByHigherPrioritySource({
    key: "monthlyPlan.16.planned",
    incomingSource: "documento.pptx", incomingCutoff: "2026-10-31",
    incomingProfiles: ["informe-ejecutivo"],
    liveSource: "documento.xlsx", liveCutoff: "2026-08-31",
    liveProfiles: ["excel-maestro"],
  }), true);
  // Flujo renombrado prevalece sobre el informe del mismo corte.
  assert.equal(blockedByHigherPrioritySource({
    key: "reprogrammedFlowMonths.10.currentDop",
    incomingSource: "documento.pptx", incomingCutoff: "2026-10-31",
    incomingProfiles: ["informe-ejecutivo"],
    liveSource: "documento.xlsx", liveCutoff: "2026-10-31",
    liveProfiles: ["flujo-reprogramado"],
  }), true);
  // Sin huella guardada (histórico), el nombre sigue decidiendo.
  assert.equal(physicalProgressRank(cubicacion, "buildings.3.progress", []), 40);
  assert.equal(physicalProgressRank("documento.xlsx", "buildings.3.progress", []), 0);
});
