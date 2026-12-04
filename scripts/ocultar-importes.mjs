// Oculta los importes de un texto que va a acabar en el registro de GitHub
// Actions (norma del proyecto: nunca importes en logs). Se conservan los
// porcentajes, las fechas y los recuentos pequeños; todo lo demás es «#».
// En un contexto de dinero (la línea, la columna o la forma vecina hablan de
// montos) se ocultan todos los números que no sean porcentajes o fechas.

export const DINERO = /(RD\$|US\$|\$|\bDOP\b|\bUSD\b|\bEUR\b|€|millon|\bMM\b|\bM\b|monto|importe|cost[oe]|presupuest|pagad|pago|factur|saldo|precio|venta|vendid|ingreso|egreso|flujo|retenci|anticipo|cubicad|contrat|valor|inversi|desembols|financ|deuda|cr[eé]dito|caja|banco)/i;

const FECHA = /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b(?:19|20)\d{2}-\d{2}(?:-\d{2})?\b/g;
const NUMERO = /\d[\d.,]*\d|\d/g;

export function ocultarImportes(valor, contextoDinero = false) {
  const texto = String(valor ?? "");
  const dinero = contextoDinero || DINERO.test(texto);
  const fechas = [];
  const protegido = texto.replace(FECHA, (fecha) => {
    fechas.push(fecha);
    return `\u0000${fechas.length - 1}\u0000`;
  });
  const oculto = protegido.replace(NUMERO, (numero, posicion, entero) => {
    if (entero[posicion - 1] === "\u0000" || entero[posicion + numero.length] === "\u0000") return numero;
    if (/^\s*%/.test(entero.slice(posicion + numero.length))) return numero;
    if (dinero) return "#";
    if (/^(?:19|20)\d{2}$/.test(numero)) return numero;
    return /^\d{1,2}$|^100$/.test(numero) ? numero : "#";
  });
  return oculto.replace(/\u0000(\d+)\u0000/g, (_, indice) => fechas[Number(indice)]);
}
