/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { runCloudflareWatchdog } from "../lib/cloudflare-watchdog-run";
import {
  barrerExpedientesAtascados,
  consumirLoteCola,
  drenarColaDurable,
} from "../lib/cola-durable-run";
import { servePanelCache, type PanelCacheEnv } from "../lib/panel-cache-run";
import { registrarError } from "../lib/registro-errores";
import { limpiarSubidasDirectasCaducadas } from "../lib/subida-directa-run";

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    // Sondeos del panel: respuesta guardada o «sin cambios» sin despertar al
    // resto del programa (lib/panel-cache.ts).
    const cached = await servePanelCache(request, env as unknown as PanelCacheEnv, ctx,
      (forwarded) => handler.fetch(forwarded, env, ctx));
    if (cached) return cached;

    return handler.fetch(request, env, ctx);
  },

  // Tarea programada de Cloudflare (triggers.crons en wrangler.deploy.jsonc):
  // el vigilante de cargas pide a GitHub los barridos que hagan falta sin
  // depender de su programador. Ver lib/cloudflare-watchdog.ts.
  async scheduled(_controller: unknown, _env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runCloudflareWatchdog());
    // Fase 2: el cron también barre expedientes atascados con salida
    // automática y drena el outbox durable. Con el interruptor
    // COLA_DURABLE apagado ambas funciones no hacen nada.
    // Con la lectura en GitHub (PROCESADO_EN_GITHUB) lo hace
    // procesar-cola.yml, que también limpia: aquí sólo queda el vigilante.
    if ((_env as unknown as Record<string, unknown>).PROCESADO_EN_GITHUB === "1") return;
    ctx.waitUntil((async () => {
      try {
        await barrerExpedientesAtascados();
        await drenarColaDurable();
      } catch (error) {
        registrarError({ etapa: "cola_cron", motivo: error });
      }
    })());
    // Fase 4: barrido de subidas directas caducadas sin confirmar, para
    // que ningún objeto huérfano quede en R2. Corre aunque el interruptor
    // SUBIDA_DIRECTA_R2 esté apagado (si se apaga con sesiones vivas, se
    // limpian igual) y no hace nada si la tabla aún no existe.
    ctx.waitUntil(limpiarSubidasDirectasCaducadas().catch((error) =>
      registrarError({ etapa: "subida_directa_limpieza_cron", motivo: error })));
  },

  // Fase 2: consumer de Cloudflare Queues. Solo recibe mensajes cuando la
  // cola exista y esté declarada en wrangler (docs/cola-durable.md); el
  // outbox de D1 manda y el mensaje es solo un aviso con el jobId.
  async queue(batch: {
    messages: Array<{
      body: unknown;
      ack: () => void;
      retry: (opciones?: { delaySeconds?: number }) => void;
    }>;
  }): Promise<void> {
    await consumirLoteCola(batch);
  },
};

export default worker;
