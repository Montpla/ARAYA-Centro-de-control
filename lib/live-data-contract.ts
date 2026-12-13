import "server-only";

import { buildDashboardBootstrap } from "./dashboard-bootstrap";
import {
  LIVE_DATA_ROOTS,
  LiveDataMap,
  LiveDataValue,
  materializeLiveRoot,
} from "./live-data";
import { EsquemaDato, LIVE_DATA_SCHEMA, NodoEscalar } from "./live-data-schema";

// Contrato del dato vivo (Fase 3): valida contra el registro declarado y
// versionado de lib/live-data-schema.ts, no contra la semilla demo. La
// semilla sigue sirviendo como ejemplo para la extracción por IA y como
// línea base de posiciones (qué índice existe ya), pero la forma exigida
// —campos, opcionales, enums, listas que crecen— la declara el registro.
//
// Cada rechazo lleva motivos acumulados con código estable, ruta y mensaje
// en español, para que la publicación por grupos pueda decir por qué se
// apartó cada clave en vez de tumbar el lote con un error genérico.

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_ARRAY_ITEMS = 1_000;
const MAX_MOTIVOS = 20;
const SAFE_IDENTITY = /^[\p{L}\p{N}][\p{L}\p{N}._:/ -]{0,79}$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;

export type MotivoRechazo = {
  codigo: string;
  ruta: string;
  mensaje: string;
};

