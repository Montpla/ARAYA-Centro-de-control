/**
 * Qué controles financieros de la auditoría nocturna crean incidencia.
 *
 * Auditoría 13/12/2026 (bloque 3): la auditoría nocturna filtraba sólo
 * los controles con estado «blocked», pero los descuadres aritméticos
 * producen «warning» por decisión del propietario (el dato se publica
 * igual y queda marcado para revisión; ver arithmeticCheck en
 * lib/financial-governance.ts). En la práctica ningún control llega a
 * «blocked», así que un descuadre financiero nocturno no creaba
 * incidencia nunca: quedaba invisible hasta que alguien lo mirara a
 * mano.
 *
 * Regla: todo control que no cuadra («warning» o «blocked») crea
 * incidencia. El «warning» entra como severidad media —es un descuadre
 * publicado a propósito, no un bloqueo— y el «blocked», si algún día
 * existe, como crítica. Los controles cuadrados («passed») no crean
 * nada, y la huella es estable por control y grupo (fuente+corte), así
 * que la incidencia se actualiza en sitio noche tras noche y se cierra
 * sola cuando el descuadre desaparece.
 */

import type { FinancialCheck } from "./financial-governance";

export type FinancialAuditIncident = {
  fingerprint: string;
  severity: "critical" | "medium";
  area: "finanzas";
  title: string;
  detail: string;
  sourceFileId: string;
};

export function financialAuditIncidents(input: {
  checks: readonly FinancialCheck[];
  /** Identidad del grupo auditado: una fuente y un corte. */
  groupKey: string;
  sourceFileId?: string;
}): FinancialAuditIncident[] {
  return input.checks
    .filter((check) => check.status === "warning" || check.status === "blocked")
    .map((check) => ({
      fingerprint: `audit:finance:${check.id}:${input.groupKey}`,
      severity: check.status === "blocked" ? "critical" as const : "medium" as const,
      area: "finanzas" as const,
      title: `Control financiero pendiente · ${check.label}`,
      detail: check.message,
      sourceFileId: input.sourceFileId ?? "",
    }));
}
