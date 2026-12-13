/**
 * Fase 2: cola durable de procesamiento de archivos.
 *
 * Módulo puro (sin D1, R2 ni Cloudflare) con la máquina de estados, el
 * backoff, el lease y la decisión de salida automática de los estados que
 * antes quedaban sin salida («contraste» y «observado»). La parte con
 * efectos vive en lib/cola-durable-run.ts; aquí solo se decide, para poder
 * probarlo sin infraestructura.
 *
 * Normas del repositorio: ningún motivo incluye importes ni secretos; los
 * motivos se sanean con sanearMotivo antes de guardarse.
 */

export type EstadoTrabajo =
  | "pendiente"
  | "en_curso"
  | "reintentando"
  | "completado"
  | "fallido"
  | "descartado";

export type TipoTrabajo = "procesar_archivo";

export const ESTADOS_FINALES: ReadonlySet<EstadoTrabajo> = new Set([
  "completado",
  "fallido",
  "descartado",
]);

/**
 * Transiciones válidas. Todo estado no final tiene salida:
 * - pendiente -> en_curso (reclamo) o descartado (expediente retirado).
 * - en_curso -> completado, reintentando (fallo transitorio o CAS),
 *   fallido (sin presupuesto o rechazo determinista) o pendiente
 *   (lease caducado: el dueño murió sin cerrar).
 * - reintentando -> en_curso (llega su hora) o descartado.
 */
export const TRANSICIONES: Record<EstadoTrabajo, readonly EstadoTrabajo[]> = {
  pendiente: ["en_curso", "descartado"],
  en_curso: ["completado", "reintentando", "fallido", "pendiente", "descartado"],
  reintentando: ["en_curso", "descartado", "fallido"],
  completado: [],
  fallido: [],
  descartado: [],
};

export function esTransicionValida(desde: EstadoTrabajo, hasta: EstadoTrabajo): boolean {
  return TRANSICIONES[desde].includes(hasta);
}

export function esEstadoFinal(estado: EstadoTrabajo): boolean {
  return ESTADOS_FINALES.has(estado);
}

/** Presupuesto total de intentos por trabajo, incluido el primero. */
export const MAX_INTENTOS_COLA = 8;

/** Lease de un reclamo: si el dueño no da señales en este plazo, otro puede reclamar. */
export const LEASE_COLA_MS = 10 * 60 * 1_000;

/**
 * Backoff exponencial con techo: 30 s, 1 min, 2, 4, 8, 16, 32 y techo de
 * 1 h. Determinista a propósito (sin jitter) para que la hora del próximo
 * intento sea predecible en el expediente y en las pruebas; el volumen es
 * de archivos de obra, no hay estampida que repartir.
 */
export function esperaReintentoMs(intento: number): number {
  const n = Math.max(1, Math.floor(intento));
  return Math.min(30_000 * 2 ** (n - 1), 60 * 60 * 1_000);
}

export type DecisionFallo =
  | { estado: "reintentando"; proximoIntentoEn: string; motivo: string }
  | { estado: "fallido"; proximoIntentoEn: ""; motivo: string };

/**
 * Decide qué pasa tras un intento fallido.
 *
 * - Un conflicto CAS («el expediente cambió durante la extracción») es
 *   transitorio por definición: otro proceso tocó la fila; reintentar con
 *   la fila fresca es la salida, nunca el estado terminal.
 * - Un rechazo determinista (contrato, validación) no se reintenta: repetir
 *   reproduciría el mismo resultado pagando otra lectura.
 * - Agotado el presupuesto, el trabajo queda «fallido» con motivo visible,
 *   no atascado en un estado intermedio.
 */
export function decidirTrasFallo(input: {
  intentos: number;
  motivo: string;
  transitorio: boolean;
  ahora?: Date;
}): DecisionFallo {
  const motivo = input.motivo.trim() || "Fallo sin detalle.";
  if (!input.transitorio) {
    return { estado: "fallido", proximoIntentoEn: "", motivo };
  }
  if (input.intentos >= MAX_INTENTOS_COLA) {
    return {
      estado: "fallido",
      proximoIntentoEn: "",
      motivo: `Sin presupuesto de reintentos tras ${input.intentos} intentos. Último fallo: ${motivo}`,
    };
  }
  const ahora = input.ahora ?? new Date();
  return {
    estado: "reintentando",
    proximoIntentoEn: new Date(ahora.getTime() + esperaReintentoMs(input.intentos)).toISOString(),
    motivo,
  };
}

/** ¿Es este fallo un conflicto de concurrencia (CAS) y por tanto transitorio? */
export function esConflictoCas(motivo: string): boolean {
  return /CONFLICT:|cambió durante la extracción|conflicto de concurrencia/i.test(motivo);
}

export type TrabajoReclamable = {
  estado: EstadoTrabajo;
  proximoIntentoEn: string;
  leaseDueno: string;
  leaseExpiraEn: string;
};

/**
 * Un trabajo se puede reclamar si está pendiente, si su reintento ya venció,
 * o si está en curso con el lease caducado (el dueño murió: Worker
 * reciclado, despliegue, timeout). Nunca si el lease sigue vivo.
 */
export function puedeReclamarse(trabajo: TrabajoReclamable, ahora: Date = new Date()): boolean {
  if (trabajo.estado === "pendiente") return true;
  if (trabajo.estado === "reintentando") {
    const cuando = Date.parse(trabajo.proximoIntentoEn);
    return !Number.isFinite(cuando) || cuando <= ahora.getTime();
  }
  if (trabajo.estado === "en_curso") {
    const expira = Date.parse(trabajo.leaseExpiraEn);
    return !Number.isFinite(expira) || expira <= ahora.getTime();
  }
  return false;
}

