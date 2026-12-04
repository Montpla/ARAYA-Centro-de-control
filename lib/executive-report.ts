// Lector fijo del Informe Ejecutivo mensual (.pptx).
//
// La oficina entrega cada mes la misma presentación. La lectura directa ya
// sacaba la matriz edificio × capítulo, las tarjetas de Seguridad y la Curva S
// (lib/ingestion.ts, lib/pptx-curva-s.ts); todo lo demás lo completaba la
// lectura con IA, que no devuelve siempre lo mismo. Este lector cubre ese
// resto sin IA: reconoce cada bloque por el TÍTULO de su lámina (la oficina
// añade y quita láminas, el número no sirve) y lee sus tarjetas, tablas y
// gráficos tal como vienen. El mapa del documento real está en
// .github/claude/informe-ejecutivo-estructura.md.
//
// Norma del dueño: «es real si lo dice el documento». El informe repite sus
// cifras en varios sitios; si no coinciden entre sí (el avance del resumen con
// el último punto de la curva, el capítulo de urbanismo en sus dos gráficos,
// los materiales vencidos con su tabla, las retenciones con su total), no se
// publica nada y el resumen dice «Autocomprobación fallida…».
//
// Lo que publica pasa después por las reglas de prioridad
// (lib/source-precedence.ts): la cubicación y el Excel de la curva siguen
// mandando sobre el informe para el mismo mes.

import { decodeXml, readZipEntries } from "./xlsx-reader.ts";
import { constructionDisciplineInText, constructionDisciplineLabel, type ConstructionDisciplineId } from "./construction-disciplines.ts";
import { urbanismDisciplineInText, urbanismDisciplineLabel, type UrbanismDisciplineId } from "./urbanism-disciplines.ts";

export type ExecutiveChart = {
  title: string;
  series: Array<{ name: string; points: Array<{ category: string; value: number }> }>;
};

export type ExecutiveSlide = {
  // Un texto por párrafo, agrupados por forma.
  shapes: string[][];
  tables: string[][][];
  charts: ExecutiveChart[];
};

export type ExecutiveSectionItem = { label: string; value: string };

export type ExecutiveReport = {
  cutoff: string;
  overall: number | null;
  reprogrammed: number | null;
  urbanismReal: number | null;
  buildingsReal: number | null;
  urbanismChapters: Array<{ id: UrbanismDisciplineId; label: string; real: number; expected: number | null }>;
  buildingChapters: Array<{ id: ConstructionDisciplineId; label: string; executed: number; planned: number | null }>;
  buildingCount: number;
  sections: Array<{ label: string; area: string; description: string; evidence: string; values: ExecutiveSectionItem[] }>;
};

export type ExecutiveReportParse =
  | { ok: true; report: ExecutiveReport; warnings: string[] }
  | { ok: false; reason: string };

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

