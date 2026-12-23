#!/usr/bin/env node
// Sólo lectura: comprueba en un entorno desplegado que la capa de respuestas
// guardadas (lib/panel-cache.ts) devuelve exactamente lo mismo que el programa
// y que contesta «sin cambios». Sólo imprime rutas, estados y tamaños.

const URL_BASE = process.env.PANEL_URL || "https://araya-centro-control.grupobricket.workers.dev";
const { PANEL_EMAIL: email, PANEL_PIN: pin } = process.env;
if (!email || !pin) {
  console.error("✖ Faltan PANEL_EMAIL / PANEL_PIN.");
  process.exit(1);
}
let fallos = 0;
const comprobar = (condicion, texto) => {
  console.log(`${condicion ? "✔" : "✖"} ${texto}`);
  if (!condicion) fallos += 1;
};
const login = await fetch(`${URL_BASE}/api/auth/login`, { method: "POST", body: new URLSearchParams({ email, pin }), redirect: "manual" });
const sesion = login.headers.get("set-cookie")?.match(/araya_session=([^;]+)/);
if (!sesion) {
  console.error(`✖ El login no devolvió sesión (HTTP ${login.status}).`);
  process.exit(1);
}
const Cookie = `araya_session=${sesion[1]}`;
const pedir = (ruta, cabeceras = {}) => fetch(`${URL_BASE}${ruta}`, { headers: { Cookie, ...cabeceras }, redirect: "manual" });

const pulso = await pedir("/api/pulso");
const datos = await pulso.json().catch(() => ({}));
comprobar(pulso.status === 200 && Object.keys(datos.versiones ?? {}).length === 8, `/api/pulso · HTTP ${pulso.status} · ${Object.keys(datos.versiones ?? {}).length} contadores`);
comprobar((await fetch(`${URL_BASE}/api/pulso`)).status === 401, "/api/pulso sin sesión → 401");

// Horas que cambian en cada cálculo aunque los datos no cambien.
const sinHoras = (valor) => JSON.stringify(valor, (clave, dato) => ["generatedAt", "refreshedAt"].includes(clave) ? undefined : dato);
for (const ruta of ["/api/live-data", "/api/control-room", "/api/dashboard", "/api/notifications?limit=100", "/api/payables", "/api/history"]) {
  // Una consulta añadida no está prevista en la capa: la atiende el programa.
  const [directa, primera] = await Promise.all([pedir(`${ruta}${ruta.includes("?") ? "&" : "?"}sin-guardar=1`), pedir(ruta)]);
  const cuerpoDirecto = await directa.json().catch(() => null);
  const cuerpoPrimero = await primera.json().catch(() => null);
  // La copia se guarda después de responder: se le da tiempo.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const segunda = await pedir(ruta);
  const cuerpoSegundo = await segunda.json().catch(() => null);
  const etag = segunda.headers.get("etag");
  const tercera = await pedir(ruta, { "If-None-Match": etag ?? "" });
  const anonima = await fetch(`${URL_BASE}${ruta}`, { headers: { "If-None-Match": etag ?? "" }, redirect: "manual" });
  comprobar(directa.headers.get("x-araya-cache") === null && directa.status === primera.status, `${ruta} · directa HTTP ${directa.status} · capa HTTP ${primera.status} (${primera.headers.get("x-araya-cache")})`);
  comprobar(segunda.headers.get("x-araya-cache") === "guardada", `${ruta} · segunda petición: ${segunda.headers.get("x-araya-cache")}`);
  comprobar(sinHoras(cuerpoDirecto) === sinHoras(cuerpoPrimero) && sinHoras(cuerpoPrimero) === sinHoras(cuerpoSegundo), `${ruta} · mismo contenido directo, calculado y guardado (${Math.round(JSON.stringify(cuerpoSegundo ?? "").length / 1024)} KB)`);
  comprobar(tercera.status === 304, `${ruta} · con ETag → HTTP ${tercera.status}`);
  comprobar(anonima.status === 401, `${ruta} · sin sesión → HTTP ${anonima.status}`);
}
console.log(fallos ? `\n✖ ${fallos} comprobación(es) fallidas.` : "\n✔ La capa de respuestas guardadas se comporta como el programa.");
process.exit(fallos ? 1 : 0);
