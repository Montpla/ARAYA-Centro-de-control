// Respuestas ya calculadas del panel (plan gratuito de Cloudflare: 10 ms de
// CPU por invocación).
//
// Medido en producción el 23/12/2026: validar la sesión cuesta 1–5 ms, pero
// recalcular /api/control-room o /api/notifications en cada sondeo costaba
// 44–46 ms de mediana aunque nada hubiera cambiado. Esta capa va delante del
// programa (worker/index.ts): valida la sesión y lee los contadores de versión
// (migración 0037) con UNA consulta y, si nada cambió, contesta «sin cambios»
// o sirve la copia guardada en R2. Sólo la primera petición tras un cambio
// ejecuta la ruta de verdad, así que no se duplica ninguna regla de negocio.
//
// Aquí está la parte pura (qué rutas, de qué ámbitos dependen y con qué sello);
// la ejecución está en lib/panel-cache-run.ts.

export type PanelScope = "vivo" | "archivos" | "actividad" | "acciones" | "avisos" | "tablero" | "usuarios" | "ia";

export type PanelCacheRoute = {
  id: string;
  // Ámbitos que cambian la respuesta. «usuarios» va siempre: un cambio de
  // permisos invalida todo lo guardado para esa persona.
  scopes: PanelScope[];
  // Cada cuánto caduca aunque nada cambie: hay textos que dependen de la fecha
  // y /api/notifications aprovecha la petición para reintentar envíos.
  bucketMs: number;
  auth: "sesion" | "pantalla";
  // Página HTML en vez de JSON: no lleva ETag propio y sólo se guarda la
  // navegación normal, no las peticiones internas del enrutador.
  html?: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;

const ROUTES: Record<string, PanelCacheRoute> = {
  // La página incrusta 482 KB de datos base que sólo cambian con el código
  // desplegado y los permisos de la persona: montarla costaba 74 ms por visita.
  "/": { id: "pagina", scopes: ["usuarios"], bucketMs: DAY_MS, auth: "sesion", html: true },
  "/api/live-data": { id: "live-data", scopes: ["vivo", "archivos", "usuarios"], bucketMs: DAY_MS, auth: "sesion" },
  "/api/control-room": { id: "control-room", scopes: ["vivo", "archivos", "acciones", "ia", "usuarios"], bucketMs: DAY_MS, auth: "sesion" },
  "/api/dashboard": { id: "dashboard", scopes: ["tablero", "usuarios"], bucketMs: DAY_MS, auth: "sesion" },
  "/api/payables": { id: "payables", scopes: ["vivo", "archivos", "usuarios"], bucketMs: DAY_MS, auth: "sesion" },
  "/api/history": { id: "history", scopes: ["vivo", "archivos", "actividad", "usuarios"], bucketMs: DAY_MS, auth: "sesion" },
  "/api/notifications?limit=100": { id: "notifications", scopes: ["avisos", "usuarios"], bucketMs: TEN_MINUTES_MS, auth: "sesion" },
  "/api/tv": { id: "tv", scopes: ["vivo", "archivos", "acciones", "usuarios"], bucketMs: TEN_MINUTES_MS, auth: "pantalla" },
};

/** Ruta con respuesta guardable, o null. Una consulta no prevista no se guarda. */
export function panelCacheRoute(method: string, url: URL, headers?: Headers): PanelCacheRoute | null {
  if (method !== "GET") return null;
  if (url.pathname === "/") {
    const navigation = Boolean(headers?.get("Accept")?.includes("text/html")) && !headers?.has("RSC") && !headers?.has("Next-Router-State-Tree");
    return navigation && !url.search ? ROUTES["/"] : null;
  }
  // El token de pantalla puede venir en la dirección; no forma parte de la clave.
  if (url.pathname === "/api/tv") {
    return [...url.searchParams.keys()].every((key) => key === "token") ? ROUTES["/api/tv"] : null;
  }
  return Object.hasOwn(ROUTES, `${url.pathname}${url.search}`) ? ROUTES[`${url.pathname}${url.search}`] : null;
}

/** «vivo=12,archivos=40» → { vivo: "12", archivos: "40" }. */
export function parsePanelVersions(text: string | null | undefined): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const part of String(text ?? "").split(",")) {
    const [scope, version] = part.split("=");
    if (scope && version) versions[scope] = version;
  }
  return versions;
}

/**
 * Sello de una respuesta: mientras no cambie, la copia guardada es válida.
 * Devuelve null si falta algún contador (migración sin aplicar) o la versión
 * desplegada: sin ellos no se guarda nada y se calcula como siempre.
 */
export function panelStamp(
  route: PanelCacheRoute,
  versions: Record<string, string>,
  deployment: string,
  nowMs: number,
): string | null {
  if (!deployment) return null;
  const parts: string[] = [];
  for (const scope of route.scopes) {
    if (!versions[scope]) return null;
    parts.push(`${scope}${versions[scope]}`);
  }
  return `${deployment.slice(0, 13)}.${Math.floor(nowMs / route.bucketMs)}.${parts.join(".")}`;
}

export function panelEtag(route: PanelCacheRoute, stamp: string, owner: string) {
  return `W/"p-${route.id}-${owner}-${stamp}"`;
}

/** Una sola copia por persona y ruta: la nueva pisa a la anterior. */
export function panelCacheKey(route: PanelCacheRoute, owner: string) {
  return `panel-cache/${route.id}/${owner}.json`;
}

export function cookieValue(header: string | null, name: string): string {
  for (const part of String(header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}
