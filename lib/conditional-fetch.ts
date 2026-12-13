// Sondeo condicional honesto: cada endpoint de 5 s guarda el ETag de la
// última respuesta que el panel llegó a aplicar y lo reenvía en
// If-None-Match. Un 304 sin cuerpo significa «sin cambios»: el llamante
// conserva su estado (o el payload cacheado) y se evita re-descargar el
// JSON completo en cada ciclo. Importante: Response.ok es false en un 304,
// así que cada llamante comprueba status === 304 antes que su manejo de
// error.
//
// El ETag NO avanza al recibir la respuesta, sino cuando el llamante llama
// a commitEtag() después de aplicar los datos. Si aplicar falla (payload
// no saludable, una derivación que lanza, un setState que no llega), el
// ETag guardado sigue siendo el anterior y el siguiente sondeo vuelve a
// pedir el cuerpo completo en vez de recibir un 304 que confirmaría como
// vistos unos datos que nunca se pintaron.
export type EtagState = { etag: string };

export async function fetchWithEtag(
  url: string,
  state: EtagState,
  init?: RequestInit,
): Promise<{ response: Response; commitEtag: () => void }> {
  const headers = new Headers(init?.headers);
  if (state.etag) headers.set("If-None-Match", state.etag);
  const response = await fetch(url, { ...init, cache: "no-store", headers });
  let committed = false;
  const commitEtag = () => {
    // Idempotente: confirmar dos veces no debe hacer nada la segunda, para
    // que un llamante pueda confirmar al final de su camino feliz sin
    // temer pisar un ETag más nuevo confirmado entretanto.
    if (committed) return;
    committed = true;
    // Sólo una respuesta correcta acredita datos aplicados. Un 304 o un
    // error no cambian el ETag guardado: el siguiente sondeo repite la
    // misma pregunta condicional.
    if (!response.ok) return;
    // Una respuesta correcta sin cabecera ETag limpia el anterior: si el
    // servidor dejó de emitirlo, seguir enviando el viejo podría producir
    // un 304 contra un cuerpo que ya no es el aplicado.
    state.etag = response.headers.get("ETag") ?? "";
  };
  return { response, commitEtag };
}
