// Lector fijo del «Reporte Semanal de Indicadores de Seguridad» (PDF).
//
// La oficina sube el mismo documento cada semana. La lectura asistida no
// devolvía siempre lo mismo (una vez la serie entera, otra una sola fila,
// cifras en texto…) y cada variación rompía algo distinto. Este lector no usa
// IA: trabaja sobre las posiciones exactas del texto (las saca pdf.js en
// GitHub Actions, scripts/lector-fijo-pdf.mjs) y siempre da el mismo
// resultado para el mismo documento.
//
// Norma del dueño: «es real si lo dice el documento». El lector reproduce los
// totales del propio reporte (horas, inspecciones, observaciones, reuniones)
// y contrasta el periodo con el nombre del archivo; si algo no cuadra, no
// publica nada y lo dice en el resumen («Autocomprobación fallida…»).
//
// Cada reporte trae las columnas S1…S5 con todas las semanas del mes, así que
// publica una fila por semana; lib/accumulating-series.ts hace que para cada
// semana mande el reporte de esa misma semana.

// Trozo de texto de una página: [x, y, ancho, alto, texto] (y crece hacia arriba).
export type PdfTextItem = [number, number, number, number, string];

type Token = { x: number; y: number; w: number; text: string };

export type WeeklySafetyRow = {
  week: string;
  startDate: string;
  endDate: string;
  cutoff: string;
  eventsWeek: number | null;
  eventsCumulative: number | null;
  personnel: number | null;
  hoursWeek: number | null;
  hoursCumulative: number | null;
  observationsWeek: number | null;
  observationsCumulative: number | null;
  meetingsWeek: number | null;
  meetingsCumulative: number | null;
  inspectionsWeek: number | null;
  inspectionsCumulative: number | null;
  openActions: number | null;
};

export type WeeklySafetyReport = {
  weekNumber: number;
  startDate: string;
  endDate: string;
  rows: WeeklySafetyRow[];
  metrics: Array<{ label: string; value: string; detail: string }>;
  findings: string[];
  safeActs: string[];
  talksTopic: string;
};

export type WeeklySafetyParse =
  | { ok: true; report: WeeklySafetyReport; warnings: string[] }
  | { ok: false; reason: string };

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const CONNECTORS = new Set(["de", "del", "la", "el", "los", "las", "y", "o", "u", "e", "con", "sin", "en", "para", "por", "a", "al", "que", "un", "una", "su", "sus", "se"]);

