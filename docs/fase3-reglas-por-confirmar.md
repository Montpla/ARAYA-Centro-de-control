# Fase 3 — Clasificación por huella de contenido: reglas por confirmar

La Fase 3 hace que la ficha de cada archivo, la prioridad entre fuentes y
los lectores fijos se decidan por el **contenido** (las anclas que cada
lector ya reconocía: cabeceras de partida de la cubicación, fila
«Reprogramada» con sus pesos, «Plan operativo» + «Ejecutado real»,
cabecera Mes + columnas real del flujo, título + periodo de Seguridad,
texto «Informe Ejecutivo» + bloques, `script#gantt-data`, namespace MSPDI
de Project), no por el nombre. El nombre queda como *fallback* cuando no
hay señal fuerte y para lo ya publicado sin huella guardada.

Los rangos de prioridad **no cambian**: cubicación 40 > avance 30 >
Project 20 > informe 10; ejecutado de la curva 50 para el Excel de la
curva; planificación y flujo 40 frente a 10 del informe; la cubicación
nunca fija el ejecutado. Cada dato lleva la etiqueta del tipo del que
salió, así que en un archivo multipropósito cada clave tiene la prioridad
de su tipo.

Lo que sigue son dudas de negocio que la Fase 3 **no** ha resuelto: se
mantiene el comportamiento actual donde era dudoso. Hace falta la decisión
de Enrique en cada una.

## 1. Excel maestro en el avance físico (rango 0)

El Excel maestro («Plan operativo» + «Ejecutado real») publica
`monthlyPlan.N.planned` y `monthlyPlan.N.actual`, pero en el avance
físico su rango sigue siendo **0**, como hasta ahora: el ejecutado lo
manda el Excel de la curva (50) y cualquier otro documento con regla lo
pisa para el mismo mes. ¿Debe el maestro tener rango propio en el
ejecutado (p. ej. por debajo de la curva y por encima del informe)?

## 2. «Plan operativo» = Excel maestro

La huella del maestro es la pareja de filas «Plan operativo» /
«Ejecutado real». Hasta ahora la prioridad de `planned` también aceptaba
el nombre «plan operativo» en cualquier `.xlsx`. Con huella fuerte manda
el contenido; sin ella, el nombre sigue valiendo. ¿Es «Plan operativo»
siempre el Excel maestro, o puede venir en otro libro con otro alcance?

## 3. Cualquier `.xml` / `.pptx` (fallback por extensión)

Sin huella fuerte se mantiene el comportamiento actual: cualquier `.xml`
tiene rango 20 de Project y cualquier `.pptx` rango 10 de informe,
aunque no sean ni lo uno ni lo otro (una plantilla XML de clave y valor,
una presentación de comité). ¿Se retira ese fallback por extensión y se
deja rango 0 a lo que no se reconoce por contenido ni por nombre de tipo?

## 4. Informe Ejecutivo en PDF frente a `.pptx`

El `.pptx` se reconoce por su texto y bloques. Un PDF con «Informe
Ejecutivo» + «Resumen ejecutivo» (o «avance físico del conjunto») ahora
también da señal fuerte: misma ficha y rango 10 aunque se renombre, y lo
sigue leyendo la IA. ¿Mismo trato para el PDF que para el `.pptx`, o el
PDF del informe debe mandar menos (es una copia, no el original)?

## 5. Avance de edificios/urbanismo sin ficha

La tabla genérica «edificio + avance» y la matriz edificio × oficio son
señal **débil**: esa misma forma aparece en la cubicación y en el
informe, así que no basta para dar rango 30 a un archivo renombrado. El
Excel de avance sigue dependiendo del nombre («Avance edificio…») y no
tiene ficha cerrada. ¿Qué ancla distingue el Excel de avance de una
tabla suelta de la cubicación o del informe? ¿Y qué claves puede
publicar (su ficha)?

## 6. Bloques sueltos dentro de una presentación

Una lámina de Seguridad, las frases de ventas o el gráfico de Curva S
dentro de un `.pptx` son señal débil de Informe Ejecutivo: no convierten
el archivo entero en el informe. Si una presentación trae sólo eso (sin
el texto «Informe Ejecutivo»), sigue sin ficha por contenido y manda el
nombre. ¿Debe un informe de ventas suelto tener ficha propia? Ojo: hoy
la ficha del informe no incluye `juneReport.collections.*`, así que
darle esa ficha a ventas recortaría la cobranza.

## 7. Complemento de IA en archivos multipropósito

Los datos que completa la IA no llevan etiqueta de tipo: heredan la unión
fuerte del archivo (la prioridad más alta de sus tipos). En un archivo
cubicación + informe, un dato de edificios completado por IA entra con
rango 40 aunque viniera de la parte del informe. ¿Se prefiere que el
complemento sin etiqueta caiga al nombre (rango menor) en vez de heredar
la unión?

## 8. Tipo no reconocido: aviso y sin restricción

Sin señal fuerte y sin ficha por nombre, el archivo publica sin
restricción de ficha y con el aviso «Tipo no reconocido por contenido ni
por nombre» (sólo si trae datos). Es el comportamiento de siempre para
actas y documentos nuevos, ahora visible. ¿Se mantiene, o un tipo no
reconocido debe esperar revisión antes de publicar avance físico?

## 9. Migración 0033 (renumeración al integrar)

La huella se guarda en `uploaded_files.detected_profiles_json`
(migración `0033_perfiles_detectados`). Otro frente usa la **0032** para
`auto_publish`; al integrar ambos frentes puede haber que renumerar esta
migración (y su entrada del diario y su snapshot) para que queden en
orden. La columna es aditiva con valor vacío: el histórico queda sin
perfiles y la prioridad cae al nombre, como hasta ahora. No se ha hecho
ningún relleno retroactivo de huellas: un archivo antiguo sólo gana
huella cuando se reprocesa.

## 10. Seguridad: periodo del nombre distinto

Si el nombre dice otra semana que el documento, ya no se rechaza el
reporte: manda el documento y queda un aviso visible. ¿Correcto, o una
diferencia de semana en el nombre debe seguir parando la publicación?
