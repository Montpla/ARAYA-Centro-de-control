/**
 * Validaciones de «mismo dato, mismo valor» (auditoría de datos, bloques 4-6).
 *
 * Funciones puras y sin importes en los textos que devuelven: sólo
 * porcentajes, conteos, fechas y motivos. Ninguna corrige una cifra de obra
 * o de finanzas sin fuente; cuando el dato no permite concluir, lo marca
 * como incidencia o como «no disponible» con su motivo.
 */

/** Texto único para el avance de apartamentos derivados del edificio. */
export const NOTA_AVANCE_CONJUNTO_APARTAMENTOS =
  "Avance del conjunto (el del edificio): los apartamentos de un mismo edificio muestran el mismo porcentaje, sin diferenciación individual medida apartamento a apartamento.";

/** Paquetes del cronograma con avance registrado (> 0 %), contados en vivo. */
export function paquetesConAvance(
  paquetes: readonly { progress?: unknown }[],
): number {
  return paquetes.filter(
    (paquete) =>
      typeof paquete?.progress === "number" &&
      Number.isFinite(paquete.progress) &&
      paquete.progress > 0,
  ).length;
}

/**
 * Porcentaje de actividades terminadas, calculado de su numerador y su
 * denominador. Devuelve null si el denominador no es válido: nunca un cero
 * inventado.
 */
