import { esConversionPesada, tipoEnColaDurable } from "./cola-durable.ts";
import { uploadNeedsVerification } from "./upload-verification.ts";

// Vigilante de cargas que corre en Cloudflare (tarea programada del Worker,
// cada 15 minutos; ver worker/index.ts y lib/cloudflare-watchdog-run.ts).
//
// Los barridos de seguridad (reintentar subidas a medias, convertir .mpp y
// .xls, comprimir PDF grandes, verificar cargas) viven en GitHub Actions y se
// lanzaban sólo con su programador, que retrasa o se salta ejecuciones. El
// vigilante mira la base de datos y, si hay algo atascado, pide ese barrido a
// GitHub con un disparo directo (workflow_dispatch), que sí se atiende al
// momento. Si no hay nada pendiente no pide nada. Los cron de GitHub siguen
// como segunda red.
//
// Aquí sólo se decide QUÉ barridos hacen falta, con criterios algo más
// amplios que los de cada barrido (que vuelve a comprobar los suyos): pedir
// uno de más no hace daño, dejar uno sin pedir sí.
//
// Fase 5 (limpieza): el barrido «subidas» nació para rescatar expedientes
// en «recibido»/«extraccion_en_curso» cuando el waitUntil moría. Con la
// cola durable encendida para un tipo, ese rescate ya lo hacen el outbox
// y el barrido de atascados del cron (lib/cola-durable-run.ts), así que el
// vigilante deja de pedir el barrido de GitHub para esos tipos: se apaga
// solo, tipo a tipo, al encender COLA_DURABLE/COLA_DURABLE_TIPOS. Con el
// interruptor apagado, o para tipos no migrados y conversiones pesadas
// (que la cola no toca), el barrido se sigue pidiendo como hasta ahora:
// retirar el vigilante antes de encender la cola dejaría hueco.

export type WatchdogFile = {
  id: string;
  originalName: string;
  extension: string;
  sizeBytes: number;
  processingStage: string;
  createdAt: string;
  updatedAt: string;
  derivedFromFileId: string;
  automationKind: string;
  supersededAt: string;
  publicationRevision: number | null;
  // ¿Tiene ya una verificación de carga registrada?
  verified: boolean;
};

export type WatchdogSweep = {
  id: "subidas" | "mpp" | "xls" | "pdf" | "verificaciones";
  workflow: string;
  inputs: Record<string, string>;
  // Cuántos archivos lo motivan (para el registro; nunca nombres ni datos).
  count: number;
  reason: string;
};

// Mismos umbrales que scripts/reintentar-subida.mjs y lib/pdf-compression-trigger.ts.
const UPLOAD_GRACE_MS = 90 * 1000;
const EXTRACTION_LEASE_MS = 5 * 60 * 1000;
export const WATCHDOG_LARGE_PDF_BYTES = 15 * 1024 * 1024;
// Un archivo que sigue atascado pasado este plazo ya no se arregla
// insistiendo cada cuarto de hora: queda para los cron de GitHub y su aviso.
const MAX_AGE_MS = 48 * 60 * 60 * 1000;
// La verificación se lanza sola al subir; se le da margen antes de reclamarla.
const VERIFICATION_GRACE_MS = 30 * 60 * 1000;

/** Fecha de D1 («2026-12-04 15:37:10», UTC) o ISO → milisegundos. */
export function watchdogTime(value: string) {
  const text = String(value ?? "").trim();
  if (!text) return Number.NaN;
  return Date.parse(/[TZ]/.test(text) ? text : `${text.replace(" ", "T")}Z`);
}

const extensionOf = (file: WatchdogFile) => String(file.extension ?? "").toLowerCase();

/**
 * Barridos que hay que pedir ahora para los archivos activos (no
 * eliminados). `env` son las vars del Worker: con la cola durable
 * encendida para el tipo de un expediente atascado, su rescate es del
 * outbox y no se pide el barrido «subidas» de GitHub (ver cabecera).
 */
