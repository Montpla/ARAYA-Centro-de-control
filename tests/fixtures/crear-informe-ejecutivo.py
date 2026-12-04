#!/usr/bin/env python3
"""Genera tests/fixtures/informe-ejecutivo.pptx: un Informe Ejecutivo de prueba
con la misma estructura que el real (.github/claude/informe-ejecutivo-estructura.md)
y TODAS las cifras inventadas. No contiene datos de la obra ni de contratistas."""
import zipfile

def forma(*parrafos):
    return "<p:sp><p:txBody>" + "".join(f"<a:p><a:r><a:t>{p}</a:t></a:r></a:p>" for p in parrafos) + "</p:txBody></p:sp>"

def tabla(filas):
    cuerpo = "".join("<a:tr h=\"1\">" + "".join(f"<a:tc><a:txBody><a:p><a:r><a:t>{c}</a:t></a:r></a:p></a:txBody></a:tc>" for c in fila) + "</a:tr>" for fila in filas)
    return f"<p:graphicFrame><a:graphic><a:graphicData><a:tbl>{cuerpo}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"

def lamina(*piezas):
    return '<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>' + "".join(piezas) + "</p:spTree></p:cSld></p:sld>"

def serie(nombre, cats, vals):
    cat = "".join(f'<c:pt idx="{i}"><c:v>{c}</c:v></c:pt>' for i, c in enumerate(cats))
    val = "".join(f'<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>' for i, v in enumerate(vals))
    return f'<c:ser><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>{nombre}</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache>{cat}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>{val}</c:numCache></c:numRef></c:val></c:ser>'

def grafico(series, titulo="", tipo="bar"):
    t = f"<c:title><c:tx><c:rich><a:p><a:r><a:t>{titulo}</a:t></a:r></a:p></c:rich></c:tx></c:title>" if titulo else ""
    return f'<?xml version="1.0"?><c:chartSpace xmlns:c="c" xmlns:a="a"><c:chart>{t}<c:plotArea><c:{tipo}Chart>' + "".join(series) + f"</c:{tipo}Chart></c:plotArea></c:chart></c:chartSpace>"

PIE = "ARAYA · Informe de prueba"
MESES = [f"{2025 + (5 + i) // 12}-{(5 + i) % 12 + 1:02d}" for i in range(27)]
PLAN = [round(100 * i / 26, 2) for i in range(27)]
REAL = [round(1.5 * i, 2) for i in range(17)]            # hasta 2026-10: 24.0
REPROG = [22.0, 30.5] + [round(30.5 + (100 - 30.5) * i / 10, 2) for i in range(1, 11)]
URB = ["Obras exteriores", "Elementos urbanos", "Paisajismo", "Vialidad", "Instalaciones de gas", "Infraestructura eléctrica", "Sistemas especiales", "Hidrosanitarias", "Movimiento de tierra"]
URB_REAL = [0, 12.5, 4, 18.2, 6.1, 11, 21.3, 44.4, 88.8]
URB_ESP = [0, 10, 0, 5, 20, 15, 16, 80, 100]
CAP = ["Misceláneos", "Pintura", "Carpintería", "Revestimientos", "Herrería", "Albañilería", "Instalaciones", "Superestructura", "Infraestructura"]
CAP_EJE = [3.3, 22.2, 1.5, 17.7, 9.9, 44.4, 19.1, 71.2, 90.5]
CAP_PRO = [40, 41, 42, 60, 61, 70, 65, 80, 100]
EDIF = [f"E{n}" for n in list(range(1, 19)) + list(range(70, 78))]
CAB = ["Edif.", "Infraest.", "Superest.", "Instal.", "Albañ.", "Herrería", "Revest.", "Carpint.", "Pintura", "Misceláneos"]
MATRIZ = [[e] + [f"{(i * 7 + j * 11) % 101}%" for j in range(9)] for i, e in enumerate(EDIF)]
MATERIALES = [[f"P{1 + i % 3} Material {i + 1}", str(2 + i % 4), f"2026-09-{10 + i:02d}", str(40 - i)] for i in range(7)]
RETENCIONES = [["Contratista Uno SRL", "1,000.50", "500.25", "1,500.75"], ["Contratista Dos", "2,000", "—", "2,000"], ["Contratista Tres SRL", "—", "750", "750"]]

