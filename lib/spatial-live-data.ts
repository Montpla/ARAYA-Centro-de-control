import {
  buildings as baselineBuildings,
  monthlyPlan as baselineMonthlyPlan,
  projectSnapshot,
  urbanismAreas as baselineUrbanismAreas,
} from "../app/demo-data";
import {
  constructionDisciplines as baselineConstructionDisciplines,
  urbanismReportAreas as baselineUrbanismReportAreas,
} from "../app/june-report-data";
import {
  LiveDataMap,
  compactLiveEntities,
  materializeLiveRoot,
} from "./live-data";
import {
  activeBuildingsProgress,
  projectDateForDisplay,
} from "./progress-model";
import { anchorDeclaredCutoff, applyProvisionalActual, clearTrailingMonthlyActualPlaceholders, currentPlannedProgress } from "./monthly-plan";
import { deriveUrbanismMapAreas, reconcileGeneralUrbanism } from "./urbanism-map-progress";
import { alignUnitsWithBuildingProgress, syncUnitsWithBuildingPhases, unitOverallProgress } from "./unit-progress";
import {
  reconcileTimelineWithProjectFinish,
  reconcileWorkPackagesWithProjectFinish,
  resolveProjectFinish,
} from "./project-finish";

export function materializeSpatialLiveData(values: LiveDataMap) {
  const buildings = compactLiveEntities(
    materializeLiveRoot("buildings", baselineBuildings, values),
  ).map((building) => {
    const materialized = {
      ...building,
      forecastFinish: projectDateForDisplay(building.forecastFinish),
      units: compactLiveEntities(building.units).map((unit) => ({ ...unit })),
    };
    syncUnitsWithBuildingPhases(materialized);
    return materialized;
  });
  const spatialUrbanismAreas = compactLiveEntities(
    materializeLiveRoot("urbanismAreas", baselineUrbanismAreas, values),
  );
  const urbanismReportBaseline = baselineUrbanismReportAreas.map((area) => ({ ...area }));
  const urbanismReportAreas = compactLiveEntities(
    materializeLiveRoot("urbanismReportAreas", urbanismReportBaseline, values),
  );
  const snapshot = materializeLiveRoot("projectSnapshot", projectSnapshot, values);
  // Una sola fecha de fin y desviación calculada desde la base
  // (lib/project-finish.ts): el número de días guardado a mano ya no
  // puede contradecir a las fechas que lo acompañan.
  const finish = resolveProjectFinish(snapshot);
  const urbanismAreas = reconcileGeneralUrbanism(
    deriveUrbanismMapAreas(spatialUrbanismAreas, urbanismReportAreas),
    snapshot.urbanismProgress,
  );
  const monthlyPlan = materializeLiveRoot("monthlyPlan", baselineMonthlyPlan, values);
  clearTrailingMonthlyActualPlaceholders(monthlyPlan);
  anchorDeclaredCutoff(monthlyPlan, snapshot);
  applyProvisionalActual(monthlyPlan);
  const unitCount = buildings.reduce((total, building) => total + building.units.length, 0);
  const constructionDisciplines = materializeLiveRoot(
    "constructionDisciplines",
    baselineConstructionDisciplines,
    values,
  );
  // El avance físico por apartamento (promedio de las 4 disciplinas de cada
  // unidad) se conserva como métrica de apoyo, pero ya no manda sobre el
  // avance físico global: el equipo de obra lleva su control real en el
  // Excel maestro (Curva S / plan operativo), así que es el último
  // "Ejecutado Real" que ese Excel declare el que decide overallProgress.
  for (const building of buildings) alignUnitsWithBuildingProgress(building, constructionDisciplines);
  const allUnits = buildings.flatMap((building) => building.units);
  const apartmentAverageProgress = allUnits.length
    ? allUnits.reduce((sum, unit) => sum + unitOverallProgress(unit, constructionDisciplines), 0) / allUnits.length
    : snapshot.apartmentAverageProgress;
  let cutoffIndex = -1;
  for (let index = 0; index < monthlyPlan.length; index += 1) {
    if (monthlyPlan[index].actual !== null) cutoffIndex = index;
  }
  // El avance físico global procede del último "Ejecutado Real" publicado en
  // la Curva S; si todavía no existe ese corte, cae al valor declarado por el
  // Informe Ejecutivo. El promedio de edificios es una métrica de apoyo y no
  // puede sustituir un KPI ponderado por el monto total de obra.
  const cutoffEntry = cutoffIndex >= 0 ? monthlyPlan[cutoffIndex] : null;
  const overallProgress = cutoffEntry?.actual ?? snapshot.overallProgress;
  const plannedProgress = cutoffEntry ? currentPlannedProgress(cutoffEntry) : snapshot.plannedProgress;
  const deviationPoints = Math.round((overallProgress - plannedProgress) * 100) / 100;
  // Ritmo de los edificios ya en marcha, aparte del global (que reparte entre
  // los 26). Se recalcula solo con cada cambio de edificio.
  const activeProgress = activeBuildingsProgress(buildings) ?? overallProgress;
  // Urbanismo general es un KPI consolidado y ponderado. Vialidad, paisajismo
  // y el resto son desgloses: no se promedian con él porque alteraría el total.
  const generalUrbanism = urbanismAreas.find((area) => area.id === "urban-general");
  const urbanismProgress = generalUrbanism?.progress ?? snapshot.urbanismProgress;
  const urbanismPlanned = generalUrbanism?.planned ?? snapshot.urbanismPlanned;

  return {
    buildings,
    urbanismAreas,
    monthlyPlan,
    projectSnapshot: {
      ...snapshot,
      forecastFinish: finish.forecastFinish,
      baselineFinish: finish.baselineFinish,
      deviationDays: finish.deviationDays,
      workPackages: reconcileWorkPackagesWithProjectFinish(
        snapshot.workPackages ?? [],
        snapshot,
      ),
      timeline: reconcileTimelineWithProjectFinish(snapshot.timeline ?? [], snapshot),
      overallProgress,
      activeBuildingsProgress: activeProgress,
      urbanismProgress,
      urbanismPlanned,
      plannedProgress,
      apartmentAverageProgress,
      deviationPoints,
      buildings,
      urbanismAreas,
      buildingCount: buildings.length,
      unitCount,
      buildingsPendingIntegration: Math.max(
        0,
        snapshot.masterPlanBuildingCount - buildings.length,
      ),
    },
  };
}
