#!/usr/bin/env node
// Sólo lectura: uso real de Cloudflare por día (Worker, D1, R2 y colas), para
// decidir con datos si el Centro de Control cabe en el plan gratuito.
// Consulta la API de analíticas (GraphQL) con CLOUDFLARE_API_TOKEN; sólo
// imprime recuentos y tiempos de cálculo, nunca datos de la obra.
// Límites del plan gratuito que se comparan: 100.000 peticiones/día, 10 ms de
// CPU por invocación, 5 M de filas leídas y 100.000 escritas al día en D1.

const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const DIAS = Math.min(30, Math.max(1, Number(process.env.DIAS ?? 8)));
const SCRIPT = "araya-centro-control";
if (!token || !account) {
  console.error("✖ Faltan CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID.");
  process.exit(1);
}
const dia = (desplazamiento) => new Date(Date.now() - desplazamiento * 86_400_000).toISOString().slice(0, 10);
const desde = dia(DIAS);
const hasta = dia(0);

async function consultar(nombre, cuerpo) {
  const query = `query { viewer { accounts(filter: { accountTag: "${account}" }) { ${cuerpo} } } }`;
  try {
    const respuesta = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    const json = await respuesta.json();
    if (json.errors?.length) {
      console.log(`✖ ${nombre}: ${json.errors.map((error) => error.message).join(" · ").slice(0, 400)}`);
      return null;
    }
    return json.data?.viewer?.accounts?.[0] ?? null;
  } catch (error) {
    console.log(`✖ ${nombre}: ${String(error?.message ?? error).slice(0, 200)}`);
    return null;
  }
}
const miles = (n) => Math.round(Number(n ?? 0)).toLocaleString("es-ES");
const ms = (microsegundos) => `${(Number(microsegundos ?? 0) / 1000).toFixed(1)} ms`;
const filtro = `date_geq: "${desde}", date_leq: "${hasta}"`;

console.log(`=== Uso de Cloudflare del ${desde} al ${hasta} (UTC) ===`);

const worker = await consultar("Worker", `workersInvocationsAdaptive(limit: 5000, filter: { ${filtro}, scriptName: "${SCRIPT}" }, orderBy: [date_ASC]) {
  sum { requests errors subrequests }
  quantiles { cpuTimeP50 cpuTimeP75 cpuTimeP99 cpuTimeP999 }
  dimensions { date status }
}`);
if (worker) {
  console.log("\n--- Worker: peticiones y CPU por día (límite gratuito: 100.000 peticiones/día y 10 ms de CPU por invocación) ---");
  const porDia = new Map();
  for (const fila of worker.workersInvocationsAdaptive ?? []) {
    const d = fila.dimensions.date;
    if (!porDia.has(d)) porDia.set(d, { peticiones: 0, errores: 0, sub: 0, estados: new Map(), p50: 0, p75: 0, p99: 0, p999: 0 });
    const e = porDia.get(d);
    e.peticiones += fila.sum.requests; e.errores += fila.sum.errors; e.sub += fila.sum.subrequests;
    e.estados.set(fila.dimensions.status, (e.estados.get(fila.dimensions.status) ?? 0) + fila.sum.requests);
    // Los percentiles vienen por grupo (día y estado): se enseña el del grupo mayor.
    if (fila.sum.requests >= (e.mayor ?? 0)) { e.mayor = fila.sum.requests; e.p50 = fila.quantiles.cpuTimeP50; e.p75 = fila.quantiles.cpuTimeP75; e.p99 = fila.quantiles.cpuTimeP99; e.p999 = fila.quantiles.cpuTimeP999; }
  }
  for (const [d, e] of porDia) {
    const estados = [...e.estados.entries()].filter(([estado]) => estado !== "success").map(([estado, n]) => `${estado}=${miles(n)}`).join(", ");
    console.log(`${d} · ${miles(e.peticiones)} peticiones · errores ${miles(e.errores)} · CPU P50 ${ms(e.p50)} · P75 ${ms(e.p75)} · P99 ${ms(e.p99)} · P99,9 ${ms(e.p999)}${estados ? ` · ${estados}` : ""}`);
  }
}

const d1 = await consultar("D1", `d1AnalyticsAdaptiveGroups(limit: 5000, filter: { ${filtro} }, orderBy: [date_ASC]) {
  sum { readQueries writeQueries rowsRead rowsWritten }
  dimensions { date }
}`);
if (d1) {
  console.log("\n--- D1: filas por día (límite gratuito: 5.000.000 leídas y 100.000 escritas al día) ---");
  const porDia = new Map();
  for (const fila of d1.d1AnalyticsAdaptiveGroups ?? []) {
    const e = porDia.get(fila.dimensions.date) ?? { leidas: 0, escritas: 0, consultas: 0 };
    e.leidas += fila.sum.rowsRead; e.escritas += fila.sum.rowsWritten; e.consultas += fila.sum.readQueries + fila.sum.writeQueries;
    porDia.set(fila.dimensions.date, e);
  }
  for (const [d, e] of porDia) {
    console.log(`${d} · ${miles(e.leidas)} filas leídas (${(e.leidas / 50_000).toFixed(0)} % del límite) · ${miles(e.escritas)} escritas (${(e.escritas / 1000).toFixed(0)} %) · ${miles(e.consultas)} consultas`);
  }
}

