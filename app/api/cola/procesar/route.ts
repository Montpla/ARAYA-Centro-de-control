import { env } from "cloudflare:workers";
import { barrerExpedientesAtascados, drenarColaDurable } from "../../../../lib/cola-durable-run";
import { procesadoLocal } from "../../../../lib/procesado-github";
import { limpiarSubidasDirectasCaducadas } from "../../../../lib/subida-directa-run";

export const runtime = "edge";

// Vacía la cola de lectura. Sólo existe en el Worker que corre dentro de
// GitHub Actions (PROCESADO_LOCAL=1) y sólo para quien conoce el secreto
// aleatorio de ese arranque: en el Worker publicado responde 404.
export async function POST(request: Request) {
  const token = String((env as unknown as Record<string, unknown>).COLA_INTERNA_TOKEN ?? "");
  if (!procesadoLocal() || !token || request.headers.get("x-araya-cola-interna") !== token) {
    return Response.json({ error: "No existe." }, { status: 404 });
  }
  // El rescate de atascados se pide una vez por ejecución: un expediente que
  // vuelve a quedar en contraste se releería en bucle.
  const rescatar = new URL(request.url).searchParams.get("rescatar") === "1";
  const encolados = rescatar ? await barrerExpedientesAtascados() : 0;
  const procesados = await drenarColaDurable(5);
  const limpiadas = procesados ? null : await limpiarSubidasDirectasCaducadas().catch(() => null);
  return Response.json({ encolados, procesados, limpiadas });
}
