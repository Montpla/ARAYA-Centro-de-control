import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  deviationDaysBetween,
  isDayMonthTransposition,
  reconcileTimelineWithProjectFinish,
  reconcileWorkPackagesWithProjectFinish,
  resolveProjectFinish,
} from "../lib/project-finish.ts";
import {
  buildUnifiedReconciliations,
  redactQualityIssuesForNonFinance,
  summarizeReconciliations,
} from "../lib/conciliaciones.ts";
import { financialAuditIncidents } from "../lib/automation-audit-finance.ts";
import { projectSnapshot, timeline, workPackages } from "../app/demo-data.ts";
import { juneDataQualityIssues } from "../app/june-report-data.ts";
import { procurementQualityIssues } from "../app/procurement-data.ts";
import { reprogrammedFlowQualityIssues } from "../app/reprogrammed-flow-data.ts";
import { fiduciaryStatementQualityIssues } from "../app/fiduciary-statements-data.ts";

// Bloque 2 — Fecha de fin. El síntoma de la auditoría: fin previsto
// 06/07/2027 con «+3 días» frente a base 31/05/2027, y Cronología /
// paquete Remates con 07/06/2027 «+7 días».

test("la desviación se calcula desde base y prevista, nunca a mano", () => {
  assert.equal(deviationDaysBetween("31/05/2027", "06/07/2027"), 36);
  assert.equal(deviationDaysBetween("31/05/2027", "07/06/2027"), 7);
  assert.equal(deviationDaysBetween("2027-05-31", "2027-07-06"), 36);
  assert.equal(deviationDaysBetween("31/05/2027", "31/05/2027"), 0);
  assert.equal(deviationDaysBetween("31/05/2027", "24/05/2027"), -7);
  assert.equal(deviationDaysBetween("31/02/2027", "06/07/2027"), null);
  assert.equal(deviationDaysBetween("31/05/2027", "Pendiente de programar"), null);
});

test("el fin vivo 06/07/2027 ya no puede mostrar «+3 días»", () => {
  const finish = resolveProjectFinish({
    forecastFinish: "2027-07-06",
    baselineFinish: "31/05/2027",
    deviationDays: 3,
  });
  assert.equal(finish.forecastFinish, "06/07/2027");
  assert.equal(finish.baselineFinish, "31/05/2027");
  assert.equal(finish.deviationDays, 36);
  assert.equal(finish.deviationCalculated, true);
});

test("07/06 frente a 06/07 es transposición día/mes; otra diferencia no", () => {
  assert.equal(isDayMonthTransposition("07/06/2027", "06/07/2027"), true);
  assert.equal(isDayMonthTransposition("07/06/2027", "2027-07-06"), true);
  assert.equal(isDayMonthTransposition("07/06/2027", "14/06/2027"), false);
  assert.equal(isDayMonthTransposition("07/06/2027", "07/06/2027"), false);
  assert.equal(isDayMonthTransposition("31/05/2027", "06/07/2027"), false);
});

