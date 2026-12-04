#!/usr/bin/env node
// Vuelca, sólo lectura, el contenido completo de las secciones descubiertas
// (bloques que la lectura documental encontró sin campo propio y que ya se
// publicaron solos) que coincidan con un fragmento de su título. Sirve para
// responder "¿qué contiene esa sección?" sin tener que buscarla a mano en el
// panel. Una sección puede llevar importes (retenciones, presupuesto…): las
// cifras de más de 100 y los números largos dentro de un texto se ocultan.

const PRODUCTION_URL = "https://araya-centro-control.grupobricket.workers.dev";
const FRAGMENTO = (process.env.FRAGMENTO ?? "").toLowerCase();

const email = process.env.DEPLOY_VERIFY_EMAIL;
const pin = process.env.DEPLOY_VERIFY_PIN;
if (!email || !pin) {
  console.error("✖ Faltan DEPLOY_VERIFY_EMAIL / DEPLOY_VERIFY_PIN.");
  process.exit(1);
}

const loginResponse = await fetch(`${PRODUCTION_URL}/api/auth/login`, {
  method: "POST",
  body: new URLSearchParams({ email, pin }),
  redirect: "manual",
});
const sessionMatch = loginResponse.headers.get("set-cookie")?.match(/araya_session=([^;]+)/);
if (!sessionMatch) {
  console.error("✖ El login no devolvió cookie de sesión.");
  process.exit(1);
}
const Cookie = `araya_session=${sessionMatch[1]}`;

const liveResponse = await fetch(`${PRODUCTION_URL}/api/live-data`, { headers: { Cookie } });
if (!liveResponse.ok) {
  console.error(`✖ /api/live-data devolvió ${liveResponse.status}.`);
  process.exit(1);
}
const live = await liveResponse.json();
// Las secciones viven en la raíz y en huecos sueltos (discoveredSections.N):
// se combinan igual que en el panel para no enseñar sólo la lista base.
const { materializeLiveRoot } = await import("../lib/live-data.ts");
const combinadas = materializeLiveRoot("discoveredSections", [], live.values ?? {});
const secciones = (Array.isArray(combinadas) ? combinadas : []).map((seccion, hueco) => seccion ? { ...seccion, hueco } : null).filter(Boolean);
const procedencia = live.provenance ?? {};

// Nunca importes en un log: «5278078» → «#»; los porcentajes y recuentos se ven.
const sinImportes = (valor) => {
  const texto = String(valor ?? "");
  const numero = Number(texto.replace(/[\s,]/g, ""));
  if (texto.trim() && Number.isFinite(numero)) return Math.abs(numero) > 100 ? "#" : texto;
  return texto.replace(/\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d{5,}(?:[.,]\d+)?/g, "#");
};

console.log(`=== ${secciones.length} sección(es) descubierta(s) en total ===`);
const coincidencias = FRAGMENTO
  ? secciones.filter((seccion) => String(seccion.title ?? "").toLowerCase().includes(FRAGMENTO))
  : secciones;

if (!coincidencias.length) {
  console.log(FRAGMENTO ? `Ninguna coincide con "${FRAGMENTO}".` : "No hay ninguna.");
  process.exit(0);
}

for (const seccion of coincidencias) {
  console.log(`\n--- [hueco ${seccion.hueco}] ${seccion.title} (${seccion.id}) ---`);
  const origenHueco = procedencia[`discoveredSections.${seccion.hueco}`];
  if (origenHueco) console.log(`publicado: rev ${origenHueco.revision} · ${origenHueco.sourceName ?? ""} · corte ${origenHueco.cutoff ?? "—"}`);
  console.log(`área: ${seccion.area} · confianza: ${seccion.confidence} · detectado: ${seccion.detectedAt}`);
  console.log(`origen: ${seccion.sourceName ?? "(desconocido)"}`);
  console.log(`descripción: ${sinImportes(seccion.description) || "(sin descripción)"}`);
  console.log(`evidencia: ${sinImportes(seccion.evidence) || "(sin evidencia)"}`);
  console.log(`visualización: ${seccion.visualization ?? "list"} · unidad: ${seccion.unit ?? "(ninguna)"}`);
  if (Array.isArray(seccion.values) && seccion.values.length) {
    console.log("valores:");
    for (const valor of seccion.values) {
      console.log(`  · ${valor.label}: ${sinImportes(valor.value)}`);
    }
  }
  if (Array.isArray(seccion.series) && seccion.series.length) {
    console.log("serie:");
    for (const punto of seccion.series) {
      console.log(`  · ${punto.label}: ${sinImportes(punto.value)}`);
    }
  }
}
