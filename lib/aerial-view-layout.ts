/**
 * Posiciones de los 77 edificios sobre la vista aérea 3D
 * (`public/explorador/vista-aerea-3d.jpg`, 1170×666).
 * Coordenadas en porcentaje del ancho/alto de la imagen (x, y),
 * centradas sobre el tejado de cada edificio.
 *
 * Calibración inicial (2026-12-23): el render no es una proyección
 * exacta del DWG —una homografía global deja residuos de ±2–4 %—, así
 * que las posiciones salen de la estructura del plano 2D (columnas y
 * parejas de filas de `lib/masterplan-layout.json`) anclada en los
 * tejados detectados sobre la propia imagen, columna a columna.
 *
 * Recalibración del fondo (2026-12-23, segunda pasada): en la primera
 * pasada la mitad del fondo quedó mal —las etiquetas de la fila norte
 * y de la retícula este caían sobre tejados vecinos, sobre la piscina
 * o fuera de su edificio, y se pisaban entre sí—. Se ha medido de
 * nuevo, tejado a tejado sobre recortes ampliados de la imagen, la
 * fila norte (TH-37 a TH-45), las tres parejas de la retícula este
 * (TH-46 a TH-69) y, por error evidente de la misma zona, las filas
 * traseras del bloque oeste (TH-28 a TH-36, que iban desplazadas una
 * fila hacia el norte: la etiqueta de TH-36 caía en el tejado de
 * TH-37 y la de TH-37 quedaba entre los árboles). Cada número se
 * asignó cruzando la posición del tejado con el esqueleto del plano
 * 2D (`lib/masterplan-layout.json`): orden de filas de norte a sur,
 * de columnas de oeste a este y la numeración en serpiente de cada
 * pareja de filas. El frente y el centro (TH-01 a TH-27 y TH-70 a
 * TH-77) no se han movido.
 *
 * Certeza: la fila norte y la pareja A del este se midieron por
 * duplicado con acuerdo de hasta 0,6 %. En las parejas B y C del este
 * la dispersión entre mediciones llega a ±1 % (palmeras y losas
 * dobles); la correspondencia número↔tejado se comprobó visualmente
 * fila a fila sobre las capturas de la propia vista. Los menos
 * seguros son TH-62 y TH-69, la columna del borde este: su losa se
 * tapa en parte con las copas de los árboles del lindero.
 *
 * Pareja justa: TH-53 y TH-54 son vecinos diagonales y sus tejados
 * casi se tocan en el render; sus etiquetas van desplazadas a lo
 * largo del eje de su propio tejado (TH-53 hacia el noroeste y
 * TH-54 hacia el sureste) para no pisarse, sin salir de su losa.
 */
export const aerialViewSize = { width: 1170, height: 666 } as const;

/**
 * Escala de la etiqueta según la profundidad. En la vista oblicua los
 * tejados del fondo se ven más pequeños y más juntos que los del
 * frente, así que la etiqueta se reduce con la distancia (y pequeña
 * = fondo) para caber sobre su tejado sin pisar a las vecinas: 1 es
 * el tamaño completo del frente y la fila norte queda en ≈0,54. La
 * rotación no cambia: la etiqueta sigue el eje de su tejado
 * (`aerialViewAngles`).
 */
export function aerialViewDepthScale(y: number): number {
  return Math.min(1, Math.max(0.52, 0.52 + y * 0.0107));
}

