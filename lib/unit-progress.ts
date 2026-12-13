import type { Unit, UnitDiscipline } from "../app/demo-data";
import { currentPhaseName, weightedUnitProgress, type PhaseProgress } from "./progress-model.ts";

// Shared between the client dashboard (colors, labels) and the server-side
// spatial live-data materializer (the computed project-wide overallProgress),
// so both read the exact same per-apartment logic instead of drifting apart.

export const unitDisciplineConjunctoSource: Partial<Record<UnitDiscipline["id"], string>> = {
  albanileria: "Albañilería",
  instalaciones: "Inst. eléctricas, sanitarias y gas",
};

export function unitDisciplines(
  unit: Unit,
  constructionDisciplines: readonly { name: string; progress: number }[],
): UnitDiscipline[] {
  const base: UnitDiscipline[] = unit.disciplines?.length
    ? unit.disciplines
    : [
        { id: "superestructura", name: "Superestructura", progress: unit.progress, status: "integrado" },
        { id: "albanileria", name: "Albañilería", progress: null, status: "pendiente" },
        { id: "instalaciones", name: "Instalaciones", progress: null, status: "pendiente" },
        { id: "acabados", name: "Acabados", progress: null, status: "pendiente" },
      ];
  return base.map((discipline) => {
    if (discipline.progress !== null) return discipline;
    const conjuntoName = unitDisciplineConjunctoSource[discipline.id];
    const conjuntoMatch = conjuntoName
      ? constructionDisciplines.find((item) => item.name === conjuntoName)
      : undefined;
    if (!conjuntoMatch) return discipline;
    return { ...discipline, progress: conjuntoMatch.progress, status: "conjunto" };
  });
}

export function unitOverallProgress(
  unit: Unit,
  constructionDisciplines: readonly { name: string; progress: number }[],
): number {
  // Media ponderada por fase de obra, no media simple: unos acabados pendientes
  // pesan más que una estructura pendiente. El reparto vive en progress-model.
  const aligned = unit.alignedProgress;
  // Una sola fuente: si el apartamento está alineado con su edificio, ese es
  // su avance, suba o baje frente a la media de disciplinas. Antes sólo
  // contaba al alza y un edificio podía marcar menos que sus apartamentos.
  if (typeof aligned === "number" && Number.isFinite(aligned)) return aligned;
  return weightedUnitProgress(unitDisciplines(unit, constructionDisciplines));
}

/**
 * Lleva el avance de los apartamentos al del edificio, en ambos sentidos.
 *
 * Mismo dato, mismo valor: el avance del edificio lo manda la fuente vigente
 * (la cubicación tiene prioridad para el mismo corte) y el de cada
 * apartamento es derivado, sin medición individual. Antes la alineación
 * sólo subía: si las disciplinas del plan iban por delante de la
 * cubicación, el edificio marcaba un porcentaje y sus apartamentos otro
 * mayor en la pantalla siguiente. Ahora se escala cada apartamento en
 * proporción —conservando qué apartamentos van por delante, si los hay— de
 * modo que la media del edificio coincide con su avance también al bajar.
 * Si los seis apartamentos parten del mismo valor, siguen idénticos: es el
 * avance del conjunto, sin diferenciación individual.
 */
export function alignUnitsWithBuildingProgress(
  building: { progress?: number | null; units?: Unit[] },
  constructionDisciplines: readonly { name: string; progress: number }[],
) {
  const units = building.units?.filter(Boolean) ?? [];
  for (const unit of units) delete unit.alignedProgress;
  const target = building.progress;
  if (!units.length || typeof target !== "number" || !Number.isFinite(target) || target < 0 || target > 100) return 0;
  const weighted = units.map((unit) => weightedUnitProgress(unitDisciplines(unit, constructionDisciplines)));
  const average = weighted.reduce((sum, value) => sum + value, 0) / units.length;
  if (Math.abs(average - target) < 0.005) return 0;
  const factor = average > 0 ? target / average : 0;
  let ajustados = 0;
  units.forEach((unit, index) => {
    const value = Math.min(100, factor ? weighted[index] * factor : target);
    unit.alignedProgress = Math.round(value * 100) / 100;
    ajustados += 1;
  });
  return ajustados;
}

/**
 * Lleva a los apartamentos el avance por fase de su edificio.
 *
 * Los apartamentos guardan sus cuatro disciplinas y el plan de obra sólo mide
 * el edificio por fases, así que sin esto cada plan nuevo movía el edificio y
 * dejaba sus apartamentos (avance, color y estado) en el corte anterior. Son
 * acumulados: una disciplina sólo sube, de modo que un avance anotado a mano en
 * un apartamento y mayor que el del edificio se conserva. Muta las unidades
 * para que el cliente conserve las referencias que usa su sincronizador.
 */
export function syncUnitsWithBuildingPhases(building: {
  phases?: readonly PhaseProgress[];
  units?: Unit[];
}) {
  const phases = building.phases;
  if (!phases?.length || !building.units?.length) return 0;
  let actualizados = 0;
  for (const unit of building.units) {
    if (!unit?.disciplines?.length) continue;
    let subio = false;
    const disciplines = unit.disciplines.map((discipline) => {
      const phase = phases.find((item) => item.id === discipline.id);
      if (!phase || typeof phase.progress !== "number" || !Number.isFinite(phase.progress)) return discipline;
      if (discipline.progress !== null && discipline.progress >= phase.progress) return discipline;
      subio = true;
      return { ...discipline, progress: phase.progress, status: "integrado" as const };
    });
    if (!subio) continue;
    actualizados += 1;
    unit.disciplines = disciplines;
    unit.progress = weightedUnitProgress(disciplines);
    if (unit.status !== "bloqueada") {
      unit.status = unit.progress >= 100 ? "terminada" : unit.progress > 0 ? "en_curso" : "pendiente";
    }
    unit.phase = currentPhaseName([...phases]);
    unit.source = "Plan de obra Project · avance por fase del edificio";
  }
  return actualizados;
}
