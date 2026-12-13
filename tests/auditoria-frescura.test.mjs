import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  AGENT_BASE_FALLBACK_WARNING,
  STAT_CARD_FRESHNESS_KEYS,
  computeModuleStatus,
  ensureAgentBaseWarning,
  freshnessWarningText,
  latestDataReading,
  readFreshness,
  sidebarSyncLabel,
  staleCutoffWarning,
  syncRibbonText,
} from "../lib/data-freshness.ts";
import { exchangeRateNote } from "../lib/currency.ts";

// Ancla: el día de la auditoría. Los cortes citados son los que la
// auditoría encontró en producción (Finanzas 19/08/2026, CxP y Ventas
// julio 2026, conversión DOP junio 2026).
const NOW = Date.parse("2026-12-13T12:00:00Z");

test("la frescura de un KPI la gobierna su evidencia más antigua", () => {
  // Una raíz reciente no rejuvenece a la otra raíz del mismo indicador.
  const reading = readFreshness(
    {
      juneReport: { cutoff: "2026-12-01" },
      costBreakdown: { cutoff: "2026-06-30" },
    },
    ["juneReport", "costBreakdown"],
    NOW,
  );
  assert.equal(reading.level, "stale");
  assert.equal(reading.cutoff, "30/06/2026");
  assert.equal(reading.newestCutoff, "01/12/2026");
  assert.match(freshnessWarningText(reading), /Desactualizado · corte 30\/06\/2026/);

  // Componente ausente = base integrada: cobertura parcial, nunca al día,
  // aunque el otro componente sea de ayer.
  const partial = readFreshness(
    { juneReport: { cutoff: "2026-12-12" } },
    ["juneReport", "costBreakdown"],
    NOW,
  );
  assert.equal(partial.coverage, "partial");
  assert.deepEqual(partial.missingKeys, ["costBreakdown"]);
  assert.notEqual(partial.level, "fresh");
  assert.match(freshnessWarningText(partial), /Cobertura parcial/);
  assert.match(partial.label, /base integrada/);
});

test("las alternativas de un componente siguen su orden de precedencia", () => {
  // La Curva S manda sobre la foto del proyecto: si la curva es vieja, el
  // avance no se marca actual por una foto reciente.
  const governed = readFreshness(
    {
      monthlyPlan: { cutoff: "2026-07-31" },
      projectSnapshot: { cutoff: "2026-12-01" },
    },
    STAT_CARD_FRESHNESS_KEYS["Avance físico"],
    NOW,
  );
  assert.equal(governed.cutoff, "31/07/2026");
  assert.equal(governed.level, "stale");

  // Sin curva publicada, la foto sí acredita el indicador.
  const fallback = readFreshness(
    { projectSnapshot: { cutoff: "2026-12-01" } },
    STAT_CARD_FRESHNESS_KEYS["Avance físico"],
    NOW,
  );
  assert.equal(fallback.level, "fresh");
  assert.equal(fallback.coverage, "complete");
});

test("KPI desactualizados de la auditoría llevan aviso visible con su corte", () => {
  // Finanzas con corte 19/08/2026.
  const finanzas = readFreshness(
    { juneReport: { cutoff: "2026-08-19" } },
    STAT_CARD_FRESHNESS_KEYS["Presupuesto de control"],
    NOW,
  );
  assert.equal(finanzas.level, "stale");
  assert.match(freshnessWarningText(finanzas), /⚠ Desactualizado · corte 19\/08\/2026 · hace \d+ días/);

  // CxP y Ventas con corte de julio de 2026.
  const cxp = readFreshness(
    { antonelyPayableCategories: { cutoff: "2026-07-31" } },
    STAT_CARD_FRESHNESS_KEYS["Cuentas por pagar"],
    NOW,
  );
  assert.equal(cxp.level, "stale");
  assert.match(freshnessWarningText(cxp), /corte 31\/07\/2026/);

  const ventas = readFreshness(
    { juneReport: { cutoff: "2026-07-31" } },
    STAT_CARD_FRESHNESS_KEYS["Reservas activas"],
    NOW,
  );
  assert.equal(ventas.level, "stale");
  assert.match(freshnessWarningText(ventas), /corte 31\/07\/2026/);

  // Sin procedencia: base integrada declarada, no silencio.
  const base = readFreshness({}, STAT_CARD_FRESHNESS_KEYS["Cuentas por pagar"], NOW);
  assert.match(freshnessWarningText(base), /Base integrada · sin procedencia viva/);
});