export function pendingSweeps(
  files: WatchdogFile[],
  nowMs: number,
  env: Record<string, unknown> = {},
): WatchdogSweep[] {
  const recent = files.filter((file) => {
    const created = watchdogTime(file.createdAt);
    return Number.isFinite(created) && nowMs - created <= MAX_AGE_MS;
  });
  const childOf = (parent: WatchdogFile, kind?: string) => files.some((file) =>
    file.derivedFromFileId === parent.id && (!kind || file.automationKind === kind));
  const sweeps: WatchdogSweep[] = [];

  const stuck = recent.filter((file) =>
    ((file.processingStage === "recibido" && nowMs - watchdogTime(file.createdAt) > UPLOAD_GRACE_MS) ||
    (file.processingStage === "extraccion_en_curso" && nowMs - watchdogTime(file.updatedAt) > EXTRACTION_LEASE_MS)) &&
    // Cubierto por la cola durable (outbox + barrido de atascados): no
    // pedir además el reintento de GitHub, que competiría con el
    // consumidor por el mismo expediente.
    !(tipoEnColaDurable(env, extensionOf(file)) &&
      !esConversionPesada(extensionOf(file), Number(file.sizeBytes), WATCHDOG_LARGE_PDF_BYTES)));
  if (stuck.length) {
    sweeps.push({ id: "subidas", workflow: "reintentar-subida-diferida.yml", inputs: {}, count: stuck.length, reason: `${stuck.length} subida(s) sin terminar de procesarse` });
  }

  const mpp = recent.filter((file) => extensionOf(file) === "mpp" && !childOf(file, "mpp_to_xml") &&
    !files.some((other) => other.originalName === `${file.originalName.replace(/\.mpp$/i, "")} (convertido de MPP).xml` &&
      watchdogTime(other.createdAt) >= watchdogTime(file.createdAt)));
  if (mpp.length) {
    sweeps.push({ id: "mpp", workflow: "convertir-mpp.yml", inputs: { aplicar: "1" }, count: mpp.length, reason: `${mpp.length} plan(es) .mpp sin convertir` });
  }

  const open = recent.filter((file) => !file.supersededAt);
  const xls = open.filter((file) => extensionOf(file) === "xls" && !file.derivedFromFileId && !childOf(file));
  if (xls.length) {
    sweeps.push({ id: "xls", workflow: "convertir-xls.yml", inputs: { aplicar: "1" }, count: xls.length, reason: `${xls.length} libro(s) .xls sin convertir` });
  }

  const pdf = open.filter((file) => extensionOf(file) === "pdf" && Number(file.sizeBytes) > WATCHDOG_LARGE_PDF_BYTES &&
    !file.derivedFromFileId && file.publicationRevision === null && !childOf(file));
  if (pdf.length) {
    sweeps.push({ id: "pdf", workflow: "comprimir-pdf.yml", inputs: { aplicar: "1" }, count: pdf.length, reason: `${pdf.length} PDF grande(s) sin comprimir` });
  }

  const unverified = open.filter((file) => !file.verified &&
    !["recibido", "extraccion_en_curso"].includes(file.processingStage) &&
    nowMs - watchdogTime(file.updatedAt) > VERIFICATION_GRACE_MS &&
    uploadNeedsVerification({ extension: extensionOf(file), derivedFromFileId: file.derivedFromFileId, sizeBytes: Number(file.sizeBytes), largePdfBytes: WATCHDOG_LARGE_PDF_BYTES }));
  if (unverified.length) {
    sweeps.push({ id: "verificaciones", workflow: "reintentar-verificaciones.yml", inputs: { aplicar: "1" }, count: unverified.length, reason: `${unverified.length} carga(s) sin verificar` });
  }
  return sweeps;
}

// Cada cuánto se puede volver a pedir el mismo barrido mientras su trabajo
// siga pendiente (las mismas cadencias que sus cron de GitHub). Sin este
// freno, un archivo que no llega a resolverse pediría su barrido —y, en el
// caso de las verificaciones, su aviso al móvil— cada cuarto de hora.
const MIN_INTERVAL_MS: Record<WatchdogSweep["id"], number> = {
  subidas: 14 * 60 * 1000,
  mpp: 14 * 60 * 1000,
  xls: 29 * 60 * 1000,
  pdf: 29 * 60 * 1000,
  verificaciones: 179 * 60 * 1000,
};

/** De los barridos pendientes, los que toca pedir ahora (ver MIN_INTERVAL_MS). */
export function dueSweeps(sweeps: WatchdogSweep[], lastDispatch: Record<string, string>, nowMs: number): WatchdogSweep[] {
  return sweeps.filter((sweep) => {
    const last = watchdogTime(lastDispatch[sweep.id] ?? "");
    return !Number.isFinite(last) || nowMs - last >= MIN_INTERVAL_MS[sweep.id];
  });
}
