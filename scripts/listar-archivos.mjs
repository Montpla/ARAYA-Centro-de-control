#!/usr/bin/env node
// Fase 2: listado completo del registro documental siguiendo el cursor de
// GET /api/files. Antes los scripts pedían limit=200 y solo veían los 200
// archivos recientes: un expediente atascado más antiguo era invisible para
// los reintentos. La API ya paginaba; faltaba seguir nextCursor hasta el fin.

/**
 * Devuelve todos los archivos visibles, página a página.
 * `fetchImpl` se inyecta en pruebas; en producción es el fetch global.
 */
export async function listarTodosLosArchivos({
  baseUrl,
  cookie,
  includeDeleted = false,
  pageSize = 200,
  fetchImpl = fetch,
  maxPaginas = 200,
}) {
  const archivos = [];
  let cursor = null;
  for (let pagina = 0; pagina < maxPaginas; pagina += 1) {
    const params = new URLSearchParams({ limit: String(pageSize) });
    if (includeDeleted) params.set("includeDeleted", "1");
    if (cursor) params.set("cursor", cursor);
    const respuesta = await fetchImpl(`${baseUrl}/api/files?${params}`, {
      headers: { Cookie: cookie },
    });
    if (!respuesta.ok) {
      throw new Error(`No se pudo consultar el registro (${respuesta.status}).`);
    }
    const datos = await respuesta.json();
    archivos.push(...(datos.files ?? []));
    if (!datos.hasMore || !datos.nextCursor) return archivos;
    cursor = datos.nextCursor;
  }
  throw new Error("El registro documental supera el techo de páginas de seguridad.");
}
