import {
  cookieValue,
  panelCacheKey,
  panelCacheRoute,
  panelEtag,
  panelStamp,
  parsePanelVersions,
} from "./panel-cache.ts";

// Ejecución de la capa de respuestas guardadas (ver lib/panel-cache.ts). Usa
// D1 y R2 a pelo, sin Drizzle ni el armazón: cada milisegundo cuenta aquí.
// Ante cualquier duda (sin contadores, sin sesión, un error…) deja pasar la
// petición al programa, que responde como siempre.

type Statement = { bind(...values: unknown[]): { first<T>(): Promise<T | null> } };
type StoredObject = { body: ReadableStream; customMetadata?: Record<string, string> };
export type PanelCacheEnv = {
  DB: { prepare(query: string): Statement };
  FILES: {
    get(key: string): Promise<StoredObject | null>;
    put(key: string, value: ArrayBuffer, options?: Record<string, unknown>): Promise<unknown>;
  };
  CF_VERSION_METADATA?: { id?: string };
  CACHE_PANEL?: string;
};
type Context = { waitUntil(promise: Promise<unknown>): void };

const SESSION_COOKIE = "araya_session";
const VERSIONS = "(SELECT group_concat(scope || '=' || version) FROM panel_versions)";
const SESSION_SQL = `SELECT u.id AS id, s.expires_at AS expiresAt, u.active AS active, u.deleted_at AS deletedAt, ${VERSIONS} AS versions
  FROM user_sessions s INNER JOIN app_users u ON u.id = s.user_id WHERE s.token_hash = ?1 LIMIT 1`;
const SCREEN_SQL = `SELECT id AS id, expires_at AS expiresAt, 1 AS active, revoked_at AS deletedAt, ${VERSIONS} AS versions
  FROM tv_device_tokens WHERE token_hash = ?1 LIMIT 1`;
// Cabeceras de la respuesta original que se repiten al servir la copia.
const KEPT_HEADERS = new Set(["content-type", "link", "vary", "referrer-policy", "x-content-type-options", "x-frame-options", "content-security-policy", "permissions-policy", "x-robots-tag"]);
type Owner = { id: number; expiresAt: string; active: number; deletedAt: string; versions: string | null };

async function sha256Hex(text: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  let hex = "";
  for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

async function findOwner(env: PanelCacheEnv, query: string, token: string, nowMs: number) {
  if (!token) return null;
  const owner = await env.DB.prepare(query).bind(await sha256Hex(token)).first<Owner>();
  // Mismas condiciones que lib/session.ts y app/api/tv/route.ts. Si no se
  // cumplen, contesta el programa: suyo es el 401 y su mensaje.
  if (!owner || !owner.active || owner.deletedAt || !(Date.parse(owner.expiresAt) >= nowMs)) return null;
  return owner;
}

const privateHeaders = (etag: string, origin: string) => ({
  "Cache-Control": "private, no-store",
  ETag: etag,
  "X-Araya-Cache": origin,
});

/**
 * Responde a la petición si es de una ruta guardable; null si debe atenderla
 * el programa sin intervención de esta capa.
 */
export async function servePanelCache(
  request: Request,
  env: PanelCacheEnv,
  ctx: Context,
  next: (request: Request) => Promise<Response>,
  nowMs = Date.now(),
): Promise<Response | null> {
  if (env.CACHE_PANEL !== "1" || request.method !== "GET") return null;
  const url = new URL(request.url);
  const pulse = url.pathname === "/api/pulso";
  const route = pulse ? null : panelCacheRoute(request.method, url, request.headers);
  if (!pulse && !route) return null;

  let owner: Owner | null = null;
  try {
    const screen = route?.auth === "pantalla";
    const token = screen
      ? (request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") || url.searchParams.get("token") || "").trim()
      : cookieValue(request.headers.get("Cookie"), SESSION_COOKIE);
    owner = await findOwner(env, screen ? SCREEN_SQL : SESSION_SQL, token, nowMs);
  } catch {
    // Sin la migración 0037 (o sin base de datos) el programa sigue igual.
    return pulse ? Response.json({ error: "Pulso no disponible." }, { status: 503, headers: { "Cache-Control": "private, no-store" } }) : null;
  }
  const deployment = env.CF_VERSION_METADATA?.id ?? "";
  const versions = parsePanelVersions(owner?.versions);
  if (pulse) {
    if (!owner) return Response.json({ error: "Debes iniciar sesión para acceder al Centro de Control." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
    return Response.json({ versiones: versions, despliegue: deployment.slice(0, 13) }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (!owner || !route) return null;
  const stamp = panelStamp(route, versions, deployment, nowMs);
  if (!stamp) return null;

  const ownerKey = `${route.auth === "pantalla" ? "t" : "u"}${owner.id}`;
  const etag = panelEtag(route, stamp, ownerKey);
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers: privateHeaders(etag, "sin-cambios") });
  }
  const key = panelCacheKey(route, ownerKey);
  try {
    const stored = await env.FILES.get(key);
    if (stored && stored.customMetadata?.sello === stamp) {
      return new Response(stored.body, {
        headers: { ...JSON.parse(stored.customMetadata.cabeceras ?? "{}"), ...privateHeaders(etag, "guardada") },
      });
    }
    await stored?.body.cancel();
  } catch {
    // Sin copia guardada se calcula.
  }

  // El programa no debe contestar 304 aquí: hace falta el cuerpo entero.
  const headers = new Headers(request.headers);
  headers.delete("If-None-Match");
  const response = await next(new Request(request, { headers }));
  // Sólo se guarda una respuesta correcta y completa: las de emergencia (base
  // de datos caída) no llevan ETag.
  const complete = route.html
    ? Boolean(response.headers.get("Content-Type")?.includes("text/html"))
    : Boolean(response.headers.get("ETag"));
  if (response.status !== 200 || !complete || response.headers.has("Set-Cookie")) return response;
  const body = await response.arrayBuffer();
  const kept = JSON.stringify(Object.fromEntries([...response.headers].filter(([name]) => KEPT_HEADERS.has(name.toLowerCase()))));
  // R2 admite 8 KB de metadatos: si no caben, se sirve sin guardar.
  if (kept.length < 6_000) {
    ctx.waitUntil(env.FILES.put(key, body, {
      httpMetadata: { contentType: response.headers.get("Content-Type") ?? "application/json" },
      customMetadata: { sello: stamp, cabeceras: kept },
    }).catch(() => undefined));
  }
  const fresh = new Headers(response.headers);
  for (const [name, value] of Object.entries(privateHeaders(etag, "calculada"))) fresh.set(name, value);
  return new Response(body, { status: 200, headers: fresh });
}
