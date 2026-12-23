#!/usr/bin/env node
// Vacía la cola de lectura con el Worker que corre en este mismo runner
// (scripts/worker-en-github.mjs). Sólo imprime recuentos.

const { PANEL_API_URL: url, COLA_INTERNA_TOKEN: token } = process.env;
const PRODUCTION_URL = "https://araya-centro-control.grupobricket.workers.dev";
if (!url || !token) {
  console.error("✖ El Worker local no está en marcha (faltan PANEL_API_URL / COLA_INTERNA_TOKEN).");
  process.exit(1);
}
let total = 0;
for (let vuelta = 1; vuelta <= 40; vuelta += 1) {
  const respuesta = await fetch(`${url}/api/cola/procesar${vuelta === 1 ? "?rescatar=1" : ""}`, { method: "POST", headers: { "x-araya-cola-interna": token }, signal: AbortSignal.timeout(20 * 60_000) });
  if (!respuesta.ok) {
    console.error(`✖ La cola respondió HTTP ${respuesta.status}.`);
    process.exit(1);
  }
  const { encolados = 0, procesados = 0, limpiadas = null } = await respuesta.json();
  total += procesados;
  console.log(`vuelta ${vuelta} · rescatados ${encolados} · leídos ${procesados}${limpiadas ? ` · subidas caducadas limpiadas: ${JSON.stringify(limpiadas)}` : ""}`);
  if (!procesados) break;
}
console.log(total ? `✔ ${total} lectura(s) terminadas.` : "✔ No había nada pendiente.");

// Los avisos al móvil los envía el Worker publicado, que tiene las claves: se
// le despierta para que reparta lo que acaba de generarse.
if (total && process.env.DEPLOY_VERIFY_EMAIL && process.env.DEPLOY_VERIFY_PIN) {
  try {
    const login = await fetch(`${PRODUCTION_URL}/api/auth/login`, { method: "POST", redirect: "manual", body: new URLSearchParams({ email: process.env.DEPLOY_VERIFY_EMAIL, pin: process.env.DEPLOY_VERIFY_PIN }) });
    const sesion = login.headers.get("set-cookie")?.match(/araya_session=([^;]+)/);
    if (sesion) {
      for (let i = 0; i < 4; i += 1) await fetch(`${PRODUCTION_URL}/api/notifications?limit=1`, { headers: { Cookie: `araya_session=${sesion[1]}` } });
      console.log("Avisos repartidos.");
    }
  } catch {
    console.log("(Los avisos se repartirán cuando alguien abra el panel.)");
  }
}
