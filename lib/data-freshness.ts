// Semáforo de frescura por indicador y etiquetas honestas de módulo.
//
// El Centro de Control se refresca en segundos, pero eso solo describe la
// velocidad del transporte: un KPI puede estar "en vivo" y referirse a un
// corte de hace dos meses porque nadie ha subido el Excel nuevo. Sin esta
// señal, la inmediatez de la interfaz sugiere una frescura que el dato no
// tiene. Aquí se calcula la edad real a partir de la procedencia que
// /api/live-data ya publica por clave.
//
// Se mide contra la fecha de corte del dato (a qué fecha se refiere), no
// contra la de publicación: si un archivo de junio se sube en agosto, el
// número sigue siendo de junio. Cuando no hay corte declarado se usa la
// fecha de actualización como aproximación, y queda señalado como tal.
//
// Reglas de honestidad (auditoría de datos, bloque de frescura):
// - La frescura de un KPI la gobierna su evidencia MÁS ANTIGUA, no la más
//   nueva: una subclave reciente (un edificio, una fila menor) no tiñe de
//   actual un indicador cuyo resto es de hace meses.
// - Solo una publicación de la raíz completa acredita cobertura completa.
//   Si solo hay subclaves, el resto procede de la base documental
//   integrada: la cobertura es parcial y nunca se marca «al día».
// - Sin procedencia alguna, el valor es base integrada/histórica y así se
//   dice en pantalla; no se esconde el aviso.

export type FreshnessLevel = "fresh" | "aging" | "stale" | "unknown";

export type ProvenanceEntry = {
  area?: string;
  cutoff?: string;
  revision?: number;
  sourceName?: string;
  updatedAt?: string;
  updatedByName?: string;
};

/**
 * Claves que alimentan un indicador. Cada elemento es un componente
 * necesario; un elemento que es a su vez una lista declara alternativas
 * para ese mismo componente en orden de precedencia (la primera raíz
 * publicada completa manda, p. ej. la Curva S sobre la foto del proyecto).
 */
export type FreshnessKeySpec = string | readonly string[];

export type FreshnessReading = {
  level: FreshnessLevel;
  ageDays: number | null;
  basis: "cutoff" | "updatedAt" | "none";
  /** Corte que gobierna la lectura (el más antiguo), ya formateado. */
  cutoff: string;
  /** Corte más reciente entre la evidencia, ya formateado. */
  newestCutoff: string;
  sourceName: string;
  updatedAt: string;
  label: string;
  /** complete: todas las raíces publicadas enteras; partial: mezcla con
   *  base integrada; none: sin procedencia viva. */
  coverage: "complete" | "partial" | "none";
  /** Componentes sin ninguna procedencia (proceden de la base integrada). */
  missingKeys: string[];
  /** Componentes con solo subclaves publicadas (resto de la base). */
  partialKeys: string[];
};

// El proyecto trabaja con cortes mensuales: por debajo de 35 días el dato
// pertenece al ciclo vigente; entre 35 y 70 se ha saltado un cierre; por
// encima, dos o más.
export const FRESH_MAX_DAYS = 35;
export const AGING_MAX_DAYS = 70;

const DAY_MS = 24 * 60 * 60 * 1000;

// Acepta ISO (2026-06-30, con o sin hora), el mes ISO (2026-06, se toma el
// día 1: sin día declarado no se presume el fin de mes), el formato español
// dd/mm/aaaa de varios cortes declarados y rangos «01/06/2026–30/06/2026»
// (manda el fin del rango).
export function parseCutoffDate(value: string): number | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  const spanishDates = [...text.matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)];
  if (spanishDates.length) {
    const [, day, month, year] = spanishDates[spanishDates.length - 1];
    const parsed = Date.parse(`${year}-${month}-${day}T00:00:00Z`);
    return Number.isNaN(parsed) ? null : parsed;
  }
  const isoMonth = /^(\d{4})-(\d{2})$/.exec(text);
  if (isoMonth) {
    const parsed = Date.parse(`${isoMonth[1]}-${isoMonth[2]}-01T00:00:00Z`);
    return Number.isNaN(parsed) ? null : parsed;
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : parsed;
}

