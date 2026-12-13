import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { liveJuneReportFinance, livePayablesReconciliation } from "../lib/live-derivations.ts";
import { applyLiveValuesToTargets, synchronizeLiveRootInPlace } from "../lib/live-data.ts";

// El panel enlaza raíces entre sí (projectSnapshot.buildings = buildings). Con
// cada sondeo de 5 s, restaurar el resumen desde su copia base pisaba los
// edificios con los valores de Project: el edificio 75 volvía al 0 % aunque la
// cubicación de octubre dijera 33,60 %.
test("una raíz enlazada dentro de otra conserva sus datos vivos en cada ciclo", () => {
  const buildings = [{ id: "edificio-3", progress: 60.3 }, { id: "edificio-75", progress: 0 }];
  const urbanismAreas = [{ id: "urban-general", progress: 10 }];
  const projectSnapshot = { overallProgress: 22.71, buildings: structuredClone(buildings), urbanismAreas: structuredClone(urbanismAreas) };
  const synchronize = () => {
    projectSnapshot.buildings = buildings;
    projectSnapshot.urbanismAreas = urbanismAreas;
  };
  const values = { "buildings.1.progress": 33.6, "urbanismAreas.0.progress": 31.89, "projectSnapshot.overallProgress": 32.06 };
  for (let ciclo = 1; ciclo <= 3; ciclo += 1) {
    applyLiveValuesToTargets(values, { buildings, urbanismAreas, projectSnapshot }, synchronize);
    assert.equal(buildings[1].progress, 33.6, `ciclo ${ciclo}: el edificio 75 vuelve al valor base`);
    assert.equal(urbanismAreas[0].progress, 31.89, `ciclo ${ciclo}: urbanismo vuelve al valor base`);
    assert.equal(projectSnapshot.overallProgress, 32.06);
    assert.equal(projectSnapshot.buildings, buildings, "el resumen sigue enlazado a la misma lista");
  }
});

// Las raíces derivadas (juneReport, payablesReconciliation…) se
// resincronizaban reasignando la variable del panel a un objeto nuevo,
// mientras liveDataTargets conservaba la referencia capturada en el
// arranque. Desde la primera derivación, destino y variable eran objetos
// distintos: los valores vivos de los campos hermanos no derivados
// entraban en el destino y la interfaz seguía enseñando el objeto
// derivado, congelado. La sincronización in situ conserva la identidad.
function escenarioRaicesDerivadas() {
  // Variables que lee la interfaz, como las de módulo en dashboard-client.
  const juneReport = {
    cutoff: "30/06/2026",
    finance: {
      cxpDop: 0,
      advancesPendingDop: 0,
      projectedCashDecemberDop: 0,
      assetsDop: 0,
      liabilitiesDop: 0,
      equityDop: 0,
      liquidityDop: 0,
      clientDepositsDop: 0,
      budgetDop: 100,
      executedDop: 0,
      juneExecutedDop: 0,
      remainingDop: 100,
    },
  };
  const payablesReconciliation = [
    { source: "Relación consolidada", amount: 0, role: "Control vigente" },
    { source: "Balance contable", amount: 15, role: "Mayor contable" },
    { source: "Archivo Antonely", amount: 0, role: "Detalle departamental" },
  ];
  const antonelyDetailTotals = { payablesTotalDop: 20, advancePendingDop: 5 };
  // Orden real del panel: primero se capturan los destinos en
  // liveDataTargets y después la primera pintura ya deriva sobre ellos.
  const targets = { juneReport, payablesReconciliation, antonelyDetailTotals };
  let fallarAlDerivar = false;
  const synchronize = () => {
    synchronizeLiveRootInPlace(
      juneReport,
      liveJuneReportFinance(juneReport, antonelyDetailTotals, [], [], [{ june: 10, cumulative: 40 }]),
    );
    synchronizeLiveRootInPlace(
      payablesReconciliation,
      livePayablesReconciliation(payablesReconciliation, antonelyDetailTotals.payablesTotalDop),
    );
    if (fallarAlDerivar) throw new Error("derivación rota de prueba");
  };
  synchronize();
  return {
    juneReport,
    payablesReconciliation,
    antonelyDetailTotals,
    targets,
    synchronize,
    setFallarAlDerivar(valor) {
      fallarAlDerivar = valor;
    },
  };
}

