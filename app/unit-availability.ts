// Disponibilidad comercial de las viviendas de ARAYA: qué apartamentos
// están disponibles para la venta. Es una capa añadida sobre el plano y
// el explorador visual; no forma parte del modelo vivo de obra ni lo
// modifica. Solo recoge el estado (disponible o no), sin precios.
//
// Fuente: informe «INVENTARIO FIDEICOMISO ARAYA» de Pipedrive, facilitado
// por el dueño y consultado el 23/12/2026 (el informe se actualiza cada
// hora). Para actualizar el inventario basta con sustituir la lista
// AVAILABLE_UNIT_CODES por la del informe vigente: es el único sitio del
// código donde vive este dato. Toda vivienda que no esté en la lista se
// considera no disponible.
//
// Los códigos son «edificio-apartamento», los mismos de Unit.code.

const AVAILABLE_UNIT_CODES: readonly string[] = [
  // Fase I
  "3-101",
  "6-302",
  "7-301",
  "9-301",
  "70-301",
  // Fase II · Garden (planta 1)
  "27-102",
  "30-101",
  "54-101",
  "54-102",
  "57-102",
  "60-101",
  "69-102",
  // Fase II · Balcony Flex (planta 2)
  "21-202",
  "22-201",
  "24-202",
  "27-201",
  "27-202",
  "28-201",
  "30-202",
  "54-201",
  "55-202",
  "57-201",
  "57-202",
  "60-201",
  "61-202",
  "62-201",
  "62-202",
  "69-202",
  // Fase II · Sunset (planta 3)
  "27-301",
  "63-302",
];

const AVAILABLE_SET: ReadonlySet<string> = new Set(AVAILABLE_UNIT_CODES);

/** Total de viviendas disponibles en la promoción. */
export const AVAILABLE_UNIT_COUNT = AVAILABLE_UNIT_CODES.length;

/** ¿Está disponible la vivienda de código «edificio-apartamento»? */
export function isUnitAvailable(unitCode: string): boolean {
  return AVAILABLE_SET.has(unitCode);
}

/** Cuántas viviendas disponibles hay entre los códigos dados. */
export function countAvailableUnits(unitCodes: readonly string[]): number {
  return unitCodes.reduce((total, code) => total + (AVAILABLE_SET.has(code) ? 1 : 0), 0);
}
