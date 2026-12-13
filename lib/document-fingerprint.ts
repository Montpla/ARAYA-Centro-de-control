// Huella de contenido de un documento: qué tipos recurrentes (fichas de
// lib/document-profiles.ts) se reconocen por lo que el documento TRAE, no por
// cómo se llama. La extracción determinista ya reconoce cada tipo por sus
// cabeceras y anclas (la fila «Reprogramada» con sus pesos, «Plan operativo»
// + «Ejecutado real», el bloque script#gantt-data…); hasta la Fase 3 esa
// información se tiraba y la ficha, la prioridad y los lectores fijos se
// decidían por el nombre, así que un archivo renombrado a neutro perdía su
// prioridad y un archivo multipropósito perdía lo del tipo que no salía en
// su nombre.
//
// Reglas de uso (Fase 3):
// - Señal «fuerte»: el ancla es propia de ese tipo y no aparece en otros
//   (cabeceras de partida de la cubicación, pesos de la curva que suman
//   100, título + periodo del reporte de Seguridad…). Manda sobre el nombre.
// - Señal «debil»: la forma es genérica (tabla edificio + avance, matriz de
//   oficios, lámina de Seguridad dentro de una presentación). Se guarda como
//   evidencia, pero NO decide ficha ni prioridad: sin señal fuerte se sigue
//   usando el nombre, como hasta ahora. Las dudas están en
//   docs/fase3-reglas-por-confirmar.md.
// - Sin señal fuerte y sin ficha por nombre: tipo no reconocido, sin
//   restricción de ficha y con aviso visible.

import { DOCUMENT_PROFILES, documentProfileFor, type DocumentProfile } from "./document-profiles.ts";

export type DetectedProfile = {
  // Id de ficha (lib/document-profiles.ts) o «avance-edificios», que tiene
  // rango de prioridad pero aún no tiene ficha cerrada.
  id: string;
  // Qué ancla del contenido lo delata, en palabras, para el aviso y el
  // expediente. Nunca lleva importes.
  evidence: string;
  strength: "fuerte" | "debil";
};

/** Une detecciones de varios lectores: por tipo manda la señal más fuerte. */
export function mergeDetectedProfiles(
  ...lists: Array<readonly DetectedProfile[] | undefined | null>
): DetectedProfile[] {
  const byId = new Map<string, DetectedProfile>();
  for (const list of lists) {
    for (const detected of list ?? []) {
      if (!detected?.id) continue;
      const previous = byId.get(detected.id);
      if (!previous) {
        byId.set(detected.id, { ...detected });
      } else if (previous.strength !== "fuerte" && detected.strength === "fuerte") {
        byId.set(detected.id, { ...detected });
      } else if (!previous.evidence.includes(detected.evidence)) {
        previous.evidence = `${previous.evidence}; ${detected.evidence}`;
      }
    }
  }
  return [...byId.values()];
}

/** Ids con señal fuerte: los únicos que deciden ficha y prioridad. */
export function strongProfileIds(detected: readonly DetectedProfile[] | undefined | null): string[] {
  return mergeDetectedProfiles(detected)
    .filter((profile) => profile.strength === "fuerte")
    .map((profile) => profile.id);
}

export type ResolvedDocumentProfiles = {
  // Fichas que restringen lo que el archivo puede publicar. Vacío = sin
  // restricción (tipo no reconocido o tipo sin ficha cerrada).
  profiles: DocumentProfile[];
  // De dónde salió la decisión: contenido fuerte, nombre (fallback) o nada.
  source: "contenido" | "nombre" | "ninguno";
  // Ids fuertes detectados, también los que no tienen ficha (para prioridad).
  strongIds: string[];
  warnings: string[];
};

/**
 * Ficha(s) del archivo: unión de los tipos con señal fuerte; sin señal
 * fuerte, la ficha por nombre de siempre; sin nada, sin restricción y con
 * aviso de tipo no reconocido. Si el contenido fuerte contradice el nombre,
 * manda el contenido y se avisa.
 */
export function resolveDocumentProfiles(
  fileName: string | null | undefined,
  detected: readonly DetectedProfile[] | undefined | null,
): ResolvedDocumentProfiles {
  const merged = mergeDetectedProfiles(detected);
  const strong = merged.filter((profile) => profile.strength === "fuerte");
  const strongIds = strong.map((profile) => profile.id);
  const byName = documentProfileFor(fileName);
  if (strong.length) {
    const profiles = DOCUMENT_PROFILES.filter((profile) => strongIds.includes(profile.id));
    const warnings: string[] = [];
    const labels = strong.map((profile) =>
      DOCUMENT_PROFILES.find((candidate) => candidate.id === profile.id)?.label ?? profile.id);
    if (byName && !strongIds.includes(byName.id)) {
      warnings.push(
        `El contenido es «${labels.join("» + «")}» aunque el nombre sugiere «${byName.label}»; manda el contenido.`,
      );
    } else if (strong.length > 1) {
      warnings.push(
        `Se reconocieron varios tipos por contenido («${labels.join("» + «")}»); el archivo puede publicar lo de cada uno.`,
      );
    }
    return { profiles, source: "contenido", strongIds, warnings };
  }
  if (byName) return { profiles: [byName], source: "nombre", strongIds, warnings: [] };
  return {
    profiles: [],
    source: "ninguno",
    strongIds,
    warnings: ["Tipo no reconocido por contenido ni por nombre; se publica sin restricción de ficha."],
  };
}

/** ¿Puede publicar esta clave un archivo con estas fichas? Sin ficha, sí. */
export function documentProfilesAllowKey(profiles: readonly DocumentProfile[], key: string): boolean {
  return !profiles.length || profiles.some((profile) =>
    profile.allowed.some((pattern) => pattern.test(key)));
}

/** Perfiles detectados tal como se guardan en uploaded_files (JSON). */
export function serializeDetectedProfiles(detected: readonly DetectedProfile[] | undefined | null): string {
  const merged = mergeDetectedProfiles(detected);
  return merged.length ? JSON.stringify(merged) : "";
}

/** Lee lo guardado; cualquier cosa rara se trata como «sin perfiles» (histórico). */
export function parseDetectedProfiles(json: string | null | undefined): DetectedProfile[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return mergeDetectedProfiles(parsed.filter((item): item is DetectedProfile =>
      Boolean(item) && typeof item === "object" &&
      typeof (item as DetectedProfile).id === "string" &&
      ((item as DetectedProfile).strength === "fuerte" || (item as DetectedProfile).strength === "debil"),
    ).map((item) => ({ id: item.id, evidence: String(item.evidence ?? ""), strength: item.strength })));
  } catch {
    return [];
  }
}
