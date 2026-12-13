/**
 * Fase 4: subida directa a R2 con URL firmada (módulo puro).
 *
 * Aquí viven las decisiones comprobables sin infraestructura: interruptor,
 * límites por tipo, validación de lo declarado, huella de contenido
 * (magic bytes), firma SigV4 con WebCrypto (sin dependencias nuevas) y
 * SHA-256 incremental para verificar el objeto en streaming sin cargar el
 * archivo entero en memoria. La parte con efectos (D1, R2, disparos) vive
 * en lib/subida-directa-run.ts. Ver docs/subida-directa-r2.md.
 *
 * Normas del repositorio: mensajes en español de España; ningún motivo
 * incluye importes ni secretos.
 */

/** Caducidad de la URL firmada y del plazo para confirmar: 30 minutos. */
export const CADUCIDAD_SUBIDA_DIRECTA_SEGUNDOS = 30 * 60;

/** Gracia tras caducar antes de que el barrido borre el objeto huérfano. */
export const GRACIA_LIMPIEZA_MS = 15 * 60 * 1_000;

const MB = 1024 * 1024;

/**
 * Límites por extensión, acordes al lector que procesa cada tipo:
 * - PDF y DWG admiten archivos grandes porque su procesado pesado ya sale
 *   del Worker (compresión y conversión en GitHub Actions).
 * - MPP también se convierte fuera.
 * - El resto se lee dentro del Worker, así que conserva el techo actual
 *   de 50 MB (o menos en texto e imágenes, que no necesitan más).
 */
export const LIMITES_SUBIDA_DIRECTA: Record<string, number> = {
  pdf: 200 * MB,
  dwg: 200 * MB,
  mpp: 100 * MB,
  zip: 50 * MB,
  xlsx: 50 * MB,
  xls: 50 * MB,
  docx: 50 * MB,
  doc: 50 * MB,
  pptx: 50 * MB,
  ppt: 50 * MB,
  png: 25 * MB,
  jpg: 25 * MB,
  jpeg: 25 * MB,
  csv: 25 * MB,
  json: 25 * MB,
  xml: 25 * MB,
  html: 25 * MB,
  htm: 25 * MB,
};

export const MIME_CANONICO: Record<string, string> = {
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  dwg: "image/vnd.dwg",
  htm: "text/html",
  html: "text/html",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  json: "application/json",
  mpp: "application/vnd.ms-project",
  pdf: "application/pdf",
  png: "image/png",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xml: "application/xml",
  zip: "application/zip",
};

/** Alias que los navegadores y sistemas operativos declaran a veces. */
const MIME_ALIAS: Record<string, string[]> = {
  csv: ["text/plain", "application/vnd.ms-excel"],
  dwg: ["application/acad", "application/x-acad", "application/autocad_dwg", "image/x-dwg"],
  jpg: ["image/jpg"],
  jpeg: ["image/jpg"],
  mpp: ["application/ms-project", "application/x-ms-project"],
  pdf: ["application/x-pdf"],
  xls: ["application/x-excel"],
  xml: ["text/xml"],
  zip: ["application/x-zip-compressed", "multipart/x-zip"],
};

export function extensionDe(nombre: string): string {
  const limpio = nombre.split(/[\\/]/).pop() ?? "";
  const punto = limpio.lastIndexOf(".");
  return punto > 0 ? limpio.slice(punto + 1).toLowerCase() : "";
}

