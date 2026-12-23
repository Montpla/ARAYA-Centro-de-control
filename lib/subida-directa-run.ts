import { env } from "cloudflare:workers";
import { and, asc, eq, inArray, lt, or } from "drizzle-orm";
import { getDb } from "../db";
import { directUploadSessions, fileActivity, uploadedFiles } from "../db/schema";
import type { AuthorizedUser } from "./access-control";
import { esConversionPesada, tipoEnColaDurable } from "./cola-durable";
import { encolarProcesado } from "./cola-durable-run";
import { resolveSourceCurrency } from "./currency";
import { triggerDeferredUploadRetry } from "./deferred-upload-retry-trigger";
import { areaLabels, classifyUpload, safeFileName } from "./file-routing";
import { analyzeDocument } from "./ingestion";
import { CURRENT_INGESTION_VERSION } from "./ingestion-version";
import { requiresFinanceAccessForDocument } from "./live-data";
import { triggerMppConversion } from "./mpp-conversion-trigger";
import { LARGE_PDF_BYTES, triggerPdfCompression } from "./pdf-compression-trigger";
import { registrarError, sanearMotivo } from "./registro-errores";
import {
  CADUCIDAD_SUBIDA_DIRECTA_SEGUNDOS,
  bufferAHex,
  claveObjetoDirecto,
  configuracionQueFalta,
  contenidoCoincideConExtension,
  decidirConfirmacion,
  firmarSubidaDirectaR2,
  leerConfiguracion,
  sesionParaLimpiar,
  sha256DeFlujo,
  subidaDirectaActiva,
  validarDeclaracion,
  type EstadoSesionSubida,
} from "./subida-directa";
import { triggerUploadVerification } from "./upload-verification-trigger";
import { uploadNeedsVerification } from "./upload-verification";
import { triggerXlsConversion } from "./xls-conversion-trigger";

/**
 * Fase 4: subida directa a R2 (parte con efectos).
 *
 * Flujo en dos pasos, tras el interruptor SUBIDA_DIRECTA_R2 (apagado por
 * defecto) y solo con sesión de una persona autorizada:
 *
 * 1. Autorizar: se valida lo declarado (extensión, límite por tipo, tipo
 *    MIME, huella), se comprueba el permiso financiero igual que en la
 *    subida actual, se guarda la sesión en D1 y se firma un PUT a R2 con
 *    clave fijada por el servidor, tipo/tamaño/huella atados en la firma
 *    y caducidad de 30 minutos. El navegador sube directo a R2: los bytes
 *    no pasan por la memoria del Worker.
 * 2. Confirmar: se verifica el objeto real en R2 (existencia, tamaño,
 *    tipo por magic bytes y content-type, SHA-256) y solo entonces nace
 *    el expediente en «recibido» y se encola/dispara su procesado por el
 *    circuito de siempre. La sesión es de un solo uso y solo vale para
 *    la persona a la que se emitió.
 *
 * Sin credenciales S3 de R2 configuradas (todavía no existen en la
 * cuenta; ver docs/subida-directa-r2.md) la autorización responde
 * «sin configurar» y el panel sigue con la subida actual. Nada finge
 * estar activo.
 */

const TIPO_PROVISIONAL = "clasificacion_pendiente";
const ORIGENES = new Set(["dashboard", "dashboard_batch", "mobile_share", "agent"]);

type ObjetoR2 = {
  size: number;
  etag?: string;
  httpMetadata?: { contentType?: string };
  customMetadata?: Record<string, string>;
  checksums?: { sha256?: ArrayBuffer };
  body?: ReadableStream<Uint8Array>;
};

type BucketR2 = {
  head: (key: string) => Promise<ObjetoR2 | null>;
  get: (
    key: string,
    options?: { range?: { offset: number; length: number } },
  ) => Promise<ObjetoR2 | null>;
  delete: (key: string) => Promise<void>;
};

function entorno(): Record<string, unknown> {
  return env as unknown as Record<string, unknown>;
}

function bucket(): BucketR2 | null {
  const files = entorno().FILES as BucketR2 | undefined;
  return files && typeof files.head === "function" ? files : null;
}

