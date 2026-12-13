import {
  Building,
  UrbanismArea,
  buildings,
  monthlyPlan,
  projectSnapshot,
  urbanismAreas,
  workPackages,
} from "../app/demo-data";
import {
  constructionDisciplines,
  cxpAging,
  delayedUrbanismStarts,
  juneDataQualityIssues,
  juneReport,
  managementActions,
  payablesReconciliation,
  permits,
  safetyMetrics,
  salesLocations,
  salesModels,
  structuralDelay,
  urbanismReportAreas,
} from "../app/june-report-data";
import { antonelyDetailTotals } from "../app/antonely-finance-data";
import { currentPlannedProgress } from "./monthly-plan";
import { procurementQualityIssues } from "../app/procurement-data";
import { reprogrammedFlowQualityIssues } from "../app/reprogrammed-flow-data";
import { fiduciaryStatementQualityIssues, fiduciaryStatementSummary } from "../app/fiduciary-statements-data";
import {
  buildUnifiedReconciliations,
  summarizeReconciliations,
  type ReconciliationLists,
} from "./conciliaciones";
import {
  reconcileWorkPackagesWithProjectFinish,
  resolveProjectFinish,
} from "./project-finish";

export const CONTROL_ROOM_VERSION = "araya-control-room-v1";

type ProjectControlSnapshot = typeof projectSnapshot;
type MonthlyPlan = typeof monthlyPlan;
type JuneReport = typeof juneReport;

export type ControlFinding = ReturnType<typeof buildUnifiedReconciliations>[number];