laminas = [
    (lamina(forma("INFORME EJECUTIVO"), forma("Informe de obra del mes de Octubre"), forma("Corte de análisis: 31 de octubre de 2026")), []),
    (lamina(forma("Resumen Ejecutivo"), forma("Estado consolidado del conjunto al corte 31/10/2026"), forma("24.00%"), forma("Avance físico del conjunto (curva)"), forma("vs 30.50% reprog."),
            forma("7"), forma("Materiales con fecha límite de orden vencida"), forma("de 20 (P1: 3 · P2: 2 · P3: 2)"), forma(PIE), forma("2")), []),
    (lamina(forma("Curva S — Plan vs. Ejecutado"), forma("Avance físico acumulado del conjunto"), forma(PIE), forma("3"),
            tabla([["Serie", "Sep-26", "Oct-26", "Var."], ["Plan original", "57.7%", "61.5%", "+3.8"], ["Plan reprogramado", "22.0%", "30.5%", "+8.5"],
                   ["Real conjunto", "22.5%", "24.0%", "+1.5"], ["Urbanismo real", "19.0%", "21.4%", "+2.4"], ["Edificios real", "23.9%", "25.2%", "+1.3"]])),
     [grafico([serie("Plan Operativo", MESES, PLAN), serie("Ejecutado Real", MESES, REAL), serie("Plan reprogramado (conjunto)", MESES[15:], REPROG)], "% acumulado", "line")]),
    (lamina(forma("Urbanismo — Avance por Capítulo"), forma("% real al 31/10/2026 vs. % esperado al corte"), forma(PIE), forma("4")),
     [grafico([serie("% real (31/10)", URB, URB_REAL), serie("% esperado al corte (fechas base Project)", URB, URB_ESP)])]),
    (lamina(forma("Cronograma de Urbanismo"), forma("Urbanismo: 21.4% real · 2 de 9 frentes atrasados · meta 24-agost-2027 (corte 31/10)"), forma(PIE), forma("5"),
            tabla([["Frente atrasado", "% real vs. esperado", "Fin reprogramado"], ["Hidrosanitarias — Agua Potable", "30% vs. 100%", "2026-12-04"], ["Instalaciones de Gas", "6% vs. 20%", "2027-04-16"]])),
     [grafico([serie("% avance", [u.upper() for u in URB], URB_REAL)])]),
    (lamina(forma("Urbanismo — Avance Físico por Calle"), forma("Planilla de avance en obra por calle y actividad (corte 13/10/2026)"), forma(PIE), forma("6")),
     [grafico([serie("% avance", ["Actividad A", "Actividad B"], [10, 20])], "Avance promedio por actividad (%)"),
      grafico([serie("% avance", ["Avenida Central", "Calle 1", "Calle 2"], [0, 61.5, 12.3])], "Avance ponderado por calle (%)")]),
    (lamina(forma("Urbanismo — Flujo: Presupuestado vs. Real"), forma("RD$ millones"), forma(PIE), forma("7")),
     [grafico([serie("Presupuestado", ["Sep-26", "Oct-26"], [11.1, 12.2]), serie("Real", ["Sep-26", "Oct-26"], [9.9, 8.8])])]),
    (lamina(forma("Edificios — Avance por Edificio (Cubicación Nº11)"), forma("% físico acumulado por edificio"), forma(PIE), forma("8")),
     [grafico([serie("Cubicación Nº11 (% acumulado)", EDIF, [round(30 + i * 1.1, 1) for i in range(26)])])]),
    (lamina(forma("Edificios — Avance por Capítulo (Cubicación Nº11)"), forma("% físico ejecutado por capítulo vs. programado a octubre"), forma(PIE), forma("9")),
     [grafico([serie("Ejecutado — Cubicación Nº11", CAP, CAP_EJE), serie("Programado a octubre (Plan Operativo)", CAP, CAP_PRO)])]),
    (lamina(forma("Edificios — Avance por Edificio y Capítulo"), forma("% físico acumulado a octubre por capítulo"), forma(PIE), forma("10"),
            tabla([CAB] + MATRIZ[:13]), tabla([CAB] + MATRIZ[13:])), []),
    (lamina(forma("Edificios — Avance por Terrazas (Cubicación Nº11)"), forma("% físico acumulado por grupo de edificios"), forma(PIE), forma("11")),
     [grafico([serie("Septiembre (Nº10)", ["Terraza 1 (E1-6)", "Terraza 2 (E7-12)"], [50.5, 40.4]), serie("Octubre (Nº11)", ["Terraza 1 (E1-6)", "Terraza 2 (E7-12)"], [55.5, 44.4])])]),
    (lamina(forma("Edificios — Avance por Proyecto (86 partidas)"), forma("Programado inicial, programado ajustado y real"), forma(PIE), forma("12")),
     [grafico([serie("Programado inicial", ["P1 — 9 edif.", "General (86 partidas)"], [70, 40]), serie("Programado ajustado", ["P1 — 9 edif.", "General (86 partidas)"], [60, 35]), serie("Real (31/10)", ["P1 — 9 edif.", "General (86 partidas)"], [55.5, 25.2])])]),
    (lamina(forma("Edificios — Partidas en Ruta Crítica"), forma("Avance, plazos del plan y situación"), forma(PIE), forma("13"),
            tabla([["Proyecto · Partida", "Avance", "Inicio plan", "Fin plan", "Situación"], ["P1 Estucado exterior", "100%", "2026-09-10", "2026-09-17", "Ejecutada"]]),
            tabla([["Proyecto · Partida", "Avance", "Inicio plan", "Fin plan", "Situación"], ["P2 Fundaciones", "83%", "2026-10-19", "2026-11-06", "En riesgo"]])), []),
    (lamina(forma("Edificios — Materiales con Orden Vencida"), forma('7 de 20 materiales con fecha límite de orden vencida y estatus "Sin ordenar" al 31/10'), forma(PIE), forma("14"),
            tabla([["Proyecto · Partida", "Entrega (sem.)", "Fecha límite", "Días vencido"]] + MATERIALES[:4]), tabla([["Proyecto · Partida", "Entrega (sem.)", "Fecha límite", "Días vencido"]] + MATERIALES[4:])), []),
    (lamina(forma("Retenciones por Contratista"), forma("Retenciones de derecho laboral y fiel cumplimiento (RD$)"), forma(PIE), forma("18"),
            tabla([["Contratista", "Ret. laboral (RD$)", "Fiel cumpl. (RD$)", "Total (RD$)"]] + RETENCIONES[:2]),
            tabla([["Contratista", "Ret. laboral (RD$)", "Fiel cumpl. (RD$)", "Total (RD$)"]] + RETENCIONES[2:] + [["TOTAL", "3,000.50", "1,250.25", "4,250.75"]])), []),
    (lamina(forma("Conclusiones y Riesgos Clave"), forma("Síntesis del análisis integral al corte 31/10/2026"), forma(PIE), forma("22")), []),
]
with zipfile.ZipFile("tests/fixtures/informe-ejecutivo.pptx", "w", zipfile.ZIP_DEFLATED) as z:
    n_grafico = 0
    for i, (xml, graficos) in enumerate(laminas, start=1):
        z.writestr(f"ppt/slides/slide{i}.xml", xml)
        rels = ""
        for g in graficos:
            n_grafico += 1
            z.writestr(f"ppt/charts/chart{n_grafico}.xml", g)
            rels += f'<Relationship Id="rId{n_grafico}" Target="../charts/chart{n_grafico}.xml"/>'
        if rels:
            z.writestr(f"ppt/slides/_rels/slide{i}.xml.rels", f'<?xml version="1.0"?><Relationships>{rels}</Relationships>')