function plain(text: string) {
  return String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function cellText(xml: string) {
  return decodeXml(xml.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** «32.06%», «39,8 %», «45» → número; null si no es una cifra sola. */
function numberOf(text: string): number | null {
  const match = String(text ?? "").trim().match(/^([+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[+-]?\d+(?:[.,]\d+)?)\s*%?$/);
  if (!match) return null;
  const raw = match[1];
  const value = Number(/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw) ? raw.replace(/,/g, "") : raw.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const isPercent = (value: number | null): value is number => value !== null && value >= 0 && value <= 100;

function parseChart(xml: string): ExecutiveChart {
  const title = [...(xml.match(/<c:title>([\s\S]*?)<\/c:title>/)?.[1] ?? "").matchAll(/<a:t>([^<]*)<\/a:t>/g)]
    .map((match) => decodeXml(match[1])).join(" ").trim();
  const points = (block: string) => new Map([...block.matchAll(/<c:pt idx="(\d+)">\s*<c:v>([^<]*)<\/c:v>/g)]
    .map((match) => [Number(match[1]), decodeXml(match[2])] as const));
  const series: ExecutiveChart["series"] = [];
  for (const [, block] of xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)) {
    const name = decodeXml(block.match(/<c:tx>[\s\S]*?<c:v>([^<]*)<\/c:v>/)?.[1] ?? "").trim();
    const categories = points(block.match(/<c:cat>([\s\S]*?)<\/c:cat>/)?.[1] ?? "");
    const values = points(block.match(/<c:val>([\s\S]*?)<\/c:val>/)?.[1] ?? "");
    const list: Array<{ category: string; value: number }> = [];
    for (const [index, raw] of [...values.entries()].sort((a, b) => a[0] - b[0])) {
      const value = Number(raw);
      if (Number.isFinite(value)) list.push({ category: String(categories.get(index) ?? "").trim(), value });
    }
    series.push({ name, points: list });
  }
  return { title, series };
}

/** Formas, tablas y gráficos de cada lámina de un .pptx, en orden. */
export async function readExecutiveSlides(bytes: ArrayBuffer): Promise<ExecutiveSlide[]> {
  const entries = await readZipEntries(bytes, (name) =>
    /^ppt\/(?:slides\/(?:_rels\/)?slide\d+\.xml(?:\.rels)?|charts\/chart\d+\.xml)$/.test(name));
  const text = new Map(entries.map((entry) => [entry.name, new TextDecoder().decode(entry.data)]));
  const numberOfSlide = (name: string) => Number(name.match(/(\d+)\.xml$/)?.[1] ?? 0);
  const names = [...text.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => numberOfSlide(a) - numberOfSlide(b));
  return names.map((name) => {
    const xml = text.get(name) ?? "";
    const shapes = [...xml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)]
      .map((shape) => [...shape[1].matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map((paragraph) => cellText(paragraph[1])).filter(Boolean))
      .filter((paragraphs) => paragraphs.length > 0);
    const tables = [...xml.matchAll(/<a:tbl>([\s\S]*?)<\/a:tbl>/g)]
      .map((table) => [...table[1].matchAll(/<a:tr(?:\s[^>]*)?>([\s\S]*?)<\/a:tr>/g)]
        .map((row) => [...row[1].matchAll(/<a:tc(?:\s[^>]*)?>([\s\S]*?)<\/a:tc>/g)].map((cell) => cellText(cell[1])))
        .filter((cells) => cells.some(Boolean)))
      .filter((rows) => rows.length > 1);
    const relations = text.get(`ppt/slides/_rels/slide${numberOfSlide(name)}.xml.rels`) ?? "";
    const charts = [...relations.matchAll(/Target="\.\.\/charts\/(chart\d+\.xml)"/g)]
      .map((match) => text.get(`ppt/charts/${match[1]}`))
      .filter((chart): chart is string => Boolean(chart))
      .map(parseChart);
    return { shapes, tables, charts };
  });
}

const titleOf = (slide: ExecutiveSlide) => plain(slide.shapes[0]?.join(" ") ?? "");
const flat = (slide: ExecutiveSlide) => slide.shapes.map((shape) => shape.join(" "));

function slideWith(slides: ExecutiveSlide[], pattern: RegExp) {
  return slides.find((slide) => pattern.test(titleOf(slide))) ?? null;
}

/** Filas de datos de las tablas de una lámina (las tablas largas vienen partidas). */
function tableRows(slide: ExecutiveSlide, header: RegExp) {
  const rows: string[][] = [];
  for (const table of slide.tables) {
    if (!header.test(plain(table[0]?.join(" | ") ?? ""))) continue;
    rows.push(...table.slice(1));
  }
  return rows;
}

function seriesBy(chart: ExecutiveChart | undefined, pattern: RegExp) {
  return chart?.series.find((series) => pattern.test(plain(series.name))) ?? null;
}

function cutoffOf(slides: ExecutiveSlide[]): string {
  const whole = slides.slice(0, 3).flatMap(flat).join("\n");
  const named = plain(whole).match(/corte(?: de analisis)?:?\s*(\d{1,2}) de ([a-z]+) de (\d{4})/);
  if (named && MONTHS.includes(named[2])) {
    return `${named[3]}-${String(MONTHS.indexOf(named[2]) + 1).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
  }
  const numeric = whole.match(/corte\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  return numeric ? `${numeric[3]}-${numeric[2].padStart(2, "0")}-${numeric[1].padStart(2, "0")}` : "";
}

/** Tarjeta «número + etiqueta»: el número va en la forma anterior a su etiqueta. */
function cardBefore(slide: ExecutiveSlide, label: RegExp): number | null {
  const shapes = flat(slide);
  const index = shapes.findIndex((shape) => label.test(plain(shape)));
  return index > 0 ? numberOf(shapes[index - 1]) : null;
}

export function parseExecutiveReport(slides: ExecutiveSlide[]): ExecutiveReportParse {
  if (!slides.some((slide) => /informe ejecutivo/.test(plain(flat(slide).join(" "))))) {
    return { ok: false, reason: "no es un Informe Ejecutivo" };
  }
  const cutoff = cutoffOf(slides);
  if (!cutoff) return { ok: false, reason: "no se encuentra el corte de análisis en la portada ni en el resumen" };
  const warnings: string[] = [];
  const sections: ExecutiveReport["sections"] = [];
  const day = `${cutoff.slice(8, 10)}/${cutoff.slice(5, 7)}/${cutoff.slice(0, 4)}`;
  const evidence = (title: string) => `Informe Ejecutivo al ${day}, lámina «${title}».`;

  // Resumen ejecutivo y Curva S: el avance del conjunto tiene que coincidir.
  const summary = slideWith(slides, /^resumen ejecutivo/);
  const curve = slideWith(slides, /^curva s/);
  let overall = summary ? cardBefore(summary, /avance fisico del conjunto/) : null;
  const reprogrammedText = summary ? flat(summary).map((shape) => shape.match(/vs\.?\s*([\d.,]+)\s*%\s*reprog/i)?.[1]).find(Boolean) : undefined;
  let reprogrammed = reprogrammedText ? numberOf(reprogrammedText) : null;
  const curveChart = curve?.charts.find((chart) => seriesBy(chart, /ejecutad|\breal\b/) && seriesBy(chart, /plan/));
  const actualSeries = seriesBy(curveChart, /ejecutad|\breal\b/);
  const scale = curveChart && curveChart.series.every((series) => series.points.every((point) => point.value <= 1.0001)) ? 100 : 1;
  const chartActual = actualSeries?.points.length ? round2(actualSeries.points[actualSeries.points.length - 1].value * scale) : null;
  if (overall !== null && chartActual !== null && Math.abs(overall - chartActual) > 0.05) {
    return { ok: false, reason: `el resumen dice ${overall} % de avance del conjunto y el último punto del «${actualSeries!.name}» de la Curva S dice ${chartActual} %` };
  }
  if (overall === null) overall = chartActual;
  if (overall === null) return { ok: false, reason: "no se encuentra el avance del conjunto (ni en el resumen ni en la Curva S)" };

  // Tabla de la lámina de la curva: última columna de mes (antes de «Var.»).
  let urbanismReal: number | null = null;
  let buildingsReal: number | null = null;
  if (curve) {
    const rows = tableRows(curve, /^serie/);
    const monthValue = (label: RegExp) => {
      const row = rows.find((cells) => label.test(plain(cells[0] ?? "")));
      if (!row) return null;
      const numbers = row.slice(1).filter((cell) => /%/.test(cell)).map(numberOf).filter(isPercent);
      return numbers.length ? numbers[numbers.length - 1] : null;
    };
    const tableOverall = monthValue(/^real conjunto/);
    if (tableOverall !== null && Math.abs(tableOverall - overall) > 0.06) {
      return { ok: false, reason: `la tabla de la Curva S dice ${tableOverall} % de real del conjunto y el resumen, ${overall} %` };
    }
    const tableReprogrammed = monthValue(/^plan reprogramado/);
    if (reprogrammed !== null && tableReprogrammed !== null && Math.abs(tableReprogrammed - reprogrammed) > 0.06) {
      return { ok: false, reason: `el plan reprogramado es ${reprogrammed} % en el resumen y ${tableReprogrammed} % en la tabla de la Curva S` };
    }
    if (reprogrammed === null) reprogrammed = tableReprogrammed;
    urbanismReal = monthValue(/^urbanismo real/);
    buildingsReal = monthValue(/^edificios real/);
  } else {
    warnings.push("El informe no trae la lámina de la Curva S.");
  }

  // Urbanismo por capítulo (gráfico) y su copia en el cronograma.
  const urbanismChapters: ExecutiveReport["urbanismChapters"] = [];
  const chapterSlide = slideWith(slides, /^urbanismo.*avance por capitulo/);
  const scheduleSlide = slideWith(slides, /^cronograma de urbanismo/);
  const chapterChart = chapterSlide?.charts[0];
  const realSeries = seriesBy(chapterChart, /real/) ?? chapterChart?.series[0] ?? null;
  const expectedSeries = seriesBy(chapterChart, /esperado|programado|plan/);
  if (realSeries) {
    const seen = new Set<string>();
    for (const point of realSeries.points) {
      const id = urbanismDisciplineInText(point.category);
      if (!id) {
        warnings.push(`Capítulo de urbanismo sin reconocer: «${point.category}».`);
        continue;
      }
      if (seen.has(id)) return { ok: false, reason: `el capítulo de urbanismo «${point.category}» aparece dos veces en su gráfico` };
      if (!isPercent(point.value)) return { ok: false, reason: `el capítulo de urbanismo «${point.category}» no trae un porcentaje (0 a 100)` };
      seen.add(id);
      const expected = expectedSeries?.points.find((entry) => entry.category === point.category)?.value ?? null;
      urbanismChapters.push({ id, label: urbanismDisciplineLabel(id), real: round2(point.value), expected: isPercent(expected) ? round2(expected) : null });
    }
    const copy = scheduleSlide?.charts[0]?.series[0];
    for (const point of copy?.points ?? []) {
      const id = urbanismDisciplineInText(point.category);
      const chapter = urbanismChapters.find((entry) => entry.id === id);
      if (chapter && Math.abs(chapter.real - point.value) > 0.05) {
        return { ok: false, reason: `«${chapter.label}» va al ${chapter.real} % en «Avance por Capítulo» y al ${round2(point.value)} % en «Cronograma de Urbanismo»` };
      }
    }
  } else {
    warnings.push("El informe no trae el gráfico de urbanismo por capítulo.");
  }

  if (scheduleSlide) {
    const rows = tableRows(scheduleSlide, /^frente atrasado/);
    const headline = flat(scheduleSlide).find((shape) => /frentes atrasados/i.test(shape)) ?? "";
    const values = [
      ...(headline ? [{ label: "Resumen", value: headline }] : []),
      ...rows.map((cells) => ({ label: cells[0] ?? "", value: `${cells[1] ?? ""} · fin reprogramado ${cells[2] ?? "—"}` })),
    ].filter((item) => item.label);
    if (values.length) {
      sections.push({ label: "Frentes de urbanismo atrasados", area: "obra", description: "Frentes de urbanismo por debajo de su línea base, con su avance real frente al esperado y su fin reprogramado.", evidence: evidence("Cronograma de Urbanismo"), values });
    }
  }

  const streetSlide = slideWith(slides, /^urbanismo.*por calle/);
  const streetChart = streetSlide?.charts.find((chart) => /por calle/.test(plain(chart.title)));
  if (streetChart?.series[0]?.points.length) {
    sections.push({
      label: "Urbanismo: avance por calle",
      area: "obra",
      description: plain(streetSlide!.shapes[1]?.join(" ") ?? "") ? streetSlide!.shapes[1].join(" ") : "Avance ponderado de urbanismo por calle.",
      evidence: evidence("Urbanismo — Avance Físico por Calle"),
      values: streetChart.series[0].points.filter((point) => isPercent(point.value)).map((point) => ({ label: point.category, value: `${round2(point.value)} %` })),
    });
  }

  // Edificios por capítulo: deben estar los nueve oficios, una vez cada uno.
  const buildingChapters: ExecutiveReport["buildingChapters"] = [];
  const disciplineSlide = slides.find((slide) => /^edificios.*avance por capitulo/.test(titleOf(slide)) && !/edificio y capitulo/.test(titleOf(slide))) ?? null;
  const disciplineChart = disciplineSlide?.charts[0];
  const executedSeries = seriesBy(disciplineChart, /ejecutad|real/) ?? disciplineChart?.series[0] ?? null;
  const plannedSeries = seriesBy(disciplineChart, /programad|plan/);
  if (executedSeries) {
    const seen = new Set<string>();
    for (const point of executedSeries.points) {
      // «Instalaciones» a secas es el oficio de instalaciones eléctricas, sanitarias y gas.
      const id = constructionDisciplineInText(point.category) ?? (/^instalaciones$/.test(plain(point.category)) ? "instalaciones" : null);
      if (!id) return { ok: false, reason: `capítulo de edificios sin reconocer: «${point.category}»` };
      if (seen.has(id)) return { ok: false, reason: `el capítulo de edificios «${point.category}» aparece dos veces en su gráfico` };
      if (!isPercent(point.value)) return { ok: false, reason: `el capítulo de edificios «${point.category}» no trae un porcentaje (0 a 100)` };
      seen.add(id);
      const planned = plannedSeries?.points.find((entry) => entry.category === point.category)?.value ?? null;
      buildingChapters.push({ id, label: constructionDisciplineLabel(id), executed: round2(point.value), planned: isPercent(planned) ? round2(planned) : null });
    }
    if (buildingChapters.length !== 9) {
      return { ok: false, reason: `el gráfico de edificios por capítulo trae ${buildingChapters.length} capítulos y deben ser 9` };
    }
  } else {
    warnings.push("El informe no trae el gráfico de edificios por capítulo.");
  }

  // Matriz edificio × capítulo (la publica la lectura directa): aquí sólo se cuenta.
  const matrixSlide = slideWith(slides, /^edificios.*edificio y capitulo/);
  const buildingCount = matrixSlide ? new Set(tableRows(matrixSlide, /^edif/).map((cells) => plain(cells[0] ?? "")).filter(Boolean)).size : 0;

  const terraceChart = slideWith(slides, /^edificios.*terrazas/)?.charts[0];
  if (terraceChart?.series.length) {
    const latest = terraceChart.series[terraceChart.series.length - 1];
    const previous = terraceChart.series.length > 1 ? terraceChart.series[0] : null;
    sections.push({
      label: "Edificios: avance por terrazas",
      area: "obra",
      description: `Avance físico acumulado por grupo de edificios (${latest.name}${previous ? ` frente a ${previous.name}` : ""}).`,
      evidence: evidence("Edificios — Avance por Terrazas"),
      values: latest.points.filter((point) => isPercent(point.value)).map((point) => {
        const before = previous?.points.find((entry) => entry.category === point.category)?.value ?? null;
        return { label: point.category, value: `${round2(point.value)} %${isPercent(before) ? ` (antes ${round2(before)} %)` : ""}` };
      }),
    });
  }

  const projectChart = slideWith(slides, /^edificios.*avance por proyecto/)?.charts[0];
  if (projectChart?.series.length) {
    const real = seriesBy(projectChart, /real/) ?? projectChart.series[projectChart.series.length - 1];
    const others = projectChart.series.filter((series) => series !== real);
    sections.push({
      label: "Edificios: avance por proyecto",
      area: "planificacion",
      description: "Avance real de cada proyecto (P1, P2, P3 y general) frente a su programado inicial y ajustado.",
      evidence: evidence("Edificios — Avance por Proyecto"),
      values: real.points.filter((point) => isPercent(point.value)).map((point) => ({
        label: point.category,
        value: [`real ${round2(point.value)} %`, ...others.map((series) => {
          const value = series.points.find((entry) => entry.category === point.category)?.value ?? null;
          return isPercent(value) ? `${series.name.toLowerCase()} ${round2(value)} %` : "";
        }).filter(Boolean)].join(" · "),
      })),
    });
  }

  const criticalSlide = slideWith(slides, /^edificios.*ruta critica/);
  if (criticalSlide) {
    const rows = tableRows(criticalSlide, /partida/);
    if (rows.length) {
      sections.push({
        label: "Partidas en ruta crítica",
        area: "planificacion",
        description: "Avance, plazos del plan y situación de las partidas en ruta crítica.",
        evidence: evidence("Edificios — Partidas en Ruta Crítica"),
        values: rows.map((cells) => ({ label: cells[0] ?? "", value: `${cells[1] ?? ""} · ${cells[2] ?? ""} a ${cells[3] ?? ""} · ${cells[4] ?? ""}` })).filter((item) => item.label),
      });
    }
  }

  // Materiales con orden vencida: el recuento del subtítulo es el de la tabla.
  const materialSlide = slideWith(slides, /^edificios.*materiales con orden vencida/);
  if (materialSlide) {
    const rows = tableRows(materialSlide, /partida/);
    const headline = flat(materialSlide).find((shape) => /\d+\s+de\s+\d+\s+materiales/i.test(shape)) ?? "";
    const declared = headline.match(/(\d+)\s+de\s+(\d+)\s+materiales/i);
    if (declared && rows.length && Number(declared[1]) !== rows.length) {
      return { ok: false, reason: `el informe dice ${declared[1]} materiales con orden vencida y su tabla trae ${rows.length}` };
    }
    if (rows.length) {
      sections.push({
        label: "Materiales con orden vencida",
        area: "obra",
        description: headline || "Materiales con la fecha límite de orden vencida y sin ordenar.",
        evidence: evidence("Edificios — Materiales con Orden Vencida"),
        values: rows.map((cells) => ({ label: cells[0] ?? "", value: `límite ${cells[2] ?? "—"} · ${cells[3] ?? "—"} días vencido · entrega ${cells[1] ?? "—"} sem.` })).filter((item) => item.label),
      });
    }
  }

  // Retenciones por contratista: las filas tienen que sumar la fila TOTAL.
  const retentionSlide = slideWith(slides, /^retenciones por contratista/);
  if (retentionSlide) {
    const rows = tableRows(retentionSlide, /^contratista/);
    const amount = (cell: string | undefined) => numberOf(String(cell ?? "").replace(/RD\$|\s/g, "")) ?? 0;
    const totalRow = rows.find((cells) => /^total$/.test(plain(cells[0] ?? "")));
    const contractors = rows.filter((cells) => cells !== totalRow && plain(cells[0] ?? ""));
    if (totalRow && contractors.length) {
      const sum = contractors.reduce((total, cells) => total + amount(cells[cells.length - 1]), 0);
      const declared = amount(totalRow[totalRow.length - 1]);
      if (Math.abs(sum - declared) > 1) {
        return { ok: false, reason: "las retenciones por contratista no suman el total que da el propio informe" };
      }
      sections.push({
        label: "Retenciones por contratista",
        area: "finanzas",
        description: "Retenciones de derecho laboral y fiel cumplimiento acumuladas por contratista, en RD$.",
        evidence: evidence("Retenciones por Contratista"),
        values: [
          { label: "Total retenido", value: String(declared) },
          { label: "Total por derecho laboral", value: String(amount(totalRow[1])) },
          { label: "Total por fiel cumplimiento", value: String(amount(totalRow[2])) },
          ...contractors.map((cells) => ({ label: cells[0], value: String(amount(cells[cells.length - 1])) })),
        ],
      });
    }
  }

  return {
    ok: true,
    report: {
      cutoff,
      overall,
      reprogrammed: isPercent(reprogrammed) ? reprogrammed : null,
      urbanismReal,
      buildingsReal,
      urbanismChapters,
      buildingChapters,
      buildingCount,
      sections: sections.filter((section) => section.values.length > 0),
    },
    warnings,
  };
}