function validCoordinate(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function buildingHasValidCoordinates(building: Building) {
  const coordinates = building.mapCoordinates;
  return Boolean(
    coordinates &&
      validCoordinate(coordinates.visual.x) &&
      validCoordinate(coordinates.visual.y) &&
      validCoordinate(coordinates.technical.x) &&
      validCoordinate(coordinates.technical.y),
  );
}

function urbanismHasValidCoordinates(area: UrbanismArea) {
  const coordinates = area.mapCoordinates;
  return Boolean(
    coordinates &&
      validCoordinate(coordinates.visual.x) &&
      validCoordinate(coordinates.visual.y) &&
      validCoordinate(coordinates.technical.x) &&
      validCoordinate(coordinates.technical.y),
  );
}

export function buildControlRoomBaseline(
  canAccessFinance: boolean,
  currentProject: ProjectControlSnapshot = projectSnapshot,
  currentPlan: MonthlyPlan = monthlyPlan,
  // Listas de conciliaciones ya materializadas en vivo por quien llama;
  // sin ellas se usa la base integrada. La composición es la única de
  // lib/conciliaciones.ts, la misma que pintan Resumen, Finanzas y
  // Centro de datos: un solo contador y una sola lista.
  qualityLists: ReconciliationLists = {
    june: juneDataQualityIssues,
    procurement: procurementQualityIssues,
    reprogrammedFlow: reprogrammedFlowQualityIssues,
    fiduciary: fiduciaryStatementQualityIssues,
  },
) {
  const currentBuildings = (currentProject.buildings ?? buildings) as Building[];
  const currentUrbanism = (currentProject.urbanismAreas ?? urbanismAreas) as UrbanismArea[];
  const finish = resolveProjectFinish(currentProject);
  const currentPackages = reconcileWorkPackagesWithProjectFinish(
    currentProject.workPackages ?? workPackages,
    currentProject,
  );
  const mappedBuildings = currentBuildings.filter(buildingHasValidCoordinates);
  const mappedUrbanism = currentUrbanism.filter(urbanismHasValidCoordinates);
  const units = currentBuildings.flatMap((building) => building.units);
  const unitCodes = units.map((unit) => unit.code);
  const duplicateUnitCodes = [...new Set(unitCodes.filter((code, index) => unitCodes.indexOf(code) !== index))];
  const unitsWithAllDisciplines = units.filter(
    (unit) =>
      unit.disciplines?.length === 4 &&
      unit.disciplines.every((discipline) => discipline.progress !== null),
  ).length;
  const unitsWithResponsible = units.filter((unit) => Boolean(unit.responsible?.trim())).length;
  const unitsWithOpenIssues = units.filter((unit) =>
    unit.issues?.some((issue) => issue.status === "abierta"),
  ).length;
  const lastActual = [...currentPlan].reverse().find((point) => point.actual !== null) ?? null;
  const delayedPackages = currentPackages.filter((item) => item.deviationDays > 0);
  const criticalPackages = currentPackages.filter((item) => item.critical);
  const maxDeviationDays = delayedPackages.reduce(
    (maximum, item) => Math.max(maximum, item.deviationDays),
    0,
  );

  const reconciliations = buildUnifiedReconciliations(qualityLists, canAccessFinance);

  return {
    version: CONTROL_ROOM_VERSION,
    cutoff: currentProject.declaredCutoff,
    spatial: {
      masterPlanBuildings: currentProject.masterPlanBuildingCount,
      integratedBuildings: currentBuildings.length,
      pendingBuildings: Math.max(0, currentProject.masterPlanBuildingCount - currentBuildings.length),
      mappedBuildings: mappedBuildings.length,
      invalidBuildingCoordinates: currentBuildings.length - mappedBuildings.length,
      apartments: units.length,
      duplicateApartmentCodes: duplicateUnitCodes,
      apartmentsWithAllDisciplines: unitsWithAllDisciplines,
      apartmentsWithResponsible: unitsWithResponsible,
      apartmentsWithOpenIssues: unitsWithOpenIssues,
      urbanismAreas: currentUrbanism.length,
      mappedUrbanismAreas: mappedUrbanism.length,
      pendingUrbanismFields: currentUrbanism.reduce(
        (total, area) => total + area.pendingFields.length,
        0,
      ),
    },
    planning: {
      physicalActual: currentProject.overallProgress,
      kpiPlan: currentProject.plannedProgress,
      kpiDeviationPoints: currentProject.deviationPoints,
      // Plan vigente de la curva en el corte (el reprogramado si ese mes lo
      // tiene): es el que debe coincidir con kpiPlan. El Plan Operativo
      // original del mismo mes va aparte.
      curvePlanAtCutoff: lastActual ? currentPlannedProgress(lastActual) : null,
      curveOperativePlanAtCutoff: lastActual?.planned ?? null,
      curveActualAtCutoff: lastActual?.actual ?? null,
      // true si ese ejecutado es la estimación provisional con la cubicación.
      curveActualProvisional: lastActual?.actualProvisional === true,
      curveCutoffLabel: lastActual?.month ?? "",
      // Serie completa para las identidades de coherencia (monotonía y
      // rango); las etiquetas reales son «oct», «nov», «ene 27»…
      curveSeries: currentPlan.map((point) => ({
        month: point.month,
        actual: point.actual,
        planned: currentPlannedProgress(point),
      })),

      baselineFinish: finish.baselineFinish,
      forecastFinish: finish.forecastFinish,
      // Calculada desde base y prevista, nunca el número guardado a mano.
      forecastDeviationDays: finish.deviationDays,
      delayedPackages: delayedPackages.length,
      criticalPackages: criticalPackages.length,
      maxPackageDeviationDays: maxDeviationDays,
    },
    reconciliations,
    reconciliationSummary: summarizeReconciliations(reconciliations),
  };
}

export function buildReportSnapshot(
  canAccessFinance: boolean,
  currentProject: ProjectControlSnapshot,
  currentPlan: MonthlyPlan,
  liveRevision: number,
  currentJuneReport: JuneReport = juneReport,
  live: {
    cxpAging?: typeof cxpAging;
    payablesReconciliation?: readonly (typeof payablesReconciliation)[number][];
    fiduciaryBalance?: typeof fiduciaryStatementSummary.balance;
    antonelyDetailTotals?: typeof antonelyDetailTotals;
    salesModels?: typeof salesModels;
    salesLocations?: typeof salesLocations;
    qualityLists?: ReconciliationLists;
  } = {},
) {
  const baseline = buildControlRoomBaseline(
    canAccessFinance,
    currentProject,
    currentPlan,
    live.qualityLists,
  );
  return {
    version: CONTROL_ROOM_VERSION,
    generatedAt: new Date().toISOString(),
    liveRevision,
    cutoff: currentProject.declaredCutoff,
    executive: {
      physicalActual: currentProject.overallProgress,
      kpiPlan: currentProject.plannedProgress,
      deviationPoints: currentProject.deviationPoints,
      baselineFinish: baseline.planning.baselineFinish,
      forecastFinish: baseline.planning.forecastFinish,
      forecastDeviationDays: baseline.planning.forecastDeviationDays,
      integratedBuildings: currentProject.buildingCount,
      apartments: currentProject.unitCount,
      urbanismActual: currentProject.urbanismProgress,
      urbanismPlan: currentProject.urbanismPlanned,
    },
    monthlyPlan: currentPlan,
    production: {
      constructionDisciplines,
      structuralDelay,
      urbanismReportAreas,
      delayedUrbanismStarts,
      workPackages: reconcileWorkPackagesWithProjectFinish(
        currentProject.workPackages ?? workPackages,
        currentProject,
      ),
    },
    commercial: canAccessFinance ? {
      sales: currentJuneReport.sales,
      collections: currentJuneReport.collections,
      salesModels: live.salesModels ?? salesModels,
      salesLocations: live.salesLocations ?? salesLocations,
    } : null,
    finance: canAccessFinance ? {
      ...currentJuneReport.finance,
      cxpAging: live.cxpAging ?? cxpAging,
      payablesReconciliation: live.payablesReconciliation ?? payablesReconciliation,
      fiduciaryBalance: live.fiduciaryBalance ?? fiduciaryStatementSummary.balance,
      advancesGrantedDop: (live.antonelyDetailTotals ?? antonelyDetailTotals).advanceGrantedDop,
      advancesCount: (live.antonelyDetailTotals ?? antonelyDetailTotals).advanceCount,
    } : null,
    safety: {
      metrics: safetyMetrics,
      permits,
    },
    managementActions,
    spatial: baseline.spatial,
    planning: baseline.planning,
    reconciliationSummary: baseline.reconciliationSummary,
    financeIncluded: canAccessFinance,
    rule:
      "Instantánea inmutable del último corte validado. No interpola avances entre fechas ni sustituye las fuentes.",
  };
}