test("el paquete Remates y la cronología siguen a la fecha viva única", () => {
  const project = {
    forecastFinish: "2027-07-06",
    baselineFinish: "31/05/2027",
    deviationDays: 3,
  };
  const packages = reconcileWorkPackagesWithProjectFinish(workPackages, project);
  const remates = packages.find((item) => /remates/i.test(item.name));
  assert.equal(remates.finish, "06/07/2027");
  assert.equal(remates.baselineFinish, "31/05/2027");
  assert.equal(remates.deviationDays, 36);
  // El resto de paquetes conserva su fin y recalcula su desviación.
  for (const item of packages) {
    assert.equal(
      item.deviationDays,
      deviationDaysBetween(item.baselineFinish, item.finish),
      `${item.name}: desviación no calculada desde sus fechas`,
    );
  }

  const events = reconcileTimelineWithProjectFinish(timeline, project);
  const forecast = events.find((event) => event.id === "evt-forecast");
  const baseline = events.find((event) => event.id === "evt-baseline");
  assert.equal(forecast.date, "06 jul");
  assert.equal(forecast.time, "2027");
  assert.match(forecast.detail, /06\/07\/2027 \(\+36 días/);
  assert.equal(baseline.date, "31 may");
  assert.match(baseline.detail, /36 días naturales después/);
  // Los eventos históricos no se reescriben.
  const historical = events.find((event) => event.id === "evt-mpp-save");
  assert.equal(historical.date, "14 jul");
});

test("con el fin de la base integrada todo sigue en 07/06/2027 y +7", () => {
  const finish = resolveProjectFinish(projectSnapshot);
  assert.equal(finish.forecastFinish, "07/06/2027");
  assert.equal(finish.deviationDays, 7);
  const packages = reconcileWorkPackagesWithProjectFinish(workPackages, projectSnapshot);
  const remates = packages.find((item) => /remates/i.test(item.name));
  assert.equal(remates.finish, "07/06/2027");
  assert.equal(remates.deviationDays, 7);
});

test("el paquete final sigue a la fecha viva aunque se mueva otra vez", () => {
  const packages = reconcileWorkPackagesWithProjectFinish(
    [
      { name: "Remates y limpieza", finish: "14/06/2027", baselineFinish: "31/05/2027", deviationDays: 99 },
      { name: "Pintura", finish: "27/05/2027", baselineFinish: "20/05/2027", deviationDays: 99 },
    ],
    { forecastFinish: "06/07/2027", baselineFinish: "31/05/2027", deviationDays: 3 },
  );
  assert.equal(packages[0].finish, "06/07/2027");
  assert.equal(packages[0].deviationDays, 36);
  // Un paquete que no cierra el cronograma conserva su fin.
  assert.equal(packages[1].finish, "27/05/2027");
  assert.equal(packages[1].deviationDays, 7);
});

// Bloque 3 — Conciliaciones unificadas. Antes: Resumen 10, Finanzas 13,
// Sala operativa 23, Centro de datos 23 sin lista.

const lists = {
  june: juneDataQualityIssues,
  procurement: procurementQualityIssues,
  reprogrammedFlow: reprogrammedFlowQualityIssues,
  fiduciary: fiduciaryStatementQualityIssues,
};

test("una sola lista: 23 con permiso financiero, sin resolver ninguna", () => {
  const unified = buildUnifiedReconciliations(lists, true);
  assert.equal(unified.length, 23);
  assert.equal(summarizeReconciliations(unified).total, 23);
  // Las 13 de Finanzas (junio + fiduciaria) siguen visibles, tal cual.
  const titles = unified.map((item) => item.title);
  for (const issue of [...juneDataQualityIssues, ...fiduciaryStatementQualityIssues]) {
    assert.ok(titles.includes(issue.title), `falta «${issue.title}»`);
    const item = unified.find((candidate) => candidate.title === issue.title);
    assert.equal(item.detail, issue.detail);
  }
  // Ids estables y únicos.
  assert.equal(new Set(unified.map((item) => item.id)).size, unified.length);
});

test("sin permiso financiero: mismo contador que Sala operativa, detalle redactado", () => {
  const unified = buildUnifiedReconciliations(lists, false);
  // Sin el grupo fiduciario: 10 + 5 + 5.
  assert.equal(unified.length, 20);
  for (const item of unified) {
    assert.doesNotMatch(item.detail, /RD\$|DOP|USD/, `detalle económico visible en «${item.title}»`);
  }
  assert.ok(unified.some((item) => item.restricted));
  assert.ok(unified.every((item) => item.group !== "fiduciary"));
});

test("el bootstrap redactado compone la misma lista que el servidor", () => {
  const fromBootstrap = buildUnifiedReconciliations(
    {
      june: redactQualityIssuesForNonFinance(juneDataQualityIssues),
      procurement: redactQualityIssuesForNonFinance(procurementQualityIssues),
      reprogrammedFlow: redactQualityIssuesForNonFinance(reprogrammedFlowQualityIssues),
      fiduciary: [],
    },
    false,
  );
  const fromServer = buildUnifiedReconciliations(lists, false);
  assert.deepEqual(fromBootstrap, fromServer);
});

test("la Sala operativa compone desde la lista única y la fecha calculada", async () => {
  const controlRoom = await readFile("lib/control-room.ts", "utf8");
  assert.match(controlRoom, /buildUnifiedReconciliations\(qualityLists, canAccessFinance\)/);
  assert.match(controlRoom, /forecastDeviationDays: finish\.deviationDays/);
  assert.doesNotMatch(controlRoom, /forecastDeviationDays: currentProject\.deviationDays/);
  // Y la composición que usa es la probada arriba: 23 y +36 en el síntoma.
  assert.equal(buildUnifiedReconciliations(lists, true).length, 23);
  assert.equal(resolveProjectFinish({
    forecastFinish: "2027-07-06",
    baselineFinish: "31/05/2027",
    deviationDays: 3,
  }).deviationDays, 36);
});

test("las pantallas leen la lista única, no subconjuntos propios", async () => {
  const [dashboard, panel] = await Promise.all([
    readFile("app/dashboard-client.tsx", "utf8"),
    readFile("app/control-room-panel.tsx", "utf8"),
  ]);
  // Resumen, Finanzas y Centro de datos componen desde el mismo sitio.
  assert.match(dashboard, /unifiedReconciliations\(canAccessFinance\)\.length\} conciliaciones abiertas/);
  assert.match(dashboard, /return unifiedReconciliations\(true\);/);
  assert.match(dashboard, /const visibleIssues = unifiedReconciliations\(canAccessFinance\);/);
  assert.doesNotMatch(dashboard, /\$\{juneDataQualityIssues\.length\} conciliaciones abiertas/);
  assert.doesNotMatch(dashboard, /\[\.\.\.juneDataQualityIssues, \.\.\.fiduciaryStatementQualityIssues\]/);
  // La bandeja y la Sala rotulan los archivos como archivos.
  assert.match(dashboard, /Archivos observados · \{observed\}/);
  assert.match(panel, /Conciliaciones abiertas/);
  assert.match(panel, /Archivos por validar/);
  assert.match(panel, /Discrepancias documentales/);
});

