#!/usr/bin/env node
// Arranca en este ordenador (un runner de GitHub Actions) el MISMO Worker que
// se despliega en Cloudflare, conectado a la base D1 y al almacén R2 remotos.
//
// Por qué: el plan gratuito de Cloudflare corta cada invocación a los 10 ms de
// CPU y leer un Excel o un PDF cuesta segundos. Aquí no hay ese límite y no
// hay que mantener dos lectores: es el código compilado de siempre.
//
// ENTORNO=produccion|staging. Requiere dist/ (npm run build) y las
// credenciales CLOUDFLARE_*. Deja la dirección en PANEL_API_URL (GITHUB_ENV) y
// el secreto interno, aleatorio y sólo válido para este proceso, en
// COLA_INTERNA_TOKEN. No imprime secretos.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFile, open, readFile, writeFile } from "node:fs/promises";

const ENTORNO = process.env.ENTORNO === "staging" ? "staging" : "produccion";
const PUERTO = Number(process.env.PUERTO ?? 8787);
const URL_LOCAL = `http://127.0.0.1:${PUERTO}`;
const origen = await readFile(ENTORNO === "staging" ? "wrangler.staging.jsonc" : "wrangler.deploy.jsonc", "utf8");
const config = JSON.parse(origen.replace(/^\s*\/\/.*$/gm, ""));

// Ni cola ni tareas programadas ni versión desplegada: aquí sólo se procesa.
for (const clave of ["$schema", "queues", "triggers", "version_metadata"]) delete config[clave];
config.name = `${config.name}-local`;
config.services = [{ binding: "SELF", service: config.name }];
config.d1_databases = config.d1_databases.map((base) => ({ ...base, remote: true }));
config.r2_buckets = config.r2_buckets.map((cubo) => ({ ...cubo, remote: true }));
// El simulador puede ir unos días por detrás de la fecha de compatibilidad.
if (process.env.FECHA_COMPATIBILIDAD) config.compatibility_date = process.env.FECHA_COMPATIBILIDAD;
const token = randomBytes(32).toString("hex");
config.vars = { ...config.vars, CACHE_PANEL: "0", COLA_DURABLE: "1", COLA_DURABLE_TIPOS: "", PROCESADO_EN_GITHUB: "0", PROCESADO_LOCAL: "1" };
await writeFile("wrangler.local-github.json", JSON.stringify(config, null, 2));
// Los secretos van aparte y nunca al registro.
const secretos = { COLA_INTERNA_TOKEN: token };
for (const nombre of ["OPENAI_API_KEY", "GITHUB_ACTIONS_TOKEN", "BOOTSTRAP_ADMIN_EMAIL"]) {
  if (process.env[nombre]) secretos[nombre] = process.env[nombre];
}
await writeFile(".dev.vars", Object.entries(secretos).map(([nombre, valor]) => `${nombre}=${JSON.stringify(valor)}`).join("\n"), { mode: 0o600 });

async function arrancar() {
  const registro = await open("worker-local.log", "w");
  const proceso = spawn("npx", ["wrangler", "dev", "--config", "wrangler.local-github.json", "--ip", "127.0.0.1", "--port", String(PUERTO), "--log-level", "warn"],
    { detached: true, stdio: ["ignore", registro.fd, registro.fd] });
  proceso.unref();
  for (let intento = 0; intento < 90; intento += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (proceso.exitCode !== null) break;
    const estado = await fetch(`${URL_LOCAL}/api/live-data`).then((r) => r.status, () => 0);
    if (estado) return estado;
    if (/newest date supported by this server binary/.test(await readFile("worker-local.log", "utf8"))) break;
  }
  try {
    process.kill(-proceso.pid);
  } catch {
    // Ya había terminado.
  }
  return 0;
}

let estado = await arrancar();
if (!estado) {
  const admitida = (await readFile("worker-local.log", "utf8")).match(/newest date supported by this server binary is \\?"(\d{4}-\d{2}-\d{2})/)?.[1];
  if (admitida) {
    console.log(`El simulador admite hasta ${admitida}: se usa esa fecha de compatibilidad.`);
    config.compatibility_date = admitida;
    await writeFile("wrangler.local-github.json", JSON.stringify(config, null, 2));
    estado = await arrancar();
  }
}
if (!estado) {
  console.error("✖ El Worker local no arrancó:");
  console.error((await readFile("worker-local.log", "utf8")).slice(-3000).replaceAll(token, "***"));
  process.exit(1);
}
console.log(`✔ Worker local de ${ENTORNO} en marcha (${URL_LOCAL}, HTTP ${estado} sin sesión).`);
if (process.env.GITHUB_ENV) {
  console.log(`::add-mask::${token}`);
  await appendFile(process.env.GITHUB_ENV, `PANEL_API_URL=${URL_LOCAL}\nCOLA_INTERNA_TOKEN=${token}\n`);
}