export function leaseHasta(ahora: Date = new Date()): string {
  return new Date(ahora.getTime() + LEASE_COLA_MS).toISOString();
}

/**
 * Salida automática de los estados del expediente que antes no la tenían.
 *
 * - «contraste»: hay propuestas extraídas esperando publicación/revisión.
 *   Si la publicación automática estaba pedida (autoPublish persistido en
 *   el expediente) y no hay discrepancias que exijan ojo humano, la salida
 *   es encolar el procesado (que publica por el circuito de siempre); con
 *   autoPublish=false la revisión manual es deliberada y con discrepancias
 *   también manda el ojo humano: en ambos casos NO se encola nada, el
 *   expediente espera a una persona, no a un reintento.
 * - «observado»: el intento terminó con rechazo. Solo se reencola si el
 *   recibo marcó el fallo como reintentable (transitorio/CAS); un rechazo
 *   determinista queda observado con su motivo, sin bucle.
 * - «recibido» / «extraccion_en_curso» con lease caducado: se reencola.
 */
export type SalidaAutomatica =
  | { accion: "encolar"; motivo: string }
  | { accion: "esperar_persona"; motivo: string }
  | { accion: "ninguna"; motivo: string };

export function salidaAutomatica(input: {
  processingStage: string;
  status: string;
  discrepancyCount: number;
  retryWorthy: boolean | null;
  /** Publicación automática persistida en el expediente (auto_publish). */
  autoPublish: boolean;
  updatedAt: string;
  ahora?: Date;
}): SalidaAutomatica {
  const ahora = input.ahora ?? new Date();
  if (input.processingStage === "contraste") {
    if (!input.autoPublish) {
      return {
        accion: "esperar_persona",
        motivo: "Contraste en revisión manual deliberada (autoPublish=false): espera a una persona, la cola no lo publica.",
      };
    }
    if (input.discrepancyCount > 0) {
      return {
        accion: "esperar_persona",
        motivo: "Contraste con discrepancias: espera revisión humana, no reintento.",
      };
    }
    return {
      accion: "encolar",
      motivo: "Contraste sin discrepancias: se encola la publicación automática.",
    };
  }
  if (input.processingStage === "observado" || input.status === "observado") {
    if (input.retryWorthy === true) {
      return { accion: "encolar", motivo: "Observado por fallo transitorio: se reencola." };
    }
    return {
      accion: "esperar_persona",
      motivo: "Observado por rechazo determinista: queda con su motivo, sin bucle de reintentos.",
    };
  }
  if (input.processingStage === "recibido" || input.processingStage === "extraccion_en_curso") {
    const desde = Date.parse(input.updatedAt);
    if (!Number.isFinite(desde) || ahora.getTime() - desde >= LEASE_COLA_MS) {
      return { accion: "encolar", motivo: "Expediente interrumpido con lease caducado: se reencola." };
    }
    return { accion: "ninguna", motivo: "Procesamiento en curso con lease vivo." };
  }
  return { accion: "ninguna", motivo: "Estado sin salida automática pendiente." };
}

/**
 * Interruptor de la cola y migración por tipo de archivo.
 *
 * Apagado por defecto: sin COLA_DURABLE=1 en vars del Worker, la subida
 * sigue el circuito actual (waitUntil + disparos a GitHub). Con el
 * interruptor encendido, COLA_DURABLE_TIPOS limita qué extensiones entran
 * por la cola (lista separada por comas; vacío = todas), para migrar tipo
 * a tipo empezando por el más seguro.
 */
export function colaDurableActiva(env: Record<string, unknown>): boolean {
  return env.COLA_DURABLE === "1" || env.COLA_DURABLE === "true";
}

export function tipoEnColaDurable(env: Record<string, unknown>, extension: string): boolean {
  if (!colaDurableActiva(env)) return false;
  const tipos = String(env.COLA_DURABLE_TIPOS ?? "")
    .split(",")
    .map((tipo) => tipo.trim().toLowerCase().replace(/^\./, ""))
    .filter(Boolean);
  if (!tipos.length) return true;
  return tipos.includes(extension.trim().toLowerCase().replace(/^\./, ""));
}

/**
 * Conversiones pesadas que siguen en GitHub Actions (binarios que el Worker
 * no tiene): Project .mpp, DWG, Excel antiguo .xls y PDF grande a comprimir.
 * La cola no las procesa; las deja al circuito actual.
 */
export const EXTENSIONES_GITHUB = new Set(["mpp", "dwg", "xls"]);

export function esConversionPesada(extension: string, sizeBytes: number, largePdfBytes: number): boolean {
  const ext = extension.trim().toLowerCase().replace(/^\./, "");
  if (EXTENSIONES_GITHUB.has(ext)) return true;
  return ext === "pdf" && sizeBytes > largePdfBytes;
}

/** Clave de idempotencia: un solo trabajo vivo por expediente y tipo. */
export function claveIdempotencia(fileId: string, tipo: TipoTrabajo = "procesar_archivo"): string {
  return `${tipo}:${fileId}`;
}

/**
 * ¿Está un expediente dentro del alcance de la cola ahora mismo?
 * Interruptor encendido, tipo migrado y no conversión pesada. Es el mismo
 * criterio que aplica la subida al diferir; el barrido de atascados debe
 * aplicar el mismo, o encender la cola «sólo para csv» encolaría también
 * contrastes históricos de otros tipos (y .mpp/.xls/PDF grandes que la
 * cola no procesa) en la primera pasada del cron. Fase 5.
 */
export function expedienteEnAlcanceCola(
  env: Record<string, unknown>,
  extension: string,
  sizeBytes: number,
  largePdfBytes: number,
): boolean {
  return tipoEnColaDurable(env, extension) &&
    !esConversionPesada(extension, sizeBytes, largePdfBytes);
}
