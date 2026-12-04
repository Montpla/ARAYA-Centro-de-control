#!/usr/bin/env node
// Sólo lectura: de qué publicación viene cada aportación a las secciones
// descubiertas (lib/accumulating-sections.ts une todas las de archivos
// activos). Sirve para localizar un apartado antiguo que sigue apareciendo.
// Imprime revisión, archivo, corte, título y cuántos apartados aporta; nunca
// los valores (una sección puede llevar importes).

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const FRAGMENTO = String(process.env.FILTRO ?? "").toLowerCase().trim();
const consulta = `
SELECT h.id AS id, e.id AS rev, h.key AS key, COALESCE(NULLIF(h.cutoff, ''), e.cutoff) AS corte,
       h.source_file_id AS archivo_id, h.source_name AS fuente, h.value_json AS valor,
       CASE WHEN f.id IS NULL THEN 'sin archivo' WHEN f.deleted_at <> '' THEN 'eliminado'
            WHEN f.superseded_by_file_id <> '' THEN 'sustituido' ELSE 'activo' END AS estado
FROM live_data_history h
INNER JOIN live_data_events e ON e.id = h.event_id
LEFT JOIN uploaded_files f ON f.id = h.source_file_id
WHERE e.status = 'published' AND (h.key = 'discoveredSections' OR h.key LIKE 'discoveredSections.%')
ORDER BY e.id, h.id;`;

const run = promisify(execFile);
const { stdout } = await run("npx", [
  "wrangler", "d1", "execute", "araya-centro-control-d1",
  "--remote", "--config", "wrangler.deploy.jsonc", "--json", "--command", consulta,
], { maxBuffer: 64 * 1024 * 1024 });
const filas = JSON.parse(stdout)?.[0]?.results ?? [];
console.log(`=== ${filas.length} publicación(es) de secciones descubiertas ===`);
for (const fila of filas) {
  let valor;
  try {
    valor = JSON.parse(fila.valor);
  } catch {
    continue;
  }
  const secciones = (Array.isArray(valor) ? valor : [valor]).filter((s) => s && typeof s === "object" && s.title);
  const visibles = FRAGMENTO ? secciones.filter((s) => String(s.title).toLowerCase().includes(FRAGMENTO)) : secciones;
  if (!visibles.length) continue;
  console.log(`rev ${fila.rev} · ${fila.key} · corte ${fila.corte || "—"} · ${fila.estado} · ${String(fila.archivo_id || "").slice(0, 8) || "—"} · ${String(fila.fuente ?? "").slice(0, 90)}`);
  for (const seccion of visibles) {
    const apartados = Array.isArray(seccion.values) ? seccion.values : [];
    const etiquetas = [...new Set(apartados.map((item) => String(item?.label ?? "").replace(/\d+/g, "#").slice(0, 24)))].slice(0, 4);
    console.log(`     «${String(seccion.title).slice(0, 60)}» · área ${seccion.area ?? "—"} · ${apartados.length} apartado(s) · etiquetas: ${etiquetas.join(", ") || "—"}`);
  }
}
