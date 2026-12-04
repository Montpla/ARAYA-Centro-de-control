# Informe Ejecutivo (.pptx): estructura real

Mapa del Informe Ejecutivo de octubre de 2026 (v8, 33 láminas), sacado con
`comprobar-cargas.yml` → `detalle=informe` (importes ocultos). Es la base para
su lector fijo: cada bloque se reconoce por el **título de la lámina** (primera
forma de texto), no por su número, porque la oficina añade y quita láminas.
Aquí no hay importes ni nombres de contratistas.

Cada lámina de contenido lleva: forma 0 = título, forma 1 = subtítulo, una
forma con la lectura en prosa, el pie «ARAYA · Fideicomiso…» y el número de
página. Las tablas largas vienen partidas en dos tablas con la misma cabecera.

| Lámina (título) | Qué trae | Dónde |
| --- | --- | --- |
| Portada | «Corte de análisis: 31 de octubre de 2026» | forma |
| Resumen Ejecutivo | Avance del conjunto (%), plan reprogramado (%), brechas (pp), materiales vencidos (n de m, por P1/P2/P3), gasto del mes y acumulado vs. programado (% e importes) | formas número + etiqueta |
| Curva S — Plan vs. Ejecutado | Gráfico de líneas: «Plan Operativo» (27 meses, 2025-06 a 2027-08), «Ejecutado Real» (hasta el corte), «Plan reprogramado (conjunto)» (desde el mes anterior al corte). Tabla «Serie / mes anterior / mes / Var.» con Plan original, Plan reprogramado, Real conjunto, Urbanismo real, Edificios real | gráfico + tabla |
| Urbanismo — Avance por Capítulo | Gráfico de barras: «% real (fecha)» y «% esperado al corte» para 9 capítulos (Obras exteriores, Elementos urbanos, Paisajismo, Vialidad, Instalaciones de gas, Infraestructura eléctrica, Sistemas especiales, Hidrosanitarias, Movimiento de tierra) | gráfico |
| Cronograma de Urbanismo | «Urbanismo: x% real · n de m frentes atrasados · meta fecha». Tabla «Frente atrasado / % real vs. esperado / Fin reprogramado». Gráfico «% avance» por los mismos 9 capítulos | forma + tabla + gráfico |
| Urbanismo — Avance Físico por Calle | Gráficos «Avance promedio por actividad (%)» (19 actividades) y «Avance ponderado por calle (%)» (10 calles); el subtítulo lleva su propia fecha de corte | 2 gráficos |
| Urbanismo — Flujo: Presupuestado vs. Real | Gráfico en RD$ millones: Presupuestado, Real y Reprogramado por mes | gráfico (importes) |
| Edificios — Avance por Edificio (Cubicación NºN) | Gráfico «Cubicación NºN (% acumulado)» con 26 edificios (E1…E18, E70…E77) | gráfico |
| Edificios — Avance por Capítulo (Cubicación NºN) | Gráfico: «Ejecutado — Cubicación NºN» y «Programado a <mes> (Plan Operativo)» para 9 capítulos | gráfico |
| Edificios — Avance por Edificio y Capítulo | Matriz edificio × 9 capítulos en %, partida en dos tablas de 13 filas | 2 tablas |
| Edificios — Avance por Terrazas | Gráfico: mes anterior y mes para 5 terrazas | gráfico |
| Edificios — Avance por Proyecto (86 partidas) | Gráfico: Programado inicial, Programado ajustado y Real para P1, P2, P3 y General | gráfico |
| Edificios — Partidas en Ruta Crítica | Tabla «Proyecto · Partida / Avance / Inicio plan / Fin plan / Situación», en dos tablas | 2 tablas |
| Edificios — Materiales con Orden Vencida | Subtítulo «n de m materiales…». Tabla «Proyecto · Partida / Entrega (sem.) / Fecha límite / Días vencido», en dos tablas | forma + 2 tablas |
| Edificios — Flujo de Obra: Presupuestado vs. Real | Igual que el flujo de urbanismo | gráfico (importes) |
| Flujo del Conjunto — Requerimiento vs. Real | Tarjetas de importes, tabla de anticipos acumulados, gráfico Presupuestado/Real por mes | formas + tabla + gráfico (importes) |
| Requerimientos de Flujo — <meses> | Tarjetas de importes requeridos y gráfico Urbanismo/Edificios/Total por mes | formas + gráfico (importes) |
| Retenciones por Contratista | Tabla «Contratista / Ret. laboral / Fiel cumpl. / Total» con fila TOTAL, en dos tablas | 2 tablas (importes) |
| Seguridad y Salud en el Trabajo — Resumen | Subtítulo con las semanas del mes. Tarjetas: accidentes, personal (última semana), horas-hombre del mes, reportes de observación, «n reuniones · n inspecciones», acciones correctivas en proceso | formas número + etiqueta |
| Alternativas para Recuperar Plazo, Plan de Acción Recomendado, Conclusiones y Riesgos Clave | Prosa | formas |
| Registro fotográfico (11 láminas) | Sólo título y pie con la fecha | formas |

## Qué publicó en producción (nombres de clave)

- Julio (rev 41–82): `projectSnapshot.{declaredCutoff,overallProgress,plannedProgress,deviationDays,deviationPoints}`,
  `constructionDisciplines`, `safetyFindings`, `safetyMetrics`, `structuralDelay`,
  `urbanismAreas.N.progress`, `urbanismReportAreas`, `buildings.N.progress`×12.
- Octubre v5 (rev 111–122): `projectSnapshot.{declaredCutoff,overallProgress,plannedProgress,urbanismProgress,activeBuildingsProgress,cubicacionesMeasured}`,
  `urbanismReportAreas.N.progress`×9, `constructionDisciplines.N.progress`×9,
  `reprogrammedFlowMonths.N.{currentDop,originalDop}`, `monthlyPlan.N.actual`×2,
  `monthlyPlan.N.reprogrammed`×12 y una sección descubierta.
- Octubre v8 (rev 139–141): cuatro secciones descubiertas («Retenciones…»,
  «Seguridad y Salud en el Trabajo — Resumen», «Seguridad mensual · 2026-10»)
  y `projectSnapshot.{currency,deviationPoints,lastUpdated}`.

La lectura directa del .pptx (`lib/ingestion.ts`) saca la matriz edificio ×
capítulo, las tarjetas de Seguridad, las ventas y la Curva S
(`lib/pptx-curva-s.ts`); el resto lo completaba la lectura con IA y desde el
04/12/2026 lo lee el lector fijo (`lib/executive-report.ts`), sin IA. Recordatorio de precedencia
(`reglas-de-prioridad.md`): el ejecutado de la curva y el avance global mandan
del Excel de la curva; edificios, oficios y urbanismo, de la cubicación. El
informe sólo los fija cuando esos archivos no existen para el mes.
