#!/usr/bin/env node
// Sólo lectura: estado del vigilante de cargas de Cloudflare
// (lib/cloudflare-watchdog.ts): cuándo fue su última pasada, qué encontró y
// los últimos barridos que pidió a GitHub. Sólo recuentos, nunca nombres.

const PRODUCTION_URL = "https://araya-centro-control.grupobricket.workers.dev";
const email = process.env.DEPLOY_VERIFY_EMAIL;
const pin = process.env.DEPLOY_VERIFY_PIN;
if (!email || !pin) {
  console.error("✖ Faltan DEPLOY_VERIFY_EMAIL / DEPLOY_VERIFY_PIN en el entorno.");
  process.exit(1);
}
const login = await fetch(`${PRODUCTION_URL}/api/auth/login`, { method: "POST", body: new URLSearchParams({ email, pin }), redirect: "manual" });
const session = login.headers.get("set-cookie")?.match(/araya_session=([^;]+)/);
if (!session) {
  console.error("✖ El login no devolvió cookie de sesión.");
  process.exit(1);
}
const respuesta = await fetch(`${PRODUCTION_URL}/api/automation-center`, { headers: { Cookie: `araya_session=${session[1]}` } });
if (!respuesta.ok) {
  console.error(`✖ /api/automation-center devolvió ${respuesta.status}.`);
  process.exit(1);
}
const { runs = [] } = await respuesta.json();
const vigilante = runs.find((run) => run.kind === "vigilante_cloudflare");
console.log("=== Vigilante de cargas (Cloudflare, cada 15 minutos) ===");
if (!vigilante) {
  console.log("Aún no hay ninguna pasada registrada.");
  process.exit(0);
}
let metricas = {};
try {
  metricas = JSON.parse(vigilante.metricsJson ?? "{}");
} catch {
  // Sin métricas legibles se enseña sólo el resumen.
}
const minutos = Math.round((Date.now() - Date.parse(vigilante.completedAt)) / 60000);
console.log(`Última pasada: ${vigilante.completedAt} (hace ${minutos} min) · ${vigilante.status} · ${metricas.passes ?? "?"} pasada(s) registradas`);
console.log(`Resumen: ${vigilante.summary}`);
const pendiente = (metricas.pending ?? []).map((item) => `${item.id}×${item.count}`).join(", ");
console.log(`Pendiente ahora: ${pendiente || "nada"}`);
for (const [barrido, cuando] of Object.entries(metricas.lastDispatch ?? {})) console.log(`  último «${barrido}» pedido: ${cuando}`);
for (const pasada of metricas.history ?? []) {
  const pedidos = (pasada.results ?? []).map((r) => `${r.sweep}×${r.count} ${r.ok ? "✔" : `✖ HTTP ${r.status}`}`).join(", ");
  console.log(`  ${pasada.at} · ${pasada.status} · ${pedidos || "sin pedir"}`);
}
if (minutos > 45) {
  console.log("⚠ Lleva más de 45 minutos sin pasar: revisar la tarea programada del Worker.");
  process.exitCode = 1;
}