const r2 = await consultar("R2 operaciones", `r2OperationsAdaptiveGroups(limit: 5000, filter: { ${filtro} }) {
  sum { requests }
  dimensions { actionType }
}`);
if (r2) {
  console.log(`\n--- R2: operaciones en ${DIAS} días (gratis al mes: 1 M de clase A y 10 M de clase B) ---`);
  const lista = (r2.r2OperationsAdaptiveGroups ?? []).sort((a, b) => b.sum.requests - a.sum.requests);
  console.log(lista.map((fila) => `${fila.dimensions.actionType}=${miles(fila.sum.requests)}`).join(" · ") || "sin operaciones");
}
const almacen = await consultar("R2 almacenamiento", `r2StorageAdaptiveGroups(limit: 100, filter: { ${filtro} }, orderBy: [date_DESC]) {
  max { payloadSize objectCount }
  dimensions { date bucketName }
}`);
if (almacen) {
  console.log("\n--- R2: almacenamiento (gratis: 10 GB) ---");
  const vistos = new Set();
  for (const fila of almacen.r2StorageAdaptiveGroups ?? []) {
    if (vistos.has(fila.dimensions.bucketName)) continue;
    vistos.add(fila.dimensions.bucketName);
    console.log(`${fila.dimensions.bucketName}: ${(fila.max.payloadSize / 1e9).toFixed(2)} GB · ${miles(fila.max.objectCount)} objetos`);
  }
}
const colas = await consultar("Colas", `queueMessageOperationsAdaptiveGroups(limit: 5000, filter: { ${filtro} }) {
  sum { billableOperations }
  dimensions { date }
}`);
if (colas) {
  console.log("\n--- Colas: operaciones facturables por día ---");
  const lista = (colas.queueMessageOperationsAdaptiveGroups ?? []).sort((a, b) => a.dimensions.date.localeCompare(b.dimensions.date));
  console.log(lista.map((fila) => `${fila.dimensions.date}=${miles(fila.sum.billableOperations)}`).join(" · ") || "sin operaciones");
}

// Desglose por tipo de invocación (petición del panel, tarea programada o
// cola), si la API lo ofrece: dice qué parte del consumo es fija.
const esquema = await (async () => {
  try {
    const respuesta = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: `query { __type(name: "AccountWorkersInvocationsAdaptiveDimensions") { fields { name } } }` }),
    });
    return ((await respuesta.json()).data?.__type?.fields ?? []).map((campo) => campo.name);
  } catch {
    return [];
  }
})();
console.log(`\n--- Dimensiones disponibles del Worker: ${esquema.join(", ") || "(no se pudo leer el esquema)"} ---`);
const dimension = ["eventType", "scriptEventType", "handler"].find((nombre) => esquema.includes(nombre));
if (dimension) {
  const desglose = await consultar("Worker por tipo", `workersInvocationsAdaptive(limit: 5000, filter: { ${filtro}, scriptName: "${SCRIPT}" }) {
    sum { requests errors cpuTimeUs }
    quantiles { cpuTimeP50 cpuTimeP75 cpuTimeP99 }
    dimensions { ${dimension} }
  }`);
  for (const fila of desglose?.workersInvocationsAdaptive ?? []) {
    console.log(`${fila.dimensions[dimension]} · ${miles(fila.sum.requests)} invocaciones · CPU total ${(fila.sum.cpuTimeUs / 1e6).toFixed(1)} s · P50 ${ms(fila.quantiles.cpuTimeP50)} · P75 ${ms(fila.quantiles.cpuTimeP75)} · P99 ${ms(fila.quantiles.cpuTimeP99)}`);
  }
}
// Reparto del día más reciente por hora: las horas sin nadie en el panel
// enseñan lo que cuestan sólo las tareas programadas.
const horas = await consultar("Worker por hora", `workersInvocationsAdaptive(limit: 5000, filter: { datetime_geq: "${new Date(Date.now() - 30 * 3600_000).toISOString()}", scriptName: "${SCRIPT}" }, orderBy: [datetimeHour_ASC]) {
  sum { requests }
  quantiles { cpuTimeP50 cpuTimeP99 }
  dimensions { datetimeHour }
}`);
if (horas) {
  console.log("\n--- Worker por hora (últimas 30 h) ---");
  for (const fila of horas.workersInvocationsAdaptive ?? []) {
    console.log(`${String(fila.dimensions.datetimeHour).slice(0, 13)}h · ${miles(fila.sum.requests)} invocaciones · CPU P50 ${ms(fila.quantiles.cpuTimeP50)} · P99 ${ms(fila.quantiles.cpuTimeP99)}`);
  }
}

// Cada pasada de la tarea programada, una a una: el límite del plan gratuito
// es por invocación, así que la media de varios días no basta.
const pasadas = await consultar("Tarea programada", `workersInvocationsAdaptive(limit: 200, filter: { datetime_geq: "${new Date(Date.now() - 12 * 3600_000).toISOString()}", scriptName: "${SCRIPT}", eventType: "cron" }, orderBy: [datetimeMinute_ASC]) {
  sum { requests }
  quantiles { cpuTimeP50 }
  dimensions { datetimeMinute }
}`);
if (pasadas) {
  console.log("\n--- Tarea programada, pasada a pasada (últimas 12 h; límite gratuito 10 ms) ---");
  console.log((pasadas.workersInvocationsAdaptive ?? []).map((fila) => `${String(fila.dimensions.datetimeMinute).slice(11, 16)}=${ms(fila.quantiles.cpuTimeP50)}`).join(" · ") || "sin datos");
}