export const aerialViewCoordinates: Record<string, { x: number; y: number }> = {
  "1": { x: 12.0, y: 62.5 },
  "2": { x: 19.2, y: 65.1 },
  "3": { x: 27.0, y: 69.2 },
  "4": { x: 31.0, y: 60.6 },
  "5": { x: 23.3, y: 57.3 },
  "6": { x: 15.7, y: 56.2 },
  "7": { x: 22.4, y: 49.5 },
  "8": { x: 29.5, y: 51.8 },
  "9": { x: 36.4, y: 54.2 },
  "10": { x: 38.5, y: 46.5 },
  "11": { x: 32.2, y: 42.7 },
  "12": { x: 25.7, y: 42.2 },
  "13": { x: 25.2, y: 37.8 },
  "14": { x: 31.9, y: 37.6 },
  "15": { x: 37.4, y: 34.9 },
  "16": { x: 39.2, y: 30.5 },
  "17": { x: 34.2, y: 30.9 },
  "18": { x: 29.3, y: 31.3 },
  "19": { x: 33.1, y: 26.1 },
  "20": { x: 38.1, y: 25.9 },
  "21": { x: 43.1, y: 25.4 },
  "22": { x: 49.9, y: 20.7 },
  "23": { x: 44.5, y: 20.9 },
  "24": { x: 39.7, y: 21.2 },
  "25": { x: 44.6, y: 15.7 },
  "26": { x: 48.0, y: 17.4 },
  "27": { x: 51.4, y: 19.1 },
  "28": { x: 55.5, y: 14.7 },
  "29": { x: 50.8, y: 13.8 },
  "30": { x: 45.7, y: 12.9 },
  "31": { x: 47.6, y: 8.6 },
  "32": { x: 53.1, y: 9.1 },
  "33": { x: 58.0, y: 10.9 },
  "34": { x: 59.7, y: 7.8 },
  "35": { x: 54.7, y: 6.8 },
  "36": { x: 49.8, y: 5.8 },
  "37": { x: 52.1, y: 1.8 },
  "38": { x: 56.9, y: 2.9 },
  "39": { x: 60.2, y: 4.3 },
  "40": { x: 65.2, y: 5.2 },
  "41": { x: 69.9, y: 6.0 },
  "42": { x: 74.6, y: 7.3 },
  "43": { x: 79.9, y: 8.4 },
  "44": { x: 84.3, y: 9.5 },
  "45": { x: 90.1, y: 11.0 },
  "46": { x: 86.8, y: 14.4 },
  "47": { x: 81.2, y: 12.9 },
  "48": { x: 75.7, y: 11.8 },
  "49": { x: 70.8, y: 10.5 },
  "50": { x: 69.6, y: 13.3 },
  "51": { x: 74.4, y: 14.5 },
  "52": { x: 80.3, y: 15.9 },
  "53": { x: 84.2, y: 17.2 },
  "54": { x: 88.0, y: 19.7 },
  "55": { x: 79.9, y: 19.3 },
  "56": { x: 72.8, y: 19.3 },
  "57": { x: 67.1, y: 18.8 },
  "58": { x: 66.7, y: 22.3 },
  "59": { x: 73.1, y: 23.0 },
  "60": { x: 79.9, y: 22.3 },
  "61": { x: 86.1, y: 22.8 },
  "62": { x: 84.2, y: 26.5 },
  "63": { x: 77.6, y: 26.8 },
  "64": { x: 70.1, y: 27.7 },
  "65": { x: 63.7, y: 26.5 },
  "66": { x: 63.1, y: 30.4 },
  "67": { x: 69.8, y: 32.0 },
  "68": { x: 77.4, y: 30.4 },
  "69": { x: 84.1, y: 31.9 },
  "70": { x: 68.5, y: 46.3 },
  "71": { x: 61.4, y: 43.0 },
  "72": { x: 59.8, y: 47.8 },
  "73": { x: 67.5, y: 50.7 },
  "74": { x: 65.2, y: 55.6 },
  "75": { x: 56.7, y: 52.7 },
  "76": { x: 56.2, y: 56.9 },
  "77": { x: 64.2, y: 60.0 },
};

/**
 * Ángulo del eje largo de cada tejado en la imagen aérea, en grados
 * (positivo = la etiqueta baja de izquierda a derecha, el sentido de
 * `rotate()` en CSS). La etiqueta de cada marcador se gira este ángulo
 * para ir en el mismo sentido que su tejado y no pisarse con las de
 * las filas vecinas.
 *
 * Medición (2026-12-23): tensor de estructura de los gradientes en la
 * ventana de cada tejado (la dirección dominante de borde da el eje
 * corto; el largo es esa dirección + 90°). El método se validó contra
 * ajustes directos de los bordes de la losa en cinco tejados repartidos
 * por la imagen (TH-03, TH-05, TH-15, TH-70 y TH-71), que dejaron un
 * sesgo medio de −1,5°, ya corregido en la tabla. Cada valor es la
 * mediana del propio edificio y sus cuatro vecinos más próximos (el
 * campo de ángulos de una misma retícula bajo una misma cámara varía
 * de forma suave), redondeada a 0,5°. Resultado: entre 3° y 10,5°
 * según la zona —más inclinado al este y al frente, más plano al
 * fondo—, con una precisión estimada de ±2–3°, por debajo de lo que se
 * aprecia en una etiqueta de este tamaño.
 */
export const aerialViewAngles: Record<string, number> = {
  "1": 5.5, "2": 5.5, "3": 5.5, "4": 6.0, "5": 5.5, "6": 5.5,
  "7": 5.5, "8": 6.0, "9": 6.5, "10": 6.0, "11": 4.5, "12": 4.0,
  "13": 3.5, "14": 3.5, "15": 5.0, "16": 5.5, "17": 5.0, "18": 3.0,
  "19": 4.0, "20": 5.5, "21": 5.5, "22": 4.5, "23": 5.0, "24": 5.0,
  "25": 4.5, "26": 4.5, "27": 4.5, "28": 5.0, "29": 4.5, "30": 4.0,
  "31": 4.0, "32": 4.5, "33": 5.5, "34": 5.5, "35": 5.0, "36": 4.0,
  "37": 3.5, "38": 4.5, "39": 5.5, "40": 5.5, "41": 5.5, "42": 5.5,
  "43": 4.5, "44": 5.0, "45": 7.0, "46": 7.0, "47": 6.0, "48": 4.5,
  "49": 6.5, "50": 5.0, "51": 5.0, "52": 7.0, "53": 7.5, "54": 8.5,
  "55": 7.0, "56": 6.5, "57": 5.5, "58": 5.5, "59": 7.0, "60": 7.0,
  "61": 8.5, "62": 9.0, "63": 8.0, "64": 7.5, "65": 6.5, "66": 7.5,
  "67": 7.0, "68": 8.5, "69": 9.0, "70": 8.5, "71": 8.5, "72": 8.5,
  "73": 8.5, "74": 10.5, "75": 10.5, "76": 10.5, "77": 10.5
};