test("la conversión DOP de junio de 2026 se marca desactualizada", () => {
  const note = exchangeRateNote("USD", NOW);
  assert.match(note, /corte 30\/06\/2026/);
  assert.match(note, /Tipo de cambio DOP\/USD desactualizado/);
  // Dentro del ciclo vigente no se alarma.
  assert.doesNotMatch(exchangeRateNote("USD", Date.parse("2026-07-15T12:00:00Z")), /desactualizado/);
  assert.equal(staleCutoffWarning("Tipo", "2026-12-01", NOW), null);
});

test("la cinta muestra la antigüedad del último dato, no «tiempo real»", () => {
  const provenance = {
    monthlyPlan: { cutoff: "2026-10-31", sourceName: "Excel de la curva" },
    juneReport: { cutoff: "2026-08-19", sourceName: "Informe financiero" },
  };
  const latest = latestDataReading(provenance, null, NOW);
  assert.equal(latest.label, "último dato 31/10/2026, hace 43 días");

  const connected = syncRibbonText({
    status: "connected", online: true, revision: 42, provenance, now: NOW,
  });
  assert.match(connected.detail, /último dato 31\/10\/2026, hace 43 días/);
  assert.match(connected.detail, /no implica datos nuevos/);
  assert.doesNotMatch(connected.detail, /tiempo real/i);

  // Sin datos vivos publicados se dice que es la base integrada.
  const empty = syncRibbonText({
    status: "connected", online: true, revision: 0, provenance: {}, now: NOW,
  });
  assert.match(empty.detail, /base documental integrada/);
});

test("la barra lateral no dice «datos vivos conectados» en error ni sin conexión", () => {
  const provenance = { monthlyPlan: { cutoff: "2026-10-31" } };
  const error = sidebarSyncLabel({
    status: "error", online: true, revision: 42, provenance, now: NOW,
  });
  assert.doesNotMatch(error.title, /^Datos vivos conectados$/);
  assert.match(error.title, /no conectados/);
  assert.match(error.detail, /último dato 31\/10\/2026/);

  const offline = sidebarSyncLabel({
    status: "connected", online: false, revision: 42, provenance, now: NOW,
  });
  assert.match(offline.title, /Sin conexión/);
  assert.doesNotMatch(offline.title, /^Datos vivos conectados$/);

  const connected = sidebarSyncLabel({
    status: "connected", online: true, revision: 42, provenance, now: NOW,
  });
  assert.equal(connected.title, "Datos vivos conectados");
  assert.match(connected.detail, /último dato 31\/10\/2026, hace 43 días/);
});

test("la etiqueta de módulo se calcula desde procedencia y corte reales", () => {
  // Raíz nunca publicada: antes decía «Datos vivos» por texto fijo; ahora
  // es parcial/base con el corte de la fuente integrada vinculada.
  const neverPublished = computeModuleStatus({
    declaredStatus: "live",
    liveKeys: ["juneReport"],
    provenance: {},
    sourceCutoffs: ["30/06/2026"],
    now: NOW,
  });
  assert.equal(neverPublished.status, "partial");
  assert.match(neverPublished.label, /Parcial · base integrada, corte 30\/06\/2026/);

  // Publicada solo en parte (subclaves): parcial, nunca datos vivos.
  const partial = computeModuleStatus({
    declaredStatus: "live",
    liveKeys: ["buildings"],
    provenance: { "buildings.B12.progress": { cutoff: "2026-12-12" } },
    now: NOW,
  });
  assert.equal(partial.status, "partial");
  assert.match(partial.label, /^Parcial/);

  // Raíz completa pero vieja: desactualizado con su corte.
  const stale = computeModuleStatus({
    declaredStatus: "live",
    liveKeys: ["juneReport"],
    provenance: { juneReport: { cutoff: "2026-07-31" } },
    now: NOW,
  });
  assert.equal(stale.status, "observed");
  assert.match(stale.label, /Desactualizado · corte 31\/07\/2026/);

  // Raíz completa y dentro del ciclo: datos vivos con corte y edad.
  const live = computeModuleStatus({
    declaredStatus: "live",
    liveKeys: ["monthlyPlan"],
    provenance: { monthlyPlan: { cutoff: "2026-11-30" } },
    now: NOW,
  });
  assert.equal(live.status, "live");
  assert.match(live.label, /Datos vivos · corte 30\/11\/2026, de hace 13 días/);

  // Estructura preparada: sigue preparada aunque exista procedencia de
  // otras raíces; y un módulo parcial declarado no se vuelve «vivo» solo
  // porque su dato sea reciente.
  assert.equal(computeModuleStatus({
    declaredStatus: "ready", liveKeys: [], provenance: {}, now: NOW,
  }).label, "Preparado");
  const declaredPartial = computeModuleStatus({
    declaredStatus: "partial",
    liveKeys: ["managementActions"],
    provenance: { managementActions: { cutoff: "2026-12-01" } },
    now: NOW,
  });
  assert.equal(declaredPartial.status, "partial");
});