export type ResultadoContrato =
  | { valid: true; reason: ""; motivos: [] }
  | { valid: false; reason: string; motivos: MotivoRechazo[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function buildContractRoots() {
  const bootstrap = buildDashboardBootstrap(true) as unknown as Record<string, unknown>;
  const sections = Object.values(bootstrap).filter(isRecord);
  const roots: Record<string, unknown> = {};
  for (const root of LIVE_DATA_ROOTS) {
    const section = sections.find((candidate) => Object.hasOwn(candidate, root));
    if (section) roots[root] = section[root];
  }
  return roots;
}

const contractRoots = buildContractRoots();

// Ejemplo equivalente para que la extracción por IA pueda mostrarle al
// modelo los nombres de campo reales que el contrato va a exigir, en vez de
// dejarlo adivinar sinónimos que luego se rechazan. Es un ejemplo, no la
// fuente del contrato: la forma la declara lib/live-data-schema.ts.
export function getContractRootsSnapshot(): LiveDataMap {
  return contractRoots as LiveDataMap;
}

type NodoEsquema = Exclude<EsquemaDato, string>;

function tipoDe(esquema: EsquemaDato): string {
  return typeof esquema === "string" ? esquema : esquema.tipo;
}

function esOpcional(esquema: EsquemaDato): boolean {
  return typeof esquema !== "string" && esquema.opcional === true;
}

function esNullable(esquema: EsquemaDato): boolean {
  return typeof esquema !== "string" && esquema.nullable === true;
}

function nombreTipo(valor: unknown): string {
  if (valor === null) return "null";
  if (Array.isArray(valor)) return "una lista";
  if (isRecord(valor)) return "un objeto";
  if (typeof valor === "string") return "texto";
  if (typeof valor === "number") return "un número";
  if (typeof valor === "boolean") return "un booleano";
  return typeof valor;
}

function nombreTipoEsperado(tipo: string): string {
  switch (tipo) {
    case "texto": return "texto";
    case "numero": return "un número";
    case "booleano": return "un booleano";
    case "lista": return "una lista";
    case "objeto":
    case "mapa": return "un objeto";
    case "nulo": return "null";
    default: return tipo;
  }
}

function validIsoDate(value: string) {
  if (!ISO_DATE.test(value)) return false;
  if (value.length === 10) {
    const [year, month, day] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day;
  }
  return Number.isFinite(Date.parse(value));
}

const MESES_ES: Record<string, number> = {
  ene: 0, enero: 0, feb: 1, febrero: 1, mar: 2, marzo: 2, abr: 3, abril: 3,
  may: 4, mayo: 4, jun: 5, junio: 5, jul: 6, julio: 6, ago: 7, agosto: 7,
  sep: 8, sept: 8, septiembre: 8, oct: 9, octubre: 9, nov: 10, noviembre: 10,
  dic: 11, diciembre: 11,
};

// Índice absoluto (año*12+mes) de una etiqueta de mes, o null si no se
// reconoce. Las etiquetas del plan se repiten entre años («jul» a secas), así
// que sin año sólo se conoce el mes del calendario y el año lo fija la
// posición en la secuencia.
function mesDeEtiqueta(etiqueta: unknown): { mes: number; ano: number | null } | null {
  if (typeof etiqueta !== "string") return null;
  const texto = etiqueta.trim().toLowerCase();
  const iso = /^(\d{4})-(\d{2})$/.exec(texto);
  if (iso) {
    const mes = Number(iso[2]) - 1;
    return mes >= 0 && mes <= 11 ? { mes, ano: Number(iso[1]) } : null;
  }
  const nombrado = /^([a-záéíóú]+)(?:[\s._/-]+(\d{2,4}))?$/.exec(texto);
  if (!nombrado || !(nombrado[1] in MESES_ES)) return null;
  const ano = nombrado[2] ? (nombrado[2].length === 2 ? 2000 + Number(nombrado[2]) : Number(nombrado[2])) : null;
  return { mes: MESES_ES[nombrado[1]], ano };
}

// La identidad de un mes del plan es su sitio en la secuencia: la lista debe
// ser meses consecutivos. Repetir el mes anterior es mes_duplicado; cualquier
// otro salto es mes_fuera_de_secuencia.
function validarSecuenciaMensual(
  etiquetas: unknown[],
  ruta: string,
  motivos: MotivoRechazo[],
  indiceInicial = 0,
) {
  let anterior: { mes: number; ano: number | null } | null = null;
  etiquetas.forEach((etiqueta, desplazamiento) => {
    const indice = indiceInicial + desplazamiento;
    const actual = mesDeEtiqueta(etiqueta);
    if (!actual) {
      anadirMotivo(
        motivos, "mes_no_reconocido", `${ruta}.${indice}.month`,
        `La etiqueta de mes «${String(etiqueta)}» de ${ruta}.${indice} no se reconoce.`,
      );
      anterior = null;
      return;
    }
    if (anterior) {
      const mesEsperado = (anterior.mes + 1) % 12;
      const anoEsperado = anterior.ano === null
        ? null
        : anterior.ano + (anterior.mes === 11 ? 1 : 0);
      if (actual.mes === anterior.mes && (actual.ano === null || anterior.ano === null || actual.ano === anterior.ano)) {
        anadirMotivo(
          motivos, "mes_duplicado", `${ruta}.${indice}.month`,
          `El mes «${String(etiqueta)}» ya existe en ${ruta}; no se puede repetir.`,
        );
      } else if (actual.mes !== mesEsperado || (actual.ano !== null && anoEsperado !== null && actual.ano !== anoEsperado)) {
        anadirMotivo(
          motivos, "mes_fuera_de_secuencia", `${ruta}.${indice}.month`,
          `El mes «${String(etiqueta)}» rompe la secuencia consecutiva de ${ruta}.`,
        );
      }
      // El año inferido manda para el siguiente: si la etiqueta no lo trae,
      // hereda el que le toca por posición.
      anterior = { mes: actual.mes, ano: actual.ano ?? anoEsperado };
      return;
    }
    anterior = actual;
  });
}

function anadirMotivo(motivos: MotivoRechazo[], codigo: string, ruta: string, mensaje: string) {
  if (motivos.length < MAX_MOTIVOS) motivos.push({ codigo, ruta, mensaje });
}

function validarLibre(actual: unknown, ruta: string, motivos: MotivoRechazo[], profundidad: number) {
  if (profundidad > 16) {
    anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} supera la profundidad permitida.`);
    return;
  }
  if (Array.isArray(actual)) {
    if (actual.length > MAX_ARRAY_ITEMS) {
      anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} supera los 1.000 elementos.`);
      return;
    }
    actual.forEach((item, indice) => validarLibre(item, `${ruta}.${indice}`, motivos, profundidad + 1));
    return;
  }
  if (isRecord(actual)) {
    for (const [clave, valor] of Object.entries(actual)) {
      if (FORBIDDEN_SEGMENTS.has(clave)) {
        anadirMotivo(motivos, "ruta_no_autorizada", `${ruta}.${clave}`, `${ruta}.${clave} no es una ruta segura.`);
        continue;
      }
      validarLibre(valor, `${ruta}.${clave}`, motivos, profundidad + 1);
    }
    return;
  }
  if (typeof actual === "number" && !Number.isFinite(actual)) {
    anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} debe ser un número finito.`);
  }
}

function validarValor(
  esquema: EsquemaDato,
  actual: unknown,
  ruta: string,
  motivos: MotivoRechazo[],
  profundidad = 0,
) {
  if (profundidad > 16) {
    anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} supera la profundidad permitida.`);
    return;
  }
  const tipo = tipoDe(esquema);
  if (tipo === "libre") {
    validarLibre(actual, ruta, motivos, profundidad);
    return;
  }
  if (actual === null) {
    if (tipo === "nulo" || esNullable(esquema)) return;
    anadirMotivo(
      motivos, "tipo_incorrecto", ruta,
      `${ruta} no admite null; se espera ${nombreTipoEsperado(tipo)}.`,
    );
    return;
  }
  const nodo = (typeof esquema === "string" ? null : esquema) as NodoEsquema | null;
  switch (tipo) {
    case "nulo":
      anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} debe ser null y llegó ${nombreTipo(actual)}.`);
      return;
    case "texto": {
      if (typeof actual !== "string") {
        anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} debe ser texto y llegó ${nombreTipo(actual)}.`);
        return;
      }
      const escalar = nodo as NodoEscalar | null;
      if (escalar?.formato === "fecha" && actual &&
        !validIsoDate(actual) && !(escalar.legado ?? []).includes(actual)) {
        anadirMotivo(
          motivos, "fecha_no_iso", ruta,
          `${ruta} debe usar formato ISO (AAAA-MM-DD) y llegó «${actual}».`,
        );
      }
      if (escalar?.formato === "identidad" && !SAFE_IDENTITY.test(actual)) {
        anadirMotivo(
          motivos, "identidad_invalida", ruta,
          `${ruta} no tiene un formato de identificador autorizado.`,
        );
      }
      if (escalar?.enum) {
        const { politica, valores } = escalar.enum;
        if (politica === "cerrado" && !valores.includes(actual)) {
          anadirMotivo(
            motivos, "enum_no_catalogado", ruta,
            `${ruta} vale «${actual}», que no pertenece al catálogo autorizado (${valores.filter(Boolean).join(", ")}).`,
          );
        }
        if (politica === "extensible" && !actual) {
          anadirMotivo(motivos, "enum_no_catalogado", ruta, `${ruta} no puede quedar vacío.`);
        }
      }
      return;
    }
    case "numero": {
      if (typeof actual !== "number" || !Number.isFinite(actual)) {
        anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} debe ser un número y llegó ${nombreTipo(actual)}.`);
        return;
      }
      const escalar = nodo as NodoEscalar | null;
      if (escalar?.formato === "porcentaje" && (actual < 0 || actual > 100)) {
        anadirMotivo(
          motivos, "porcentaje_fuera_de_rango", ruta,
          `${ruta} es un porcentaje y debe estar entre 0 y 100.`,
        );
      }
      if (escalar?.formato === "coordenada" && (actual < 0 || actual > 100)) {
        anadirMotivo(
          motivos, "porcentaje_fuera_de_rango", ruta,
          `${ruta} es una coordenada del plano y debe estar entre 0 y 100.`,
        );
      }
      return;
    }
    case "booleano":
      if (typeof actual !== "boolean") {
        anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} debe ser un booleano y llegó ${nombreTipo(actual)}.`);
      }
      return;
    case "lista": {
      const lista = nodo as Extract<NodoEsquema, { tipo: "lista" }>;
      if (!Array.isArray(actual)) {
        anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} debe ser una lista y llegó ${nombreTipo(actual)}.`);
        return;
      }
      if (actual.length > MAX_ARRAY_ITEMS) {
        anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} supera los 1.000 elementos.`);
        return;
      }
      if (lista.identidad === "month") {
        validarSecuenciaMensual(
          actual.map((item) => (isRecord(item) ? item.month : undefined)),
          ruta, motivos,
        );
      } else if (lista.identidad) {
        const vistas = new Set<string>();
        actual.forEach((item, indice) => {
          const identidad = isRecord(item) ? item[lista.identidad as string] : undefined;
          if (typeof identidad !== "string" || !identidad) return;
          if (vistas.has(identidad)) {
            anadirMotivo(
              motivos, "identidad_duplicada", `${ruta}.${indice}.${lista.identidad}`,
              `El identificador «${identidad}» se repite en ${ruta}.`,
            );
          }
          vistas.add(identidad);
        });
      }
      actual.forEach((item, indice) =>
        validarValor(lista.elemento, item, `${ruta}.${indice}`, motivos, profundidad + 1));
      return;
    }
    case "objeto": {
      const objeto = nodo as Extract<NodoEsquema, { tipo: "objeto" }>;
      if (!isRecord(actual)) {
        anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} debe ser un objeto y llegó ${nombreTipo(actual)}.`);
        return;
      }
      for (const [campo, esquemaCampo] of Object.entries(objeto.campos)) {
        if (!Object.hasOwn(actual, campo)) {
          if (!esOpcional(esquemaCampo)) {
            anadirMotivo(
              motivos, "campo_requerido_ausente", `${ruta}.${campo}`,
              `Falta el campo requerido ${ruta}.${campo}.`,
            );
          }
          continue;
        }
        validarValor(esquemaCampo, actual[campo], `${ruta}.${campo}`, motivos, profundidad + 1);
      }
      for (const campo of Object.keys(actual)) {
        if (FORBIDDEN_SEGMENTS.has(campo)) {
          anadirMotivo(motivos, "ruta_no_autorizada", `${ruta}.${campo}`, `${ruta}.${campo} no es una ruta segura.`);
          continue;
        }
        if (Object.hasOwn(objeto.campos, campo)) continue;
        if (objeto.camposLibres) {
          validarLibre(actual[campo], `${ruta}.${campo}`, motivos, profundidad + 1);
          continue;
        }
        anadirMotivo(
          motivos, "campo_desconocido", `${ruta}.${campo}`,
          `El campo ${ruta}.${campo} no está declarado en el esquema de ${ruta}.`,
        );
      }
      return;
    }
    case "mapa": {
      const mapa = nodo as Extract<NodoEsquema, { tipo: "mapa" }>;
      if (!isRecord(actual)) {
        anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} debe ser un objeto y llegó ${nombreTipo(actual)}.`);
        return;
      }
      for (const [clave, valor] of Object.entries(actual)) {
        if (FORBIDDEN_SEGMENTS.has(clave)) {
          anadirMotivo(motivos, "ruta_no_autorizada", `${ruta}.${clave}`, `${ruta}.${clave} no es una ruta segura.`);
          continue;
        }
        validarValor(mapa.valor, valor, `${ruta}.${clave}`, motivos, profundidad + 1);
      }
      return;
    }
    case "union": {
      const union = nodo as Extract<NodoEsquema, { tipo: "union" }>;
      const encaja = union.opciones.some((opcion) => {
        const prueba: MotivoRechazo[] = [];
        validarValor(opcion, actual, ruta, prueba, profundidad + 1);
        return prueba.length === 0;
      });
      if (!encaja) {
        anadirMotivo(
          motivos, "tipo_incorrecto", ruta,
          `${ruta} no coincide con ninguna de las formas declaradas.`,
        );
      }
      return;
    }
    default:
      anadirMotivo(motivos, "tipo_incorrecto", ruta, `${ruta} tiene un esquema no reconocido.`);
  }
}