// Bloque 3 — Auditoría nocturna: un descuadre «warning» crea incidencia.

test("un descuadre financiero warning crea incidencia nocturna", () => {
  // Los descuadres aritméticos producen «warning», no «blocked»
  // (arithmeticCheck en lib/financial-governance.ts, probado en
  // tests/financial-governance.test.mjs). Ese warning tiene que crear
  // incidencia: antes la auditoría nocturna lo filtraba fuera.
  const incidents = financialAuditIncidents({
    checks: [
      {
        id: "fiduciary-balance-equation",
        label: "Ecuación del balance fiduciario",
        status: "warning",
        message: "El activo no coincide con pasivo más patrimonio neto.",
      },
      {
        id: "fiduciary-equity-rollforward",
        label: "Composición del patrimonio fiduciario",
        status: "passed",
        message: "cuadrado",
      },
    ],
    groupKey: "file-1::2026-06-30",
    sourceFileId: "file-1",
  });
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].severity, "medium");
  assert.equal(incidents[0].area, "finanzas");
  assert.equal(
    incidents[0].fingerprint,
    "audit:finance:fiduciary-balance-equation:file-1::2026-06-30",
  );
});

test("controles cuadrados no crean incidencia y blocked sería crítica", () => {
  const incidents = financialAuditIncidents({
    checks: [
      { id: "a", label: "A", status: "passed", message: "cuadrado" },
      { id: "b", label: "B", status: "blocked", message: "bloqueado" },
      { id: "c", label: "C", status: "warning", message: "descuadre" },
    ],
    groupKey: "grupo",
  });
  assert.deepEqual(
    incidents.map((item) => [item.fingerprint, item.severity]),
    [
      ["audit:finance:b:grupo", "critical"],
      ["audit:finance:c:grupo", "medium"],
    ],
  );
});

test("la auditoría nocturna ya no filtra sólo blocked", async () => {
  const center = await readFile("lib/automation-center.ts", "utf8");
  assert.match(center, /financialAuditIncidents\(\{/);
  assert.doesNotMatch(center, /check\.status === "blocked"/);
  assert.match(center, /const status = candidates\.length \? "observed" : "passed";/);
});
