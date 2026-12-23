/**
 * Posiciones de los 77 edificios sobre la vista aérea 3D
 * (`public/explorador/vista-aerea-3d.jpg`, 1170×666).
 * Coordenadas en porcentaje del ancho/alto de la imagen (x, y),
 * centradas sobre el tejado de cada edificio.
 *
 * Calibración (2026-12-23): el render no es una proyección
 * exacta del DWG —una homografía global deja residuos de ±2–4 %—, así
 * que las posiciones salen de la estructura del plano 2D (columnas y
 * parejas de filas de `lib/masterplan-layout.json`) anclada en los
 * tejados detectados sobre la propia imagen, columna a columna, con
 * corrección manual de los marcadores que quedaban fuera de su tejado.
 *
 * Zonas con menor certeza (verificar antes de dar por buena la tabla):
 * filas del fondo norte (TH-37 a TH-40 y TH-45 interpolados en parte),
 * la fase de la retícula este en las filas centrales (TH-54 a TH-69) y
 * las parejas de filas que se solapan en la vista oblicua (TH-65/66 y
 * TH-68 interpolado; pareja oeste TH-22/23).
 */
export const aerialViewSize = { width: 1170, height: 666 } as const;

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
  "28": { x: 54.2, y: 14.4 },
  "29": { x: 50.5, y: 13.0 },
  "30": { x: 47.3, y: 11.2 },
  "31": { x: 49.8, y: 8.4 },
  "32": { x: 53.7, y: 6.9 },
  "33": { x: 57.2, y: 7.8 },
  "34": { x: 60.6, y: 6.4 },
  "35": { x: 56.6, y: 5.0 },
  "36": { x: 52.5, y: 4.0 },
  "37": { x: 46.5, y: 6.5 },
  "38": { x: 54.8, y: 5.2 },
  "39": { x: 58.8, y: 6.2 },
  "40": { x: 64.2, y: 7.0 },
  "41": { x: 57.3, y: 9.8 },
  "42": { x: 64.1, y: 8.8 },
  "43": { x: 70.8, y: 10.8 },
  "44": { x: 78.4, y: 13.1 },
  "45": { x: 90.3, y: 12.8 },
  "46": { x: 82.8, y: 23.1 },
  "47": { x: 75.3, y: 19.8 },
  "48": { x: 68.1, y: 16.6 },
  "49": { x: 61.3, y: 13.4 },
  "50": { x: 64.7, y: 15.0 },
  "51": { x: 71.7, y: 18.2 },
  "52": { x: 79.0, y: 21.4 },
  "53": { x: 86.0, y: 25.6 },
  "54": { x: 86.5, y: 27.6 },
  "55": { x: 82.4, y: 28.6 },
  "56": { x: 74.9, y: 24.7 },
  "57": { x: 67.7, y: 20.8 },
  "58": { x: 71.2, y: 22.8 },
  "59": { x: 78.6, y: 26.7 },
  "60": { x: 80.7, y: 26.3 },
  "61": { x: 87.5, y: 30.5 },
  "62": { x: 86.8, y: 33.3 },
  "63": { x: 78.9, y: 34.9 },
  "64": { x: 72.1, y: 33.8 },
  "65": { x: 63.2, y: 31.1 },
  "66": { x: 64.0, y: 32.3 },
  "67": { x: 75.5, y: 35.2 },
  "68": { x: 81.5, y: 37.5 },
  "69": { x: 85.3, y: 36.3 },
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
