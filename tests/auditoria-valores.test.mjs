import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  alcanceDisciplinasEdificios,
  alcanceDisciplinasPlanificacion,
  discrepanciaPresupuestoTipoA,
  incidenciasAvanceAntesDeInicio,
  kpiDisponibleFinanzas,
  mesDeEtiquetaCurva,
  paquetesConAvance,
  porcentajeTerminadas,
  saltosUnidadHorasSeguridad,
} from "../lib/auditoria-valores.ts";
import { alignUnitsWithBuildingProgress, unitOverallProgress } from "../lib/unit-progress.ts";

test("bloque 4: la media de apartamentos es el avance del edificio también al bajar", () => {
  // Caso auditado: edificio por debajo de sus apartamentos.
  const edificio = {
    progress: 41.39,
    units: Array.from({ length: 6 }, () => ({
      progress: 46.22,
      disciplines: [
        { id: "superestructura", name: "Superestructura", progress: 100, status: "integrado" },
        { id: "albanileria", name: "Albañilería", progress: 60, status: "integrado" },
        { id: "instalaciones", name: "Instalaciones", progress: 40, status: "integrado" },
        { id: "acabados", name: "Acabados", progress: 30, status: "integrado" },
      ],
    })),
  };
  alignUnitsWithBuildingProgress(edificio, []);
  const valores = edificio.units.map((unit) => unitOverallProgress(unit, []));
  const media = valores.reduce((suma, valor) => suma + valor, 0) / valores.length;
  assert.ok(Math.abs(media - 41.39) < 0.01, `media ${media}`);
  assert.equal(new Set(valores).size, 1, "los seis siguen idénticos: avance del conjunto");
});

test("bloque 4: las disciplinas declaran su alcance en cada pantalla", () => {
  assert.match(alcanceDisciplinasPlanificacion(77), /proyecto completo \(77 edificios\)/);
  assert.match(alcanceDisciplinasEdificios(26, 77), /26 edificios empezados de 77 totales/);
});

test("bloque 5: avance antes del inicio futuro es incidencia visible", () => {
  const incidencias = incidenciasAvanceAntesDeInicio(
    [
      { name: "Piezas sanitarias", progress: 1.85, start: "2027-01-18" },
      { name: "Mueble de cocina", progress: 3.7, start: "15/02/2027" },
      { name: "Estructura", progress: 80, start: "2026-01-10" },
      { name: "Sin avance", progress: 0, start: "2027-03-01" },
    ],
    "2026-12-13",
  );
  assert.deepEqual(incidencias.map((item) => item.nombre), ["Piezas sanitarias", "Mueble de cocina"]);
});

test("bloque 5: urbanismo 16 de 315 es 5,08 %, no 4 %", () => {
  assert.equal(porcentajeTerminadas(16, 315), 5.08);
  assert.equal(porcentajeTerminadas(16, 0), null);
});

test("bloque 5: los paquetes con avance se cuentan, no se escriben a fuego", () => {
  const paquetes = [{ progress: 55 }, { progress: 45 }, { progress: 26 }, { progress: 31 },
    { progress: 26 }, { progress: 4 }, { progress: 23 }, { progress: 0 }];
  assert.equal(paquetesConAvance(paquetes), 7);
});

test("bloque 5: salto de unidad en horas-persona de seguridad", () => {
  const serie = [
    { week: "S1", hoursWeek: 49 },
    { week: "S2", hoursWeek: 64 },
    { week: "S3", hoursWeek: 13800 },
    { week: "S4", hoursWeek: 14100 },
  ];
  const saltos = saltosUnidadHorasSeguridad(serie);
  assert.equal(saltos.length, 1);
  assert.equal(saltos[0].semana, "S3");
  assert.deepEqual(saltosUnidadHorasSeguridad([{ week: "S1", hoursWeek: 48 }, { week: "S2", hoursWeek: 52 }]), []);
});

