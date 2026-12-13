import { requireApiUser } from "../../../../lib/access-control";
import { registrarError } from "../../../../lib/registro-errores";
import { autorizarSubidaDirecta } from "../../../../lib/subida-directa-run";

export const runtime = "edge";

/**
 * Fase 4, paso 1: autoriza una subida directa a R2 y devuelve la URL
 * firmada. Solo personas con sesión (nunca tokens de carga automática):
 * la autorización queda atada a quien la pide. Con el interruptor
 * apagado o sin credenciales S3 responde un código que el panel
 * interpreta como «sigue con la subida habitual».
 */
export async function POST(request: Request) {
  const auth = await requireApiUser();
  if (!auth.user) return auth.response;
  let cuerpo: Record<string, unknown>;
  try {
    cuerpo = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "La solicitud de subida directa no es válida.", codigo: "solicitud_no_valida" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  try {
    const resultado = await autorizarSubidaDirecta(auth.user, cuerpo);
    return Response.json(resultado.cuerpo, {
      status: resultado.estadoHttp,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    registrarError({ etapa: "subida_directa_autorizar", motivo: error });
    return Response.json(
      {
        error: "La subida directa no está disponible ahora mismo; se usa la subida habitual.",
        codigo: "subida_directa_no_disponible",
      },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
