import assert from "node:assert/strict";
import test from "node:test";

import { fetchWithEtag } from "../lib/conditional-fetch.ts";

// El ETag guardado acredita «estos datos ya se aplicaron», no «estos datos
// llegaron». Si avanzara al recibir, un fallo al aplicar (payload no
// saludable, derivación que lanza) dejaría el panel pidiendo con el ETag
// nuevo, recibiendo 304 para siempre y enseñando la revisión anterior como
// si fuera la vigente. Por eso fetchWithEtag sólo avanza el estado cuando
// el llamante confirma con commitEtag() tras aplicar.

function sustituirFetch(t, respuestas) {
  const peticiones = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    peticiones.push({ url, init, headers: new Headers(init?.headers) });
    const respuesta = respuestas.shift();
    assert.ok(respuesta, `fetch inesperado a ${url}: no quedan respuestas preparadas`);
    return respuesta;
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return peticiones;
}

function respuestaOk(etag) {
  return new Response("{}", {
    status: 200,
    headers: etag ? { ETag: etag } : {},
  });
}

test("una respuesta correcta no avanza el ETag antes de confirmar", async (t) => {
  sustituirFetch(t, [respuestaOk('W/"nuevo"')]);
  const estado = { etag: 'W/"anterior"' };

  const { response } = await fetchWithEtag("/api/live-data", estado);

  assert.equal(response.ok, true);
  assert.equal(estado.etag, 'W/"anterior"', "recibir no es aplicar: el ETag no debe avanzar solo");
});

test("sin confirmar, el siguiente sondeo reenvía el ETag anterior", async (t) => {
  const peticiones = sustituirFetch(t, [
    respuestaOk('W/"nuevo"'),
    respuestaOk('W/"nuevo"'),
  ]);
  const estado = { etag: 'W/"anterior"' };

  // Primer sondeo: los datos llegan pero aplicarlos falla, así que nadie
  // confirma. El segundo sondeo debe volver a pedir el cuerpo completo
  // con el ETag anterior, no recibir un 304 contra datos nunca pintados.
  await fetchWithEtag("/api/live-data", estado);
  await fetchWithEtag("/api/live-data", estado);

  assert.equal(peticiones[0].headers.get("If-None-Match"), 'W/"anterior"');
  assert.equal(peticiones[1].headers.get("If-None-Match"), 'W/"anterior"');
});

test("tras confirmar, el siguiente sondeo envía el ETag nuevo", async (t) => {
  const peticiones = sustituirFetch(t, [
    respuestaOk('W/"nuevo"'),
    new Response(null, { status: 304, headers: { ETag: 'W/"nuevo"' } }),
  ]);
  const estado = { etag: 'W/"anterior"' };

  const { commitEtag } = await fetchWithEtag("/api/live-data", estado);
  commitEtag();
  assert.equal(estado.etag, 'W/"nuevo"');

  const segunda = await fetchWithEtag("/api/live-data", estado);
  assert.equal(peticiones[1].headers.get("If-None-Match"), 'W/"nuevo"');
  assert.equal(segunda.response.status, 304);
});

test("un 304 no cambia el ETag guardado, ni siquiera al confirmar", async (t) => {
  sustituirFetch(t, [
    new Response(null, { status: 304, headers: { ETag: 'W/"distinto"' } }),
  ]);
  const estado = { etag: 'W/"anterior"' };

  const { response, commitEtag } = await fetchWithEtag("/api/live-data", estado);
  assert.equal(response.status, 304);
  commitEtag();

  assert.equal(estado.etag, 'W/"anterior"');
});

test("confirmar una respuesta correcta sin cabecera ETag limpia el anterior", async (t) => {
  const peticiones = sustituirFetch(t, [respuestaOk(null), respuestaOk(null)]);
  const estado = { etag: 'W/"anterior"' };

  const { commitEtag } = await fetchWithEtag("/api/live-data", estado);
  commitEtag();
  assert.equal(estado.etag, "", "si el servidor dejó de emitir ETag, no se sigue enviando el viejo");

  await fetchWithEtag("/api/live-data", estado);
  assert.equal(peticiones[1].headers.get("If-None-Match"), null);
});

test("confirmar una respuesta no correcta es un no-op", async (t) => {
  sustituirFetch(t, [
    new Response("{}", { status: 500, headers: { ETag: 'W/"del-error"' } }),
  ]);
  const estado = { etag: 'W/"anterior"' };

  const { response, commitEtag } = await fetchWithEtag("/api/live-data", estado);
  assert.equal(response.ok, false);
  commitEtag();

  assert.equal(estado.etag, 'W/"anterior"', "un error no acredita ningún dato aplicado");
});

test("la doble confirmación es un no-op", async (t) => {
  sustituirFetch(t, [respuestaOk('W/"nuevo"')]);
  const estado = { etag: 'W/"anterior"' };

  const { commitEtag } = await fetchWithEtag("/api/live-data", estado);
  commitEtag();
  assert.equal(estado.etag, 'W/"nuevo"');

  // Si entretanto otro ciclo ya confirmó un ETag más nuevo, repetir esta
  // confirmación no debe rebobinar el estado al de esta respuesta.
  estado.etag = 'W/"mas-nuevo"';
  commitEtag();
  assert.equal(estado.etag, 'W/"mas-nuevo"');
});

test("sin ETag guardado no se envía If-None-Match y se conserva el init del llamante", async (t) => {
  const peticiones = sustituirFetch(t, [respuestaOk('W/"nuevo"')]);
  const estado = { etag: "" };

  await fetchWithEtag("/api/notifications?limit=100", estado, {
    credentials: "same-origin",
    headers: { "X-Prueba": "si" },
  });

  assert.equal(peticiones[0].headers.get("If-None-Match"), null);
  assert.equal(peticiones[0].headers.get("X-Prueba"), "si");
  assert.equal(peticiones[0].init.credentials, "same-origin");
  assert.equal(peticiones[0].init.cache, "no-store");
});
