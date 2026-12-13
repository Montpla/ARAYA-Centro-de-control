/**
 * Conciliaciones abiertas: una sola lista y un solo contador.
 *
 * Auditoría 13/12/2026 (bloque 3): cada pantalla contaba un subconjunto
 * distinto de las mismas observaciones y ninguna lo decía:
 *
 * - Resumen alertaba «10 conciliaciones abiertas» (sólo las de junio).
 * - Finanzas listaba 13 (junio + fiduciaria).
 * - Sala operativa mostraba 23 observaciones (junio + compras + flujo
 *   reprogramado + fiduciaria), junto a «discrepancias 0 / por validar
 *   0», que cuentan archivos y propuestas, no conciliaciones.
 * - Centro de datos marcaba 23 «alertas de calidad» sin listarlas,
 *   junto a una bandeja con 0 archivos observados.
 *
 * Este módulo es el único sitio que compone la lista. Todas las
 * pantallas (Resumen, Finanzas, Sala operativa, Centro de datos,
 * informe y Agente IA) leen de aquí, así que el contador y la lista no
 * pueden divergir: son la misma lista. Los subconjuntos que una vista
 * quiera destacar en su contexto (p. ej. las incidencias del flujo
 * dentro de Finanzas) se rotulan como parte del total, no como otro
 * total.
 *
 * Ninguna conciliación se resuelve aquí: las diferencias entre fuentes
 * permanecen visibles para decisión humana, tal cual constan en sus
 * listas de origen. Sólo se unifican contador, orden y permisos.
 *
 * Permisos: sin acceso a Finanzas, el grupo fiduciario no se incluye y
 * el detalle de cualquier observación económica se sustituye por un
 * aviso genérico (el título sigue visible, como ya hacía la Sala
 * operativa). Con acceso, la lista es completa.
 */

export type QualityIssueLike = {
  title: string;
  detail: string;
  severity?: string;
};

export type ReconciliationLists = {
  june: readonly QualityIssueLike[];
  procurement: readonly QualityIssueLike[];
  reprogrammedFlow: readonly QualityIssueLike[];
  fiduciary: readonly QualityIssueLike[];
};

export type UnifiedReconciliation = {
  id: string;
  /** Grupo de origen: june | procurement | reprogrammed-flow | fiduciary. */
  group: string;
  area: string;
  severity: "critical" | "medium" | "low";
  title: string;
  detail: string;
  view: string;
  source: string;
  restricted: boolean;
};

export const RECONCILIATION_RESTRICTED_DETAIL =
  "La incidencia está registrada. El detalle económico requiere permiso de Finanzas.";

const GROUPS = [
  {
    key: "june",
    prefix: "june",
    area: "direccion",
    view: "fuentes",
    source: "Consolidado y Excel de junio de 2026",
    financeOnly: false,
  },
  {
    key: "procurement",
    prefix: "procurement",
    area: "compras",
    view: "proveedores",
    source: "Comparativos y control de proveedores",
    financeOnly: false,
  },
  {
    key: "reprogrammedFlow",
    prefix: "reprogrammed-flow",
    area: "planificacion",
    view: "planificacion",
    source: "Flujo de obra Fase I reprogramado",
    financeOnly: false,
  },
  {
    key: "fiduciary",
    prefix: "fiduciary",
    area: "finanzas",
    view: "metricas",
    source: "Estados oficiales de Fiduciaria Universal",
    financeOnly: true,
  },
] as const;

/**
 * ¿El texto habla de dinero? Incluye las monedas y las palabras que las
 * listas de origen usan para importes, para que la redacción sin permiso
 * financiero no deje pasar una cifra por no llevar la palabra clave
 * esperada (p. ej. un detalle que sólo dice «USD …»).
 */
export function reconciliationLooksFinancial(text: string): boolean {
  return /rd\$|dop|usd|presupuesto|cuentas por pagar|coste|anticipo|balance|financ|fideicomiso|inter[eé]s|flujo|importe|morosidad|caja|factura/i.test(
    text,
  );
}

function severityOf(value: string | undefined): UnifiedReconciliation["severity"] {
  if (value === "critical") return "critical";
  if (value === "info" || value === "low") return "low";
  return "medium";
}

/**
 * La lista única de conciliaciones abiertas visibles para un usuario.
 * El orden es estable (junio, compras, flujo, fiduciaria) y los id son
 * los mismos que ya usaba la Sala operativa.
 */
export function buildUnifiedReconciliations(
  lists: ReconciliationLists,
  canAccessFinance: boolean,
): UnifiedReconciliation[] {
  const reconciliations: UnifiedReconciliation[] = [];
  for (const group of GROUPS) {
    if (group.financeOnly && !canAccessFinance) continue;
    const rows = lists[group.key] ?? [];
    rows.forEach((row, index) => {
      const restricted = !canAccessFinance && (
        row.detail === RECONCILIATION_RESTRICTED_DETAIL ||
        reconciliationLooksFinancial(`${row.title} ${row.detail}`)
      );
      reconciliations.push({
        id: `${group.prefix}-${index + 1}`,
        group: group.key,
        area: group.area,
        severity: severityOf(row.severity),
        title: row.title,
        detail: restricted ? RECONCILIATION_RESTRICTED_DETAIL : row.detail,
        view: group.view,
        source: group.source,
        restricted,
      });
    });
  }
  return reconciliations;
}

export function summarizeReconciliations(
  reconciliations: readonly UnifiedReconciliation[],
): { total: number; critical: number; restricted: number } {
  return {
    total: reconciliations.length,
    critical: reconciliations.filter((item) => item.severity === "critical").length,
    restricted: reconciliations.filter((item) => item.restricted).length,
  };
}

/**
 * Copia de una lista de origen apta para enviar a un usuario sin permiso
 * financiero: títulos y severidades se conservan (para que el contador
 * coincida con la Sala operativa) y el detalle económico se redacta en
 * el servidor, antes de salir. La lista resultante, pasada por
 * buildUnifiedReconciliations sin permiso, da la misma lista que el
 * servidor compone desde las listas completas.
 */
export function redactQualityIssuesForNonFinance<T extends QualityIssueLike>(
  rows: readonly T[],
): T[] {
  return rows.map((row) => (
    reconciliationLooksFinancial(`${row.title} ${row.detail}`)
      ? { ...row, detail: RECONCILIATION_RESTRICTED_DETAIL }
      : { ...row }
  ));
}