export type ResultadoHttp = { estadoHttp: number; cuerpo: Record<string, unknown> };

function errorHttp(
  estadoHttp: number,
  codigo: string,
  mensaje: string,
  extra: Record<string, unknown> = {},
): ResultadoHttp {
  return { estadoHttp, cuerpo: { error: mensaje, codigo, ...extra } };
}

type MetadatosSesion = {
  area: string;
  section: string;
  description: string;
  declaredCutoff: string;
  source: string;
  sourceCurrency: string;
  autoPublish: boolean;
  classificationConfidence: number;
  classificationReason: string;
  documentTypeProvisional: string;
  detectedPeriod: string;
  cutoffSource: string;
  extractionMode: string;
  extractionConfidence: number;
  extractionSummary: string;
};

function leerMetadatos(json: string): MetadatosSesion {
  const base: MetadatosSesion = {
    area: "sin_clasificar",
    section: "",
    description: "",
    declaredCutoff: "",
    source: "dashboard",
    sourceCurrency: "DOP",
    autoPublish: true,
    classificationConfidence: 0,
    classificationReason: "",
    documentTypeProvisional: "documento_general",
    detectedPeriod: "",
    cutoffSource: "",
    extractionMode: "asistida",
    extractionConfidence: 0,
    extractionSummary: "",
  };
  try {
    return { ...base, ...(JSON.parse(json || "{}") as Partial<MetadatosSesion>) };
  } catch {
    return base;
  }
}

export type PeticionAutorizacion = {
  fileName?: unknown;
  sizeBytes?: unknown;
  mimeType?: unknown;
  sha256?: unknown;
  area?: unknown;
  description?: unknown;
  section?: unknown;
  declaredCutoff?: unknown;
  source?: unknown;
  sourceCurrency?: unknown;
  autoPublish?: unknown;
};

/**
 * Paso 1: autoriza y firma la subida directa. Con el interruptor apagado
 * o sin credenciales responde con un código que el panel interpreta como
 * «sigue con la subida actual», sin crear sesión ni firmar nada.
 */
