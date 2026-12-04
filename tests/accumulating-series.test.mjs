import assert from "node:assert/strict";
import test from "node:test";

import { mergeAccumulatingSeries } from "../lib/accumulating-series.ts";

const fila = (cutoff, personnel) => ({ week: cutoff, cutoff, personnel });
const candidato = (eventId, filas) => ({ eventId, historyId: eventId, valueJson: JSON.stringify(filas) });

test("un reporte que publica sólo su semana no borra las anteriores", () => {
  // Caso real del 04/12/2026: la serie de octubre tenía cuatro semanas y el
  // reporte de la semana 23–28/11 publicó una serie con una sola fila.
  const serie = mergeAccumulatingSeries([
    candidato(132, [fila("2026-10-10", 200), fila("2026-10-17", 210), fila("2026-10-24", 220), fila("2026-10-31", 230)]),
    candidato(144, [fila("2026-11-28", 254)]),
  ]);
  assert.deepEqual(serie.map((row) => row.cutoff), ["2026-10-10", "2026-10-17", "2026-10-24", "2026-10-31", "2026-11-28"]);
});

test("cada reporte sustituye sólo su propia fila y manda la publicada después", () => {
  const serie = mergeAccumulatingSeries([
    candidato(132, [fila("2026-10-31", 230), fila("2026-11-14", 1)]),
    candidato(145, [fila("2026-11-14", 248)]),
    candidato(144, [fila("2026-11-28", 254)]),
  ]);
  assert.deepEqual(serie.map((row) => [row.cutoff, row.personnel]), [["2026-10-31", 230], ["2026-11-14", 248], ["2026-11-28", 254]]);
});

test("ignora valores que no son serie y filas sin fecha", () => {
  assert.equal(mergeAccumulatingSeries([{ eventId: 1, historyId: 1, valueJson: "{}" }]), undefined);
  assert.deepEqual(mergeAccumulatingSeries([candidato(1, [{ week: "S?" }, fila("2026-11-07", 3)])]).length, 1);
});

test("una copia de otra semana no pisa la fila original de esa semana", () => {
  const serie = mergeAccumulatingSeries([
    { eventId: 144, historyId: 1, cutoff: "2026-11-28", valueJson: JSON.stringify([fila("2026-11-28", 254)]) },
    // La Semana 3 se publicó después y arrastra una copia distinta de la S4.
    { eventId: 145, historyId: 2, cutoff: "2026-11-21", valueJson: JSON.stringify([fila("2026-11-21", 250), fila("2026-11-28", 999)]) },
  ]);
  assert.deepEqual(serie.map((row) => [row.cutoff, row.personnel]), [["2026-11-21", 250], ["2026-11-28", 254]]);
});

test("tras publicar, basta con que la semana del reporte esté en la serie vigente", async () => {
  const { accumulatingSeriesIssue } = await import("../lib/accumulating-series.ts");
  const vigente = [fila("2026-11-14", 248), fila("2026-11-21", 250), fila("2026-11-28", 254)];
  const publicada = JSON.stringify([fila("2026-11-14", 248), fila("2026-11-28", 999)]);
  assert.equal(accumulatingSeriesIssue({ valueJson: publicada, cutoff: "2026-11-14" }, vigente), null);
  assert.match(accumulatingSeriesIssue({ valueJson: JSON.stringify([fila("2026-11-14", 1)]), cutoff: "2026-11-14" }, vigente), /no coincide/);
  assert.match(accumulatingSeriesIssue({ valueJson: JSON.stringify([fila("2026-11-07", 1)]), cutoff: "2026-11-07" }, vigente), /no aparece/);
});
