#!/usr/bin/env node
// Sólo lectura: cuánta CPU cuesta cada tipo de petición del panel en
// producción. Cloudflare no da la CPU por ruta, así que se dedica un minuto a
// cada ruta (un lote de GET seguidos) y después se lee la CPU de ese minuto en
// la API de analíticas. Sólo imprime tiempos y recuentos.

// Contra producción o, con PANEL_URL y SCRIPT, contra staging.
const PRODUCTION_URL = process.env.PANEL_URL || "https://araya-centro-control.grupobricket.workers.dev";
const SCRIPT = process.env.SCRIPT || "araya-centro-control";
const TEXTO_RUTAS = process.env.RUTAS || "";
const { PANEL_EMAIL: email, PANEL_PIN: pin, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
if (!email || !pin || !token || !account) {
  console.error("✖ Faltan credenciales (PANEL_* y CLOUDFLARE_*).");
  process.exit(1);
}
const POR_RUTA = Number(process.env.POR_RUTA ?? 100);
const dormir = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const login = await fetch(`${PRODUCTION_URL}/api/auth/login`, { method: "POST", body: new URLSearchParams({ email, pin }), redirect: "manual" });
const sesion = login.headers.get("set-cookie")?.match(/araya_session=([^;]+)/);
if (!sesion) {
  console.error("✖ El login no devolvió sesión.");
  process.exit(1);
}
const Cookie = `araya_session=${sesion[1]}`;

// Cada prueba: ruta, cabeceras y si se repite con If-None-Match (respuesta 304).
const todas = [
  { nombre: "/api/pulso", ruta: "/api/pulso", cabeceras: { Cookie } },
  { nombre: "/api/control-room (copia guardada)", ruta: "/api/control-room", cabeceras: { Cookie } },
  { nombre: "/api/presence (latido)", ruta: "/api/presence", cabeceras: { Cookie, "Content-Type": "application/json" }, metodo: "POST", cuerpo: JSON.stringify({ sessionId: "session-medicion-cpu-0001", deviceId: "device-medicion", platform: "medicion" }) },
  { nombre: "/api/automation-center", ruta: "/api/automation-center", cabeceras: { Cookie } },
  { nombre: "sin sesión → /api/live-data (401)", ruta: "/api/live-data", cabeceras: {} },
  { nombre: "/api/push/config", ruta: "/api/push/config", cabeceras: { Cookie } },
  { nombre: "/api/live-data (200)", ruta: "/api/live-data", cabeceras: { Cookie } },
  { nombre: "/api/live-data (304)", ruta: "/api/live-data", cabeceras: { Cookie }, etag: true },
  { nombre: "/api/control-room (304 si lo admite)", ruta: "/api/control-room", cabeceras: { Cookie }, etag: true },
  { nombre: "/api/notifications (304 si lo admite)", ruta: "/api/notifications?limit=100", cabeceras: { Cookie }, etag: true },
  { nombre: "/api/dashboard (304 si lo admite)", ruta: "/api/dashboard", cabeceras: { Cookie }, etag: true },
  { nombre: "/api/files?limit=200", ruta: "/api/files?limit=200", cabeceras: { Cookie } },
  { nombre: "página / (HTML)", ruta: "/", cabeceras: { Cookie, Accept: "text/html" } },
  { nombre: "página /login (HTML)", ruta: "/login", cabeceras: {} },
];

const pruebas = TEXTO_RUTAS ? todas.filter((prueba) => new RegExp(TEXTO_RUTAS).test(prueba.nombre)) : todas;
const resultados = [];
for (const prueba of pruebas) {
  // Empieza en el segundo 3 de un minuto que no sea de tarea programada.
  for (;;) {
    const ahora = new Date();
    if (ahora.getUTCSeconds() <= 3 && ahora.getUTCMinutes() % 15 !== 0) break;
    await dormir(500);
  }
  const minuto = new Date().toISOString().slice(0, 16);
  let cabeceras = { ...prueba.cabeceras };
  if (prueba.etag) {
    const primera = await fetch(`${PRODUCTION_URL}${prueba.ruta}`, { headers: cabeceras, redirect: "manual" });
    const etag = primera.headers.get("etag");
    await primera.arrayBuffer();
    if (etag) cabeceras = { ...cabeceras, "If-None-Match": etag };
  }
  const estados = new Map();
  let bytes = 0;
  for (let i = 0; i < POR_RUTA && new Date().getUTCSeconds() < 52; i += 1) {
    const respuesta = await fetch(`${PRODUCTION_URL}${prueba.ruta}`, { method: prueba.metodo ?? "GET", body: prueba.cuerpo, headers: cabeceras, redirect: "manual" });
    bytes = Math.max(bytes, (await respuesta.arrayBuffer()).byteLength);
    estados.set(respuesta.status, (estados.get(respuesta.status) ?? 0) + 1);
  }
  resultados.push({ ...prueba, minuto, estados: [...estados.entries()].map(([estado, n]) => `${estado}×${n}`).join(" "), bytes });
  console.log(`enviado · ${minuto} · ${prueba.nombre} · ${resultados.at(-1).estados} · ${(bytes / 1024).toFixed(0)} KB`);
  await dormir(9000);
}

console.log("Esperando 6 minutos a que Cloudflare publique las analíticas…");
await dormir(6 * 60 * 1000);
const desde = `${resultados[0].minuto}:00Z`;
const consulta = `query { viewer { accounts(filter: { accountTag: "${account}" }) {
  workersInvocationsAdaptive(limit: 5000, filter: { datetime_geq: "${desde}", scriptName: "${SCRIPT}", eventType: "fetch" }, orderBy: [datetimeMinute_ASC]) {
    sum { requests } quantiles { cpuTimeP50 cpuTimeP75 cpuTimeP99 } dimensions { datetimeMinute }
  } } } }`;
const json = await (await fetch("https://api.cloudflare.com/client/v4/graphql", {
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ query: consulta }),
})).json();
if (json.errors?.length) console.log(`✖ ${json.errors.map((e) => e.message).join(" · ").slice(0, 300)}`);
const porMinuto = new Map((json.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? []).map((fila) => [String(fila.dimensions.datetimeMinute).slice(0, 16), fila]));
const ms = (us) => `${(Number(us ?? 0) / 1000).toFixed(1)} ms`;
console.log("\n=== CPU por tipo de petición (límite del plan gratuito: 10 ms) ===");
for (const r of resultados) {
  const fila = porMinuto.get(r.minuto);
  console.log(fila
    ? `${r.nombre} · ${r.estados} · ${(r.bytes / 1024).toFixed(0)} KB · ${fila.sum.requests} invocaciones en el minuto · CPU P50 ${ms(fila.quantiles.cpuTimeP50)} · P75 ${ms(fila.quantiles.cpuTimeP75)} · P99 ${ms(fila.quantiles.cpuTimeP99)}`
    : `${r.nombre} · ${r.estados} · sin datos de analíticas para ${r.minuto}`);
}