export function porcentajeTerminadas(
  terminadas: number,
  total: number,
): number | null {
  if (!Number.isFinite(terminadas) || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  return Math.round((terminadas / total) * 10_000) / 100;
}

/** Fecha ISO (AAAA-MM-DD) o española (DD/MM/AAAA) a clave comparable. */
export function claveFecha(valor: unknown): string | null {
  const texto = String(valor ?? "").trim();
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const es = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (es) {
    return `${es[3]}-${es[2].padStart(2, "0")}-${es[1].padStart(2, "0")}`;
  }
  return null;
}

export type TareaCronograma = {
  name?: unknown;
  progress?: unknown;
  start?: unknown;
  code?: unknown;
};

export type IncidenciaAvanceAntesDeInicio = {
  nombre: string;
  avance: number;
  inicio: string;
  corte: string;
};

/**
 * Tareas con avance declarado antes de su fecha de inicio vigente, según el
 * corte del propio cronograma. Es una incidencia visible, no una corrección:
 * puede ser un adelanto real mal fechado o un avance mal asignado, y eso lo
 * decide la fuente, no el panel.
 */
export function incidenciasAvanceAntesDeInicio(
  tareas: readonly TareaCronograma[],
  corte: unknown,
): IncidenciaAvanceAntesDeInicio[] {
  const claveCorte = claveFecha(corte);
  if (!claveCorte) return [];
  const incidencias: IncidenciaAvanceAntesDeInicio[] = [];
  for (const tarea of tareas) {
    const avance =
      typeof tarea?.progress === "number" && Number.isFinite(tarea.progress)
        ? tarea.progress
        : null;
    const inicio = claveFecha(tarea?.start);
    if (avance === null || avance <= 0 || !inicio || inicio <= claveCorte) {
      continue;
    }
    incidencias.push({
      nombre: String(tarea?.name ?? tarea?.code ?? "Tarea sin nombre"),
      avance,
      inicio: String(tarea?.start),
      corte: String(corte),
    });
  }
  return incidencias;
}

export type SemanaSeguridad = {
  week?: unknown;
  cutoff?: unknown;
  hoursWeek?: unknown;
  hoursCumulative?: unknown;
};

export type SaltoUnidadHoras = {
  semana: string;
  anterior: number;
  actual: number;
  factor: number;
};

/**
 * Salto de unidad en las horas-persona semanales de seguridad: la serie pasa
 * de decenas de horas semanales a miles de un corte al siguiente, lo que
 * indica un cambio de unidad (horas por persona frente a horas-persona del
 * conjunto), no un crecimiento real. Se detecta y se marca; la cifra no se
 * corrige sin fuente que declare la unidad de cada semana.
 *
 * Umbral: factor >= 20 frente a la semana anterior válida. Un crecimiento
 * real de plantilla no multiplica por veinte las horas en una semana.
 */
export function saltosUnidadHorasSeguridad(
  serie: readonly SemanaSeguridad[],
): SaltoUnidadHoras[] {
  const saltos: SaltoUnidadHoras[] = [];
  let anterior: number | null = null;
  for (const semana of serie) {
    const horas =
      typeof semana?.hoursWeek === "number" &&
      Number.isFinite(semana.hoursWeek) &&
      semana.hoursWeek > 0
        ? semana.hoursWeek
        : null;
    if (horas === null) continue;
    if (anterior !== null && horas / anterior >= 20) {
      saltos.push({
        semana: String(semana?.week ?? semana?.cutoff ?? "semana sin etiqueta"),
        anterior,
        actual: horas,
        factor: Math.round((horas / anterior) * 10) / 10,
      });
    }
    anterior = horas;
  }
  return saltos;
}

const MESES_ES: Record<string, number> = {
  ene: 1, enero: 1,
  feb: 2, febrero: 2,
  mar: 3, marzo: 3,
  abr: 4, abril: 4,
  may: 5, mayo: 5,
  jun: 6, junio: 6,
  jul: 7, julio: 7,
  ago: 8, agosto: 8,
  sep: 9, sept: 9, septiembre: 9, setiembre: 9,
  oct: 10, octubre: 10,
  nov: 11, noviembre: 11,
  dic: 12, diciembre: 12,
};

/**
 * Mes de una etiqueta real de la Curva S («oct», «nov», «ene 27», «jun 25»,
 * «octubre 2026», «2026-10») como clave AAAA-MM. Sin año explícito se toma
 * el año del corte si el mes no supera al del corte, y el año anterior si lo
 * supera (el último punto ejecutado no puede ser de un mes futuro: «dic» con
 * corte en enero es diciembre del año anterior). Devuelve null si la
 * etiqueta no se reconoce.
 */
export function mesDeEtiquetaCurva(
  etiqueta: unknown,
  corte: unknown,
): string | null {
  const texto = String(etiqueta ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  if (!texto) return null;
  const iso = texto.match(/^(\d{4})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const corteClave = claveFecha(corte) ?? String(corte ?? "").slice(0, 7);
  const corteMatch = corteClave.match(/^(\d{4})-(\d{2})/);
  const palabras = texto.split(/[^a-z0-9]+/).filter(Boolean);
  let mes: number | null = null;
  let ano: number | null = null;
  for (const palabra of palabras) {
    if (mes === null && MESES_ES[palabra]) mes = MESES_ES[palabra];
    else if (/^\d{4}$/.test(palabra)) ano = Number(palabra);
    else if (/^\d{2}$/.test(palabra)) ano = 2000 + Number(palabra);
  }
  if (mes === null) return null;
  if (ano === null) {
    if (!corteMatch) return null;
    const anoCorte = Number(corteMatch[1]);
    const mesCorte = Number(corteMatch[2]);
    ano = mes <= mesCorte ? anoCorte : anoCorte - 1;
  }
  return `${ano}-${String(mes).padStart(2, "0")}`;
}

export type DiscrepanciaTipoA = {
  /** Los dos documentos no dan el mismo presupuesto actualizado. */
  discrepa: boolean;
  /** Diferencia relativa entre ambos actualizados, en %. */
  diferenciaRelativaPct: number | null;
  /** La variación por edificio y el impacto ponderado tienen signos opuestos. */
  signoPonderadoContrario: boolean;
};

/**
 * Presupuesto tipo A en dos documentos de la misma pantalla (comparativo y
 * desviación mensual): si el actualizado por edificio difiere entre ambos,
 * es una discrepancia que se marca, no una cifra que se unifica a mano. El
 * impacto ponderado puede tener signo contrario a la variación por edificio
 * porque pondera cada partida por los edificios a los que se aplica; eso se
 * explica, no se «corrige».
 */
export function discrepanciaPresupuestoTipoA(entrada: {
  actualizadoComparativo: number;
  actualizadoDesviacion: number;
  variacionPorEdificio: number;
  impactoPonderado: number;
}): DiscrepanciaTipoA {
  const { actualizadoComparativo, actualizadoDesviacion } = entrada;
  const base = Math.max(
    Math.abs(actualizadoComparativo),
    Math.abs(actualizadoDesviacion),
  );
  const diferenciaRelativaPct =
    Number.isFinite(actualizadoComparativo) &&
    Number.isFinite(actualizadoDesviacion) &&
    base > 0
      ? Math.round(
          (Math.abs(actualizadoComparativo - actualizadoDesviacion) / base) *
            10_000,
        ) / 100
      : null;
  return {
    // Por debajo de una centésima de punto relativo es redondeo de lectura.
    discrepa: diferenciaRelativaPct !== null && diferenciaRelativaPct > 0.01,
    diferenciaRelativaPct,
    signoPonderadoContrario:
      Number.isFinite(entrada.variacionPorEdificio) &&
      Number.isFinite(entrada.impactoPonderado) &&
      entrada.variacionPorEdificio !== 0 &&
      entrada.impactoPonderado !== 0 &&
      Math.sign(entrada.variacionPorEdificio) !==
        Math.sign(entrada.impactoPonderado),
  };
}

export type ComponenteFinanciero = {
  /** Importe en la moneda de control, o null si la fuente no lo trae. */
  valor: number | null;
  /** Corte del componente (AAAA-MM-DD o AAAA-MM), o null si no consta. */
  corte: string | null;
};

export type KpiDisponible = {
  /** Disponible calculado, o null si falta un componente o los cortes difieren. */
  disponible: number | null;
  /** Componentes que faltan, por su nombre visible. */
  faltan: string[];
  /** Motivo cuando no se puede calcular; cadena vacía si se calculó. */
  motivo: string;
  /** Corte común usado, cuando se calculó. */
  corte: string | null;
};

const COMPONENTES_DISPONIBLE = [
  ["presupuesto", "presupuesto"],
  ["ejecutado", "ejecutado"],
  ["comprometido", "comprometido (contratos y órdenes aún no ejecutados)"],
  ["cxp", "cuentas por pagar"],
  ["anticipos", "anticipos pendientes de amortizar"],
] as const;

/**
 * KPI comprometido/disponible de Finanzas:
 *   disponible = presupuesto − ejecutado − comprometido − CxP − anticipos
 *
 * «Comprometido» debe venir definido por la fuente como lo contratado u
 * ordenado que aún no es ejecutado ni cuenta por pagar; si la fuente no lo
 * separa, no se puede deducir de CxP o anticipos sin riesgo de restar dos
 * veces lo mismo. Por eso, si falta cualquier componente, o los cortes no
 * coinciden en el mismo mes, el resultado es «no disponible» con su motivo,
 * nunca un cero inventado ni una resta parcial presentada como disponible.
 */
export function kpiDisponibleFinanzas(entrada: {
  presupuesto: ComponenteFinanciero;
  ejecutado: ComponenteFinanciero;
  comprometido: ComponenteFinanciero;
  cxp: ComponenteFinanciero;
  anticipos: ComponenteFinanciero;
}): KpiDisponible {
  const faltan: string[] = [];
  const cortes = new Set<string>();
  for (const [clave, nombre] of COMPONENTES_DISPONIBLE) {
    const componente = entrada[clave];
    if (
      !componente ||
      typeof componente.valor !== "number" ||
      !Number.isFinite(componente.valor)
    ) {
      faltan.push(nombre);
      continue;
    }
    const corte = claveFecha(componente.corte) ?? componente.corte;
    if (!corte || !/^\d{4}-\d{2}/.test(corte)) {
      faltan.push(`${nombre} (sin corte declarado)`);
      continue;
    }
    cortes.add(corte.slice(0, 7));
  }
  if (faltan.length) {
    return {
      disponible: null,
      faltan,
      motivo: `Falta ${faltan.join(", ")}: sin ese componente no se puede calcular el disponible sin inventarlo.`,
      corte: null,
    };
  }
  if (cortes.size > 1) {
    return {
      disponible: null,
      faltan: [],
      motivo: `Los componentes tienen cortes de meses distintos (${[...cortes].sort().join(", ")}): restarlos mezclaría fotos de meses diferentes.`,
      corte: null,
    };
  }
  const disponible =
    entrada.presupuesto.valor! -
    entrada.ejecutado.valor! -
    entrada.comprometido.valor! -
    entrada.cxp.valor! -
    entrada.anticipos.valor!;
  return {
    disponible,
    faltan: [],
    motivo: "",
    corte: [...cortes][0],
  };
}

/**
 * Alcance declarado de las disciplinas en cada pantalla. Planificación lee
 * los paquetes del cronograma Project (proyecto completo) y Edificios los
 * oficios de la cubicación (edificios empezados/integrados): son el mismo
 * nombre con denominadores distintos, así que cada pantalla declara el suyo
 * en vez de fingir que son la misma cifra.
 */
export function alcanceDisciplinasPlanificacion(totalEdificios: number): string {
  return `Paquetes del cronograma Project · alcance: proyecto completo (${totalEdificios} edificios). No es el mismo denominador que los oficios de cubicación de Edificios.`;
}

export function alcanceDisciplinasEdificios(
  empezados: number,
  totalEdificios: number,
): string {
  return `Oficios de la cubicación · alcance: ${empezados} edificios empezados de ${totalEdificios} totales. No es el mismo denominador que los paquetes del cronograma de Planificación.`;
}
