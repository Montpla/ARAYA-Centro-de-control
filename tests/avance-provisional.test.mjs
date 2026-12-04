import assert from "node:assert/strict";
import test from "node:test";

import { applyProvisionalActual, latestActualIsProvisional } from "../lib/monthly-plan.ts";

const curva = () => [
  { month: "sep", planned: 45.58, actual: 29.38 },
  { month: "oct", planned: 57.48, actual: 32.06, cubicacionProgress: 38.01 },
  { month: "nov", planned: 68.56, actual: null, cubicacionProgress: 44.99 },
  { month: "dic", planned: 77.47, actual: null },
];

test("sin el Excel de la curva del mes, el avance sube lo que subió la cubicación", () => {
  // Caso real del 04/12/2026: octubre 32,06 % (curva) y cubicación 38,01 → 44,99.
  const puntos = curva();
  assert.equal(applyProvisionalActual(puntos), 1);
  assert.equal(puntos[2].actual, 39.04);
  assert.equal(puntos[2].actualProvisional, true);
  assert.equal(puntos[3].actual, null, "sin cubicación de diciembre no se estima");
  assert.equal(latestActualIsProvisional(puntos), true);
});

test("cuando llega el ejecutado oficial del mes, la estimación desaparece", () => {
  const puntos = curva();
  puntos[2].actual = 37.5; // Excel de la curva de noviembre
  assert.equal(applyProvisionalActual(puntos), 0);
  assert.equal(puntos[2].actual, 37.5);
  assert.equal(latestActualIsProvisional(puntos), false);
});

test("no se estima sin la cubicación del mes base ni con una cubicación que retrocede", () => {
  const sinBase = curva();
  delete sinBase[1].cubicacionProgress;
  assert.equal(applyProvisionalActual(sinBase), 0);
  const retrocede = curva();
  retrocede[2].cubicacionProgress = 30;
  assert.equal(applyProvisionalActual(retrocede), 0);
  assert.equal(retrocede[2].actual, null);
});

test("dos meses seguidos de cubicación sin curva encadenan la estimación", () => {
  const puntos = curva();
  puntos[3].cubicacionProgress = 51.2;
  assert.equal(applyProvisionalActual(puntos), 2);
  assert.equal(puntos[3].actual, 45.25);
});
