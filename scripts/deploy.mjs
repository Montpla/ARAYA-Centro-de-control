#!/usr/bin/env node
// Pipeline de despliegue en un solo comando: `npm run deploy`.
//
// Antes de este script, publicar en producción eran cinco pasos manuales
// (typecheck, build, tests, wrangler deploy, y una comprobación aparte que
// alguien tenía que acordarse de hacer a mano). Ese "alguien tiene que
// acordarse" es exactamente el patrón de bug que esta sesión pasó
// corrigiendo uno por uno en los datos vivos del dashboard — aquí se aplica
// el mismo principio al propio proceso de publicación: un solo comando que
// no se puede ejecutar a medias ni saltarse un paso sin que falle a la vista.
//
// La verificación final contra producción es la parte más importante y la
// que más se olvidaba: confirma con datos reales, no solo con que el build
// compile, que la aplicación desplegada funciona. Solo corre si existen
// DEPLOY_VERIFY_EMAIL/DEPLOY_VERIFY_PIN en el entorno local — nunca deben
// escribirse aquí ni en ningún archivo commiteado; van en variables de
// entorno o en un .dev.vars local que ya está en .gitignore.
//
// Antes de publicar corre además el aprovisionamiento de las fases 2-5
// (migraciones D1 0031-0035, colas, secreto interno, CORS y credenciales
// R2): ver aprovisionarProduccion() más abajo. Las migraciones son el único
// paso que detiene el despliegue si falla; el resto avisa y sigue, porque
// los interruptores COLA_DURABLE/SUBIDA_DIRECTA_R2 nacen apagados y este
// script no los toca.

import { execSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const PRODUCTION_URL = "https://araya-centro-control.grupobricket.workers.dev";
const WRANGLER_CONFIG = "wrangler.deploy.jsonc";

function run(label, command) {
  console.log(`\n▶ ${label}`);
  console.log(`  $ ${command}`);
  try {
    execSync(command, { stdio: "inherit" });
    console.log(`✔ ${label}`);
  } catch {
    console.error(`\n✖ Falló: ${label}`);
    console.error("  El pipeline se detiene aquí. Nada de lo que sigue se ejecuta hasta que esto pase.");
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Aprovisionamiento previo a publicar (fases 2-5)
//
// Las fases 2-5 llegan en PR apilados (#332-#335) y su código selecciona
// columnas/tablas nuevas desde el arranque: desplegar una fase sin su
// migración rompería producción. Hasta ahora las migraciones se aplicaban a
// mano con migrate-d1.yml y los pasos de Cloudflare (colas, secreto interno,
// token R2 y CORS) eran manuales (docs/operacion.md, docs/cola-durable.md y
// docs/subida-directa-r2.md en la rama de la Fase 5). Este paso los hace
// dentro del propio despliegue, antes de `wrangler deploy`, para poder
// fusionar las fases en orden sin disparar workflows manuales entre fase y
// fase. Todo ocurre en GitHub Actions (o en local) con el token que ya usa
// deploy.yml; ningún secreto se imprime ni se escribe en el repo.
//
// Reglas:
// - Migraciones 0031-0035 idempotentes y con parada dura: si una falla, el
//   despliegue se detiene antes de publicar código que la necesita. El SQL
//   va embebido porque drizzle/0031-0035 aún no está en main cuando este
//   paso se fusiona; es el mismo SQL de esos archivos, con guardas de
//   existencia (CREATE ... IF NOT EXISTS y PRAGMA table_info antes de cada
//   ADD COLUMN), así que reaplicarlo en cada despliegue es inocuo y el
//   registro dice qué se aplicó y qué ya existía.
// - Contraste histórico protegido una sola vez (tras la 0032): la columna
//   auto_publish nace a 1 también para expedientes antiguos en «contraste»
//   que esperan revisión manual deliberada; se ponen a 0 y queda una marca
//   en D1 para no volver a tocarlos en despliegues siguientes (un contraste
//   nuevo con publicación automática pedida no debe apagarse al desplegar).
// - Cloudflare best-effort: colas, secreto COLA_INTERNA_TOKEN (solo si no
//   existe, generado aquí y nunca impreso), CORS del bucket y credenciales
//   S3 de R2. Si el token de despliegue no tiene permiso para algo, se avisa
//   como pendiente y el despliegue sigue: los interruptores nacen apagados,
//   así que nada de esto es requisito para publicar el código de las fases.
// - Este script NO cambia vars de interruptores (COLA_DURABLE,
//   COLA_DURABLE_TIPOS, SUBIDA_DIRECTA_R2): el encendido va después de
//   fusionar las fases 2-5, en su propio cambio. Tampoco declara el binding
//   de colas en wrangler.deploy.jsonc (eso también va con el encendido; las
//   colas deben existir antes de declararlas, y por eso se crean aquí).
// - Sólo producción: staging despliega con staging-deploy.yml, que no usa
//   este script, y su aprovisionamiento sigue siendo manual.

export const COLAS_CLOUDFLARE = ["araya-archivos", "araya-archivos-dlq"];
export const SECRETO_COLA_INTERNA = "COLA_INTERNA_TOKEN";
export const SECRETOS_R2_S3 = ["R2_S3_ACCESS_KEY_ID", "R2_S3_SECRET_ACCESS_KEY", "R2_ACCOUNT_ID"];
export const NOMBRE_TOKEN_R2 = "araya-subida-directa-produccion";

// CORS exacto de docs/subida-directa-r2.md para producción (origen del panel,
// nunca "*"), en el formato que espera `wrangler r2 bucket cors set`.
export const POLITICA_CORS_R2 = {
  rules: [
    {
      allowed: {
        origins: [PRODUCTION_URL],
        methods: ["PUT"],
        headers: [
          "content-type",
          "x-amz-checksum-sha256",
          "x-amz-meta-araya-file-id",
          "x-amz-meta-araya-sha256",
        ],
      },
      exposeHeaders: ["ETag"],
      maxAgeSeconds: 3600,
    },
  ],
};

// Pasos de migración en orden. Las definiciones de tabla/columna son las de
// drizzle/0031-0035 en la rama de la Fase 5, sin cambiar tipos ni valores por
// defecto; sólo se añade IF NOT EXISTS a los CREATE.
export const PASOS_MIGRACION = [
  {
    migracion: "0031",
    tipo: "objeto",
    nombre: "file_processing_jobs",
    sql:
      "CREATE TABLE IF NOT EXISTS file_processing_jobs (" +
      "id text PRIMARY KEY NOT NULL, " +
      "file_id text NOT NULL, " +
      "kind text DEFAULT 'procesar_archivo' NOT NULL, " +
      "status text DEFAULT 'pendiente' NOT NULL, " +
      "idempotency_key text NOT NULL, " +
      "attempts integer DEFAULT 0 NOT NULL, " +
      "next_retry_at text DEFAULT '' NOT NULL, " +
      "lease_owner text DEFAULT '' NOT NULL, " +
      "lease_expires_at text DEFAULT '' NOT NULL, " +
      "heartbeat_at text DEFAULT '' NOT NULL, " +
      "last_error text DEFAULT '' NOT NULL, " +
      "enqueued_by text DEFAULT '' NOT NULL, " +
      "created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, " +
      "updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, " +
      "completed_at text DEFAULT '' NOT NULL)",
  },
  {
    migracion: "0031",
    tipo: "objeto",
    nombre: "file_processing_jobs_status_retry_idx",
    sql: "CREATE INDEX IF NOT EXISTS file_processing_jobs_status_retry_idx ON file_processing_jobs (status, next_retry_at)",
  },
  {
    migracion: "0031",
    tipo: "objeto",
    nombre: "file_processing_jobs_file_idx",
    sql: "CREATE INDEX IF NOT EXISTS file_processing_jobs_file_idx ON file_processing_jobs (file_id)",
  },
  {
    migracion: "0031",
    tipo: "objeto",
    nombre: "file_processing_jobs_lease_idx",
    sql: "CREATE INDEX IF NOT EXISTS file_processing_jobs_lease_idx ON file_processing_jobs (status, lease_expires_at)",
  },
  {
    migracion: "0031",
    tipo: "objeto",
    nombre: "file_processing_jobs_vivo_idx",
    sql:
      "CREATE UNIQUE INDEX IF NOT EXISTS file_processing_jobs_vivo_idx ON file_processing_jobs (idempotency_key) " +
      "WHERE status IN ('pendiente', 'en_curso', 'reintentando')",
  },
  {
    migracion: "0032",
    tipo: "columna",
    nombre: "auto_publish",
    sql: "ALTER TABLE uploaded_files ADD auto_publish integer DEFAULT 1 NOT NULL",
  },
  // Tras la 0032 y antes de seguir: proteger el contraste histórico.
  { migracion: "0032", tipo: "contraste", nombre: "contraste_historico" },
  {
    migracion: "0033",
    tipo: "columna",
    nombre: "detected_profiles_json",
    sql: "ALTER TABLE uploaded_files ADD detected_profiles_json text DEFAULT '' NOT NULL",
  },
  {
    migracion: "0034",
    tipo: "columna",
    nombre: "cutoff_source",
    sql: "ALTER TABLE uploaded_files ADD cutoff_source text DEFAULT '' NOT NULL",
  },
  {
    migracion: "0035",
    tipo: "objeto",
    nombre: "direct_upload_sessions",
    sql:
      "CREATE TABLE IF NOT EXISTS direct_upload_sessions (" +
      "id text PRIMARY KEY NOT NULL, " +
      "uploader_email text NOT NULL, " +
      "uploader_name text DEFAULT '' NOT NULL, " +
      "original_name text NOT NULL, " +
      "safe_name text NOT NULL, " +
      "extension text NOT NULL, " +
      "mime_type text NOT NULL, " +
      "size_bytes integer NOT NULL, " +
      "sha256 text NOT NULL, " +
      "storage_key text NOT NULL, " +
      "status text DEFAULT 'pendiente' NOT NULL, " +
      "metadata_json text DEFAULT '{}' NOT NULL, " +
      "expires_at text NOT NULL, " +
      "confirmed_at text DEFAULT '' NOT NULL, " +
      "cleaned_at text DEFAULT '' NOT NULL, " +
      "last_error text DEFAULT '' NOT NULL, " +
      "created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, " +
      "updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL)",
  },
  {
    migracion: "0035",
    tipo: "objeto",
    nombre: "direct_upload_sessions_status_expires_idx",
    sql: "CREATE INDEX IF NOT EXISTS direct_upload_sessions_status_expires_idx ON direct_upload_sessions (status, expires_at)",
  },
  {
    migracion: "0035",
    tipo: "objeto",
    nombre: "direct_upload_sessions_uploader_idx",
    sql: "CREATE INDEX IF NOT EXISTS direct_upload_sessions_uploader_idx ON direct_upload_sessions (uploader_email, created_at)",
  },
  {
    migracion: "0035",
    tipo: "objeto",
    nombre: "direct_upload_sessions_storage_key_idx",
    sql: "CREATE UNIQUE INDEX IF NOT EXISTS direct_upload_sessions_storage_key_idx ON direct_upload_sessions (storage_key)",
  },
];

const TABLA_MARCAS = "_araya_aprovisionamiento";
const MARCA_CONTRASTE = "contraste_historico_auto_publish_0";

function sanearSalida(texto, secretos = []) {
  let limpio = String(texto ?? "").replace(/\u001b\[[0-9;]*m/g, "");
  for (const secreto of secretos) {
    if (secreto) limpio = limpio.split(secreto).join("[secreto omitido]");
  }
  limpio = limpio.trim();
  return limpio.length > 600 ? `…${limpio.slice(-600)}` : limpio;
}

// Wrangler puede anteponer avisos a la salida JSON; se extrae el primer
// bloque JSON completo en vez de exigir que stdout sea JSON puro.
function extraerJson(texto) {
  const inicio = String(texto ?? "").search(/[[{]/);
  if (inicio < 0) throw new Error("la salida no contiene JSON");
  const cierre = Math.max(texto.lastIndexOf("]"), texto.lastIndexOf("}"));
  return JSON.parse(texto.slice(inicio, cierre + 1));
}

function ejecutarWranglerPorDefecto(args, { input } = {}) {
  const proceso = spawnSync("npx", ["wrangler", ...args], {
    encoding: "utf8",
    input,
    env: process.env,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: proceso.status ?? 1,
    stdout: proceso.stdout ?? "",
    stderr: proceso.stderr ?? (proceso.error ? String(proceso.error.message) : ""),
  };
}

// Nombres reales desde wrangler.deploy.jsonc (JSON estricto, ver
// tests/wrangler-config.test.mjs), para no duplicarlos aquí y que diverjan.
function leerConfiguracionProduccion() {
  let config;
  try {
    config = JSON.parse(readFileSync(WRANGLER_CONFIG, "utf8"));
  } catch (error) {
    throw new Error(`no se pudo leer ${WRANGLER_CONFIG}: ${error.message}`);
  }
  const baseDatos = config.d1_databases?.[0]?.database_name;
  const bucket = config.r2_buckets?.find((b) => b.binding === "FILES")?.bucket_name
    ?? config.r2_buckets?.[0]?.bucket_name;
  if (!config.name || !baseDatos || !bucket) {
    throw new Error(`${WRANGLER_CONFIG} no declara name, d1_databases[0].database_name o el bucket FILES`);
  }
  return { worker: config.name, baseDatos, bucket };
}

// Aprovisiona producción antes de publicar. Lanza (y el pipeline se detiene)
// sólo si una migración D1 falla; el resto de Cloudflare es best-effort y
// devuelve la lista de pendientes avisados. Las dependencias se inyectan en
// las pruebas; en el despliegue real son wrangler, fetch y el entorno.
export async function aprovisionarProduccion(opciones = {}) {
  const ejecutarWrangler = opciones.ejecutarWrangler ?? ejecutarWranglerPorDefecto;
  const fetchImpl = opciones.fetchImpl ?? fetch;
  const env = opciones.env ?? process.env;
  const log = opciones.log ?? console.log;
  const configuracion = opciones.configuracion ?? leerConfiguracionProduccion();
  const generarSecreto = opciones.generarSecreto ?? (() => randomBytes(32).toString("hex"));
  const pendientes = [];
  const secretosASanear = [env.CLOUDFLARE_API_TOKEN].filter(Boolean);
  const avisarPendiente = (mensaje) => {
    pendientes.push(mensaje);
    log(`⚠ Pendiente (no detiene el despliegue): ${mensaje}`);
  };

  // --- Migraciones D1 0031-0035 (parada dura si algo falla) ---------------
  const d1 = (sql) => {
    const resultado = ejecutarWrangler([
      "d1", "execute", configuracion.baseDatos,
      "--remote", "--json", "--command", sql, "--config", WRANGLER_CONFIG,
    ]);
    if (resultado.status !== 0) {
      throw new Error(
        `wrangler d1 execute falló contra ${configuracion.baseDatos}: ` +
        sanearSalida(`${resultado.stdout}\n${resultado.stderr}`, secretosASanear),
      );
    }
    const datos = extraerJson(resultado.stdout);
    const primero = Array.isArray(datos) ? datos[0] : datos;
    if (primero?.success === false) {
      throw new Error(`D1 rechazó la sentencia: ${sanearSalida(JSON.stringify(primero), secretosASanear)}`);
    }
    return primero?.results ?? [];
  };

  const nombresObjetos = [
    ...PASOS_MIGRACION.filter((paso) => paso.tipo === "objeto").map((paso) => paso.nombre),
    TABLA_MARCAS,
  ];
  const consultarObjetos = () => new Set(
    d1(
      "SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name IN (" +
      nombresObjetos.map((nombre) => `'${nombre}'`).join(", ") + ")",
    ).map((fila) => fila.name),
  );
  const consultarColumnas = () => {
    const filas = d1("PRAGMA table_info(uploaded_files)");
    if (!filas.length) {
      throw new Error("la tabla uploaded_files no existe en la base D1 de producción; no se sigue a ciegas");
    }
    return new Set(filas.map((fila) => fila.name));
  };

  const protegerContrasteHistorico = (objetos) => {
    if (objetos.has(TABLA_MARCAS)) {
      const marca = d1(`SELECT clave FROM ${TABLA_MARCAS} WHERE clave = '${MARCA_CONTRASTE}'`);
      if (marca.length) {
        log("· Contraste histórico: ya estaba protegido de un despliegue anterior, no se toca.");
        return;
      }
    }
    // Sólo el recuento va al registro, nunca expedientes concretos.
    const [{ total = 0 } = {}] = d1(
      "SELECT COUNT(*) AS total FROM uploaded_files " +
      "WHERE processing_stage = 'contraste' AND auto_publish <> 0",
    );
    d1(
      "UPDATE uploaded_files SET auto_publish = 0 " +
      "WHERE processing_stage = 'contraste' AND auto_publish <> 0",
    );
    d1(
      `CREATE TABLE IF NOT EXISTS ${TABLA_MARCAS} ` +
      "(clave text PRIMARY KEY NOT NULL, aplicado_en text DEFAULT CURRENT_TIMESTAMP NOT NULL)",
    );
    objetos.add(TABLA_MARCAS);
    d1(`INSERT OR IGNORE INTO ${TABLA_MARCAS} (clave) VALUES ('${MARCA_CONTRASTE}')`);
    log(
      `✔ Contraste histórico protegido: ${total} expediente(s) en contraste quedan con ` +
      "auto_publish=0 (revisión manual deliberada). No se repetirá en despliegues siguientes.",
    );
  };

  log(`Migraciones D1 0031-0035 contra ${configuracion.baseDatos} (idempotentes):`);
  let objetos = consultarObjetos();
  let columnas = consultarColumnas();
  for (const paso of PASOS_MIGRACION) {
    if (paso.tipo === "objeto") {
      if (objetos.has(paso.nombre)) {
        log(`· ${paso.migracion} ${paso.nombre}: ya existía.`);
      } else {
        d1(paso.sql);
        objetos.add(paso.nombre);
        log(`✔ ${paso.migracion} aplicada: ${paso.nombre}.`);
      }
    } else if (paso.tipo === "columna") {
      if (columnas.has(paso.nombre)) {
        log(`· ${paso.migracion} uploaded_files.${paso.nombre}: ya existía.`);
      } else {
        d1(paso.sql);
        columnas.add(paso.nombre);
        log(`✔ ${paso.migracion} aplicada: uploaded_files.${paso.nombre}.`);
      }
    } else if (paso.tipo === "contraste") {
      protegerContrasteHistorico(objetos);
    }
  }
  // Comprobación final: lo que el código de las fases 2-5 va a seleccionar
  // tiene que existir de verdad, no sólo no haber dado error al crearlo.
  objetos = consultarObjetos();
  columnas = consultarColumnas();
  const faltan = [
    ...PASOS_MIGRACION.filter((paso) => paso.tipo === "objeto" && !objetos.has(paso.nombre))
      .map((paso) => paso.nombre),
    ...PASOS_MIGRACION.filter((paso) => paso.tipo === "columna" && !columnas.has(paso.nombre))
      .map((paso) => `uploaded_files.${paso.nombre}`),
  ];
  if (faltan.length) {
    throw new Error(`tras aplicar las migraciones siguen faltando: ${faltan.join(", ")}`);
  }
  log("✔ Migraciones 0031-0035 comprobadas en producción.");

  // --- Cloudflare best-effort (avisa y sigue) ------------------------------
  const guardarSecreto = (nombre, valor) => {
    secretosASanear.push(valor);
    const resultado = ejecutarWrangler(
      ["secret", "put", nombre, "--config", WRANGLER_CONFIG],
      { input: valor },
    );
    return resultado.status === 0;
  };

  // Colas de la cola durable: deben existir antes de declarar el binding en
  // wrangler (declarar una cola inexistente puede romper el despliegue).
  for (const cola of COLAS_CLOUDFLARE) {
    try {
      const info = ejecutarWrangler(["queues", "info", cola, "--config", WRANGLER_CONFIG]);
      // Nombre exacto en la salida: buscar «araya-archivos» no debe dar por
      // buena la DLQ «araya-archivos-dlq» si la principal aún no existe.
      const nombreExacto = new RegExp(`(?<![\\w-])${cola}(?![\\w-])`);
      if (info.status === 0 && nombreExacto.test(info.stdout)) {
        log(`· Cola ${cola}: ya existía.`);
        continue;
      }
      const creada = ejecutarWrangler(["queues", "create", cola, "--config", WRANGLER_CONFIG]);
      if (creada.status === 0) {
        log(`✔ Cola ${cola}: creada.`);
      } else if (/already exists/i.test(`${creada.stdout}\n${creada.stderr}`)) {
        log(`· Cola ${cola}: ya existía.`);
      } else {
        avisarPendiente(
          `no se pudo crear la cola ${cola} (¿permiso de Queues del token de despliegue?): ` +
          sanearSalida(`${creada.stdout}\n${creada.stderr}`, secretosASanear),
        );
      }
    } catch (error) {
      avisarPendiente(`no se pudo comprobar/crear la cola ${cola}: ${sanearSalida(error.message, secretosASanear)}`);
    }
  }

  // Secretos del Worker: se listan nombres (nunca valores) y sólo se crea lo
  // que falta. Si no se puede listar, no se crea nada a ciegas: un
  // `secret put` sin comprobar rotaría un secreto existente sin necesidad.
  let secretosExistentes = null;
  try {
    const lista = ejecutarWrangler(["secret", "list", "--config", WRANGLER_CONFIG, "--format", "json"]);
    if (lista.status === 0) {
      const datos = extraerJson(lista.stdout);
      if (Array.isArray(datos)) secretosExistentes = new Set(datos.map((s) => s.name));
    }
  } catch {
    secretosExistentes = null;
  }
  if (!secretosExistentes) {
    avisarPendiente(
      "no se pudieron listar los secretos del Worker; no se crea COLA_INTERNA_TOKEN ni " +
      "credenciales R2 a ciegas. Revisar el permiso de Workers del token de despliegue.",
    );
  } else {
    if (secretosExistentes.has(SECRETO_COLA_INTERNA)) {
      log(`· Secreto ${SECRETO_COLA_INTERNA}: ya existía, no se rota.`);
    } else if (guardarSecreto(SECRETO_COLA_INTERNA, generarSecreto())) {
      log(`✔ Secreto ${SECRETO_COLA_INTERNA}: creado en el Worker (valor generado aquí, no impreso).`);
    } else {
      avisarPendiente(`no se pudo crear el secreto ${SECRETO_COLA_INTERNA} en el Worker.`);
    }
  }

  // CORS del bucket para la subida directa (docs/subida-directa-r2.md). Se
  // aplica la política documentada en cada despliegue: es idempotente y
  // retira orígenes que no sean el del panel.
  let directorioTemporal = null;
  try {
    directorioTemporal = mkdtempSync(join(tmpdir(), "araya-cors-r2-"));
    const archivoCors = join(directorioTemporal, "cors.json");
    writeFileSync(archivoCors, JSON.stringify(POLITICA_CORS_R2, null, 2));
    const cors = ejecutarWrangler([
      "r2", "bucket", "cors", "set", configuracion.bucket,
      "--file", archivoCors, "-y", "--config", WRANGLER_CONFIG,
    ]);
    if (cors.status === 0) {
      log(`✔ CORS del bucket ${configuracion.bucket}: política de subida directa aplicada (origen ${PRODUCTION_URL}).`);
    } else {
      avisarPendiente(
        `no se pudo aplicar el CORS del bucket ${configuracion.bucket}: ` +
        sanearSalida(`${cors.stdout}\n${cors.stderr}`, secretosASanear),
      );
    }
  } catch (error) {
    avisarPendiente(`no se pudo aplicar el CORS del bucket ${configuracion.bucket}: ${sanearSalida(error.message, secretosASanear)}`);
  } finally {
    if (directorioTemporal) rmSync(directorioTemporal, { recursive: true, force: true });
  }

  // Credenciales S3 de R2 para firmar la subida directa. Sólo se intenta
  // crear un token de cuenta acotado a este bucket (Object Read & Write =
  // «Workers R2 Storage Bucket Item Write» sobre el recurso del bucket) si
  // el token de despliegue puede listar/crear tokens de cuenta; en caso
  // contrario queda como paso manual documentado y la subida directa sigue
  // sin estar activa (interruptor apagado y sin credenciales, el panel usa
  // la vía habitual).
  if (secretosExistentes) {
    const presentes = SECRETOS_R2_S3.filter((nombre) => secretosExistentes.has(nombre));
    if (presentes.length === SECRETOS_R2_S3.length) {
      log("· Credenciales S3 de R2: los tres secretos ya existían en el Worker.");
    } else if (presentes.length > 0) {
      avisarPendiente(
        "credenciales S3 de R2 incompletas en el Worker (faltan " +
        SECRETOS_R2_S3.filter((nombre) => !secretosExistentes.has(nombre)).join(", ") +
        "); no se crea un token nuevo encima, revisar a mano según docs/subida-directa-r2.md.",
      );
    } else {
      await intentarCrearCredencialesR2();
    }
  }

  async function intentarCrearCredencialesR2() {
    const token = env.CLOUDFLARE_API_TOKEN;
    const cuenta = env.CLOUDFLARE_ACCOUNT_ID;
    if (!token || !cuenta) {
      avisarPendiente(
        "credenciales S3 de R2 sin crear: faltan CLOUDFLARE_API_TOKEN/CLOUDFLARE_ACCOUNT_ID " +
        "en el entorno. Crear el token acotado al bucket a mano según docs/subida-directa-r2.md; " +
        "la subida directa no está activa.",
      );
      return;
    }
    const api = async (ruta, init = {}) => {
      const respuesta = await fetchImpl(`https://api.cloudflare.com/client/v4${ruta}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30_000),
      });
      const datos = await respuesta.json().catch(() => null);
      return { ok: respuesta.ok && datos?.success !== false, status: respuesta.status, datos };
    };
    try {
      // Primero comprobar que no exista ya un token con ese nombre: su valor
      // sólo se muestra al crearlo, así que si existe pero los secretos no
      // están en el Worker, crear otro sólo acumularía tokens huérfanos.
      const lista = await api(`/accounts/${cuenta}/tokens?per_page=100`);
      if (!lista.ok || !Array.isArray(lista.datos?.result)) {
        avisarPendiente(
          `credenciales S3 de R2 sin crear: el token de despliegue no puede listar tokens de ` +
          `cuenta (HTTP ${lista.status}). Crear el token acotado al bucket a mano según ` +
          "docs/subida-directa-r2.md; la subida directa no está activa.",
        );
        return;
      }
      if (lista.datos.result.some((t) => t.name === NOMBRE_TOKEN_R2)) {
        avisarPendiente(
          `existe un token R2 «${NOMBRE_TOKEN_R2}» pero sus secretos no están en el Worker y su ` +
          "valor no se puede recuperar; no se crea otro. Revocarlo y crear uno nuevo a mano " +
          "según docs/subida-directa-r2.md, o guardar sus secretos si se conservan.",
        );
        return;
      }
      const nombreGrupo = "Workers R2 Storage Bucket Item Write";
      const grupos = await api(
        `/accounts/${cuenta}/tokens/permission_groups` +
        `?name=${encodeURIComponent(nombreGrupo)}&scope=${encodeURIComponent("com.cloudflare.edge.r2.bucket")}`,
      );
      const grupo = grupos.datos?.result?.find(
        (g) => g.name === nombreGrupo
          && g.scopes?.includes("com.cloudflare.edge.r2.bucket")
          && g.is_selectable !== false,
      );
      if (!grupos.ok || !grupo) {
        avisarPendiente(
          `credenciales S3 de R2 sin crear: no se pudo resolver el grupo de permisos acotado ` +
          `al bucket (HTTP ${grupos.status}). Crear el token a mano según docs/subida-directa-r2.md; ` +
          "la subida directa no está activa.",
        );
        return;
      }
      const creado = await api(`/accounts/${cuenta}/tokens`, {
        method: "POST",
        body: JSON.stringify({
          name: NOMBRE_TOKEN_R2,
          policies: [
            {
              effect: "allow",
              resources: {
                [`com.cloudflare.edge.r2.bucket.${cuenta}_default_${configuracion.bucket}`]: "*",
              },
              permission_groups: [{ id: grupo.id }],
            },
          ],
        }),
      });
      const resultado = creado.datos?.result;
      if (!creado.ok || !resultado?.id || !resultado?.value) {
        avisarPendiente(
          `credenciales S3 de R2 sin crear: la API rechazó crear el token acotado al bucket ` +
          `(HTTP ${creado.status}). Crearlo a mano según docs/subida-directa-r2.md; ` +
          "la subida directa no está activa.",
        );
        return;
      }
      // Access Key ID = id del token; Secret Access Key = SHA-256 de su valor.
      // Ninguno de los dos se imprime: van directos a los secretos del Worker.
      const secretoS3 = createHash("sha256").update(resultado.value).digest("hex");
      secretosASanear.push(resultado.id, resultado.value, secretoS3);
      const guardados =
        guardarSecreto("R2_S3_ACCESS_KEY_ID", resultado.id) &&
        guardarSecreto("R2_S3_SECRET_ACCESS_KEY", secretoS3) &&
        guardarSecreto("R2_ACCOUNT_ID", cuenta);
      if (guardados) {
        log(
          `✔ Credenciales S3 de R2: token «${NOMBRE_TOKEN_R2}» creado acotado al bucket ` +
          `${configuracion.bucket} y guardado como secretos del Worker (valores no impresos). ` +
          "La subida directa sigue apagada hasta encender su interruptor y probarla en staging.",
        );
      } else {
        avisarPendiente(
          `el token R2 «${NOMBRE_TOKEN_R2}» se creó pero no se pudieron guardar todos sus ` +
          "secretos en el Worker; revócalo a mano en Cloudflare (no se creará otro " +
          "automáticamente) y repite el paso según docs/subida-directa-r2.md.",
        );
      }
    } catch (error) {
      avisarPendiente(
        "credenciales S3 de R2 sin crear: fallo al hablar con la API de Cloudflare (" +
        sanearSalida(error.message, secretosASanear) +
        "). Crear el token a mano según docs/subida-directa-r2.md; la subida directa no está activa.",
      );
    }
  }

  if (pendientes.length) {
    log(`⚠ Aprovisionamiento con ${pendientes.length} pendiente(s) best-effort (arriba). Los interruptores no se han tocado.`);
  } else {
    log("✔ Aprovisionamiento de Cloudflare completo. Los interruptores no se han tocado.");
  }
  return { pendientes };
}

async function smokeVerify() {
  console.log(`\n▶ Verificación contra producción (${PRODUCTION_URL})`);

  const rootResponse = await fetch(PRODUCTION_URL, { redirect: "manual" }).catch((error) => {
    console.error(`✖ No se pudo alcanzar ${PRODUCTION_URL}: ${error.message}`);
    process.exit(1);
  });
  if (rootResponse.status >= 500) {
    console.error(`✖ ${PRODUCTION_URL} respondió ${rootResponse.status} — el Worker no está sirviendo correctamente.`);
    process.exit(1);
  }
  console.log(`✔ El Worker responde (status ${rootResponse.status}).`);

  const email = process.env.DEPLOY_VERIFY_EMAIL;
  const pin = process.env.DEPLOY_VERIFY_PIN;
  if (!email || !pin) {
    console.log(
      "⚠ DEPLOY_VERIFY_EMAIL/DEPLOY_VERIFY_PIN no están en el entorno: se omite la comprobación autenticada " +
      "de datos en vivo (no es un fallo, pero es la parte que de verdad detecta regresiones de datos — " +
      "conviene definirlas en el entorno local para tener la cobertura completa).",
    );
    return;
  }

  const loginResponse = await fetch(`${PRODUCTION_URL}/api/auth/login`, {
    method: "POST",
    body: new URLSearchParams({ email, pin }),
    redirect: "manual",
  });
  const setCookie = loginResponse.headers.get("set-cookie");
  const sessionMatch = setCookie?.match(/araya_session=([^;]+)/);
  if (!sessionMatch) {
    console.error("✖ El login de verificación no devolvió cookie de sesión. ¿Credenciales correctas? ¿Cuenta activa?");
    process.exit(1);
  }
  console.log("✔ Login de verificación correcto.");

  // Claves de notificación (VAPID). Van como secretos del Worker, y ese
  // matiz importa: `wrangler deploy` conserva los secretos pero se lleva por
  // delante las variables de texto plano puestas a mano en el panel de
  // Cloudflare. Es decir, poner una de las tres como texto normal hace que el
  // push funcione hasta el siguiente despliegue y se apague solo, sin error
  // en ningún sitio: el navegador concede el permiso, el servidor calla y
  // nadie se entera durante semanas. Pasó exactamente así. Por eso se
  // comprueba en cada publicación y se falla a la vista en vez de publicar en
  // verde con los avisos muertos.
  const pushConfigResponse = await fetch(`${PRODUCTION_URL}/api/push/config`, {
    headers: { Cookie: `araya_session=${sessionMatch[1]}` },
  });
  if (!pushConfigResponse.ok) {
    console.error(`✖ /api/push/config devolvió ${pushConfigResponse.status}.`);
    process.exit(1);
  }
  const pushConfig = await pushConfigResponse.json();
  if (!pushConfig.enabled || !pushConfig.publicKey) {
    console.error(
      "✖ Las notificaciones están apagadas en producción: falta alguna de las tres claves VAPID " +
      "(VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT) en el Worker.\n" +
      "  Ponlas en Cloudflare → Worker → Settings → Variables and Secrets, y las TRES como Secret (cifradas):\n" +
      "  las variables de texto plano se borran en el siguiente despliegue y los avisos se apagan solos.",
    );
    process.exit(1);
  }
  console.log("✔ Claves de notificación presentes en producción (los avisos push pueden enviarse).");

  const controlRoomResponse = await fetch(`${PRODUCTION_URL}/api/control-room`, {
    headers: { Cookie: `araya_session=${sessionMatch[1]}` },
  });
  if (!controlRoomResponse.ok) {
    console.error(`✖ /api/control-room devolvió ${controlRoomResponse.status}.`);
    process.exit(1);
  }
  const controlRoom = await controlRoomResponse.json();

  // Guarda de regresión concreta: el bug real de esta sesión (avance físico
  // y plan operativo comparando meses distintos). Si esto alguna vez vuelve
  // a divergir, es la señal más clara de que algo del ciclo de sincronización
  // en vivo se rompió.
  const { kpiPlan, curvePlanAtCutoff } = controlRoom.planning ?? {};
  if (typeof kpiPlan !== "number" || typeof curvePlanAtCutoff !== "number") {
    console.error("✖ /api/control-room no devolvió planning.kpiPlan/curvePlanAtCutoff como números.");
    process.exit(1);
  }
  if (Math.abs(kpiPlan - curvePlanAtCutoff) > 0.01) {
    console.error(
      `✖ planning.kpiPlan (${kpiPlan}) y planning.curvePlanAtCutoff (${curvePlanAtCutoff}) no coinciden — ` +
      "el plan operativo y la Curva S están comparando meses distintos otra vez.",
    );
    process.exit(1);
  }
  console.log(`✔ Plan operativo y Curva S coinciden (${kpiPlan}%, mismo corte).`);

  // El plano general debe conservar siempre el inventario completo del DWG,
  // incluso cuando 51 edificios todavía no tengan avance. Si un dato vivo
  // antiguo volviera a recortar la colección a los 26 edificios medidos, esta
  // comprobación detiene el despliegue antes de publicar una implantación
  // incompleta.
  const {
    masterPlanBuildings,
    integratedBuildings,
    mappedBuildings,
    apartments,
    pendingBuildings,
  } = controlRoom.spatial ?? {};
  if (
    masterPlanBuildings !== 77 ||
    integratedBuildings !== 77 ||
    mappedBuildings !== 77 ||
    apartments !== 462 ||
    pendingBuildings !== 0
  ) {
    console.error(
      "✖ La implantación publicada no contiene los 77 edificios posicionados y sus 462 apartamentos.",
    );
    process.exit(1);
  }
  console.log("✔ Implantación completa: 77 edificios posicionados y 462 apartamentos interactivos.");

  if (!controlRoom.documents || typeof controlRoom.documents.total !== "number") {
    console.error("✖ /api/control-room no devolvió un resumen de documentos válido.");
    process.exit(1);
  }
  console.log(`✔ Centro de datos responde (${controlRoom.documents.total} expedientes con seguimiento activo).`);

  // Guarda de regresión de los documentos fijos. app/data-center/[...path]/
  // route.ts los sirve solo desde R2 (nunca desde dist/client), y esa subida
  // vive fuera del build normal (scripts/sync-historical-documents.mjs). Si
  // esa sincronización falla, si alguien borra el objeto en R2, o si un
  // archivo vuelve a colocarse bajo public/ y eclipsa la ruta —el bug del
  // 13/08, que estuvo abierto sin que ninguna prueba local lo detectara—,
  // esta es la única comprobación que lo nota, porque necesita una sesión
  // real contra producción.
  //
  // Se piden dos documentos a propósito: la guía (la que abre el botón de la
  // cabecera) y un informe de otra carpeta, para distinguir un objeto suelto
  // que falta de un fallo estructural de toda la ruta.
  for (const [descripcion, ruta] of [
    ["Guía corporativa", "/data-center/guias/guia-corporativa-bricket-control-personal-obra.pdf"],
    ["Informe IFC de julio", "/data-center/julio-2026/informe-analisis-ifc-2026-07-29.pdf"],
  ]) {
    const documentResponse = await fetch(`${PRODUCTION_URL}${ruta}`, {
      headers: { Cookie: `araya_session=${sessionMatch[1]}` },
    });
    if (!documentResponse.ok) {
      console.error(
        `✖ ${ruta} devolvió ${documentResponse.status} con sesión autenticada. ` +
        "El objeto no está en R2, o algo volvió a eclipsar /data-center/ (¿un archivo bajo public/?).",
      );
      process.exit(1);
    }
    const contentType = documentResponse.headers.get("content-type") ?? "";
    if (!contentType.includes("pdf")) {
      console.error(`✖ ${ruta} respondió ${documentResponse.status} pero con Content-Type "${contentType}" (se esperaba PDF).`);
      process.exit(1);
    }
    console.log(`✔ ${descripcion} accesible con sesión autenticada (${documentResponse.status}, ${contentType}).`);
  }
}

async function principal() {
  console.log("=== Pipeline de despliegue: Centro de Control ARAYA ===");

  run("Typecheck", "npx tsc --noEmit -p .");
  run("Build", "npm run build");
  run("Pruebas", "node --test tests/*.mjs");
  // Ensayo con archivos reales: relee con este código el último archivo
  // publicado de cada tipo recurrente, sin publicar nada. Si un lector dejaría
  // de leer un archivo que hoy está en el panel, el despliegue se detiene aquí.
  // Sin credenciales o sin red se omite con un aviso (nunca bloquea por eso).
  run("Ensayo con archivos reales", "npx tsx scripts/ensayo-archivos-reales.mjs");
  // Aprovisionamiento de las fases 2-5 antes de publicar: migraciones D1
  // 0031-0035 (si una falla, no se publica código que la necesita) y
  // Cloudflare best-effort (colas, secreto interno, CORS, credenciales R2).
  console.log("\n▶ Aprovisionamiento previo a publicar (migraciones D1 0031-0035 y Cloudflare)");
  try {
    await aprovisionarProduccion();
    console.log("✔ Aprovisionamiento previo a publicar");
  } catch (error) {
    console.error(`\n✖ Falló el aprovisionamiento previo: ${error.message}`);
    console.error("  El pipeline se detiene aquí, antes de publicar. Nada de lo que sigue se ejecuta hasta que esto pase.");
    process.exit(1);
  }
  run("Despliegue a Cloudflare Workers", `npx wrangler deploy --config ${WRANGLER_CONFIG}`);
  run("Sincronizar documentos corporativos con R2", "node scripts/sync-historical-documents.mjs");

  console.log("\nEsperando unos segundos a que el despliegue esté completamente disponible…");
  await sleep(4000);

  await smokeVerify();

  console.log("\n=== Publicado y verificado ===");
}

// Sólo se despliega al ejecutarlo directamente (`npm run deploy`); al
// importarlo desde las pruebas no corre el pipeline.
let esEjecucionDirecta = false;
try {
  esEjecucionDirecta = Boolean(process.argv[1])
    && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch {
  esEjecucionDirecta = false;
}
if (esEjecucionDirecta) {
  await principal();
}