test("bloque 5: etiquetas reales de la Curva S se interpretan como mes", () => {
  assert.equal(mesDeEtiquetaCurva("oct", "2026-12-13"), "2026-10");
  assert.equal(mesDeEtiquetaCurva("nov", "2026-12-13"), "2026-11");
  assert.equal(mesDeEtiquetaCurva("dic", "2027-01-15"), "2026-12");
  assert.equal(mesDeEtiquetaCurva("ene 27", "2026-12-13"), "2027-01");
  assert.equal(mesDeEtiquetaCurva("jun 25", "2026-12-13"), "2025-06");
  assert.equal(mesDeEtiquetaCurva("2026-10-01", "2026-12-13"), "2026-10");
  assert.equal(mesDeEtiquetaCurva("sin mes", "2026-12-13"), null);
});

test("bloque 5: tipo A discrepante y signo ponderado contrario se marcan", () => {
  const resultado = discrepanciaPresupuestoTipoA({
    actualizadoComparativo: 1000,
    actualizadoDesviacion: 995,
    variacionPorEdificio: 10,
    impactoPonderado: -25,
  });
  assert.equal(resultado.discrepa, true);
  assert.equal(resultado.signoPonderadoContrario, true);
  const conforme = discrepanciaPresupuestoTipoA({
    actualizadoComparativo: 1000,
    actualizadoDesviacion: 1000,
    variacionPorEdificio: 10,
    impactoPonderado: 25,
  });
  assert.equal(conforme.discrepa, false);
  assert.equal(conforme.signoPonderadoContrario, false);
});

test("bloque 6: sin comprometido el disponible es no disponible, nunca cero", () => {
  const resultado = kpiDisponibleFinanzas({
    presupuesto: { valor: 1000, corte: "2026-06-30" },
    ejecutado: { valor: 200, corte: "2026-06-30" },
    comprometido: { valor: null, corte: null },
    cxp: { valor: 50, corte: "2026-06-30" },
    anticipos: { valor: 25, corte: "2026-06-30" },
  });
  assert.equal(resultado.disponible, null);
  assert.match(resultado.motivo, /comprometido/);
});

test("bloque 6: con todos los componentes al mismo corte sí se calcula", () => {
  const resultado = kpiDisponibleFinanzas({
    presupuesto: { valor: 1000, corte: "2026-06-30" },
    ejecutado: { valor: 200, corte: "2026-06-30" },
    comprometido: { valor: 300, corte: "2026-06-15" },
    cxp: { valor: 50, corte: "30/06/2026" },
    anticipos: { valor: 25, corte: "2026-06" },
  });
  assert.equal(resultado.disponible, 425);
  assert.equal(resultado.corte, "2026-06");
});

test("bloque 6: cortes de meses distintos no se restan", () => {
  const resultado = kpiDisponibleFinanzas({
    presupuesto: { valor: 1000, corte: "2026-06-30" },
    ejecutado: { valor: 200, corte: "2026-07-31" },
    comprometido: { valor: 300, corte: "2026-06-30" },
    cxp: { valor: 50, corte: "2026-06-30" },
    anticipos: { valor: 25, corte: "2026-06-30" },
  });
  assert.equal(resultado.disponible, null);
  assert.match(resultado.motivo, /meses distintos/);
});

test("la interfaz declara conjunto, alcances e incidencias sin cifras a fuego", async () => {
  const [panel, gantt] = await Promise.all([
    readFile("app/dashboard-client.tsx", "utf8"),
    readFile("app/gantt-schedule-panel.tsx", "utf8"),
  ]);
  assert.match(panel, /NOTA_AVANCE_CONJUNTO_APARTAMENTOS/);
  assert.match(panel, /paquetesConAvance\(workPackages\)/);
  assert.doesNotMatch(panel, /detail="6 con avance registrado"/);
  assert.match(panel, /porcentajeTerminadas\(16, 315\)/);
  assert.doesNotMatch(panel, /value="4%"/);
  assert.doesNotMatch(panel, /consolidado de 18,28%/);
  assert.match(panel, /data-incidencia-horas-seguridad/);
  assert.match(panel, /data-discrepancia-tipo-a/);
  assert.match(panel, /eyebrow="Disponible"/);
  assert.match(gantt, /data-incidencia-avance-antes-de-inicio/);
});