/** «2026-10-31» → «31/10/2026»; «2026-10» → «10/2026»; dd/mm/aaaa se queda. */
export function formatCutoffDisplay(value: string): string {
  const text = (value ?? "").trim();
  if (!text) return "";
  const spanishDates = [...text.matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)];
  if (spanishDates.length) {
    const [, day, month, year] = spanishDates[spanishDates.length - 1];
    return `${day}/${month}/${year}`;
  }
  const isoMonth = /^(\d{4})-(\d{2})$/.exec(text);
  if (isoMonth) return `${isoMonth[2]}/${isoMonth[1]}`;
  const timestamp = parseCutoffDate(text);
  if (timestamp === null) return text;
  const date = new Date(timestamp);
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getUTCFullYear()}`;
}

export function ageDaysFor(timestamp: number, now: number = Date.now()): number {
  return Math.floor((now - timestamp) / DAY_MS);
}

export function describeAgeDays(ageDays: number): string {
  if (ageDays < 0) return "con corte futuro";
  if (ageDays === 0) return "de hoy";
  if (ageDays === 1) return "de hace 1 día";
  return `de hace ${ageDays} días`;
}

function levelForAge(ageDays: number): FreshnessLevel {
  if (ageDays <= FRESH_MAX_DAYS) return "fresh";
  if (ageDays <= AGING_MAX_DAYS) return "aging";
  return "stale";
}

type ComponentEvidence = {
  key: string;
  timestamp: number;
  entry: ProvenanceEntry;
  basis: "cutoff" | "updatedAt";
  complete: boolean;
};

function evidenceForEntry(key: string, entry: ProvenanceEntry | undefined, complete: boolean): ComponentEvidence | null {
  if (!entry) return null;
  const cutoffTime = parseCutoffDate(entry.cutoff ?? "");
  const updatedTime = parseCutoffDate(entry.updatedAt ?? "");
  const timestamp = cutoffTime ?? updatedTime;
  if (timestamp === null) return null;
  return { key, timestamp, entry, basis: cutoffTime === null ? "updatedAt" : "cutoff", complete };
}

// Resuelve un componente: primero cualquier alternativa publicada como raíz
// completa (en orden de precedencia); si ninguna, la primera alternativa
// con subclaves (cobertura parcial, evidencia = subclave más reciente de
// esa raíz: las series mensuales se leen por su último punto, pero el
// resto de la raíz sigue siendo base integrada).
function resolveComponent(
  provenance: Record<string, ProvenanceEntry>,
  spec: FreshnessKeySpec,
): ComponentEvidence | null {
  const alternatives = typeof spec === "string" ? [spec] : spec;
  for (const key of alternatives) {
    const exact = evidenceForEntry(key, provenance[key], true);
    if (exact) return exact;
  }
  for (const key of alternatives) {
    let newest: ComponentEvidence | null = null;
    for (const [candidateKey, entry] of Object.entries(provenance)) {
      if (!candidateKey.startsWith(`${key}.`)) continue;
      const evidence = evidenceForEntry(key, entry, false);
      if (evidence && (!newest || evidence.timestamp > newest.timestamp)) newest = evidence;
    }
    if (newest) return newest;
  }
  return null;
}

function describeReading(reading: Omit<FreshnessReading, "label">): string {
  if (reading.level === "unknown" || reading.ageDays === null) {
    return "Sin procedencia registrada: este valor procede de la base documental integrada (histórico/base, no actual).";
  }
  const origin = reading.basis === "cutoff"
    ? `corte ${reading.cutoff}`
    : `publicado el ${formatCutoffDisplay(reading.updatedAt)} (sin corte declarado)`;
  const verdict = reading.level === "fresh"
    ? "Dentro del ciclo mensual vigente."
    : reading.level === "aging"
      ? "Se ha saltado un cierre mensual: conviene pedir la actualización."
      : "Dos o más cierres sin actualizar: el valor puede no reflejar la obra actual.";
  const coverageNote = reading.coverage === "partial"
    ? ` Cobertura parcial: ${[
        ...reading.missingKeys.map((key) => `«${key}» procede de la base integrada sin procedencia viva`),
        ...reading.partialKeys.map((key) => `de «${key}» solo hay subclaves publicadas y el resto es base integrada`),
      ].join("; ")}. No se marca al día.`
    : "";
  return `Dato ${describeAgeDays(reading.ageDays)} · ${origin}. ${verdict}${coverageNote}`;
}

/**
 * Lee la frescura de un indicador a partir de los componentes que lo
 * alimentan. Gobierna la evidencia más antigua; la cobertura parcial
 * (componente ausente o solo con subclaves) impide el nivel «al día».
 */
export function readFreshness(
  provenance: Record<string, ProvenanceEntry>,
  keys: readonly FreshnessKeySpec[],
  now: number = Date.now(),
): FreshnessReading {
  const safeProvenance = provenance ?? {};
  const evidences: ComponentEvidence[] = [];
  const missingKeys: string[] = [];
  const partialKeys: string[] = [];

  for (const spec of keys) {
    const evidence = resolveComponent(safeProvenance, spec);
    if (!evidence) {
      missingKeys.push(typeof spec === "string" ? spec : spec[0]);
      continue;
    }
    evidences.push(evidence);
    if (!evidence.complete) partialKeys.push(evidence.key);
  }

  if (!evidences.length) {
    const reading = {
      level: "unknown" as const,
      ageDays: null,
      basis: "none" as const,
      cutoff: "",
      newestCutoff: "",
      sourceName: "",
      updatedAt: "",
      coverage: "none" as const,
      missingKeys,
      partialKeys,
    };
    return { ...reading, label: describeReading(reading) };
  }

  const governing = evidences.reduce((oldest, item) => (item.timestamp < oldest.timestamp ? item : oldest));
  const newest = evidences.reduce((latest, item) => (item.timestamp > latest.timestamp ? item : latest));
  const ageDays = ageDaysFor(governing.timestamp, now);
  const coverage = missingKeys.length || partialKeys.length ? "partial" as const : "complete" as const;
  let level = levelForAge(Math.max(0, ageDays));
  // Mezcla con base integrada: aunque la evidencia viva sea de hoy, el
  // indicador completo no está al día.
  if (coverage === "partial" && level === "fresh") level = "aging";

  const reading = {
    level,
    ageDays,
    basis: governing.basis,
    cutoff: formatCutoffDisplay(governing.entry.cutoff ?? "") || formatCutoffDisplay(governing.entry.updatedAt ?? ""),
    newestCutoff: formatCutoffDisplay(newest.entry.cutoff ?? "") || formatCutoffDisplay(newest.entry.updatedAt ?? ""),
    sourceName: governing.entry.sourceName ?? "",
    updatedAt: governing.entry.updatedAt ?? "",
    coverage,
    missingKeys,
    partialKeys,
  };
  return { ...reading, label: describeReading(reading) };
}

/**
 * Claves vivas que alimentan cada indicador del resumen. El semáforo solo se
 * muestra en los indicadores presentes aquí: preferimos no señalar nada antes
 * que atribuir a un KPI una procedencia que no es la suya. Cada lista es de
 * componentes necesarios; las sublistas son alternativas del mismo
 * componente en orden de precedencia.
 */
export const STAT_CARD_FRESHNESS_KEYS: Record<string, readonly FreshnessKeySpec[]> = {
  "Avance físico": [["monthlyPlan", "projectSnapshot"]],
  "Plan operativo": [["monthlyPlan", "projectSnapshot"]],
  "Edificios en marcha": ["buildings"],
  "Cronograma MPP": [["projectSnapshot", "workPackages"]],
  "Fin previsto": [["projectSnapshot", "workPackages"]],
  "Previsión final": [["projectSnapshot", "workPackages"]],
  "Paquetes": ["workPackages"],
  "Camino crítico": ["workPackages"],
  "Alcance residencial": ["buildings"],
  "Apartamentos integrados": ["buildings"],
  "Edificios relacionados": ["buildings"],
  "Reservas activas": ["juneReport"],
  "Fase I": ["juneReport"],
  "Fase II": ["juneReport"],
  "Cartera vencida": ["juneReport"],
  "Recaudo vs proyectado": ["juneReport"],
  "Medición físico-financiera": ["urbanismAreas"],
  "Mayor avance": ["urbanismReportAreas"],
  "Arranques demorados": ["delayedUrbanismStarts"],
  "Directorio validado": ["supplierDirectory"],
  "Relaciones con crédito": ["supplierDirectory"],
  "Plan de compras auditado": ["procurementPackages"],
  "Comparativos": ["supplierComparisons"],
  "Paquetes de compra": ["procurementPackages"],
  "Datos por completar": ["supplierDirectory"],
  "Facturas consolidadas": [["antonelyPayableInvoiceLines", "antonelyDetailTotals"]],
  "Mayor exposición": [["antonelyPayableVendorsAll", "antonelyPayableInvoiceLines"]],
  "CxP departamental": [["antonelyPayableCategories", "cxpCategories"]],
  "Presupuesto de control": ["juneReport"],
  "Coste acumulado": [["antonelyCostAccounts", "juneReport"]],
  "Cuentas por pagar": [["antonelyPayableCategories", "antonelyDetailTotals", "cxpAging"]],
  "Caja proyectada · dic": ["financialProjection"],
  "Fuentes visibles": ["dataSources"],
  "Alertas de calidad": ["juneDataQualityIssues"],
  "Corte declarado": ["dataSources"],
};

/** Texto corto y visible para un KPI que no está al día; null si está al día. */
export function freshnessWarningText(reading: FreshnessReading): string | null {
  if (reading.level === "fresh") return null;
  if (reading.level === "unknown" || reading.ageDays === null) {
    return "⚠ Base integrada · sin procedencia viva (histórico, no actual)";
  }
  const age = reading.ageDays < 0 ? "corte futuro" : `hace ${reading.ageDays} ${reading.ageDays === 1 ? "día" : "días"}`;
  const head = reading.level === "stale"
    ? "⚠ Desactualizado"
    : reading.coverage === "partial"
      ? "⚠ Cobertura parcial"
      : "⚠ Un cierre pendiente";
  const partial = reading.coverage === "partial" ? " · resto base integrada" : "";
  return `${head} · corte ${reading.cutoff} · ${age}${partial}`;
}

// ---------------------------------------------------------------------------
// Último dato real (cinta de sincronización)
// ---------------------------------------------------------------------------

export type LatestDataReading = {
  cutoff: string;
  ageDays: number;
  sourceName: string;
  /** «último dato 31/10/2026, hace 43 días» */
  label: string;
};

/**
 * El dato más reciente del panel según su corte (no según el refresco de
 * 5 s, que solo es transporte). Considera toda la procedencia publicada y
 * el último evento; devuelve null si aún no hay ningún dato vivo.
 */
export function latestDataReading(
  provenance: Record<string, ProvenanceEntry>,
  latestEvent?: { cutoff?: string; sourceName?: string } | null,
  now: number = Date.now(),
): LatestDataReading | null {
  let best: { timestamp: number; cutoff: string; sourceName: string } | null = null;
  const consider = (cutoff: string | undefined, sourceName: string | undefined) => {
    const timestamp = parseCutoffDate(cutoff ?? "");
    if (timestamp === null) return;
    if (!best || timestamp > best.timestamp) {
      best = { timestamp, cutoff: formatCutoffDisplay(cutoff ?? ""), sourceName: sourceName ?? "" };
    }
  };
  for (const entry of Object.values(provenance ?? {})) consider(entry?.cutoff, entry?.sourceName);
  consider(latestEvent?.cutoff, latestEvent?.sourceName);
  if (!best) return null;
  const found: { timestamp: number; cutoff: string; sourceName: string } = best;
  const ageDays = ageDaysFor(found.timestamp, now);
  const age = ageDays < 0
    ? "con corte futuro"
    : ageDays === 0
      ? "de hoy"
      : `hace ${ageDays} ${ageDays === 1 ? "día" : "días"}`;
  return {
    cutoff: found.cutoff,
    ageDays,
    sourceName: found.sourceName,
    label: `último dato ${found.cutoff}, ${age}`,
  };
}

// ---------------------------------------------------------------------------
// Etiquetas de módulo calculadas (DATOS VIVOS / PARCIAL / PREPARADO)
// ---------------------------------------------------------------------------

export type ModuleDeclaredStatus = "live" | "partial" | "ready" | "observed";
export type ModuleStatusTone = "live" | "partial" | "ready" | "observed";

export type ModuleStatusReading = {
  status: ModuleStatusTone;
  /** Etiqueta visible: «Datos vivos · corte …», «Parcial · …», «Preparado». */
  label: string;
  /** Explicación para la ficha del módulo. */
  detail: string;
  cutoff: string;
  ageDays: number | null;
  coverage: FreshnessReading["coverage"];
};

/**
 * Calcula la etiqueta de un módulo desde su procedencia y corte reales.
 * `declaredStatus` solo describe la estructura (si el módulo tiene campos
 * pendientes de construir: «ready»); nunca basta para decir «Datos vivos».
 * `sourceCutoffs` son los cortes de las fuentes de la base integrada
 * vinculadas: si no hay procedencia viva, se dice que es base y de cuándo.
 * Una clave «*» significa «cualquier dato vivo» (módulos del sistema).
 */
export function computeModuleStatus(input: {
  declaredStatus: ModuleDeclaredStatus;
  liveKeys: readonly FreshnessKeySpec[];
  provenance: Record<string, ProvenanceEntry>;
  sourceCutoffs?: readonly string[];
  now?: number;
}): ModuleStatusReading {
  const now = input.now ?? Date.now();
  const provenance = input.provenance ?? {};

  if (input.declaredStatus === "ready") {
    return {
      status: "ready",
      label: "Preparado",
      detail: "Estructura preparada: aún faltan campos por construir o por cargar; no se presenta como dato vivo.",
      cutoff: "",
      ageDays: null,
      coverage: "none",
    };
  }

  const wildcard = input.liveKeys.some((key) => key === "*");
  if (wildcard) {
    const latest = latestDataReading(provenance, null, now);
    if (latest) {
      return {
        status: latest.ageDays > AGING_MAX_DAYS ? "observed" : "live",
        label: `Datos vivos · ${latest.label}`,
        detail: `Función del sistema alimentada por las revisiones vivas publicadas (${latest.label}). El refresco de 5 s es solo transporte.`,
        cutoff: latest.cutoff,
        ageDays: latest.ageDays,
        coverage: "complete",
      };
    }
    return {
      status: "partial",
      label: "Parcial · sin datos vivos publicados",
      detail: "Todavía no hay ninguna revisión viva publicada: lo que se muestra procede de la base documental integrada.",
      cutoff: "",
      ageDays: null,
      coverage: "none",
    };
  }

  const reading = readFreshness(provenance, input.liveKeys, now);

  if (reading.coverage === "none") {
    // Sin procedencia viva: base integrada. Si las fuentes vinculadas
    // declaran corte, se muestra el más reciente de la base con su edad.
    const baseTimestamps = (input.sourceCutoffs ?? [])
      .map((cutoff) => ({ cutoff, timestamp: parseCutoffDate(cutoff) }))
      .filter((item): item is { cutoff: string; timestamp: number } => item.timestamp !== null)
      .sort((a, b) => b.timestamp - a.timestamp);
    const base = baseTimestamps[0];
    if (base) {
      const ageDays = ageDaysFor(base.timestamp, now);
      const cutoff = formatCutoffDisplay(base.cutoff);
      return {
        status: "partial",
        label: `Parcial · base integrada, corte ${cutoff}`,
        detail: `Sin procedencia viva registrada: este módulo se pinta desde la base documental integrada (corte ${cutoff}, ${describeAgeDays(ageDays)}). No es un dato actual hasta que se publique una carga nueva.`,
        cutoff,
        ageDays,
        coverage: "none",
      };
    }
    return {
      status: "partial",
      label: "Parcial · base integrada sin procedencia",
      detail: "Sin procedencia viva registrada: este módulo se pinta desde la base documental integrada, sin corte verificable. No se presenta como dato vivo.",
      cutoff: "",
      ageDays: null,
      coverage: "none",
    };
  }

  const age = reading.ageDays === null ? "" : `, ${describeAgeDays(reading.ageDays)}`;
  if (reading.coverage === "partial") {
    return {
      status: "partial",
      label: `Parcial · corte ${reading.cutoff}${age}`,
      detail: reading.label,
      cutoff: reading.cutoff,
      ageDays: reading.ageDays,
      coverage: reading.coverage,
    };
  }
  if (reading.level === "stale") {
    return {
      status: "observed",
      label: `Desactualizado · corte ${reading.cutoff}${age}`,
      detail: reading.label,
      cutoff: reading.cutoff,
      ageDays: reading.ageDays,
      coverage: reading.coverage,
    };
  }
  if (reading.level === "aging") {
    return {
      status: "partial",
      label: `Un cierre pendiente · corte ${reading.cutoff}${age}`,
      detail: reading.label,
      cutoff: reading.cutoff,
      ageDays: reading.ageDays,
      coverage: reading.coverage,
    };
  }
  // Completo y dentro del ciclo: si la estructura declaraba cobertura
  // parcial (campos pendientes), sigue siendo parcial aunque el dato sea
  // reciente.
  if (input.declaredStatus === "partial") {
    return {
      status: "partial",
      label: `Parcial · corte ${reading.cutoff}${age}`,
      detail: `${reading.label} La estructura del módulo aún tiene campos pendientes.`,
      cutoff: reading.cutoff,
      ageDays: reading.ageDays,
      coverage: reading.coverage,
    };
  }
  return {
    status: "live",
    label: `Datos vivos · corte ${reading.cutoff}${age}`,
    detail: reading.label,
    cutoff: reading.cutoff,
    ageDays: reading.ageDays,
    coverage: reading.coverage,
  };
}

// ---------------------------------------------------------------------------
// Cinta de sincronización y barra lateral
// ---------------------------------------------------------------------------

export type SyncStatus = "syncing" | "connected" | "error" | "offline";

export type SyncRibbonText = {
  headline: string;
  detail: string;
  lastDataLabel: string;
};

/**
 * Texto honesto de la cinta: el refresco de 5 s no implica datos nuevos,
 * así que se muestra la antigüedad del último dato por su corte. En error
 * o sin conexión nunca se afirma que los datos vivos están conectados.
 */
export function syncRibbonText(input: {
  status: SyncStatus;
  online: boolean;
  revision: number;
  provenance: Record<string, ProvenanceEntry>;
  latestEvent?: { cutoff?: string; sourceName?: string } | null;
  now?: number;
}): SyncRibbonText {
  const latest = latestDataReading(input.provenance, input.latestEvent, input.now);
  const lastDataLabel = latest
    ? `${latest.label}${latest.sourceName ? ` · ${latest.sourceName}` : ""}`
    : "sin datos vivos publicados: se muestra la base documental integrada";
  const version = input.revision ? `v${input.revision}` : "base integrada";
  if (!input.online || input.status === "offline") {
    return {
      headline: "Modo sin conexión · solo lectura",
      detail: `No hay conexión con los datos vivos. Se muestra la última copia (${version}); ${lastDataLabel}.`,
      lastDataLabel,
    };
  }
  if (input.status === "error") {
    return {
      headline: "Sin sincronizar · datos vivos no conectados",
      detail: `La última revisión no se pudo aplicar; se muestra ${version} y se reintenta cada 5 s. ${lastDataLabel}.`,
      lastDataLabel,
    };
  }
  if (input.status === "syncing") {
    return {
      headline: "Sincronizando datos…",
      detail: `Todavía no se ha aplicado la primera revisión viva; se muestra la base consolidada. ${lastDataLabel}.`,
      lastDataLabel,
    };
  }
  return {
    headline: "Centro de Control sincronizado",
    detail: `Revisión ${version} aplicada. El refresco de 5 s solo comprueba si hay revisión nueva; no implica datos nuevos: ${lastDataLabel}.`,
    lastDataLabel,
  };
}

/** Etiqueta de la barra lateral según el estado real de conexión. */
export function sidebarSyncLabel(input: {
  status: SyncStatus;
  online: boolean;
  revision: number;
  provenance: Record<string, ProvenanceEntry>;
  latestEvent?: { cutoff?: string; sourceName?: string } | null;
  now?: number;
}): { title: string; detail: string } {
  const latest = latestDataReading(input.provenance, input.latestEvent, input.now);
  const lastData = latest ? latest.label : "sin datos vivos publicados";
  const version = input.revision ? `versión ${input.revision}` : "base integrada";
  if (!input.online || input.status === "offline") {
    return {
      title: "Sin conexión · datos vivos no conectados",
      detail: `Solo lectura sobre la última copia (${version}) · ${lastData}`,
    };
  }
  if (input.status === "error") {
    return {
      title: "Sin sincronizar · datos vivos no conectados",
      detail: `Se muestra ${version} · reintentando cada 5 s · ${lastData}`,
    };
  }
  if (input.status === "syncing") {
    return {
      title: "Conectando con los datos vivos…",
      detail: `Se muestra la base consolidada · ${lastData}`,
    };
  }
  return {
    title: "Datos vivos conectados",
    detail: `Versión ${input.revision || "base"} · refresco cada 5 s · ${lastData}`,
  };
}

// ---------------------------------------------------------------------------
// Avisos concretos: conversión de moneda y agente IA
// ---------------------------------------------------------------------------

/** Aviso si un corte fijo (p. ej. el tipo de cambio) ha quedado viejo. */
export function staleCutoffWarning(
  label: string,
  cutoff: string,
  now: number = Date.now(),
): string | null {
  const timestamp = parseCutoffDate(cutoff);
  if (timestamp === null) return `⚠ ${label}: sin corte registrado; no se puede verificar su antigüedad.`;
  const ageDays = ageDaysFor(timestamp, now);
  if (ageDays <= FRESH_MAX_DAYS) return null;
  return `⚠ ${label} desactualizado: corte ${formatCutoffDisplay(cutoff)}, ${describeAgeDays(ageDays)}. Puede no reflejar el valor actual.`;
}

export const AGENT_BASE_FALLBACK_WARNING =
  "⚠ Aviso: no se pudieron leer los datos vivos, así que esta respuesta procede de la base documental integrada (histórica). Las cifras pueden no reflejar el estado actual de la obra.";

export const AGENT_NO_LIVE_DATA_WARNING =
  "⚠ Aviso: todavía no hay datos vivos publicados, así que esta respuesta procede de la base documental integrada (histórica). Las cifras pueden no reflejar el estado actual de la obra.";

/** Antepone el aviso de base integrada si la respuesta no lo lleva ya. */
export function ensureAgentBaseWarning(answer: string, warning: string | null): string {
  if (!warning) return answer;
  if (answer.includes(warning)) return answer;
  return `${warning}\n\n${answer}`;
}