test("una raíz derivada in situ sigue siendo el destino capturado y recibe sus campos hermanos", () => {
  const { juneReport, payablesReconciliation, targets, synchronize } = escenarioRaicesDerivadas();

  // Primera pintura: derivado ya aplicado sobre el mismo objeto.
  assert.equal(targets.juneReport, juneReport);
  assert.equal(targets.payablesReconciliation, payablesReconciliation);
  assert.equal(juneReport.finance.cxpDop, 20);
  assert.equal(juneReport.finance.remainingDop, 60);
  assert.deepEqual(payablesReconciliation.map((row) => row.amount), [20, 15, 20]);

  const valores = {
    // Campos hermanos no derivados: deben llegar a la variable de la UI.
    "juneReport.cutoff": "31/07/2026",
    "juneReport.finance.budgetDop": 200,
    "payablesReconciliation.1.amount": 17,
    // Campos derivados publicados también en vivo: la derivación manda.
    "juneReport.finance.cxpDop": 999,
    "payablesReconciliation.0.amount": 999,
    // La fuente de la derivación también se mueve en el mismo ciclo.
    "antonelyDetailTotals.payablesTotalDop": 30,
    "antonelyDetailTotals.advancePendingDop": 7,
  };
  applyLiveValuesToTargets(valores, targets, synchronize);

  assert.equal(targets.juneReport, juneReport, "destino y variable UI deben seguir siendo el mismo objeto");
  assert.equal(targets.payablesReconciliation, payablesReconciliation);
  assert.equal(juneReport.cutoff, "31/07/2026", "el campo hermano llega a la interfaz");
  assert.equal(juneReport.finance.budgetDop, 200);
  assert.equal(juneReport.finance.cxpDop, 30, "el campo derivado se recalcula, no queda el 999 publicado");
  assert.equal(juneReport.finance.advancesPendingDop, 7);
  assert.equal(juneReport.finance.remainingDop, 160, "remaining se recalcula con el presupuesto hermano nuevo");
  assert.deepEqual(
    payablesReconciliation.map((row) => row.amount),
    [30, 17, 30],
    "la fila hermana llega y las derivadas se recalculan",
  );

  // Segundo ciclo con los mismos valores: sin deriva ni composición.
  const trasPrimerCiclo = structuredClone({ juneReport, payablesReconciliation });
  applyLiveValuesToTargets(valores, targets, synchronize);
  assert.deepEqual({ juneReport, payablesReconciliation }, trasPrimerCiclo);
  assert.equal(targets.juneReport, juneReport);

  // Retirar los valores vivos revierte a la línea base derivada inicial.
  applyLiveValuesToTargets({}, targets, synchronize);
  assert.equal(juneReport.cutoff, "30/06/2026");
  assert.equal(juneReport.finance.budgetDop, 100);
  assert.equal(juneReport.finance.cxpDop, 20);
  assert.equal(juneReport.finance.remainingDop, 60);
  assert.deepEqual(payablesReconciliation.map((row) => row.amount), [20, 15, 20]);
  assert.equal(targets.juneReport, juneReport);
  assert.equal(targets.payablesReconciliation, payablesReconciliation);
});

test("una sincronización que lanza deja el objeto de la interfaz como estaba", () => {
  const escenario = escenarioRaicesDerivadas();
  const { juneReport, payablesReconciliation, antonelyDetailTotals, targets, synchronize } = escenario;
  applyLiveValuesToTargets(
    { "juneReport.cutoff": "31/07/2026", "antonelyDetailTotals.payablesTotalDop": 30 },
    targets,
    synchronize,
  );
  const antes = structuredClone({ juneReport, payablesReconciliation, antonelyDetailTotals });
  const financeAntes = juneReport.finance;

  escenario.setFallarAlDerivar(true);
  assert.throws(
    () => applyLiveValuesToTargets(
      { "juneReport.cutoff": "31/08/2026", "antonelyDetailTotals.payablesTotalDop": 99 },
      targets,
      synchronize,
    ),
    /derivación rota de prueba/,
  );

  assert.deepEqual(
    { juneReport, payablesReconciliation, antonelyDetailTotals },
    antes,
    "ninguna raíz puede quedar aplicada a medias tras el fallo",
  );
  assert.equal(targets.juneReport, juneReport);
  assert.equal(juneReport.finance, financeAntes, "ni siquiera el objeto anidado cambia de identidad");
});

test("synchronizeLiveRootInPlace conserva la identidad y retira claves obsoletas", () => {
  const objeto = { vigente: 1, obsoleta: 2 };
  synchronizeLiveRootInPlace(objeto, { vigente: 3 });
  assert.deepEqual(objeto, { vigente: 3 });

  const lista = [{ source: "A", amount: 1 }, { source: "B", amount: 2 }];
  const filaA = lista[0];
  synchronizeLiveRootInPlace(lista, [{ source: "A", amount: 5 }]);
  assert.equal(lista.length, 1);
  assert.equal(lista[0], filaA, "la fila que queda sigue siendo la misma");
  assert.equal(lista[0].amount, 5);
});

// Guarda de texto: las cinco raíces derivadas no pueden volver a
// reasignarse dentro de synchronizeDerivedDashboardState. La excepción
// deliberada es dataAuthorityMatrix, que no es un destino de
// liveDataTargets y cuyo computedView lee la variable en cada acceso.
test("ninguna de las cinco raíces derivadas se reasigna en synchronizeDerivedDashboardState", async () => {
  const dashboard = await readFile("app/dashboard-client.tsx", "utf8");
  const syncFunction = dashboard.match(/function synchronizeDerivedDashboardState\(\) \{[\s\S]*?\r?\n\}\r?\n/)?.[0] ?? "";
  assert.ok(syncFunction.length > 0, "no se pudo extraer synchronizeDerivedDashboardState");

  for (const root of [
    "fiduciaryStatementSummary",
    "fiduciaryManagementReconciliation",
    "juneReport",
    "payablesReconciliation",
    "reprogrammedFlowQualityIssues",
  ]) {
    assert.doesNotMatch(
      syncFunction,
      new RegExp(`^\\s*${root}\\s*=(?!=)`, "m"),
      `${root} debe sincronizarse in situ, no reasignarse: la reasignación lo separa del destino capturado`,
    );
    assert.match(
      syncFunction,
      new RegExp(`synchronizeLiveRootInPlace\\(\\s*\\n?\\s*${root},`),
      `${root} debe pasar por synchronizeLiveRootInPlace`,
    );
  }
  assert.match(
    syncFunction,
    /dataAuthorityMatrix = liveDataAuthorityMatrix\(/,
    "dataAuthorityMatrix conserva su reasignación deliberada",
  );
});