export function formatearLimite(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`;
}

/** Interruptor de convivencia, apagado por defecto como el de la cola. */
export function subidaDirectaActiva(env: Record<string, unknown>): boolean {
  return env.SUBIDA_DIRECTA_R2 === "1" || env.SUBIDA_DIRECTA_R2 === "true";
}

export type ConfigSubidaDirecta = {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

/**
 * Nombres que faltan para poder firmar (solo nombres, nunca valores).
 * Las credenciales S3 de R2 no existen todavía en la cuenta: mientras
 * falte alguna, la ruta responde «sin configurar» y el panel sigue con la
 * subida actual. Ver docs/subida-directa-r2.md.
 */
export function configuracionQueFalta(env: Record<string, unknown>): string[] {
  const faltan: string[] = [];
  if (!String(env.R2_ACCOUNT_ID ?? "").trim()) faltan.push("R2_ACCOUNT_ID");
  if (!String(env.R2_BUCKET_NAME ?? "").trim()) faltan.push("R2_BUCKET_NAME");
  if (!String(env.R2_S3_ACCESS_KEY_ID ?? "").trim()) faltan.push("R2_S3_ACCESS_KEY_ID");
  if (!String(env.R2_S3_SECRET_ACCESS_KEY ?? "").trim()) faltan.push("R2_S3_SECRET_ACCESS_KEY");
  return faltan;
}

export function leerConfiguracion(env: Record<string, unknown>): ConfigSubidaDirecta | null {
  if (configuracionQueFalta(env).length) return null;
  return {
    accountId: String(env.R2_ACCOUNT_ID).trim(),
    bucket: String(env.R2_BUCKET_NAME).trim(),
    accessKeyId: String(env.R2_S3_ACCESS_KEY_ID).trim(),
    secretAccessKey: String(env.R2_S3_SECRET_ACCESS_KEY).trim(),
  };
}

export type DeclaracionSubida = {
  fileName: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
};

export type ValidacionDeclaracion =
  | { ok: true; extension: string; mimeCanonico: string; limiteBytes: number }
  | { ok: false; codigo: string; estadoHttp: number; mensaje: string };

/**
 * Valida lo declarado antes de firmar nada: extensión en lista blanca,
 * tamaño dentro del límite de su tipo, tipo MIME coherente con la
 * extensión y SHA-256 con forma de huella. El mensaje dice el límite
 * concreto para que la persona sepa qué hacer sin reintentar a ciegas.
 */
export function validarDeclaracion(declaracion: DeclaracionSubida): ValidacionDeclaracion {
  const extension = extensionDe(declaracion.fileName ?? "");
  const limiteBytes = LIMITES_SUBIDA_DIRECTA[extension];
  if (!extension || !limiteBytes) {
    return {
      ok: false,
      codigo: "formato_no_admitido",
      estadoHttp: 415,
      mensaje: "Formato no admitido. Usa Excel, CSV/JSON, PowerPoint, PDF, Word, MPP, DWG, imagen o ZIP.",
    };
  }
  if (!Number.isInteger(declaracion.sizeBytes) || declaracion.sizeBytes <= 0) {
    return {
      ok: false,
      codigo: "archivo_vacio",
      estadoHttp: 400,
      mensaje: "El archivo está vacío o su tamaño no es válido. Selecciona el archivo de nuevo.",
    };
  }
  if (declaracion.sizeBytes > limiteBytes) {
    return {
      ok: false,
      codigo: "supera_limite",
      estadoHttp: 413,
      mensaje: `El archivo supera el límite de ${formatearLimite(limiteBytes)} para archivos .${extension}. Reduce su tamaño o divídelo antes de subirlo.`,
    };
  }
  const mimeCanonico = MIME_CANONICO[extension];
  const mimeDeclarado = String(declaracion.mimeType ?? "").trim().toLowerCase().split(";")[0].trim();
  const mimeAceptado = !mimeDeclarado
    || mimeDeclarado === "application/octet-stream"
    || mimeDeclarado === mimeCanonico
    || (MIME_ALIAS[extension] ?? []).includes(mimeDeclarado);
  if (!mimeAceptado) {
    return {
      ok: false,
      codigo: "tipo_no_coincide",
      estadoHttp: 415,
      mensaje: `El tipo declarado (${mimeDeclarado}) no coincide con la extensión .${extension}. Comprueba que el archivo es realmente un .${extension} y vuelve a intentarlo.`,
    };
  }
  if (!/^[0-9a-f]{64}$/.test(String(declaracion.sha256 ?? "").trim().toLowerCase())) {
    return {
      ok: false,
      codigo: "huella_no_valida",
      estadoHttp: 400,
      mensaje: "No se pudo calcular la huella del archivo. Vuelve a seleccionarlo e inténtalo de nuevo.",
    };
  }
  return { ok: true, extension, mimeCanonico, limiteBytes };
}

/**
 * Clave única por expediente bajo un prefijo inequívoco. El identificador
 * de la sesión es también el del expediente que nacerá al confirmar, así
 * que la clave ya nace atada a su expediente y el barrido de huérfanos
 * solo mira este prefijo.
 */
export function claveObjetoDirecto(fileId: string, safeName: string): string {
  return `direct-uploads/${fileId}/${safeName}`;
}

function empiezaPor(bytes: Uint8Array, firma: number[]): boolean {
  if (bytes.length < firma.length) return false;
  return firma.every((byte, indice) => bytes[indice] === byte);
}

function textoInicial(bytes: Uint8Array): string {
  let inicio = 0;
  // BOM UTF-8.
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) inicio = 3;
  return new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.slice(inicio, inicio + 512))
    .replace(/^\s+/, "");
}

function pareceTexto(bytes: Uint8Array): boolean {
  if (!bytes.length) return false;
  let controles = 0;
  for (const byte of bytes) {
    if (byte === 0) return false;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) controles += 1;
  }
  return controles / bytes.length < 0.02;
}

const FIRMA_OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FIRMA_ZIP = [0x50, 0x4b, 0x03, 0x04];

/**
 * Comprueba el tipo real por los primeros bytes (magic bytes), no por el
 * nombre: un ejecutable renombrado a .pdf no pasa. Los formatos de texto
 * se comprueban como texto y, cuando tienen marca de apertura, por ella.
 */
export function contenidoCoincideConExtension(
  primerosBytes: Uint8Array,
  extension: string,
): { ok: boolean; mensaje: string } {
  const ext = extension.toLowerCase();
  const noCoincide = {
    ok: false,
    mensaje: `El contenido del archivo no corresponde a un .${ext}. Comprueba que no se ha renombrado otro formato y vuelve a subir el original.`,
  };
  if (!primerosBytes.length) return noCoincide;
  switch (ext) {
    case "pdf":
      return empiezaPor(primerosBytes, [0x25, 0x50, 0x44, 0x46, 0x2d]) ? { ok: true, mensaje: "" } : noCoincide;
    case "png":
      return empiezaPor(primerosBytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        ? { ok: true, mensaje: "" }
        : noCoincide;
    case "jpg":
    case "jpeg":
      return empiezaPor(primerosBytes, [0xff, 0xd8, 0xff]) ? { ok: true, mensaje: "" } : noCoincide;
    case "zip":
    case "docx":
    case "xlsx":
    case "pptx":
      // ZIP normal, ZIP vacío (PK\x05\x06) o ZIP partido (PK\x07\x08).
      return empiezaPor(primerosBytes, FIRMA_ZIP)
        || empiezaPor(primerosBytes, [0x50, 0x4b, 0x05, 0x06])
        || empiezaPor(primerosBytes, [0x50, 0x4b, 0x07, 0x08])
        ? { ok: true, mensaje: "" }
        : noCoincide;
    case "doc":
    case "xls":
    case "ppt":
    case "mpp":
      // Contenedor OLE de Office/Project clásico.
      return empiezaPor(primerosBytes, FIRMA_OLE) ? { ok: true, mensaje: "" } : noCoincide;
    case "dwg": {
      // Cabecera DWG: «AC10xx» / «AC1.xxx» según versión.
      const cabecera = new TextDecoder("ascii").decode(primerosBytes.slice(0, 6));
      return /^AC1[0-9.]/.test(cabecera) ? { ok: true, mensaje: "" } : noCoincide;
    }
    case "json": {
      const texto = textoInicial(primerosBytes);
      return pareceTexto(primerosBytes) && (texto.startsWith("{") || texto.startsWith("["))
        ? { ok: true, mensaje: "" }
        : noCoincide;
    }
    case "xml":
    case "html":
    case "htm": {
      const texto = textoInicial(primerosBytes);
      return pareceTexto(primerosBytes) && texto.startsWith("<") ? { ok: true, mensaje: "" } : noCoincide;
    }
    case "csv":
      return pareceTexto(primerosBytes) ? { ok: true, mensaje: "" } : noCoincide;
    default:
      return noCoincide;
  }
}

/* ------------------------------------------------------------------ */
/* SHA-256 incremental (sin dependencias)                              */
/*                                                                     */
/* crypto.subtle.digest exige el archivo entero en memoria, que es     */
/* justo lo que esta fase evita. Esta implementación procesa por       */
/* trozos: la usa el panel para huellar el archivo en streaming y el  */
/* servidor como respaldo cuando R2 no expone la suma del objeto.      */
/* ------------------------------------------------------------------ */

const K_SHA256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(valor: number, bits: number): number {
  return (valor >>> bits) | (valor << (32 - bits));
}

export class Sha256Incremental {
  private estado = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private resto = new Uint8Array(0);
  private total = 0;

  actualizar(trozo: Uint8Array): void {
    this.total += trozo.length;
    const datos = this.resto.length
      ? (() => {
          const unido = new Uint8Array(this.resto.length + trozo.length);
          unido.set(this.resto);
          unido.set(trozo, this.resto.length);
          return unido;
        })()
      : trozo;
    const bloques = Math.floor(datos.length / 64);
    for (let bloque = 0; bloque < bloques; bloque += 1) {
      this.procesarBloque(datos.subarray(bloque * 64, bloque * 64 + 64));
    }
    this.resto = datos.slice(bloques * 64);
  }

  private procesarBloque(bloque: Uint8Array): void {
    const w = new Uint32Array(64);
    const vista = new DataView(bloque.buffer, bloque.byteOffset, 64);
    for (let i = 0; i < 16; i += 1) w[i] = vista.getUint32(i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = this.estado;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + K_SHA256[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    const sumas = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i += 1) {
      this.estado[i] = (this.estado[i] + sumas[i]) >>> 0;
    }
  }

  /** Huella hexadecimal. No reutilizar la instancia tras llamarlo. */
  digestHex(): string {
    const bitsAltos = Math.floor(this.total / 0x20000000);
    const bitsBajos = (this.total * 8) >>> 0;
    // Cola: 0x80, ceros y la longitud en bits (8 bytes), hasta cerrar
    // un múltiplo de 64 junto con el resto pendiente.
    const longitudCola = 9 + ((64 - ((this.resto.length + 9) % 64)) % 64);
    const cola = new Uint8Array(longitudCola);
    cola[0] = 0x80;
    const vista = new DataView(cola.buffer);
    vista.setUint32(cola.length - 8, bitsAltos);
    vista.setUint32(cola.length - 4, bitsBajos);
    const datos = new Uint8Array(this.resto.length + cola.length);
    datos.set(this.resto);
    datos.set(cola, this.resto.length);
    for (let bloque = 0; bloque < datos.length / 64; bloque += 1) {
      this.procesarBloque(datos.subarray(bloque * 64, bloque * 64 + 64));
    }
    return Array.from(this.estado)
      .map((palabra) => palabra.toString(16).padStart(8, "0"))
      .join("");
  }
}

/** Huella de un flujo sin cargarlo entero: memoria acotada al trozo. */
export async function sha256DeFlujo(
  flujo: ReadableStream<Uint8Array>,
): Promise<{ sha256: string; bytes: number }> {
  const lector = flujo.getReader();
  const huella = new Sha256Incremental();
  let bytes = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    if (value?.length) {
      bytes += value.length;
      huella.actualizar(value);
    }
  }
  return { sha256: huella.digestHex(), bytes };
}

export function hexABase64(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  let binario = "";
  for (const byte of bytes) binario += String.fromCharCode(byte);
  return btoa(binario);
}

export function bufferAHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/* ------------------------------------------------------------------ */
/* Firma SigV4 (URL prefirmada) con WebCrypto, sin dependencias        */
/* ------------------------------------------------------------------ */

function codificarRfc3986(texto: string): string {
  return encodeURIComponent(texto).replace(/[!'()*]/g, (caracter) =>
    `%${caracter.charCodeAt(0).toString(16).toUpperCase()}`);
}

async function hmacSha256(clave: ArrayBuffer | Uint8Array, mensaje: string): Promise<ArrayBuffer> {
  const claveCrypto = await crypto.subtle.importKey(
    "raw",
    clave as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", claveCrypto, new TextEncoder().encode(mensaje));
}

export type PeticionFirmable = {
  metodo: string;
  host: string;
  /** Ruta sin codificar, p. ej. "/direct-uploads/<id>/archivo.pdf". */
  ruta: string;
  /** Cabeceras que quedan atadas por la firma (además de host). */
  cabeceras: Record<string, string>;
  expiraSegundos: number;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  servicio?: string;
  ahora?: Date;
};

/**
 * URL prefirmada SigV4 con carga sin firmar (UNSIGNED-PAYLOAD): la
 * integridad la atan las cabeceras firmadas (tipo, tamaño exacto y suma
 * SHA-256), que el navegador debe enviar tal cual o R2 rechaza el PUT.
 */
export async function firmarUrlS3(peticion: PeticionFirmable): Promise<string> {
  const ahora = peticion.ahora ?? new Date();
  const fechaHora = ahora.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const fecha = fechaHora.slice(0, 8);
  const servicio = peticion.servicio ?? "s3";
  const ambito = `${fecha}/${peticion.region}/${servicio}/aws4_request`;

  const cabeceras = new Map<string, string>();
  cabeceras.set("host", peticion.host);
  for (const [nombre, valor] of Object.entries(peticion.cabeceras)) {
    cabeceras.set(nombre.toLowerCase(), valor.trim().replace(/\s+/g, " "));
  }
  const nombresFirmados = [...cabeceras.keys()].sort();
  const cabecerasCanonicas = nombresFirmados
    .map((nombre) => `${nombre}:${cabeceras.get(nombre)}\n`)
    .join("");

  const parametros: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${peticion.accessKeyId}/${ambito}`],
    ["X-Amz-Date", fechaHora],
    ["X-Amz-Expires", String(peticion.expiraSegundos)],
    ["X-Amz-SignedHeaders", nombresFirmados.join(";")],
  ];
  const consultaCanonica = parametros
    .map(([nombre, valor]) => [codificarRfc3986(nombre), codificarRfc3986(valor)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([nombre, valor]) => `${nombre}=${valor}`)
    .join("&");
  const rutaCanonica = peticion.ruta.split("/").map(codificarRfc3986).join("/");

  const peticionCanonica = [
    peticion.metodo.toUpperCase(),
    rutaCanonica,
    consultaCanonica,
    cabecerasCanonicas,
    nombresFirmados.join(";"),
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const huellaPeticion = bufferAHex(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(peticionCanonica)),
  );
  const textoAFirmar = ["AWS4-HMAC-SHA256", fechaHora, ambito, huellaPeticion].join("\n");

  let clave: ArrayBuffer | Uint8Array = new TextEncoder().encode(`AWS4${peticion.secretAccessKey}`);
  clave = await hmacSha256(clave, fecha);
  clave = await hmacSha256(clave, peticion.region);
  clave = await hmacSha256(clave, servicio);
  clave = await hmacSha256(clave, "aws4_request");
  const firma = bufferAHex(await hmacSha256(clave, textoAFirmar));

  return `https://${peticion.host}${rutaCanonica}?${consultaCanonica}&X-Amz-Signature=${firma}`;
}

