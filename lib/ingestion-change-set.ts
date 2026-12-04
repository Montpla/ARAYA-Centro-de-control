export type ComparableLiveUpdate = {
  key: string;
  valueJson: string;
};

type CurrentLivePoint = {
  key: string;
  valueJson: string;
};

type ConfidenceCandidate = ComparableLiveUpdate & {
  confidence: number;
};

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalJsonValue(nested)]),
  );
}

function canonicalJson(valueJson: string) {
  try {
    return JSON.stringify(canonicalJsonValue(JSON.parse(valueJson) as unknown));
  } catch {
    return valueJson;
  }
}

export function liveValueJsonEquals(left: string, right: string) {
  return canonicalJson(left) === canonicalJson(right);
}

/**
 * Separates real changes from values that are already effective.
 *
 * An unchanged upload remains auditable as a processed file, but it must not
 * create a new live revision, rewrite provenance or notify users that a value
 * changed when it did not.
 */
export function partitionChangedLiveUpdates<T extends ComparableLiveUpdate>(
  updates: T[],
  currentPoints: CurrentLivePoint[],
) {
  const currentByKey = new Map(currentPoints.map((point) => [point.key, point.valueJson]));
  const changed: T[] = [];
  const unchanged: T[] = [];
  for (const update of updates) {
    const current = currentByKey.get(update.key);
    if (current !== undefined && liveValueJsonEquals(current, update.valueJson)) {
      unchanged.push(update);
    } else {
      changed.push(update);
    }
  }
  return { changed, unchanged };
}

function confidenceIdentity(update: ComparableLiveUpdate) {
  return `${update.key}\u0000${canonicalJson(update.valueJson)}`;
}

/**
 * Keeps confidence attached to the fact itself instead of to an array index.
 * Identity resolution, resilient normalization and conflict removal can all
 * reorder or discard updates; positional confidence therefore is unsafe.
 */
export function resolveNormalizedUpdateConfidences<T extends ComparableLiveUpdate>(
  updates: T[],
  candidates: ConfidenceCandidate[],
  fallbackConfidence = 0,
) {
  const confidenceByIdentity = new Map<string, number>();
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.confidence)) continue;
    const confidence = Math.max(0, Math.min(1, candidate.confidence));
    const identity = confidenceIdentity(candidate);
    confidenceByIdentity.set(identity, Math.max(confidenceByIdentity.get(identity) ?? 0, confidence));
  }
  const fallback = Number.isFinite(fallbackConfidence)
    ? Math.max(0, Math.min(1, fallbackConfidence))
    : 0;
  return updates.map((update) => confidenceByIdentity.get(confidenceIdentity(update)) ?? fallback);
}

type DynamicSectionCandidate = {
  title: string;
  area: string;
};

type DynamicSectionSlot = {
  key: string;
  existingId: string;
};

/** La identidad nueva depende del hueco global; el orden de lectura puede cambiar. */
export function dynamicSectionSlotId(sourceFileId: string, slot: DynamicSectionSlot) {
  return slot.existingId || `descubierto-${sourceFileId}-${slot.key.split(".").at(-1)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Bloques que los reportes semanales repiten con nombres distintos. Todos los
// nombres de un concepto actualizan la misma sección, con un título fijo:
// el 04/12/2026 las charlas de seguridad salían tres veces («Tema», «Tema» y
// «Charlas SST») y «Actos seguros» dos.
const RECURRING_SECTION_TITLES: Array<{ pattern: RegExp; title: string }> = [
  { pattern: /^(?:temas?|temas? (?:de )?(?:la |las )?charlas?(?: sst| de seguridad)?|charlas?(?: sst| de seguridad| de sst)?|charlas? sst)$/, title: "Charlas de seguridad (SST)" },
  { pattern: /^actos? seguros?$/, title: "Actos seguros" },
  { pattern: /^actos? inseguros?$/, title: "Actos inseguros" },
  { pattern: /^condiciones? inseguras?$/, title: "Condiciones inseguras" },
];

function plainTitle(title: string) {
  return String(title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[“”"«».:]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Título fijo de un bloque recurrente; los demás títulos no cambian. */
export function canonicalSectionTitle(title: string) {
  const plain = plainTitle(title);
  return RECURRING_SECTION_TITLES.find((entry) => entry.pattern.test(plain))?.title ?? title;
}

export function sectionIdentity(title: string, area: string) {
  return `${area}|${canonicalSectionTitle(title)}`
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9|]+/g, "-")
    .replace(/-+/g, "-");
}

/** Reuses the same visual block for recurring weekly/monthly concepts. */
export function planDynamicSectionSlots(
  candidates: DynamicSectionCandidate[],
  currentValues: Record<string, unknown>,
): DynamicSectionSlot[] {
  const existingByIdentity = new Map<string, { index: number; id: string; detectedAt: string }>();
  const knownIndices = new Set<number>();
  const register = (value: unknown, index: number) => {
    if (!isRecord(value)) return;
    knownIndices.add(index);
    const title = typeof value.title === "string" ? value.title : "";
    const area = typeof value.area === "string" ? value.area : "";
    if (!title) return;
    // Con copias del mismo concepto se actualiza la más reciente.
    const identity = sectionIdentity(title, area);
    const detectedAt = typeof value.detectedAt === "string" ? value.detectedAt : "";
    const previous = existingByIdentity.get(identity);
    if (previous && previous.detectedAt > detectedAt) return;
    existingByIdentity.set(identity, {
      index,
      id: typeof value.id === "string" ? value.id : "",
      detectedAt,
    });
  };
  const root = currentValues.discoveredSections;
  if (Array.isArray(root)) root.forEach(register);
  for (const [key, value] of Object.entries(currentValues)) {
    const match = key.match(/^discoveredSections\.(\d+)$/);
    if (match) register(value, Number(match[1]));
  }
  let nextIndex = knownIndices.size ? Math.max(...knownIndices) + 1 : 0;
  const assigned = new Map<string, { index: number; id: string }>();
  return candidates.map((candidate) => {
    const identity = sectionIdentity(candidate.title, candidate.area);
    let slot = assigned.get(identity) ?? existingByIdentity.get(identity);
    if (!slot) {
      slot = { index: nextIndex, id: "" };
      nextIndex += 1;
    }
    assigned.set(identity, slot);
    return { key: `discoveredSections.${slot.index}`, existingId: slot.id };
  });
}

/**
 * Una sola sección visible por concepto (la detectada más tarde). Las copias
 * antiguas siguen en el historial; sólo se dejan de mostrar.
 */
export function dedupeDiscoveredSections<T extends { title?: unknown; area?: unknown; detectedAt?: unknown }>(sections: T[]): T[] {
  const best = new Map<string, number>();
  sections.forEach((section, index) => {
    if (!section || typeof section.title !== "string" || !section.title) return;
    const identity = sectionIdentity(section.title, String(section.area ?? ""));
    const current = best.get(identity);
    if (current === undefined || String(sections[current].detectedAt ?? "") <= String(section.detectedAt ?? "")) best.set(identity, index);
  });
  const keep = new Set(best.values());
  return sections.filter((section, index) =>
    !section || typeof section.title !== "string" || !section.title || keep.has(index));
}