export async function autorizarSubidaDirecta(
  user: AuthorizedUser,
  peticion: PeticionAutorizacion,
): Promise<ResultadoHttp> {
  if (!subidaDirectaActiva(entorno())) {
    return errorHttp(409, "subida_directa_apagada",
      "La subida directa está desactivada; se usa la subida habitual.");
  }
  const config = leerConfiguracion(entorno());
  if (!config) {
    registrarError({
      etapa: "subida_directa_sin_configurar",
      motivo: `Faltan en el Worker: ${configuracionQueFalta(entorno()).join(", ")}.`,
    });
    return errorHttp(503, "subida_directa_sin_configurar",
      "La subida directa aún no está configurada; se usa la subida habitual.");
  }
  if (!bucket()) {
    return errorHttp(503, "subida_directa_sin_configurar",
      "El almacenamiento de originales no está disponible; se usa la subida habitual.");
  }

  const fileName = String(peticion.fileName ?? "").trim().slice(0, 255);
  const validacion = validarDeclaracion({
    fileName,
    sizeBytes: Number(peticion.sizeBytes),
    mimeType: String(peticion.mimeType ?? ""),
    sha256: String(peticion.sha256 ?? ""),
  });
  if (!validacion.ok) return errorHttp(validacion.estadoHttp, validacion.codigo, validacion.mensaje);

  const description = String(peticion.description ?? "").trim().slice(0, 800);
  const declaredCutoff = String(peticion.declaredCutoff ?? "").trim().slice(0, 40);
  const clasificacion = classifyUpload({
    fileName,
    description,
    declaredArea: String(peticion.area ?? "auto"),
  });
  const analisis = analyzeDocument({
    fileName,
    description,
    extension: validacion.extension,
    declaredCutoff,
    area: clasificacion.area,
    classificationConfidence: clasificacion.confidence,
  });
  // Mismo permiso que la subida actual: un documento financiero solo lo
  // entrega quien tiene habilitada la entrega financiera.
  if (requiresFinanceAccessForDocument(clasificacion.area, analisis.documentType)
    && !user.financeUploadAccess) {
    return errorHttp(403, "sin_permiso_financiero",
      "Tu usuario puede cargar documentación general, pero no tiene habilitada la entrega financiera. Pide al administrador que active «Entregar documentos financieros».");
  }

  const fileId = crypto.randomUUID();
  const safeName = safeFileName(fileName);
  const storageKey = claveObjetoDirecto(fileId, safeName);
  const sha256 = String(peticion.sha256).trim().toLowerCase();
  const metadatos: MetadatosSesion = {
    area: clasificacion.area,
    section: String(peticion.section ?? "").trim().slice(0, 120),
    description,
    declaredCutoff,
    source: ORIGENES.has(String(peticion.source ?? "")) ? String(peticion.source) : "dashboard",
    sourceCurrency: resolveSourceCurrency({
      declaredCurrency: String(peticion.sourceCurrency ?? "auto"),
      fileName,
      description,
    }),
    autoPublish: peticion.autoPublish !== false,
    classificationConfidence: clasificacion.confidence,
    classificationReason: clasificacion.reason,
    documentTypeProvisional: analisis.documentType,
    detectedPeriod: analisis.detectedPeriod,
    cutoffSource: analisis.cutoffSource,
    extractionMode: analisis.extractionMode,
    extractionConfidence: analisis.confidence,
    extractionSummary: analisis.summary,
  };

  const ahoraDate = new Date();
  const ahora = ahoraDate.toISOString();
  const expiraEn = new Date(
    ahoraDate.getTime() + CADUCIDAD_SUBIDA_DIRECTA_SEGUNDOS * 1_000,
  ).toISOString();
  // La sesión se guarda antes de firmar: una URL sin sesión en D1 dejaría
  // un objeto que ni la confirmación ni el barrido conocerían.
  await getDb().insert(directUploadSessions).values({
    id: fileId,
    uploaderEmail: user.email,
    uploaderName: user.displayName,
    originalName: fileName,
    safeName,
    extension: validacion.extension,
    mimeType: validacion.mimeCanonico,
    sizeBytes: Number(peticion.sizeBytes),
    sha256,
    storageKey,
    status: "pendiente",
    metadataJson: JSON.stringify(metadatos),
    expiresAt: expiraEn,
    createdAt: ahora,
    updatedAt: ahora,
  });
  const firmada = await firmarSubidaDirectaR2({
    config,
    claveObjeto: storageKey,
    mimeCanonico: validacion.mimeCanonico,
    sizeBytes: Number(peticion.sizeBytes),
    sha256,
    fileId,
    ahora: ahoraDate,
  });
  // Limpieza oportunista de sesiones caducadas anteriores, sin bloquear.
  void limpiarSubidasDirectasCaducadas().catch((error) =>
    registrarError({ etapa: "subida_directa_limpieza_oportunista", motivo: error }));

  return {
    estadoHttp: 200,
    cuerpo: {
      uploadId: fileId,
      url: firmada.url,
      headers: firmada.cabeceras,
      expiresAt: expiraEn,
      limiteBytes: validacion.limiteBytes,
    },
  };
}

async function rechazarSesion(
  sesion: typeof directUploadSessions.$inferSelect,
  mensaje: string,
): Promise<void> {
  const ahora = new Date().toISOString();
  await getDb().update(directUploadSessions).set({
    status: "rechazada",
    lastError: sanearMotivo(mensaje),
    updatedAt: ahora,
  }).where(eq(directUploadSessions.id, sesion.id))
    .catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_marcar_rechazada", motivo: error }));
  // El objeto rechazado no se queda huérfano: se borra ya y consta la
  // limpieza; si el borrado falla, el barrido lo reintenta (cleanedAt
  // sigue vacío y la sesión rechazada entra en sesionParaLimpiar).
  const files = bucket();
  if (files) {
    await files.delete(sesion.storageKey)
      .then(() => getDb().update(directUploadSessions).set({ cleanedAt: ahora })
        .where(eq(directUploadSessions.id, sesion.id)))
      .catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_borrar_rechazado", motivo: error }));
  }
}