// Línea base de posiciones: qué elementos existen ya en cada lista. Sale del
// estado vigente materializado sobre la semilla; la forma la manda el
// registro, pero el índice al que se escribe tiene que existir o ser el
// siguiente en una lista que crece.
function lineaBaseRaiz(raiz: string, esquema: EsquemaDato): unknown {
  if (Object.hasOwn(contractRoots, raiz)) return contractRoots[raiz];
  switch (tipoDe(esquema)) {
    case "lista": return [];
    case "objeto":
    case "mapa": return {};
    case "texto": return "";
    case "numero": return 0;
    case "booleano": return false;
    default: return null;
  }
}

type ResolucionRuta = {
  esquema: EsquemaDato;
  // Cuando la clave nombra un elemento de lista (existente o alta), la
  // identidad declarada y el estado de la lista para comprobarla.
  elementoLista?: {
    identidad?: string;
    existentes: unknown[];
    indice: number;
    esAlta: boolean;
  };
  // Cuando la clave nombra directamente el campo identidad de un elemento
  // existente, su valor vigente: la identidad no se renombra.
  identidadVigente?: { campo: string; valor: unknown; rutaLista: string };
};

function resolverRuta(
  raiz: string,
  esquemaRaiz: EsquemaDato,
  segmentos: string[],
  vigente: unknown,
  motivos: MotivoRechazo[],
): ResolucionRuta | null {
  let esquema: EsquemaDato = esquemaRaiz;
  let actual: unknown = vigente;
  let ruta = raiz;
  let elementoLista: ResolucionRuta["elementoLista"];
  let identidadVigente: ResolucionRuta["identidadVigente"];
  for (let indice = 0; indice < segmentos.length; indice += 1) {
    const segmento = segmentos[indice];
    const esUltimo = indice === segmentos.length - 1;
    const tipo = tipoDe(esquema);
    if (tipo === "libre") {
      return { esquema: "libre" };
    }
    if (tipo === "objeto") {
      const objeto = esquema as Extract<NodoEsquema, { tipo: "objeto" }>;
      if (!Object.hasOwn(objeto.campos, segmento)) {
        if (objeto.camposLibres) return { esquema: "libre" };
        anadirMotivo(
          motivos, "ruta_no_autorizada", `${ruta}.${segmento}`,
          `La ruta ${ruta}.${segmento} no está declarada en el esquema de ${raiz}.`,
        );
        return null;
      }
      esquema = objeto.campos[segmento];
      actual = isRecord(actual) ? actual[segmento] : undefined;
      ruta = `${ruta}.${segmento}`;
      continue;
    }
    if (tipo === "mapa") {
      esquema = (esquema as Extract<NodoEsquema, { tipo: "mapa" }>).valor;
      actual = isRecord(actual) ? actual[segmento] : undefined;
      ruta = `${ruta}.${segmento}`;
      continue;
    }
    if (tipo === "lista") {
      const lista = esquema as Extract<NodoEsquema, { tipo: "lista" }>;
      const existentes = Array.isArray(actual) ? actual : [];
      if (!/^\d+$/.test(segmento)) {
        anadirMotivo(
          motivos, "ruta_no_autorizada", `${ruta}.${segmento}`,
          `La ruta ${ruta}.${segmento} no existe en el modelo autorizado; los elementos de ${ruta} se nombran por posición.`,
        );
        return null;
      }
      const posicion = Number(segmento);
      if (!Number.isSafeInteger(posicion) || posicion > existentes.length) {
        anadirMotivo(
          motivos, "ruta_no_autorizada", `${ruta}.${segmento}`,
          `La ruta ${ruta}.${segmento} no existe en el modelo autorizado.`,
        );
        return null;
      }
      const esAlta = posicion === existentes.length;
      // Denso a propósito: some() salta los huecos de un array disperso.
      const huecoAnterior = Array.from({ length: posicion }, (_, i) => existentes[i])
        .some((item) => item == null);
      if (esAlta && (!lista.crece || !esUltimo || huecoAnterior)) {
        anadirMotivo(
          motivos, "ruta_no_autorizada", `${ruta}.${segmento}`,
          lista.crece
            ? `Un elemento nuevo de ${ruta} se publica entero por su clave hija, sin huecos.`
            : `La lista ${ruta} no crece por clave hija; un elemento nuevo entra publicando la lista entera.`,
        );
        return null;
      }
      if (!esAlta && existentes[posicion] == null) {
        anadirMotivo(
          motivos, "ruta_no_autorizada", `${ruta}.${segmento}`,
          `La ruta ${ruta}.${segmento} no existe en el modelo autorizado.`,
        );
        return null;
      }
      if (esUltimo) {
        elementoLista = { identidad: lista.identidad, existentes, indice: posicion, esAlta };
      } else if (lista.identidad && segmentos[indice + 1] === lista.identidad && indice + 1 === segmentos.length - 1 && !esAlta) {
        const vigenteElemento = existentes[posicion];
        identidadVigente = {
          campo: lista.identidad,
          valor: isRecord(vigenteElemento) ? vigenteElemento[lista.identidad] : undefined,
          rutaLista: ruta,
        };
      }
      esquema = lista.elemento;
      actual = esAlta ? undefined : existentes[posicion];
      ruta = `${ruta}.${segmento}`;
      continue;
    }
    anadirMotivo(
      motivos, "ruta_no_autorizada", `${ruta}.${segmento}`,
      `La ruta ${ruta}.${segmento} no existe en el modelo autorizado.`,
    );
    return null;
  }
  return { esquema, elementoLista, identidadVigente };
}