export type AutorizacionFirmada = {
  url: string;
  /** Cabeceras exactas que el navegador debe enviar en el PUT. */
  cabeceras: Record<string, string>;
  expiraEn: string;
};

/**
 * Firma el PUT directo a R2: clave fijada por el servidor, tipo canónico,
 * tamaño exacto y suma SHA-256 atados en la firma, caducidad corta.
 * Endpoint S3 de R2 con estilo virtual-hosted y región «auto».
 */
export async function firmarSubidaDirectaR2(input: {
  config: ConfigSubidaDirecta;
  claveObjeto: string;
  mimeCanonico: string;
  sizeBytes: number;
  sha256: string;
  fileId: string;
  ahora?: Date;
}): Promise<AutorizacionFirmada> {
  const ahora = input.ahora ?? new Date();
  const host = `${input.config.bucket}.${input.config.accountId}.r2.cloudflarestorage.com`;
  const cabeceras: Record<string, string> = {
    "Content-Type": input.mimeCanonico,
    "Content-Length": String(input.sizeBytes),
    "x-amz-checksum-sha256": hexABase64(input.sha256.toLowerCase()),
    "x-amz-meta-araya-file-id": input.fileId,
    "x-amz-meta-araya-sha256": input.sha256.toLowerCase(),
  };
  const url = await firmarUrlS3({
    metodo: "PUT",
    host,
    ruta: `/${input.claveObjeto}`,
    cabeceras,
    expiraSegundos: CADUCIDAD_SUBIDA_DIRECTA_SEGUNDOS,
    accessKeyId: input.config.accessKeyId,
    secretAccessKey: input.config.secretAccessKey,
    region: "auto",
    ahora,
  });
  // Content-Length lo pone el navegador según el cuerpo; no se puede fijar
  // a mano desde fetch, pero su valor coincide con el firmado porque el
  // cuerpo es el archivo declarado. No se devuelve para no pedirlo.
  const cabecerasCliente = { ...cabeceras };
  delete cabecerasCliente["Content-Length"];
  return {
    url,
    cabeceras: cabecerasCliente,
    expiraEn: new Date(ahora.getTime() + CADUCIDAD_SUBIDA_DIRECTA_SEGUNDOS * 1_000).toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Sesión de subida: estados y decisiones                              */
/* ------------------------------------------------------------------ */

export type EstadoSesionSubida =
  | "pendiente"
  | "confirmando"
  | "confirmada"
  | "rechazada"
  | "expirada";

export type SesionSubida = {
  id: string;
  uploaderEmail: string;
  status: EstadoSesionSubida;
  expiresAt: string;
  cleanedAt: string;
};

export type DecisionConfirmacion =
  | { accion: "confirmar" }
  | { accion: "ya_confirmada" }
  | { accion: "rechazar"; codigo: string; estadoHttp: number; mensaje: string };

/**
 * La confirmación solo vale para la clave emitida a ese usuario, sin
 * caducar y una sola vez: una sesión confirmada no crea otro expediente
 * (responde «ya confirmada» con el mismo expediente), y una rechazada o
 * caducada no resucita.
 */
export function decidirConfirmacion(input: {
  sesion: SesionSubida;
  emailUsuario: string;
  ahora?: Date;
}): DecisionConfirmacion {
  const ahora = input.ahora ?? new Date();
  if (input.sesion.uploaderEmail.trim().toLowerCase() !== input.emailUsuario.trim().toLowerCase()) {
    return {
      accion: "rechazar",
      codigo: "sesion_ajena",
      estadoHttp: 403,
      mensaje: "Esta subida directa pertenece a otra persona. Sube el archivo desde tu sesión.",
    };
  }
  if (input.sesion.status === "confirmada") return { accion: "ya_confirmada" };
  if (input.sesion.status === "rechazada") {
    return {
      accion: "rechazar",
      codigo: "sesion_rechazada",
      estadoHttp: 409,
      mensaje: "Esta subida directa ya fue rechazada al verificarse. Vuelve a seleccionar el archivo para intentarlo de nuevo.",
    };
  }
  if (input.sesion.status === "expirada" || Date.parse(input.sesion.expiresAt) <= ahora.getTime()) {
    return {
      accion: "rechazar",
      codigo: "sesion_caducada",
      estadoHttp: 410,
      mensaje: "La autorización de subida ha caducado. Vuelve a seleccionar el archivo para obtener una nueva.",
    };
  }
  return { accion: "confirmar" };
}

/**
 * Qué sesiones debe limpiar el barrido: pendientes caducadas pasado el
 * margen de gracia (su objeto, si llegó a R2, ya no puede confirmarse) y
 * rechazadas/caducadas cuyo objeto aún no consta borrado.
 */
export function sesionParaLimpiar(sesion: SesionSubida, ahora: Date = new Date()): boolean {
  if (sesion.status === "confirmada" || sesion.cleanedAt) return false;
  if (sesion.status === "rechazada" || sesion.status === "expirada") return true;
  const caduca = Date.parse(sesion.expiresAt);
  return Number.isFinite(caduca) && caduca + GRACIA_LIMPIEZA_MS <= ahora.getTime();
}
