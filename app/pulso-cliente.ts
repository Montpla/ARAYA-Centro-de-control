// Pulso del panel: un único sondeo ligero (/api/pulso, 1–2 ms de CPU) que dice
// si algo ha cambiado. Sustituye a los sondeos pesados que cada pantalla hacía
// por su cuenta cada 5 segundos: ahora sólo se pide lo que cambió, y nada
// mientras la pestaña está oculta. Ver lib/panel-cache.ts.
//
// Si el pulso no está disponible (base sin la migración 0037, error del
// servidor), se avisa a todos en cada latido: el panel vuelve al
// comportamiento anterior en vez de quedarse quieto.

export type AmbitoPulso = "vivo" | "archivos" | "actividad" | "acciones" | "avisos" | "tablero" | "usuarios" | "ia";

type Suscriptor = {
  ambitos: AmbitoPulso[];
  // Devuelve false si no pudo aplicar el cambio: se reintenta al siguiente latido.
  alCambiar: () => unknown;
  // Latido correcto sin novedades para este suscriptor.
  alLatir?: () => void;
  firma: string;
  ocupado: boolean;
};

export const PULSO_MS = 10_000;
// Red de seguridad: aunque el pulso diga que nada cambió, se vuelve a
// preguntar a cada ruta (que contesta «sin cambios» casi gratis).
export const REPASO_MS = 10 * 60_000;

const suscriptores = new Set<Suscriptor>();
let temporizador: ReturnType<typeof setInterval> | null = null;
let latiendo = false;
let ultimoRepaso = 0;

const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

async function avisar(suscriptor: Suscriptor, firma: string) {
  if (suscriptor.ocupado) return;
  suscriptor.ocupado = true;
  try {
    // La firma se confirma sólo si el cambio se aplicó.
    if ((await suscriptor.alCambiar()) !== false) suscriptor.firma = firma;
  } catch {
    // Se reintenta en el siguiente latido.
  } finally {
    suscriptor.ocupado = false;
  }
}

/** Un latido: pregunta al servidor y avisa a quien le afecte. */
export async function latir() {
  if (latiendo || !visible() || !suscriptores.size) return;
  latiendo = true;
  try {
    let versiones: Record<string, string> | null = null;
    let despliegue = "";
    try {
      const respuesta = await fetch("/api/pulso", { cache: "no-store", credentials: "same-origin" });
      if (respuesta.ok) {
        const datos = await respuesta.json() as { versiones?: Record<string, string>; despliegue?: string };
        if (datos.versiones && Object.keys(datos.versiones).length) {
          versiones = datos.versiones;
          despliegue = datos.despliegue ?? "";
        }
      }
    } catch {
      // Sin red: cada pantalla enseña su propio aviso al fallar su petición.
    }
    const repaso = Date.now() - ultimoRepaso >= REPASO_MS;
    if (repaso) ultimoRepaso = Date.now();
    for (const suscriptor of [...suscriptores]) {
      if (!versiones) {
        void avisar(suscriptor, "");
        continue;
      }
      const firma = `${despliegue}|${suscriptor.ambitos.map((ambito) => versiones[ambito] ?? "").join(".")}`;
      if (repaso || firma !== suscriptor.firma) void avisar(suscriptor, firma);
      else suscriptor.alLatir?.();
    }
  } finally {
    latiendo = false;
  }
}

const alVolver = () => {
  if (visible()) void latir();
};

/**
 * Avisa cuando cambie alguno de los ámbitos. El primer latido avisa siempre:
 * cubre lo que cambió entre la carga inicial de la pantalla y la suscripción.
 */
export function suscribirPulso(ambitos: AmbitoPulso[], alCambiar: () => unknown, alLatir?: () => void) {
  const suscriptor: Suscriptor = { ambitos, alCambiar, alLatir, firma: "", ocupado: false };
  suscriptores.add(suscriptor);
  if (temporizador === null) {
    ultimoRepaso = Date.now();
    temporizador = setInterval(() => void latir(), PULSO_MS);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", alVolver);
    if (typeof window !== "undefined") window.addEventListener("online", alVolver);
  }
  return () => {
    suscriptores.delete(suscriptor);
    if (!suscriptores.size && temporizador !== null) {
      clearInterval(temporizador);
      temporizador = null;
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", alVolver);
      if (typeof window !== "undefined") window.removeEventListener("online", alVolver);
    }
  };
}