export function validateLiveDataContract(
  key: string,
  valueJson: string,
  currentValues?: LiveDataMap,
): ResultadoContrato {
  const motivos: MotivoRechazo[] = [];
  const segmentos = key.split(".");
  if (!segmentos.length || segmentos.some((segmento) => !segmento || FORBIDDEN_SEGMENTS.has(segmento))) {
    anadirMotivo(motivos, "ruta_no_autorizada", key, `La ruta ${key} no es segura.`);
    return { valid: false, reason: motivos[0].mensaje, motivos };
  }
  const raiz = segmentos[0];
  const registro = LIVE_DATA_SCHEMA[raiz];
  if (!registro || !(LIVE_DATA_ROOTS as readonly string[]).includes(raiz)) {
    anadirMotivo(motivos, "ruta_no_autorizada", key, `La raíz ${raiz} no está autorizada en el modelo vivo.`);
    return { valid: false, reason: motivos[0].mensaje, motivos };
  }
  let actual: unknown;
  try {
    actual = JSON.parse(valueJson) as unknown;
  } catch {
    anadirMotivo(motivos, "json_no_valido", key, `El valor de ${key} no es JSON válido.`);
    return { valid: false, reason: motivos[0].mensaje, motivos };
  }
  const vigente = currentValues
    ? materializeLiveRoot(raiz, lineaBaseRaiz(raiz, registro.esquema), currentValues)
    : lineaBaseRaiz(raiz, registro.esquema);
  const resolucion = resolverRuta(raiz, registro.esquema, segmentos.slice(1), vigente, motivos);
  if (!resolucion) return { valid: false, reason: motivos[0].mensaje, motivos };

  validarValor(resolucion.esquema, actual, key, motivos);

  const elemento = resolucion.elementoLista;
  if (elemento?.identidad && isRecord(actual)) {
    const identidad = actual[elemento.identidad];
    const existentes = elemento.existentes
      .filter(isRecord)
      .map((item) => item[elemento.identidad as string]);
    if (elemento.esAlta && elemento.identidad === "month" && typeof identidad === "string") {
      const rutaLista = key.split(".").slice(0, -1).join(".");
      validarSecuenciaMensual(
        [...existentes, identidad], rutaLista, motivos,
      );
      // Sólo cuentan los motivos del mes nuevo, no los de la lista vigente.
      for (let i = motivos.length - 1; i >= 0; i -= 1) {
        if (motivos[i].ruta.startsWith(`${rutaLista}.`) &&
          !motivos[i].ruta.startsWith(`${key}.`)) motivos.splice(i, 1);
      }
    } else if (elemento.esAlta && typeof identidad === "string" && existentes.includes(identidad)) {
      anadirMotivo(
        motivos, "identidad_duplicada", `${key}.${elemento.identidad}`,
        `El identificador «${identidad}» ya existe en la lista.`,
      );
    }
    if (!elemento.esAlta && identidad !== existentes[elemento.indice]) {
      anadirMotivo(
        motivos, "identidad_cambiada", `${key}.${elemento.identidad}`,
        `Un elemento existente no puede cambiar de ${elemento.identidad}.`,
      );
    }
  }
  if (resolucion.identidadVigente && actual !== resolucion.identidadVigente.valor) {
    anadirMotivo(
      motivos, "identidad_cambiada", key,
      `Un elemento existente de ${resolucion.identidadVigente.rutaLista} no puede cambiar de ${resolucion.identidadVigente.campo}.`,
    );
  }

  return motivos.length
    ? { valid: false, reason: motivos[0].mensaje, motivos }
    : { valid: true, reason: "", motivos: [] };
}

