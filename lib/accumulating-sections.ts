import { canonicalSectionTitle, sectionIdentity } from "./ingestion-change-set.ts";

// Secciones descubiertas con el mismo nombre (y la misma área): lo que trae
// cada archivo se AÑADE a la sección, no la sustituye. Decisión del dueño
// (04/12/2026): «si las secciones se solapan con el mismo nombre, añade lo
// nuevo que haya en ese nuevo archivo en esa misma sección». El valor vigente
// se calcula uniendo todas las publicaciones de archivos activos: primero lo
// más reciente, cada apartado con la fecha de su corte y sin repetir textos.

export type SectionPublication = {
  key: string;
  valueJson: string;
  eventId: number;
  historyId: number;
  cutoff?: string | null;
  // Archivo que publicó la sección: si se vuelve a leer, su aportación
  // anterior se sustituye en vez de sumarse dos veces.
  sourceFileId?: string | null;
};

type Section = Record<string, unknown> & { title?: unknown; area?: unknown; values?: unknown };
type Instance = { section: Section; cutoff: string; eventId: number; historyId: number; sourceFileId: string };

export const SECTION_KEY = /^discoveredSections(?:\.\d+)?$/;
const MAX_VALUES = 200;

function isSection(value: unknown): value is Section {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
    typeof (value as Section).title === "string" && Boolean((value as Section).title);
}

function identityOf(section: Section) {
  return sectionIdentity(String(section.title), String(section.area ?? ""));
}

function dayLabel(cutoff: string) {
  const match = cutoff.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

function plain(text: unknown) {
  return String(text ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function instancesOf(publications: SectionPublication[]) {
  const byIdentity = new Map<string, Instance[]>();
  for (const publication of publications) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(publication.valueJson);
    } catch {
      continue;
    }
    const sections = Array.isArray(parsed) ? parsed : [parsed];
    for (const section of sections) {
      if (!isSection(section)) continue;
      const identity = identityOf(section);
      const list = byIdentity.get(identity) ?? [];
      list.push({ section, cutoff: String(publication.cutoff ?? "").slice(0, 10), eventId: publication.eventId, historyId: publication.historyId, sourceFileId: String(publication.sourceFileId ?? "") });
      byIdentity.set(identity, list);
    }
  }
  // De cada archivo cuenta sólo su última lectura de esa sección.
  for (const [identity, list] of byIdentity) {
    const latestByFile = new Map<string, Instance>();
    const anonymous: Instance[] = [];
    for (const instance of list) {
      if (!instance.sourceFileId) {
        anonymous.push(instance);
        continue;
      }
      const current = latestByFile.get(instance.sourceFileId);
      if (!current || instance.eventId > current.eventId || (instance.eventId === current.eventId && instance.historyId > current.historyId)) {
        latestByFile.set(instance.sourceFileId, instance);
      }
    }
    // Una publicación sin archivo (una corrección o una copia del listado)
    // no tiene documento propio: en cuanto un archivo vuelve a publicar esa
    // sección, manda lo que dicen los archivos y la copia antigua se retira.
    const lastFromFiles = Math.max(0, ...[...latestByFile.values()].map((instance) => instance.eventId));
    byIdentity.set(identity, [...anonymous.filter((instance) => instance.eventId > lastFromFiles), ...latestByFile.values()]);
  }
  return byIdentity;
}

/** Une todas las publicaciones de una misma sección (ver cabecera). */
export function mergeSectionInstances(instances: Instance[]): Section | undefined {
  if (!instances.length) return undefined;
  const ordered = [...instances].sort((a, b) =>
    b.cutoff.localeCompare(a.cutoff) || b.eventId - a.eventId || b.historyId - a.historyId);
  const latest = ordered[0];
  const seen = new Set<string>();
  const values: Array<{ label: string; value: string }> = [];
  const weeks = new Set<string>();
  for (const instance of ordered) {
    const list = Array.isArray(instance.section.values) ? instance.section.values : [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const value = String((item as Record<string, unknown>).value ?? "").trim();
      const label = String((item as Record<string, unknown>).label ?? "").trim();
      const fingerprint = plain(value || label);
      if (!fingerprint || seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const day = dayLabel(instance.cutoff);
      if (day) weeks.add(day);
      values.push({ label: day ? `${day} · ${label || "Dato"}` : label, value });
      if (values.length >= MAX_VALUES) break;
    }
    if (values.length >= MAX_VALUES) break;
  }
  return {
    ...latest.section,
    title: canonicalSectionTitle(String(latest.section.title)),
    values: values.length ? values : latest.section.values,
    ...(weeks.size > 1 ? { description: `${String(latest.section.description ?? "").trim()} Acumula ${weeks.size} cortes; primero el más reciente.`.trim() } : {}),
  };
}

/** Sustituye cada sección vigente por la unión de todas sus publicaciones. */
export function applyAccumulatingSections(
  values: Record<string, unknown>,
  points: Array<{ key: string; valueJson: string }>,
  publications: SectionPublication[],
) {
  const byIdentity = instancesOf(publications);
  const merged = new Map<string, Section>();
  const mergedFor = (section: Section) => {
    const identity = identityOf(section);
    if (!merged.has(identity)) {
      const result = mergeSectionInstances(byIdentity.get(identity) ?? []);
      if (result) merged.set(identity, result);
    }
    return merged.get(identity) ?? section;
  };
  for (const key of Object.keys(values)) {
    if (!SECTION_KEY.test(key)) continue;
    const current = values[key];
    const next = Array.isArray(current)
      ? current.map((section) => isSection(section) ? mergedFor(section) : section)
      : isSection(current) ? mergedFor(current) : current;
    values[key] = next;
    const point = points.find((entry) => entry.key === key);
    if (point) point.valueJson = JSON.stringify(next);
  }
}

/**
 * Comprobación tras publicar una sección: lo que trae el archivo debe estar en
 * la sección vigente de ese nombre. Devuelve el problema o null.
 */
export function accumulatingSectionIssue(update: { valueJson: string }, currentSections: unknown[]): string | null {
  let published: unknown;
  try {
    published = JSON.parse(update.valueJson);
  } catch {
    return "el valor publicado no es JSON.";
  }
  if (!isSection(published)) return null;
  const visible = currentSections.find((section) => isSection(section) && identityOf(section) === identityOf(published as Section));
  if (!isSection(visible)) return `la sección «${String(published.title)}» no aparece en el panel.`;
  const visibleTexts = new Set((Array.isArray(visible.values) ? visible.values : [])
    .map((item) => plain((item as Record<string, unknown>)?.value || (item as Record<string, unknown>)?.label)));
  const missing = (Array.isArray(published.values) ? published.values : [])
    .map((item) => plain((item as Record<string, unknown>)?.value || (item as Record<string, unknown>)?.label))
    .filter((text) => text && !visibleTexts.has(text));
  return missing.length ? `${missing.length} apartado(s) de «${String(published.title)}» no aparecen en la sección vigente.` : null;
}