function reciboAceptado(area: string, protegido: boolean, siguientePaso: string) {
  return {
    outcome: "accepted",
    area,
    areaLabel: protegido ? "Buzón financiero protegido" : (areaLabels[area as keyof typeof areaLabels] ?? area),
    publishedCount: 0,
    unchangedCount: 0,
    ignoredCount: 0,
    warningCount: 0,
    warnings: [],
    newSectionCount: 0,
    requiresAction: false,
    nextAction: siguientePaso,
  };
}

/**
 * Paso 2: confirma la subida verificando el objeto real antes de crear
 * el expediente. Verificación, en orden: sesión propia, vigente y sin
 * usar; objeto existente; tamaño real igual al declarado; content-type
 * igual al firmado; magic bytes acordes a la extensión; SHA-256 igual al
 * declarado (suma que R2 expone del objeto si la trae —la firma ató
 * x-amz-checksum-sha256, así que R2 ya la validó al recibir el PUT— y,
 * si no la expone, huella calculada en streaming sin cargar el archivo).
 * El ETag no se usa como huella: en R2 es un MD5 del objeto simple y no
 * identifica el contenido con la misma garantía que SHA-256.
 */
export async function confirmarSubidaDirecta(
  user: AuthorizedUser,
  uploadId: string,
): Promise<ResultadoHttp> {
  const db = getDb();
  const [sesion] = await db.select().from(directUploadSessions)
    .where(eq(directUploadSessions.id, uploadId)).limit(1);
  if (!sesion) {
    return errorHttp(404, "sesion_no_encontrada",
      "No consta esa autorización de subida. Vuelve a seleccionar el archivo.");
  }
  const decision = decidirConfirmacion({
    sesion: {
      id: sesion.id,
      uploaderEmail: sesion.uploaderEmail,
      status: sesion.status as EstadoSesionSubida,
      expiresAt: sesion.expiresAt,
      cleanedAt: sesion.cleanedAt,
    },
    emailUsuario: user.email,
  });
  if (decision.accion === "ya_confirmada") {
    return {
      estadoHttp: 409,
      cuerpo: {
        error: "Esta subida ya estaba confirmada; el expediente sigue su curso sin duplicarse.",
        codigo: "ya_confirmada",
        fileId: sesion.id,
      },
    };
  }
  if (decision.accion === "rechazar") {
    if (decision.codigo === "sesion_caducada") {
      // Una confirmación anterior pudo crear el expediente y morir antes
      // de marcar la sesión: eso es «ya confirmada», no caducada.
      const [expediente] = await db.select({ id: uploadedFiles.id }).from(uploadedFiles)
        .where(eq(uploadedFiles.id, sesion.id)).limit(1);
      if (expediente) {
        return {
          estadoHttp: 409,
          cuerpo: {
            error: "Esta subida ya estaba confirmada; el expediente sigue su curso sin duplicarse.",
            codigo: "ya_confirmada",
            fileId: sesion.id,
          },
        };
      }
    }
    if (decision.codigo === "sesion_caducada" && sesion.status === "pendiente") {
      await db.update(directUploadSessions)
        .set({ status: "expirada", updatedAt: new Date().toISOString() })
        .where(eq(directUploadSessions.id, sesion.id))
        .catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_marcar_expirada", motivo: error }));
    }
    return errorHttp(decision.estadoHttp, decision.codigo, decision.mensaje);
  }

  const metadatos = leerMetadatos(sesion.metadataJson);
  if (requiresFinanceAccessForDocument(metadatos.area, metadatos.documentTypeProvisional)
    && !user.financeUploadAccess) {
    return errorHttp(403, "sin_permiso_financiero",
      "Tu usuario ya no tiene habilitada la entrega financiera, así que esta subida no se confirma.");
  }

  const files = bucket();
  if (!files) {
    return errorHttp(503, "almacenamiento_no_disponible",
      "El almacenamiento de originales no está disponible ahora mismo. Reintenta la confirmación en unos minutos, sin volver a subir el archivo.");
  }

  // Reclamo de un solo uso: solo quien pasa pendiente/confirmando ->
  // confirmando con CAS sigue; una confirmación simultánea espera y
  // recibirá «ya confirmada» o podrá reintentar si esta falla.
  const reclamoAt = new Date().toISOString();
  const [reclamada] = await db.update(directUploadSessions)
    .set({ status: "confirmando", updatedAt: reclamoAt })
    .where(and(
      eq(directUploadSessions.id, sesion.id),
      inArray(directUploadSessions.status, ["pendiente", "confirmando"]),
      eq(directUploadSessions.updatedAt, sesion.updatedAt),
    ))
    .returning();
  if (!reclamada) {
    return errorHttp(409, "confirmacion_en_curso",
      "Otra confirmación de esta misma subida está en curso. Espera unos segundos y consulta «Mis cargas».");
  }

  const liberarReclamo = async () => {
    await db.update(directUploadSessions)
      .set({ status: "pendiente", updatedAt: new Date().toISOString() })
      .where(and(eq(directUploadSessions.id, sesion.id), eq(directUploadSessions.status, "confirmando")))
      .catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_liberar_reclamo", motivo: error }));
  };

  let objeto: ObjetoR2 | null;
  try {
    objeto = await files.head(sesion.storageKey);
  } catch (error) {
    await liberarReclamo();
    registrarError({ fileId: sesion.id, etapa: "subida_directa_head", motivo: error });
    return errorHttp(503, "verificacion_no_disponible",
      "No se pudo verificar el archivo subido. Reintenta la confirmación en unos minutos, sin volver a subirlo.");
  }
  if (!objeto) {
    await liberarReclamo();
    return errorHttp(409, "objeto_no_recibido",
      "Todavía no consta el archivo en el almacenamiento. Si la subida terminó, reintenta la confirmación; si no, vuelve a seleccionar el archivo.");
  }
  if (objeto.size !== sesion.sizeBytes) {
    const mensaje = "El tamaño recibido no coincide con el declarado, así que la subida se ha descartado. Vuelve a seleccionar el archivo completo.";
    await rechazarSesion(sesion, mensaje);
    return errorHttp(422, "tamano_no_coincide", mensaje);
  }
  const tipoRecibido = (objeto.httpMetadata?.contentType ?? "").trim().toLowerCase().split(";")[0].trim();
  if (tipoRecibido !== sesion.mimeType) {
    const mensaje = `El tipo recibido no coincide con el autorizado para un .${sesion.extension}, así que la subida se ha descartado.`;
    await rechazarSesion(sesion, mensaje);
    return errorHttp(422, "tipo_no_coincide", mensaje);
  }
  if (objeto.customMetadata?.["araya-file-id"]
    && objeto.customMetadata["araya-file-id"] !== sesion.id) {
    const mensaje = "El objeto recibido no corresponde a esta autorización, así que la subida se ha descartado.";
    await rechazarSesion(sesion, mensaje);
    return errorHttp(422, "objeto_ajeno", mensaje);
  }

  // Magic bytes: solo los primeros bytes, por rango.
  const cabecera = await files.get(sesion.storageKey, { range: { offset: 0, length: 512 } })
    .catch(() => null);
  const primerosBytes = cabecera?.body
    ? new Uint8Array(await new Response(cabecera.body).arrayBuffer())
    : new Uint8Array(0);
  const contenido = contenidoCoincideConExtension(primerosBytes, sesion.extension);
  if (!contenido.ok) {
    await rechazarSesion(sesion, contenido.mensaje);
    return errorHttp(422, "contenido_no_coincide", contenido.mensaje);
  }

  // SHA-256: suma expuesta por R2 si la hay; si no, streaming acotado.
  let shaReal = objeto.checksums?.sha256 ? bufferAHex(objeto.checksums.sha256) : "";
  if (!shaReal) {
    const completo = await files.get(sesion.storageKey).catch(() => null);
    if (!completo?.body) {
      await liberarReclamo();
      return errorHttp(503, "verificacion_no_disponible",
        "No se pudo verificar la huella del archivo subido. Reintenta la confirmación en unos minutos, sin volver a subirlo.");
    }
    const huella = await sha256DeFlujo(completo.body);
    shaReal = huella.sha256;
    if (huella.bytes !== sesion.sizeBytes) {
      const mensaje = "El tamaño recibido no coincide con el declarado, así que la subida se ha descartado. Vuelve a seleccionar el archivo completo.";
      await rechazarSesion(sesion, mensaje);
      return errorHttp(422, "tamano_no_coincide", mensaje);
    }
  }
  if (shaReal !== sesion.sha256) {
    const mensaje = "La huella del archivo recibido no coincide con la declarada, así que la subida se ha descartado. Vuelve a seleccionar el archivo.";
    await rechazarSesion(sesion, mensaje);
    return errorHttp(422, "huella_no_coincide", mensaje);
  }

  // Duplicado por contenido: una sola copia, como en la subida actual.
  const [duplicado] = await db.select().from(uploadedFiles)
    .where(and(eq(uploadedFiles.sha256, sesion.sha256), eq(uploadedFiles.deletedAt, "")))
    .limit(1);
  if (duplicado && duplicado.id !== sesion.id) {
    await rechazarSesion(sesion, "Duplicado de un expediente ya registrado.");
    const protegido = requiresFinanceAccessForDocument(duplicado.area, duplicado.documentType)
      && !user.financeAccess;
    return {
      estadoHttp: 202,
      cuerpo: {
        duplicate: true,
        ...(protegido ? { restricted: true } : { fileId: duplicado.id }),
        message: protegido
          ? "Este mismo archivo ya estaba registrado en el buzón financiero. No se ha creado otra copia y no necesitas hacer nada."
          : "Este mismo archivo ya estaba registrado; se mantiene una sola copia.",
        receipt: reciboAceptado(
          protegido ? "finanzas" : duplicado.area,
          protegido,
          "No tienes que volver a subirlo. El expediente existente continúa siendo la copia válida.",
        ),
      },
    };
  }

  // Nace el expediente en «recibido», provisional y fail-closed igual que
  // en la subida actual; el procesado sigue por el circuito de siempre.
  const protegido = requiresFinanceAccessForDocument(metadatos.area, metadatos.documentTypeProvisional);
  const ahora = new Date().toISOString();
  let fila = duplicado?.id === sesion.id ? duplicado : undefined;
  if (!fila) {
    for (let intento = 0; intento < 3 && !fila; intento += 1) {
      const previas = await db.select({ id: uploadedFiles.id }).from(uploadedFiles)
        .where(and(eq(uploadedFiles.safeName, sesion.safeName), eq(uploadedFiles.area, metadatos.area)));
      try {
        const [creada] = await db.insert(uploadedFiles).values({
          id: sesion.id,
          originalName: sesion.originalName,
          safeName: sesion.safeName,
          area: metadatos.area,
          section: metadatos.section,
          description: metadatos.description,
          mimeType: sesion.mimeType,
          extension: sesion.extension,
          sizeBytes: sesion.sizeBytes,
          sha256: sesion.sha256,
          storageKey: sesion.storageKey,
          source: metadatos.source,
          sourceCurrency: metadatos.sourceCurrency,
          status: "pendiente_revision",
          uploaderEmail: user.email,
          uploaderName: user.displayName,
          version: previas.length + 1 + intento,
          declaredCutoff: metadatos.declaredCutoff,
          classificationConfidence: metadatos.classificationConfidence,
          classificationReason: metadatos.classificationReason,
          processingStage: "recibido",
          processingProgress: 15,
          processingSummary: metadatos.classificationConfidence > 0
            ? `${metadatos.extractionSummary} Original archivado por subida directa; procesamiento en segundo plano preparado.`
            : "Original recibido por subida directa. Requiere asignación de área antes de normalizar sus datos.",
          requiresReview: true,
          autoPublish: metadatos.autoPublish,
          projectId: "araya",
          documentType: TIPO_PROVISIONAL,
          detectedPeriod: metadatos.detectedPeriod,
          cutoffSource: metadatos.cutoffSource,
          extractionMode: metadatos.extractionMode,
          extractionConfidence: metadatos.extractionConfidence,
          extractionSummary: metadatos.extractionSummary,
          discrepancyCount: 0,
          ingestionVersion: CURRENT_INGESTION_VERSION,
          processedAt: "",
          derivedFromFileId: "",
          automationKind: "",
          reviewStatus: "pendiente_extraccion",
          createdAt: ahora,
          updatedAt: ahora,
        }).returning();
        fila = creada;
      } catch (error) {
        // Carrera: otro proceso creó el expediente (reintento de esta
        // misma confirmación) o chocó la versión. Se resuelve mirando.
        const [existente] = await db.select().from(uploadedFiles)
          .where(eq(uploadedFiles.id, sesion.id)).limit(1);
        if (existente) fila = existente;
        else if (intento === 2) {
          await liberarReclamo();
          registrarError({ fileId: sesion.id, etapa: "subida_directa_crear_expediente", motivo: error });
          return errorHttp(503, "registro_no_disponible",
            "El original está archivado, pero no se pudo confirmar su registro. Reintenta la confirmación sin volver a subir el archivo.");
        }
      }
    }
  }
  if (!fila) {
    await liberarReclamo();
    return errorHttp(503, "registro_no_disponible",
      "El original está archivado, pero no se pudo confirmar su registro. Reintenta la confirmación sin volver a subir el archivo.");
  }

  await db.update(directUploadSessions).set({
    status: "confirmada",
    confirmedAt: ahora,
    lastError: "",
    updatedAt: ahora,
  }).where(eq(directUploadSessions.id, sesion.id))
    .catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_marcar_confirmada", motivo: error }));
  await db.insert(fileActivity).values({
    fileId: sesion.id,
    eventType: "archivo_recibido",
    message: `Original archivado en ${areaLabels[metadatos.area as keyof typeof areaLabels] ?? metadatos.area} por subida directa a R2; la interpretación de datos continúa sobre el expediente durable.`,
    actorEmail: user.email,
    actorName: user.displayName,
  }).catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_actividad", motivo: error }));

  // Procesado por el circuito de siempre, sin tocar los bytes aquí:
  // conversiones pesadas a GitHub, cola durable si está encendida para
  // este tipo, y si no el reintento diferido que ya rescata expedientes
  // en «recibido» (con su barrido programado como red).
  if (uploadNeedsVerification({
    extension: sesion.extension,
    derivedFromFileId: "",
    sizeBytes: sesion.sizeBytes,
    largePdfBytes: LARGE_PDF_BYTES,
  })) triggerUploadVerification(sesion.id);
  let mensaje = "Archivo recibido y protegido. El análisis continúa automáticamente en segundo plano y te avisaremos al terminar.";
  if (sesion.extension === "mpp") {
    triggerMppConversion(sesion.id);
  } else if (sesion.extension === "xls") {
    await db.update(uploadedFiles).set({
      processingProgress: 20,
      processingSummary: "Libro de Excel antiguo (.xls): se convierte automáticamente a .xlsx antes de leerlo. No hay que volver a subirlo.",
      updatedAt: new Date().toISOString(),
    }).where(eq(uploadedFiles.id, sesion.id))
      .catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_espera_xls", motivo: error }));
    triggerXlsConversion(sesion.id);
    mensaje = "Archivo recibido. Es un Excel antiguo (.xls): se convierte automáticamente y sus datos entrarán en unos minutos.";
  } else if (sesion.extension === "pdf" && sesion.sizeBytes > LARGE_PDF_BYTES) {
    await db.update(uploadedFiles).set({
      processingProgress: 20,
      processingSummary: `PDF de ${(sesion.sizeBytes / 1024 / 1024).toFixed(1)} MB: se comprime automáticamente antes de leerlo. No hay que volver a subirlo.`,
      updatedAt: new Date().toISOString(),
    }).where(eq(uploadedFiles.id, sesion.id))
      .catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_espera_pdf", motivo: error }));
    triggerPdfCompression(sesion.id);
    mensaje = "Archivo recibido. Es un PDF muy pesado: se comprime automáticamente y sus datos entrarán en unos minutos.";
  } else if (sesion.extension === "dwg") {
    // La conversión del plano la pide el vigilante de cargas, igual que
    // en la subida actual; el expediente queda en «recibido» a su espera.
    mensaje = "Archivo recibido. La vista automática del plano queda programada y se enlazará a este original cuando termine.";
  } else if (tipoEnColaDurable(entorno(), sesion.extension)
    && !esConversionPesada(sesion.extension, sesion.sizeBytes, LARGE_PDF_BYTES)) {
    await encolarProcesado({ fileId: sesion.id, enqueuedBy: user.email })
      .catch((error) => registrarError({ fileId: sesion.id, etapa: "subida_directa_encolar", motivo: error }));
  } else {
    triggerDeferredUploadRetry(sesion.id);
  }

  return {
    estadoHttp: 202,
    cuerpo: {
      processing: true,
      fileId: sesion.id,
      file: {
        id: fila.id,
        originalName: fila.originalName,
        area: fila.area,
        areaLabel: protegido ? "Buzón financiero protegido" : (areaLabels[fila.area as keyof typeof areaLabels] ?? fila.area),
        status: fila.status,
        processingStage: fila.processingStage,
      },
      receipt: reciboAceptado(metadatos.area, protegido,
        "No tienes que esperar ni volver a subirlo. Consulta «Mis cargas» para ver el resultado."),
      message: mensaje,
    },
  };
}

