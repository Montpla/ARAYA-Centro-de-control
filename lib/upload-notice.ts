import type { VerificationResult } from "./upload-verification.ts";

// Aviso de una carga al dueño: UNO por archivo y en claro.
//
// Antes cada verificación generaba un aviso nuevo (primera lectura, relectura
// con el lector fijo, arreglo automático…) y los que pedían atención decían
// «2 punto(s) a revisar: curva_atrasada, sin_corte». Ahora:
//   · «✔ Integrado: <archivo>» una sola vez por archivo;
//   · «⚠ La oficina debe revisar este reporte: <archivo>» si el documento no
//     coincide consigo mismo (hay que corregirlo y volver a subirlo);
//   · «⚠ Revisar carga: <archivo>» con el motivo en una frase, si falló algo
//     que no es del documento;
//   · y, aparte y una sola vez por mes, «⚠ Falta el Excel de la curva de
//     <mes>»: es un documento que falta, no un problema del archivo subido,
//     así que no se repite con cada carga.
// El mismo aviso no se repite: su identificador es el archivo y su categoría
// (lib/notifications.ts sólo emite los que no existen ya).

export type UploadNoticeCategory = "integrado" | "revisar_oficina" | "revisar_carga";

export type UploadNotice = {
  kind: string;
  subjectType: string;
  subjectId: string;
  title: string;
  body: string;
  category: UploadNoticeCategory | "falta_documento";
};

// Comprobaciones que señalan un documento que falta por subir, no un fallo
// del archivo verificado.
const MISSING_DOCUMENT_CHECKS = new Set(["curva_atrasada"]);
// Avisos del estado general del panel (lib/panel-coherence.ts). Quedan en el
// registro de la carga, pero no los causa el archivo: sin esta distinción,
// cualquier archivo correcto se avisaba como «⚠ Revisar carga». Si el panel
// deja de cuadrar de verdad llegan como anomalía, y ésas sí cuentan.
const PANEL_STATE_CHECKS = new Set(["plan_vs_curva", "curva_no_monotona", "edificios_empezados_vs_kpi", "urbanismo_vs_plano"]);
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

function shortHash(text: string) {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  return hash.toString(36);
}

export function buildUploadNotices(input: {
  fileId: string;
  fileName: string;
  result: VerificationResult;
  // Nota del arreglo automático («Arreglado: …»), si la verificación viene de él.
  note?: string;
}): UploadNotice[] {
  const note = String(input.note ?? "").trim();
  const problems = input.result.checks.filter((check) => check.severity !== "ok");
  const missing = problems.filter((check) => MISSING_DOCUMENT_CHECKS.has(check.id));
  const own = problems.filter((check) => !MISSING_DOCUMENT_CHECKS.has(check.id) &&
    !(check.severity === "aviso" && PANEL_STATE_CHECKS.has(check.id)));
  const selfCheck = own.find((check) => check.id === "autocomprobacion");

  let category: UploadNoticeCategory;
  let title: string;
  let body: string;
  if (!own.length) {
    category = "integrado";
    title = `✔ Integrado: ${input.fileName}`;
    body = note || input.result.checks.find((check) => check.severity === "ok")?.detail || "Sus datos están en el Centro de Control.";
  } else if (selfCheck) {
    category = "revisar_oficina";
    title = `⚠ La oficina debe revisar este reporte: ${input.fileName}`;
    const reason = selfCheck.detail.replace(/^Autocomprobación fallida[^:]*:\s*/i, "").replace(/\.\s*$/, "");
    body = `No se ha publicado porque el documento no coincide consigo mismo: ${reason}. Hay que corregirlo y volver a subirlo.`;
  } else {
    category = "revisar_carga";
    title = `⚠ Revisar carga: ${input.fileName}`;
    body = note || `${own[0].detail}${own.length > 1 ? ` (y ${own.length - 1} punto(s) más).` : ""}`;
  }
  const notices: UploadNotice[] = [{
    kind: category === "integrado" ? "upload_verified" : "upload_verification_attention",
    subjectType: "upload_verification",
    subjectId: `${input.fileId}:${category}${note ? `:nota:${shortHash(note)}` : ""}`,
    title: title.slice(0, 160),
    body: body.slice(0, 400),
    category,
  }];

  for (const check of missing) {
    const month = check.detail.match(/corte vigente es (\d{4})-(\d{2})/);
    const name = month ? MONTHS[Number(month[2]) - 1] : "";
    if (!month || !name) continue;
    notices.push({
      kind: "missing_document",
      subjectType: "missing_document",
      subjectId: `falta-curva:${month[1]}-${month[2]}`,
      title: `⚠ Falta el Excel de la curva de ${name}`,
      body: `El avance de ${name} es provisional (estimado con la cubicación) hasta que la oficina suba el Excel de la curva reprogramada de ese mes.`,
      category: "falta_documento",
    });
  }
  return notices;
}
