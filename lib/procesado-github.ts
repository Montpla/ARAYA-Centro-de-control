import { env } from "cloudflare:workers";
import { registrarError } from "./registro-errores";

// Lectura de archivos fuera de Cloudflare (plan gratuito: 10 ms de CPU por
// invocación; leer un Excel o un PDF cuesta segundos).
//
// Con PROCESADO_EN_GITHUB=1 el Worker publicado recibe el archivo, lo guarda,
// lo apunta en la cola durable de D1 y avisa a GitHub. Allí
// .github/workflows/procesar-cola.yml arranca este mismo Worker compilado
// (scripts/worker-en-github.mjs, con PROCESADO_LOCAL=1), conectado a la misma
// base y al mismo almacén, y vacía la cola. Apagar el interruptor devuelve el
// procesado a Cloudflare.

const REPO = "Montpla/ARAYA-Centro-de-control";
const WORKFLOW = "procesar-cola.yml";

const entorno = () => env as unknown as Record<string, unknown>;

/** ¿Debe este Worker dejar la lectura de archivos a GitHub? */
export function procesadoEnGithub() {
  return entorno().PROCESADO_EN_GITHUB === "1" && !procesadoLocal();
}

/** ¿Es este el Worker que corre dentro de GitHub Actions? */
export function procesadoLocal() {
  return entorno().PROCESADO_LOCAL === "1";
}

/**
 * Pide a GitHub que vacíe la cola. Si falla, el trabajo sigue en D1 y lo
 * reclama el vigilante en su siguiente pasada (cada 15 minutos).
 */
export async function avisarProcesadoEnGithub(fileId = ""): Promise<boolean> {
  const token = String(entorno().GITHUB_ACTIONS_TOKEN ?? process.env.GITHUB_ACTIONS_TOKEN ?? "");
  if (!token) {
    registrarError({ fileId, etapa: "procesado_github_sin_token", motivo: "Falta GITHUB_ACTIONS_TOKEN en el Worker." });
    return false;
  }
  try {
    const response = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "araya-centro-de-control",
      },
      body: JSON.stringify({ ref: "main" }),
    });
    if (response.ok) return true;
    registrarError({ fileId, etapa: "procesado_github_aviso", motivo: `HTTP ${response.status}` });
  } catch (error) {
    registrarError({ fileId, etapa: "procesado_github_aviso", motivo: error });
  }
  return false;
}
