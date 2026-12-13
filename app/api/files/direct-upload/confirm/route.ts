import { requireApiUser } from "../../../../../lib/access-control";
import { registrarError } from "../../../../../lib/registro-errores";
import { confirmarSubidaDirecta } from "../../../../../lib/subida-directa-run";

export const runtime = "edge";

/**
 * Fase 4, paso 2: confirma una subida directa. El servidor verifica el
 * objeto real en R2 (existencia, tamaño, tipo y huella) antes de crear
 * el expediente y encolar su procesado. Solo vale para la sesión emitida
 * a esta persona, sin caducar y una sola vez.
 */
export async function POST(request: Request) {
  const auth = await requireApiUser();
  if (!auth.user) return auth.response;
  let cuerpo: Record<string, unknown>;
  try {
    cuerpo = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "La confirmación de subida no es válida.", codigo: "solicitud_no_valida" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const uploadId = String(cuerpo.uploadId ?? "").trim().slice(0, 80);
  if (!uploadId) {
    return Response.json(
      { error: "Falta el identificador de la subida directa.", codigo: "solicitud_no_valida" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  try {
    const resultado = await confirmarSubidaDirecta(auth.user, uploadId);
    return Response.json(resultado.cuerpo, {
      status: resultado.estadoHttp,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    registrarError({ fileId: uploadId, etapa: "subida_directa_confirmar", motivo: error });
    return Response.json(
      {
        error: "No se pudo confirmar la subida ahora mismo. Reintenta la confirmación sin volver a subir el archivo.",
        codigo: "confirmacion_no_disponible",
      },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