export function assertLiveDataContract(
  key: string,
  valueJson: string,
  currentValues?: LiveDataMap,
) {
  const result = validateLiveDataContract(key, valueJson, currentValues);
  if (!result.valid) throw new Error(`El dato ${key} no es válido: ${result.reason}`);
}

function compareContractKeys(left: string, right: string) {
  const leftSegments = left.split(".");
  const rightSegments = right.split(".");
  for (let index = 0; index < Math.max(leftSegments.length, rightSegments.length); index += 1) {
    const leftSegment = leftSegments[index];
    const rightSegment = rightSegments[index];
    if (leftSegment === rightSegment) continue;
    if (leftSegment === undefined) return -1;
    if (rightSegment === undefined) return 1;
    const leftNumeric = /^\d+$/.test(leftSegment);
    const rightNumeric = /^\d+$/.test(rightSegment);
    if (leftNumeric && rightNumeric) return Number(leftSegment) - Number(rightSegment);
    return leftSegment.localeCompare(rightSegment);
  }
  return 0;
}

export { compareContractKeys };

/** Validate against the effective state and each earlier no-gap append in the batch. */
export function assertLiveDataContracts(
  updates: Array<{ key: string; valueJson: string }>,
  currentValues: LiveDataMap,
) {
  const workingValues: LiveDataMap = { ...currentValues };
  for (const update of [...updates].sort((left, right) => compareContractKeys(left.key, right.key))) {
    assertLiveDataContract(update.key, update.valueJson, workingValues);
    workingValues[update.key] = JSON.parse(update.valueJson) as LiveDataValue;
  }
  return workingValues;
}

/** Conserva sólo datos seguros y valida cada alta después de las anteriores. */
export function selectContractSafeUpdates<T extends { key: string; valueJson: string }>(
  updates: T[], currentValues: LiveDataMap,
  eligible: (update: T, workingValues: LiveDataMap) => boolean,
) {
  const workingValues: LiveDataMap = { ...currentValues };
  const accepted: T[] = [];
  for (const update of [...updates].sort((left, right) => compareContractKeys(left.key, right.key))) {
    if (!eligible(update, workingValues) || !validateLiveDataContract(update.key, update.valueJson, workingValues).valid) continue;
    accepted.push(update);
    workingValues[update.key] = JSON.parse(update.valueJson) as LiveDataValue;
  }
  return accepted;
}

/** Automatic extraction remains path-only, but shares the same central rule. */
export function matchesAutomaticLiveDataContract(
  key: string,
  valueJson: string,
  currentValues?: LiveDataMap,
) {
  return key.includes(".") && validateLiveDataContract(key, valueJson, currentValues).valid;
}