test("el aviso del agente se antepone una sola vez", () => {
  const answer = ensureAgentBaseWarning("Avance del 38 %.", AGENT_BASE_FALLBACK_WARNING);
  assert.ok(answer.startsWith(AGENT_BASE_FALLBACK_WARNING));
  assert.equal(ensureAgentBaseWarning(answer, AGENT_BASE_FALLBACK_WARNING), answer);
  assert.equal(ensureAgentBaseWarning("Avance del 38 %.", null), "Avance del 38 %.");
});

test("el panel ya no lleva etiquetas ni textos de frescura a fuego", async () => {
  const dashboard = await readFile("app/dashboard-client.tsx", "utf8");

  // Los 52 módulos declaran estructura + claves vivas; la etiqueta se
  // calcula, no es texto fijo.
  const modules = dashboard.match(/declaredStatus: "(?:live|partial|ready|observed)", liveKeys:/g) ?? [];
  assert.equal(modules.length, 52);
  assert.match(dashboard, /computeModuleStatus\(\{/);
  assert.doesNotMatch(dashboard, /module\.status === "live" \? "Datos vivos"/);

  // Cinta y barra lateral honestas.
  assert.doesNotMatch(dashboard, /Tiempo real ·/);
  assert.doesNotMatch(dashboard, /\? "Datos vivos conectados" :/);
  assert.match(dashboard, /syncRibbonText\(\{/);
  assert.match(dashboard, /sidebarSyncLabel\(\{/);

  // Aviso visible en cada KPI y banners de Finanzas/Ventas.
  assert.match(dashboard, /<FreshnessWarning eyebrow=\{eyebrow\} \/>/);
  assert.match(dashboard, /<FreshnessBanner title="Ventas y cobranza"/);
  assert.match(dashboard, /title="Finanzas"/);

  // Métricas congeladas: urbanismo derivado de datos vivos; el resto
  // marcado como anterior/base sin corte.
  assert.match(dashboard, /metric\.id === "metric-urban"\s*\n?\s*\? `\$\{number\.format\(projectSnapshot\.urbanismProgress\)\}/);
  assert.match(dashboard, /Indicador anterior · base integrada sin corte registrado/);

  // Textos a fuego derivados o marcados.
  assert.doesNotMatch(dashboard, /detail="6 con avance registrado"/);
  assert.doesNotMatch(dashboard, /detail="10 a 70 días de retraso"/);
  assert.doesNotMatch(dashboard, /consolidado de 18,28%/);
  assert.doesNotMatch(dashboard, /Corte comercial actualizado al 06\/07\/2026/);
  assert.match(dashboard, /indicador anterior sin procedencia viva/);
});

test("el agente declara cuando responde desde la base integrada", async () => {
  const agent = await readFile("app/api/agent/route.ts", "utf8");
  assert.match(agent, /liveDataWarning: AGENT_BASE_FALLBACK_WARNING/);
  assert.match(agent, /avisoBaseIntegrada/);
  assert.match(agent, /ensureAgentBaseWarning\(/);
  assert.match(agent, /liveDataWarning: fallback\.liveDataWarning/);

  const prompt = await readFile("lib/agent-prompt.ts", "utf8");
  assert.match(prompt, /avisoBaseIntegrada/);
  assert.match(prompt, /base documental integrada histórica/);
});
