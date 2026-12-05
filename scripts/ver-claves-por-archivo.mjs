#!/usr/bin/env node
// Sólo lectura: qué claves ha publicado cada archivo en producción, para
// cerrar la ficha de un tipo de archivo (lib/document-profiles.ts) con lo que
// de verdad escribe. Imprime nombres de archivo y de clave, nunca valores.
// FILTRO: expresión regular sobre el nombre del archivo (vacío = todos).

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const FILTRO = String(process.env.FILTRO ?? "").trim();
const patron = FILTRO ? new RegExp(FILTRO, "i") : null;
const consulta = `
SELECT h.source_name AS fuente, h.key AS clave, COUNT(*) AS veces, MIN(e.id) AS primera, MAX(e.id) AS ultima,
       MAX(CASE WHEN f.id IS NULL THEN 'sin archivo' WHEN f.deleted_at <> '' THEN 'eliminado'
                WHEN f.superseded_by_file_id <> '' THEN 'sustituido' ELSE 'activo' END) AS estado
FROM live_data_history h
INNER JOIN live_data_events e ON e.id = h.event_id
LEFT JOIN uploaded_files f ON f.id = h.source_file_id
WHERE e.status = 'published'
GROUP BY h.source_name, h.key
ORDER BY h.source_name, h.key;`;

const { stdout } = await promisify(execFile)("npx", [
  "wrangler", "d1", "execute", "araya-centro-control-d1",
  "--remote", "--config", "wrangler.deploy.jsonc", "--json", "--command", consulta,
], { maxBuffer: 128 * 1024 * 1024 });
const filas = JSON.parse(stdout)?.[0]?.results ?? [];
const porFuente = new Map();
for (const fila of filas) {
  const fuente = String(fila.fuente ?? "");
  if (patron && !patron.test(fuente)) continue;
  if (!porFuente.has(fuente)) porFuente.set(fuente, { estado: fila.estado, primera: fila.primera, ultima: fila.ultima, grupos: new Map() });
  const entrada = porFuente.get(fuente);
  entrada.primera = Math.min(entrada.primera, fila.primera);
  entrada.ultima = Math.max(entrada.ultima, fila.ultima);
  // «buildings.12.progress» y «buildings.TH-14.progress» → «buildings.N.progress»:
  // todo segmento que no sea un nombre de campo (camelCase) es una entidad.
  const grupo = String(fila.clave).split(".").map((segmento, indice) => indice > 0 && !/^[a-z][A-Za-z0-9]*$/.test(segmento) ? "N" : segmento).join(".");
  entrada.grupos.set(grupo, (entrada.grupos.get(grupo) ?? 0) + 1);
}
console.log(`=== ${porFuente.size} archivo(s)${FILTRO ? ` que cumplen /${FILTRO}/i` : ""} con publicaciones ===`);
for (const [fuente, entrada] of porFuente) {
  console.log(`\n${fuente.slice(0, 110)} · ${entrada.estado} · rev ${entrada.primera}–${entrada.ultima}`);
  console.log(`   ${[...entrada.grupos.entries()].map(([grupo, n]) => n > 1 ? `${grupo}×${n}` : grupo).join(", ")}`);
}