function plain(text: string) {
  return String(text ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function isNumeric(text: string) {
  return /^[\d.,\s]+$/.test(text) && /\d/.test(text);
}

/** «13,800» → 13800; «49.00» → 49; «196.00» → 196 (coma de miles, punto decimal). */
function numberOf(text: string): number | null {
  const compact = text.replace(/\s/g, "");
  const normalized = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(compact) ? compact.replace(/,/g, "") : compact.replace(",", ".");
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** Líneas de una página: trozos con la misma altura, de izquierda a derecha. */
function linesOf(page: PdfTextItem[]) {
  const sorted = [...page].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const lines: Array<{ y: number; items: PdfTextItem[] }> = [];
  for (const item of sorted) {
    const line = lines.find((entry) => Math.abs(entry.y - item[1]) <= 2);
    if (line) line.items.push(item);
    else lines.push({ y: item[1], items: [item] });
  }
  for (const line of lines) line.items.sort((a, b) => a[0] - b[0]);
  return lines;
}

function lineText(items: PdfTextItem[]) {
  let text = "";
  let end = -Infinity;
  for (const [x, , w, h, value] of items) {
    // Un espacio normal mide un cuarto de la altura; un hueco casi nulo es
    // una palabra partida en dos trozos, no un espacio.
    text += text && x - end > h * 0.12 ? ` ${value}` : value;
    end = x + w;
  }
  return text.replace(/\s+/g, " ").trim();
}

/** Números de una franja horizontal, uniendo cifras partidas («2» + «30» = «230»). */
function numericTokens(page: PdfTextItem[], y: number, band: number, minX: number): Token[] {
  const raw: Token[] = [];
  for (const [x, itemY, w, h, text] of page) {
    if (Math.abs(itemY - y) > band || x < minX || !isNumeric(text)) continue;
    const parts = text.trim().split(/\s+/);
    let offset = 0;
    const length = text.trim().length || 1;
    for (const part of parts) {
      raw.push({ x: x + (w * offset) / length, y: itemY, w: (w * part.length) / length, text: part });
      offset += part.length + 1;
    }
    void h;
  }
  raw.sort((a, b) => a.x - b.x);
  const merged: Token[] = [];
  for (const token of raw) {
    const previous = merged.at(-1);
    if (previous && Math.abs(previous.y - token.y) <= 2 && token.x - (previous.x + previous.w) < 4) {
      previous.text += token.text;
      previous.w = token.x + token.w - previous.x;
    } else {
      merged.push({ ...token });
    }
  }
  return merged;
}

type Header = { label: string; x: number };

/** Cabeceras S1…S5/Total más cercanas por encima de una fila (o de páginas anteriores). */
function headersFor(pages: PdfTextItem[][], pageIndex: number, y: number): Header[] {
  const isHeader = (text: string) => /^(?:S[1-5]|Total)$/i.test(text.trim());
  for (let index = pageIndex; index >= 0; index -= 1) {
    const candidates = pages[index].filter((item) => isHeader(item[4]) && (index < pageIndex || item[1] > y));
    const first = candidates.filter((item) => /^S1$/i.test(item[4].trim())).sort((a, b) => a[1] - b[1])[0];
    if (!first) continue;
    return candidates
      .filter((item) => Math.abs(item[1] - first[1]) <= 6)
      .map((item) => ({ label: item[4].trim().toUpperCase(), x: item[0] + item[2] / 2 }));
  }
  return [];
}

type RowValues = { weeks: Array<number | null>; total: number | null };

/** Valores de una fila de tabla, colocados en su columna por la cabecera. */
function rowValues(pages: PdfTextItem[][], pageIndex: number, y: number, labelRight: number): RowValues | null {
  const headers = headersFor(pages, pageIndex, y);
  if (!headers.length) return null;
  const tokens = numericTokens(pages[pageIndex], y, 14, labelRight);
  const weeks: Array<number | null> = [null, null, null, null, null];
  let total: number | null = null;
  const distance = new Map<string, number>();
  for (const token of tokens) {
    const center = token.x + token.w / 2;
    const header = [...headers].sort((a, b) => Math.abs(a.x - center) - Math.abs(b.x - center))[0];
    const gap = Math.abs(header.x - center);
    if (gap > 24) continue;
    const vertical = Math.abs(token.y - y);
    if ((distance.get(header.label) ?? Infinity) <= vertical) continue;
    const value = numberOf(token.text);
    if (value === null) continue;
    distance.set(header.label, vertical);
    if (header.label === "TOTAL") total = value;
    else weeks[Number(header.label.slice(1)) - 1] = value;
  }
  return { weeks, total };
}

/** Primera fila cuya etiqueta (sin números) cumple el patrón. */
function findRow(pages: PdfTextItem[][], pattern: RegExp, fromPage = 0, onlyWithHeaders = true) {
  for (let pageIndex = fromPage; pageIndex < pages.length; pageIndex += 1) {
    for (const line of linesOf(pages[pageIndex])) {
      const labels = line.items.filter((item) => !isNumeric(item[4]));
      if (!labels.length || !pattern.test(plain(lineText(labels)))) continue;
      const labelRight = Math.max(...labels.map((item) => item[0] + item[2]));
      const values = rowValues(pages, pageIndex, line.y, labelRight);
      if (!values && onlyWithHeaders) continue;
      return { pageIndex, y: line.y, values };
    }
  }
  return null;
}

/** Une líneas de una celda: una línea nueva empieza en mayúscula tras un cierre. */
function paragraphs(lines: string[]) {
  const result: string[] = [];
  for (const line of lines.map((entry) => entry.trim()).filter(Boolean)) {
    const previous = result.at(-1);
    const lastWord = previous ? plain(previous).split(" ").at(-1) ?? "" : "";
    const continues = previous !== undefined &&
      !/[.;:!?]$/.test(previous) &&
      (!/^[A-ZÁÉÍÓÚÑ¿¡]/.test(line) || /,$/.test(previous) || CONNECTORS.has(lastWord));
    if (continues) result[result.length - 1] = `${previous} ${line}`;
    else result.push(line);
  }
  return result;
}

function isoDate(day: string, month: string, year: string) {
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function shiftDays(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekLabel(number: number, start: string, end: string) {
  const [, startMonth, startDay] = start.split("-").map(Number);
  const [, endMonth, endDay] = end.split("-").map(Number);
  const range = startMonth === endMonth
    ? `${startDay}-${endDay} ${MONTHS[endMonth - 1]}`
    : `${startDay} ${MONTHS[startMonth - 1]}-${endDay} ${MONTHS[endMonth - 1]}`;
  return `S${number} (${range})`;
}

const sumTo = (values: Array<number | null>, index: number) => {
  let total = 0;
  for (let position = 0; position <= index; position += 1) {
    const value = values[position];
    if (value === null) return null;
    total += value;
  }
  return Math.round(total * 100) / 100;
};

/** Ancla del tipo: el título que el propio reporte imprime en su cabecera. */
export function hasWeeklySafetyReportTitle(pages: PdfTextItem[][]): boolean {
  const whole = pages.map((page) => linesOf(page).map((line) => lineText(line.items)).join("\n")).join("\n");
  return /reporte\s+semanal\s+de\s+indicadores/i.test(whole);
}

export function parseWeeklySafetyReport(pages: PdfTextItem[][], fileName = ""): WeeklySafetyParse {
  const texts = pages.map((page) => linesOf(page).map((line) => lineText(line.items)).join("\n"));
  const whole = texts.join("\n");
  if (!/reporte\s+semanal\s+de\s+indicadores/i.test(whole)) {
    return { ok: false, reason: "no es un reporte semanal de indicadores de Seguridad" };
  }

  // Los reportes antiguos escriben el día sin cero («6/07/2026 al 11/07/2026»).
  const period = whole.match(/\b(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})\s+al\s+(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})/);
  if (!period) return { ok: false, reason: "no se encuentra el periodo «dd/mm/aaaa al dd/mm/aaaa»" };
  const startDate = isoDate(period[1], period[2], period[3]);
  const endDate = isoDate(period[4], period[5], period[6]);
  if (endDate < startDate) return { ok: false, reason: `el periodo termina (${endDate}) antes de empezar (${startDate})` };
  // El periodo del nombre ya no rechaza el reporte (Fase 3): manda el
  // documento y la diferencia queda como aviso visible. Un archivo
  // renombrado o con la semana mal escrita en el nombre se lee igual.
  const nameWarnings: string[] = [];
  const named = fileName.match(/(\d{1,2})-(\d{2})-(\d{4})\s+al\s+(\d{1,2})-(\d{2})-(\d{4})/);
  if (named) {
    const namedEnd = isoDate(named[4], named[5], named[6]);
    if (namedEnd !== endDate) {
      nameWarnings.push(`El nombre del archivo dice que la semana termina el ${namedEnd} y el documento, el ${endDate}; manda el documento.`);
    }
  }
  const weekMatch = whole.match(/\(\s*Semana\s+(\d)\s*\)/i) ?? fileName.match(/Semana\s+No\.?\s*(\d)/i);
  const weekNumber = weekMatch ? Number(weekMatch[1]) : 0;
  if (weekNumber < 1 || weekNumber > 5) return { ok: false, reason: "no se encuentra el número de semana (1 a 5)" };

  const events = findRow(pages, /^total de eventos registrables/);
  const hours = findRow(pages, /^trabajadas del/);
  const personnel = findRow(pages, /^total,? de empleados/);
  const activitiesPage = pages.findIndex((page, index) =>
    /actividades relevantes/i.test(texts[index]) && page.some((item) => /^S1$/i.test(item[4].trim())));
  const fromActivities = Math.max(0, activitiesPage);
  const inspections = findRow(pages, /^inspecciones/, fromActivities);
  const observations = findRow(pages, /^reporte de( observaciones)?$/, fromActivities);
  const meetings = findRow(pages, /^reunion(es)? de seguridad/, fromActivities);
  const missing = Object.entries({ "eventos registrables": events, "horas trabajadas": hours, "total de empleados": personnel, inspecciones: inspections, observaciones: observations, "reuniones de seguridad": meetings })
    .filter(([, row]) => !row?.values)
    .map(([label]) => label);
  if (missing.length) return { ok: false, reason: `no se encuentran las filas: ${missing.join(", ")}` };

  // Autocomprobación: el documento tiene que cuadrar consigo mismo.
  const warnings: string[] = [...nameWarnings];
  const checks: Array<[string, RowValues]> = [
    ["horas trabajadas", hours!.values!],
    ["inspecciones", inspections!.values!],
    ["observaciones", observations!.values!],
    ["reuniones de seguridad", meetings!.values!],
  ];
  for (const [label, values] of checks) {
    const filled = values.weeks.slice(0, weekNumber);
    if (filled.some((value) => value === null)) {
      return { ok: false, reason: `faltan semanas en «${label}» (el reporte es de la semana ${weekNumber})` };
    }
    if (values.total !== null) {
      const sum = values.weeks.reduce<number>((total, value) => total + (value ?? 0), 0);
      const gap = Math.abs(sum - values.total);
      // Una lectura equivocada (una cifra que falta o dos pegadas) descuadra
      // al menos una semana entera. Un desliz de la oficina al sumar (49 + 57
      // con total 105) es de un 1 % como mucho: se publican las semanas tal
      // como vienen y se avisa.
      if (gap > Math.max(0.5, Math.abs(values.total) * 0.01)) {
        return { ok: false, reason: `«${label}» suma ${sum} por semanas y el propio reporte dice ${values.total} en total` };
      }
      if (gap > 0.5) {
        warnings.push(`En «${label}» las semanas suman ${sum} y el propio reporte dice ${values.total} en total; se publican las semanas tal como vienen.`);
      }
    }
  }
  if (personnel!.values!.weeks.slice(0, weekNumber).some((value) => value === null || value <= 0)) {
    return { ok: false, reason: `falta el total de empleados de alguna semana (el reporte es de la semana ${weekNumber})` };
  }

  const findingsPage = pages.findIndex((page) => page.some((item) => /descripci[oó]n del acto inseguro/i.test(item[4])));
  const findings: string[] = [];
  if (findingsPage >= 0) {
    const page = pages[findingsPage];
    const left = page.find((item) => /descripci[oó]n del acto inseguro/i.test(item[4]))!;
    const right = page.find((item) => /descripci[oó]n de la condici[oó]n insegura/i.test(item[4]));
    const boundary = right ? (left[0] + left[2] / 2 + right[0] + right[2] / 2) / 2 : Infinity;
    const body = page.filter((item) => item[1] < left[1] - 4);
    for (const side of [(item: PdfTextItem) => item[0] + item[2] / 2 < boundary, (item: PdfTextItem) => item[0] + item[2] / 2 >= boundary]) {
      findings.push(...paragraphs(linesOf(body.filter(side)).map((line) => lineText(line.items))));
    }
  }

  const safePage = pages.findIndex((page) => page.some((item) => /^actos seguros$/i.test(item[4].trim())));
  const safeActs = safePage >= 0
    ? paragraphs(linesOf(pages[safePage].filter((item) =>
        item[1] < pages[safePage].find((entry) => /^actos seguros$/i.test(entry[4].trim()))![1] - 4))
        .map((line) => lineText(line.items)))
    : [];

  // «Tema» suelto o, en los reportes antiguos, «Tema: Identificación de…».
  const isTopic = (text: string) => /^tema\s*(?::|$)/i.test(text.trim());
  let talksTopic = "";
  const talksPage = pages.findIndex((page) => page.some((item) => isTopic(item[4])));
  if (talksPage >= 0) {
    const anchor = pages[talksPage].find((item) => isTopic(item[4]))!;
    talksTopic = linesOf(pages[talksPage].filter((item) => item[1] <= anchor[1] + 2))
      .map((line) => lineText(line.items))
      .join(" ")
      .replace(/^tema\s*:?\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  const trackingStart = pages.findIndex((page, index) => /seguimiento a acciones levantadas/i.test(texts[index]) && page.some((item) => /^VIII\.?$/i.test(item[4].trim())));
  const openActions = trackingStart >= 0
    ? pages.slice(trackingStart, talksPage > trackingStart ? talksPage : undefined)
        .reduce((count, page) => count + page.filter((item) => /^PROCESO$/i.test(item[4].trim())).length, 0)
    : null;

  const rows: WeeklySafetyRow[] = [];
  for (let index = 0; index < weekNumber; index += 1) {
    const shift = -7 * (weekNumber - 1 - index);
    const start = shiftDays(startDate, shift);
    const end = shiftDays(endDate, shift);
    rows.push({
      week: weekLabel(index + 1, start, end),
      startDate: start,
      endDate: end,
      cutoff: end,
      eventsWeek: events!.values!.weeks[index],
      eventsCumulative: sumTo(events!.values!.weeks, index),
      personnel: personnel!.values!.weeks[index],
      hoursWeek: hours!.values!.weeks[index],
      hoursCumulative: sumTo(hours!.values!.weeks, index),
      observationsWeek: observations!.values!.weeks[index],
      observationsCumulative: sumTo(observations!.values!.weeks, index),
      meetingsWeek: meetings!.values!.weeks[index],
      meetingsCumulative: sumTo(meetings!.values!.weeks, index),
      inspectionsWeek: inspections!.values!.weeks[index],
      inspectionsCumulative: sumTo(inspections!.values!.weeks, index),
      openActions: index === weekNumber - 1 ? openActions : null,
    });
  }
  const current = rows[weekNumber - 1];
  const show = (value: number | null) => value === null ? "—" : String(value);
  const metrics = [
    { label: "Accidentes", value: show(current.eventsWeek), detail: "Total de Eventos Registrables" },
    { label: "Personal", value: show(current.personnel), detail: "Total de empleados" },
    { label: "Horas-persona", value: show(current.hoursWeek), detail: "Horas Trabajadas del Proyecto" },
    { label: "Observaciones", value: show(current.observationsWeek), detail: "Reporte de Observaciones" },
    { label: "Reuniones", value: show(current.meetingsWeek), detail: "Reunión de Seguridad" },
    { label: "Inspecciones", value: show(current.inspectionsWeek), detail: "Inspecciones" },
    { label: "Acciones", value: show(current.openActions), detail: "Correctivas en proceso" },
  ];
  const beyond = hours!.values!.weeks.slice(weekNumber).some((value) => value !== null);
  if (beyond) warnings.push(`El reporte es de la semana ${weekNumber} pero trae horas en semanas posteriores; no se publican.`);
  return { ok: true, report: { weekNumber, startDate, endDate, rows, metrics, findings, safeActs, talksTopic }, warnings };
}
