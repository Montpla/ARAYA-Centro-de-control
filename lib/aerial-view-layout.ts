/**
 * Posiciones de los 77 edificios sobre la vista aérea 3D
 * (`public/explorador/vista-aerea-3d.jpg`, 1170×666).
 * Coordenadas en porcentaje del ancho/alto de la imagen (x, y),
 * centradas sobre la losa blanca de cada edificio.
 *
 * Tercera pasada (2026-12-23, referencia del dueño): cada edificio
 * tiene exactamente UNA losa rectangular blanca y brillante —la
 * cubierta de la terraza superior— y el número TH debe ir sobre esa
 * losa. Las pasadas anteriores centraban la etiqueta «sobre el
 * tejado» en general y por eso muchas caían desplazadas sobre la
 * terraza gris o sobre el edificio vecino (p. ej. TH-27 sobre TH-22,
 * TH-54 junto a la calle del este, y toda la banda TH-13 a TH-21
 * corrida un edificio hacia el suroeste).
 *
 * Método: segmentación de las zonas más luminosas y menos saturadas
 * de la imagen (las losas son lo más blanco del render), limpieza de
 * ruido (calles, plaza, cubierta del edificio de acceso, piscinas) y
 * asignación número↔losa cruzando cada componente con el esqueleto
 * del plano 2D (`lib/masterplan-layout.json`): filas de norte a sur,
 * columnas de oeste a este y numeración en serpiente de cada pareja.
 * Cada posición es el centro de masas de la losa (en unas pocas, la
 * unión de sus fragmentos cuando una palmera o la caseta la parte).
 * La correspondencia se verificó edificio a edificio sobre capturas
 * ampliadas por zonas y por interpolación de columnas entre filas
 * ya seguras.
 *
 * Certeza: 68 losas salen limpias de la segmentación. Quedan con
 * menos certeza, por sombra o vegetación encima: TH-32, TH-37,
 * TH-38 y TH-39 (losas sombreadas; posición medida con umbral local
 * adaptativo y encajada en su retícula), TH-41 (misma situación en
 * la fila norte), TH-51 (losa pequeña, parcialmente sombreada),
 * TH-69 (losa tapada en parte por los árboles del lindero este; la
 * posición encaja en la deriva de su columna) y TH-71 (losa más
 * oscura que las demás, V medio 0,86 frente a 0,92–0,95 habitual).
 * TH-7 va sobre la unión de los fragmentos visibles de su losa,
 * partida por las palmeras.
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
  "1": { x: 13.04, y: 60.04 },
  "2": { x: 19.81, y: 63.57 },
  "3": { x: 27.00, y: 67.21 },
  "4": { x: 30.48, y: 59.77 },
  "5": { x: 23.47, y: 56.43 },
  "6": { x: 16.86, y: 53.28 },
  "7": { x: 22.33, y: 45.38 },
  "8": { x: 30.64, y: 47.96 },
  "9": { x: 35.45, y: 50.58 },
  "10": { x: 38.84, y: 44.70 },
  "11": { x: 32.51, y: 42.12 },
  "12": { x: 25.68, y: 40.55 },
  "13": { x: 30.98, y: 33.15 },
  "14": { x: 36.70, y: 35.33 },
  "15": { x: 42.77, y: 37.68 },
  "16": { x: 45.54, y: 32.77 },
  "17": { x: 39.62, y: 30.73 },
  "18": { x: 34.10, y: 28.66 },
  "19": { x: 37.77, y: 23.24 },
  "20": { x: 43.22, y: 25.09 },
  "21": { x: 48.84, y: 26.95 },
  "22": { x: 51.01, y: 23.01 },
  "23": { x: 45.63, y: 21.29 },
  "24": { x: 40.43, y: 19.64 },
  "25": { x: 43.51, y: 15.10 },
  "26": { x: 48.57, y: 16.68 },
  "27": { x: 53.70, y: 18.29 },
  "28": { x: 55.58, y: 14.93 },
  "29": { x: 50.58, y: 13.48 },
  "30": { x: 45.71, y: 12.10 },
  "31": { x: 48.16, y: 8.27 },
  "32": { x: 52.95, y: 9.53 },
  "33": { x: 57.81, y: 10.91 },
  "34": { x: 59.41, y: 8.10 },
  "35": { x: 54.69, y: 6.89 },
  "36": { x: 50.14, y: 5.72 },
  "37": { x: 51.11, y: 1.85 },
  "38": { x: 55.59, y: 3.24 },
  "39": { x: 59.24, y: 4.31 },
  "40": { x: 64.65, y: 5.50 },
  "41": { x: 69.44, y: 6.08 },
  "42": { x: 74.58, y: 7.31 },
  "43": { x: 78.90, y: 8.61 },
  "44": { x: 84.49, y: 9.94 },
  "45": { x: 89.49, y: 11.13 },
  "46": { x: 86.81, y: 14.70 },
  "47": { x: 81.19, y: 13.34 },
  "48": { x: 75.92, y: 11.86 },
  "49": { x: 70.70, y: 10.52 },
  "50": { x: 69.47, y: 13.48 },
  "51": { x: 74.38, y: 14.85 },
  "52": { x: 80.02, y: 16.29 },
  "53": { x: 86.17, y: 18.01 },
  "54": { x: 85.17, y: 22.73 },
  "55": { x: 79.11, y: 21.00 },
  "56": { x: 73.33, y: 19.35 },
  "57": { x: 67.72, y: 17.72 },
  "58": { x: 66.28, y: 21.26 },
  "59": { x: 72.10, y: 22.99 },
  "60": { x: 78.07, y: 24.85 },
  "61": { x: 84.39, y: 26.74 },
  "62": { x: 83.19, y: 32.42 },
  "63": { x: 76.49, y: 30.34 },
  "64": { x: 70.26, y: 28.42 },
  "65": { x: 64.15, y: 26.37 },
  "66": { x: 62.43, y: 30.60 },
  "67": { x: 68.76, y: 32.81 },
  "68": { x: 74.59, y: 34.74 },
  "69": { x: 82.24, y: 37.17 },
  "70": { x: 69.45, y: 40.30 },
  "71": { x: 60.72, y: 40.25 },
  "72": { x: 60.53, y: 43.21 },
  "73": { x: 67.50, y: 45.81 },
  "74": { x: 65.14, y: 54.13 },
  "75": { x: 57.63, y: 51.09 },
  "76": { x: 54.94, y: 57.79 },
  "77": { x: 63.67, y: 61.28 },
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