/**
 * Barrido de huérfanos: sesiones caducadas sin confirmar y rechazadas sin
 * limpieza constada. Antes de borrar se comprueba que ningún expediente
 * usa esa clave (una confirmación que creó el expediente pero murió
 * antes de marcar la sesión no pierde su original). Lo llama el cron de
 * 15 minutos y, de forma oportunista, cada autorización nueva. Si la
 * tabla aún no existe (despliegue anterior a la migración 0035) no hace
 * nada y no deja ruido en el registro.
 */
export async function limpiarSubidasDirectasCaducadas(maximo = 50): Promise<number> {
  const files = bucket();
  if (!files) return 0;
  const db = getDb();
  const ahora = new Date();
  let candidatas: Array<typeof directUploadSessions.$inferSelect>;
  try {
    candidatas = await db.select().from(directUploadSessions)
      .where(and(
        eq(directUploadSessions.cleanedAt, ""),
        or(
          inArray(directUploadSessions.status, ["rechazada", "expirada"]),
          and(
            inArray(directUploadSessions.status, ["pendiente", "confirmando"]),
            lt(directUploadSessions.expiresAt, ahora.toISOString()),
          ),
        ),
      ))
      .orderBy(asc(directUploadSessions.expiresAt))
      .limit(maximo);
  } catch (error) {
    if (/no such table/i.test(error instanceof Error ? error.message : String(error))) return 0;
    throw error;
  }
  let limpiadas = 0;
  for (const sesion of candidatas) {
    if (!sesionParaLimpiar({
      id: sesion.id,
      uploaderEmail: sesion.uploaderEmail,
      status: sesion.status as EstadoSesionSubida,
      expiresAt: sesion.expiresAt,
      cleanedAt: sesion.cleanedAt,
    }, ahora)) continue;
    const [expediente] = await db.select({ id: uploadedFiles.id }).from(uploadedFiles)
      .where(eq(uploadedFiles.storageKey, sesion.storageKey)).limit(1);
    const ahoraIso = new Date().toISOString();
    if (expediente) {
      // El expediente existe: la sesión se da por confirmada y el objeto
      // es su original, intocable.
      await db.update(directUploadSessions).set({
        status: "confirmada",
        confirmedAt: sesion.confirmedAt || ahoraIso,
        cleanedAt: ahoraIso,
        updatedAt: ahoraIso,
      }).where(eq(directUploadSessions.id, sesion.id));
      limpiadas += 1;
      continue;
    }
    try {
      await files.delete(sesion.storageKey);
      await db.update(directUploadSessions).set({
        status: sesion.status === "rechazada" ? "rechazada" : "expirada",
        cleanedAt: ahoraIso,
        updatedAt: ahoraIso,
      }).where(eq(directUploadSessions.id, sesion.id));
      limpiadas += 1;
    } catch (error) {
      registrarError({ fileId: sesion.id, etapa: "subida_directa_limpieza", motivo: error });
    }
  }
  return limpiadas;
}
