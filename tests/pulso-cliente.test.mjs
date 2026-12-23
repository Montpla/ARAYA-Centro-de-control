import assert from "node:assert/strict";
import test from "node:test";

import { latir, suscribirPulso } from "../app/pulso-cliente.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));
let respuesta;
let pulsos = 0;
globalThis.fetch = async (url) => {
  assert.equal(url, "/api/pulso");
  pulsos += 1;
  if (respuesta instanceof Error) throw respuesta;
  return respuesta();
};
const pulso = (versiones, despliegue = "v1") => () => Response.json({ versiones, despliegue });
const latido = async () => { await latir(); await tick(); };

test("sólo se avisa a quien le afecta el cambio", async (t) => {
  let datos = 0; let avisos = 0; let vivos = 0;
  const soltar = [suscribirPulso(["vivo"], () => { datos += 1; }, () => { vivos += 1; }), suscribirPulso(["avisos"], () => { avisos += 1; })];
  t.after(() => soltar.forEach((f) => f()));
  respuesta = pulso({ vivo: "1", avisos: "1" });
  await latido();
  assert.deepEqual([datos, avisos], [1, 1], "el primer latido avisa a todos");
  await latido();
  assert.deepEqual([datos, avisos, vivos], [1, 1, 1], "sin cambios sólo se confirma la conexión");
  respuesta = pulso({ vivo: "1", avisos: "2" });
  await latido();
  assert.deepEqual([datos, avisos], [1, 2]);
  respuesta = pulso({ vivo: "1", avisos: "2" }, "v2");
  await latido();
  assert.deepEqual([datos, avisos], [2, 3], "un despliegue nuevo refresca todo");
});

test("un cambio que no se pudo aplicar se reintenta", async (t) => {
  let intentos = 0;
  t.after(suscribirPulso(["vivo"], () => { intentos += 1; return intentos >= 3; }));
  respuesta = pulso({ vivo: "5" });
  for (let i = 0; i < 5; i += 1) await latido();
  assert.equal(intentos, 3);
});

test("si el pulso falla, el panel vuelve a preguntar como antes", async (t) => {
  let datos = 0;
  t.after(suscribirPulso(["vivo"], () => { datos += 1; }));
  respuesta = () => new Response("{}", { status: 503 });
  await latido(); await latido();
  assert.equal(datos, 2);
  respuesta = new Error("sin red");
  await latido();
  assert.equal(datos, 3);
  respuesta = pulso({ vivo: "1" });
  await latido(); await latido();
  assert.equal(datos, 4);
});

test("con la pestaña oculta o sin pantallas suscritas no se pregunta nada", async () => {
  const antes = pulsos;
  await latido();
  assert.equal(pulsos, antes);
  const soltar = suscribirPulso(["vivo"], () => true);
  globalThis.document = { visibilityState: "hidden", addEventListener() {}, removeEventListener() {} };
  await latido();
  assert.equal(pulsos, antes);
  globalThis.document.visibilityState = "visible";
  respuesta = pulso({ vivo: "1" });
  await latido();
  assert.equal(pulsos, antes + 1);
  soltar();
  delete globalThis.document;
});
