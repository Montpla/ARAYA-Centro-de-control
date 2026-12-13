// Registro declarado y versionado del dato vivo (Fase 3).
//
// ESTA es la fuente del contrato: lib/live-data-contract.ts valida contra
// este registro, no contra la semilla demo. La semilla sólo sirvió para
// generar la primera versión (con los parches que antes vivían en el
// contrato: campos opcionales, plantillas de listas vacías, campos siempre
// anulables de la serie semanal y listas que crecen). A partir de aquí, un
// campo nuevo, un enum nuevo o una raíz nueva se declaran aquí y se sube la
// versión de la raíz afectada; la prueba tests/live-data-schema.test.mjs
// comprueba que toda raíz de LIVE_DATA_ROOTS tiene esquema y versión y que
// la semilla vigente valida contra él, para que registro y semilla no se
// separen en silencio.
//
// Cómo leer un esquema:
// - "texto" | "numero" | "booleano" | "nulo" | "libre": tipo escalar.
//   "libre" admite cualquier JSON seguro (sólo donde se declara).
// - { tipo: "objeto", campos: { ... } }: objeto con campos exactos. Un
//   campo de más se rechaza (campo_desconocido) salvo camposLibres: true,
//   declarado sólo en los bloques descubiertos, cuyo contenido por
//   definición no se conoce de antemano.
// - { tipo: "lista", elemento, identidad?, crece, encoge }: lista.
//   identidad nombra el campo que no puede duplicarse ni cambiar en un
//   elemento existente. En monthlyPlan es month, con una salvedad que la
//   semilla impone: las etiquetas se repiten entre años («jul» es jul-25,
//   jul-26 y jul-27), así que la identidad única es el mes en su secuencia:
//   la lista debe ser meses consecutivos y un mes nuevo por clave hija debe
//   ser el sucesor del último; repetir el último se rechaza como
//   mes_duplicado y saltarse el orden como mes_fuera_de_secuencia. crece
//   permite publicar un elemento nuevo por su clave hija (índice siguiente,
//   sin huecos); encoge permite publicar la lista entera más corta.
// - { tipo: "mapa", valor }: objeto de claves libres con valores del mismo
//   esquema (p. ej. reservas por modelo).
// - { tipo: "union", opciones }: uno de varios esquemas.
// - opcional: true: el campo puede faltar; si viene, debe cumplir su
//   esquema. Sin opcional, faltar se rechaza (campo_requerido_ausente).
// - nullable: true: el valor puede ser null («no consta», nunca un cero
//   inventado).
// - formato: "porcentaje" y "coordenada" acotan a 0-100; "fecha" exige ISO
//   AAAA-MM-DD (o fecha-hora ISO) y admite además los valores legado
//   enumerados, que son los que la semilla ya traía en ese formato: se
//   pueden republicar tal cual, pero un valor nuevo debe venir en ISO;
//   "identidad" exige el formato seguro de identificador.
// - enum: { politica, valores }. "cerrado": sólo los valores del catálogo.
//   "extensible": el catálogo documenta los valores conocidos y un valor
//   nuevo no vacío se acepta. Sólo es extensible donde el panel tiene
//   caída visual segura, auditado campo a campo: phase se pinta como texto
//   («Fase disponible»), permits.*.status y financingProcesses.*.status se
//   pintan como texto y todo lo que no es «Aprobado» cae a pendiente, y
//   dataSources.*.status cae a «observada» si no es «validada». El resto es
//   cerrado porque alimenta lógica o selectores fijos: currency (DOP/USD),
//   status de unidades/disciplinas/urbanismo (bloqueada, conjunto,
//   integrado), status de la serie reprogramada (actual/forecast decide la
//   etiqueta), severity (orden y color), visualization (elige el gráfico)
//   y los status de seguimiento IFC y de hallazgos (selector cerrado de la
//   propia ruta). Si Enrique quiere abrir alguno, se cambia aquí su
//   política y se sube la versión de la raíz.

export type EsquemaDato =
  | "texto"
  | "numero"
  | "booleano"
  | "nulo"
  | "libre"
  | {
      tipo: "texto" | "numero" | "booleano" | "nulo" | "libre";
      opcional?: true;
      nullable?: true;
      formato?: "porcentaje" | "coordenada" | "fecha" | "identidad";
      legado?: string[];
      enum?: { politica: "cerrado" | "extensible"; valores: string[] };
    }
  | {
      tipo: "lista";
      elemento: EsquemaDato;
      identidad?: string;
      crece: boolean;
      encoge: boolean;
      opcional?: true;
      nullable?: true;
    }
  | {
      tipo: "objeto";
      campos: Record<string, EsquemaDato>;
      camposLibres?: true;
      opcional?: true;
      nullable?: true;
    }
  | { tipo: "mapa"; valor: EsquemaDato; opcional?: true; nullable?: true }
  | { tipo: "union"; opciones: EsquemaDato[]; opcional?: true; nullable?: true };

export type NodoEscalar = Extract<EsquemaDato, { tipo: "texto" | "numero" | "booleano" | "nulo" | "libre" }>;

export type EsquemaRaiz = { version: number; esquema: EsquemaDato };

export const LIVE_DATA_SCHEMA: Record<string, EsquemaRaiz> = {
  advances: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { name: "texto", amount: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  antonelyAdvances: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          vendor: "texto",
          reference: "texto",
          date: {
            tipo: "texto",
            formato: "fecha",
            legado: [
              "06/12/2023",
              "30/06/2026",
              "17/06/2026",
              "27/05/2026",
              "15/05/2026",
              "26/06/2026",
              "08/05/2026",
              "29/06/2026",
              "18/06/2026",
              "13/05/2026",
              "21/05/2026",
              "13/03/2026",
              "20/05/2026",
              "20/02/2026",
              "20/01/2026",
              "23/04/2026",
              "06/10/2025",
            ],
          },
          granted: "numero",
          pending: "numero",
          category: "texto",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  antonelyBalanceLines: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { section: "texto", name: "texto", amount: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  antonelyCostAccounts: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          code: { tipo: "texto", formato: "identidad" },
          name: "texto",
          may: "numero",
          june: "numero",
          cumulative: "numero",
        },
      },
      crece: false,
      encoge: true,
      identidad: "code",
    },
  },
  antonelyDetailTotals: {
    version: 1,
    esquema: {
      tipo: "objeto",
      campos: {
        costAccountCount: "numero",
        payableCategoryCount: "numero",
        payableInvoiceCount: "numero",
        payableVendorCount: "numero",
        advanceCount: "numero",
        advanceGrantedDop: "numero",
        advancePendingDop: "numero",
        balanceLineCount: "numero",
        payablesCurrentDop: "numero",
        payablesUnderOneMonthDop: "numero",
        payablesOneMonthDop: "numero",
        payablesTwoMonthsDop: "numero",
        payablesThreeMonthsDop: "numero",
        payablesOlderDop: "numero",
        payablesTotalDop: "numero",
      },
    },
  },
  antonelyFinanceSource: {
    version: 1,
    esquema: {
      tipo: "objeto",
      campos: {
        file: "texto",
        area: "texto",
        owner: "texto",
        cutoff: { tipo: "texto", formato: "fecha", legado: ["30/06/2026"] },
        previousAccumulatedDop: "numero",
        juneCostsDop: "numero",
        accumulatedCostsDop: "numero",
        payablesDetailDop: "numero",
        payablesLedgerDop: "numero",
        advancesGrantedDop: "numero",
        advancesPendingDop: "numero",
        liquidityDop: "numero",
        assetsDop: "numero",
        liabilitiesDop: "numero",
        equityDop: "numero",
        sha256: "texto",
      },
    },
  },
  antonelyPayableCategories: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          name: "texto",
          current: "numero",
          under1: "numero",
          month1: "numero",
          month2: "numero",
          month3: "numero",
          older: "numero",
          total: "numero",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  antonelyPayableInvoiceLines: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          vendorName: "texto",
          invoiceDate: { tipo: "texto", formato: "fecha" },
          dueDate: { tipo: "texto", formato: "fecha" },
          reference: "nulo",
          category: "texto",
          amountDop: "numero",
          agingIndex: "numero",
          sourceRow: "numero",
          documentUrl: "nulo",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  antonelyPayableVendorsAll: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { name: "texto", amount: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  arrearsBreakdown: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { name: "texto", clients: "numero", amountUsd: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  buildings: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          name: "texto",
          shortName: "texto",
          progress: { tipo: "numero", formato: "porcentaje" },
          planProgress: "nulo",
          deviationDays: "numero",
          forecastFinish: {
            tipo: "texto",
            formato: "fecha",
            legado: [
              "12/11/2026",
              "26/11/2026",
              "03/12/2026",
              "18/01/2027",
              "10/02/2027",
              "19/02/2027",
              "02/03/2027",
              "10/03/2027",
              "19/03/2027",
              "30/03/2027",
              "07/04/2027",
              "16/04/2027",
              "27/04/2027",
              "05/05/2027",
              "14/05/2027",
              "24/05/2027",
              "01/06/2027",
              "07/06/2027",
              "Pendiente de programar",
            ],
          },
          phases: {
            tipo: "lista",
            elemento: {
              tipo: "objeto",
              campos: {
                id: { tipo: "texto", formato: "identidad" },
                name: "texto",
                progress: { tipo: "numero", formato: "porcentaje" },
              },
            },
            crece: false,
            encoge: true,
            identidad: "id",
            opcional: true,
          },
          units: {
            tipo: "lista",
            elemento: {
              tipo: "objeto",
              campos: {
                id: { tipo: "texto", formato: "identidad" },
                code: { tipo: "texto", formato: "identidad" },
                floor: "numero",
                progress: { tipo: "numero", formato: "porcentaje" },
                status: {
                  tipo: "texto",
                  enum: { politica: "cerrado", valores: ["en_curso", "pendiente", "terminada", "bloqueada"] },
                },
                phase: { tipo: "texto", enum: { politica: "extensible", valores: ["Albañilería", "Obra común"] } },
                deviationDays: "numero",
                responsible: { tipo: "texto", opcional: true },
                lastUpdated: { tipo: "texto", formato: "fecha", legado: ["30/07/2026"], opcional: true },
                source: { tipo: "texto", opcional: true },
                disciplines: {
                  tipo: "lista",
                  elemento: {
                    tipo: "objeto",
                    campos: {
                      id: { tipo: "texto", formato: "identidad" },
                      name: "texto",
                      progress: { tipo: "numero", formato: "porcentaje" },
                      status: { tipo: "texto", enum: { politica: "cerrado", valores: ["integrado", "pendiente", "conjunto"] } },
                    },
                  },
                  crece: false,
                  encoge: true,
                  identidad: "id",
                  opcional: true,
                },
                issues: {
                  tipo: "lista",
                  elemento: {
                    tipo: "objeto",
                    campos: {
                      id: { tipo: "texto", formato: "identidad" },
                      title: "texto",
                      severity: { tipo: "texto", enum: { politica: "cerrado", valores: ["media", "critica", "baja"] } },
                      status: { tipo: "texto", enum: { politica: "cerrado", valores: ["abierta", "resuelta"] } },
                    },
                  },
                  crece: false,
                  encoge: true,
                  identidad: "id",
                  opcional: true,
                },
                alignedProgress: { tipo: "numero", formato: "porcentaje", opcional: true },
              },
            },
            crece: true,
            encoge: true,
            identidad: "id",
          },
          mapCoordinates: {
            tipo: "objeto",
            campos: {
              visual: {
                tipo: "objeto",
                campos: { x: { tipo: "numero", formato: "coordenada" }, y: { tipo: "numero", formato: "coordenada" } },
              },
              technical: {
                tipo: "objeto",
                campos: { x: { tipo: "numero", formato: "coordenada" }, y: { tipo: "numero", formato: "coordenada" } },
              },
            },
            opcional: true,
          },
          constructionDisciplines: {
            tipo: "lista",
            elemento: { tipo: "objeto", campos: { name: "texto", progress: { tipo: "numero", formato: "porcentaje" } } },
            crece: false,
            encoge: true,
            opcional: true,
          },
        },
      },
      crece: true,
      encoge: true,
      identidad: "id",
    },
  },
  collectionTargets: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { label: "texto", targetUsd: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  commercialPartners: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { period: "texto", captured: "numero", names: "texto" } },
      crece: false,
      encoge: true,
    },
  },
  constructionDisciplines: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { name: "texto", progress: { tipo: "numero", formato: "porcentaje" } } },
      crece: false,
      encoge: true,
    },
  },
  costBreakdown: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { name: "texto", cumulative: "numero", june: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  cubicaciones: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { period: "texto", measured: "numero", accounting: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  cubicacionCaratula: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: { label: "texto", montoDop: "numero", cutoff: { tipo: "texto", formato: "fecha" } },
      },
      crece: false,
      encoge: true,
    },
  },
  cxpAging: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: { name: "texto", amount: "numero", percent: { tipo: "numero", formato: "porcentaje" } },
      },
      crece: false,
      encoge: true,
    },
  },
  cxpCategories: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { name: "texto", amount: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  dataSources: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          file: "texto",
          kind: "texto",
          declaredCutoff: {
            tipo: "texto",
            formato: "fecha",
            legado: [
              "30/06/2026",
              "Sin fecha de corte declarada",
              "Mayo 2026",
              "30/07/2026",
              "29/07/2026",
              "31/07/2026",
              "01/01/2026–30/06/2026",
              "01/06/2026–30/06/2026",
            ],
          },
          savedAt: {
            tipo: "texto",
            formato: "fecha",
            legado: [
              "No indicado en celdas",
              "14/07/2026 14:39",
              "28/07/2026 17:26",
              "29/07/2026 14:33",
              "30/07/2026",
              "29/07/2026",
              "31/07/2026 12:17",
              "20/07/2026",
            ],
          },
          status: { tipo: "texto", enum: { politica: "extensible", valores: ["observada", "validada"] } },
          records: "texto",
          notes: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          downloadUrl: { tipo: "texto", opcional: true },
        },
      },
      crece: false,
      encoge: true,
      identidad: "id",
    },
  },
  delayedUrbanismStarts: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          area: "texto",
          start: {
            tipo: "texto",
            formato: "fecha",
            legado: [
              "20/04/2026",
              "23/04/2026",
              "28/04/2026",
              "01/05/2026",
              "07/05/2026",
              "13/05/2026",
              "19/05/2026",
              "25/05/2026",
              "29/05/2026",
              "09/06/2026",
              "15/06/2026",
              "19/06/2026",
            ],
          },
          days: "numero",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  discoveredSections: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          title: "texto",
          description: "texto",
          area: "texto",
          evidence: "texto",
          confidence: "numero",
          sourceName: "texto",
          detectedAt: { tipo: "texto", formato: "fecha" },
          values: {
            tipo: "lista",
            elemento: { tipo: "objeto", campos: { label: "texto", value: "texto" } },
            crece: false,
            encoge: true,
          },
          visualization: {
            tipo: "texto",
            enum: { politica: "cerrado", valores: ["list", "kpi", "bars", "line", "table"] },
            opcional: true,
          },
          unit: { tipo: "texto", opcional: true },
          series: {
            tipo: "lista",
            elemento: { tipo: "objeto", campos: { label: "texto", value: "numero" } },
            crece: false,
            encoge: true,
            opcional: true,
          },
        },
        camposLibres: true,
      },
      crece: true,
      encoge: true,
      identidad: "id",
    },
  },
  financialProjection: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: { month: "texto", income: "numero", costs: "numero", net: "numero", cumulative: "numero" },
      },
      crece: false,
      encoge: true,
    },
  },
  ganttSchedules: {
    version: 1,
    esquema: {
      tipo: "objeto",
      campos: {
        buildings: {
          tipo: "objeto",
          campos: {
            title: "texto",
            cutoff: { tipo: "texto", formato: "fecha" },
            sourceName: "texto",
            scope: "texto",
            tasks: {
              tipo: "lista",
              elemento: {
                tipo: "objeto",
                campos: {
                  code: { tipo: "texto", formato: "identidad" },
                  name: "texto",
                  group: "texto",
                  level: "numero",
                  progress: { tipo: "numero", formato: "porcentaje" },
                  plannedLabel: "texto",
                  start: { tipo: "texto", formato: "fecha" },
                  finish: { tipo: "texto", formato: "fecha" },
                  baselineStart: { tipo: "texto", formato: "fecha" },
                  baselineFinish: { tipo: "texto", formato: "fecha" },
                  reportedState: "texto",
                  riskLabel: "texto",
                  critical: "booleano",
                  durationLabel: "texto",
                  resources: "texto",
                  dependencies: "texto",
                  materials: "texto",
                  notes: "texto",
                  originalData: "texto",
                },
              },
              crece: false,
              encoge: true,
              identidad: "code",
            },
          },
        },
        urbanism: {
          tipo: "objeto",
          campos: {
            title: "texto",
            cutoff: { tipo: "texto", formato: "fecha" },
            sourceName: "texto",
            scope: "texto",
            tasks: {
              tipo: "lista",
              elemento: {
                tipo: "objeto",
                campos: {
                  code: { tipo: "texto", formato: "identidad" },
                  name: "texto",
                  group: "texto",
                  level: "numero",
                  progress: { tipo: "numero", formato: "porcentaje" },
                  plannedLabel: "texto",
                  start: { tipo: "texto", formato: "fecha" },
                  finish: { tipo: "texto", formato: "fecha" },
                  baselineStart: { tipo: "texto", formato: "fecha" },
                  baselineFinish: { tipo: "texto", formato: "fecha" },
                  reportedState: "texto",
                  riskLabel: "texto",
                  critical: "booleano",
                  durationLabel: "texto",
                  resources: "texto",
                  dependencies: "texto",
                  materials: "texto",
                  notes: "texto",
                  originalData: "texto",
                },
              },
              crece: false,
              encoge: true,
              identidad: "code",
            },
          },
        },
      },
    },
  },
  financingProcesses: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          entity: "texto",
          amountDop: "numero",
          status: {
            tipo: "texto",
            enum: { politica: "extensible", valores: ["Formalización", "Preaprobado", "Aprobado", "Revisión", "Evaluación"] },
          },
          detail: "texto",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  fiduciaryBalanceSections: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          label: "texto",
          totalDop: "numero",
          lines: {
            tipo: "lista",
            elemento: { tipo: "objeto", campos: { name: "texto", amountDop: "numero" } },
            crece: false,
            encoge: true,
          },
        },
      },
      crece: false,
      encoge: true,
      identidad: "id",
    },
  },
  fiduciaryManagementReconciliation: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          metric: "texto",
          officialDop: "numero",
          managementDop: "numero",
          differenceDop: "numero",
          decision: "texto",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  fiduciaryStatementQualityIssues: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { title: "texto", detail: "texto" } },
      crece: false,
      encoge: true,
    },
  },
  fiduciaryStatementSummary: {
    version: 1,
    esquema: {
      tipo: "objeto",
      campos: {
        cutoff: { tipo: "texto", formato: "fecha", legado: ["30/06/2026"] },
        issuedAt: { tipo: "texto", formato: "fecha", legado: ["20/07/2026"] },
        issuer: "texto",
        currency: { tipo: "texto", enum: { politica: "cerrado", valores: ["DOP", "USD"] } },
        balance: {
          tipo: "objeto",
          campos: {
            assetsDop: "numero",
            liabilitiesDop: "numero",
            contributedEquityDop: "numero",
            accumulatedEquityResultDop: "numero",
            grossEquityDop: "numero",
            periodResultDop: "numero",
            netEquityDop: "numero",
            liquidityDop: "numero",
            payablesDop: "numero",
            constructionInProgressDop: "numero",
          },
        },
        monthlyResult: { tipo: "objeto", campos: { incomeDop: "numero", expensesDop: "numero", netResultDop: "numero" } },
        accumulatedResult: { tipo: "objeto", campos: { incomeDop: "numero", expensesDop: "numero", netResultDop: "numero" } },
        trialBalance: { tipo: "objeto", campos: { debitDop: "numero", creditDop: "numero", differenceDop: "numero" } },
      },
    },
  },
  ifcComplianceGroups: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: { title: "texto", items: { tipo: "lista", elemento: "texto", crece: false, encoge: true } },
      },
      crece: false,
      encoge: true,
    },
  },
  ifcComplianceTracking: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          commitment: "texto",
          responsible: "texto",
          status: { tipo: "texto", enum: { politica: "cerrado", valores: ["", "Abierto", "En proceso", "Cerrado"] } },
          dueDate: { tipo: "texto", formato: "fecha" },
          evidence: "texto",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  juneDataQualityIssues: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { title: "texto", detail: "texto" } },
      crece: false,
      encoge: true,
    },
  },
  juneReport: {
    version: 1,
    esquema: {
      tipo: "objeto",
      campos: {
        cutoff: { tipo: "texto", formato: "fecha", legado: ["30/06/2026"] },
        published: "texto",
        physical: {
          tipo: "objeto",
          campos: {
            actual: "numero",
            planned: "numero",
            gap: "numero",
            efficiency: "numero",
            reportDelayDays: "numero",
            mppDelayDays: "numero",
          },
        },
        sales: {
          tipo: "objeto",
          campos: {
            reservations: "numero",
            active: "numero",
            withdrawn: "numero",
            averageMonthly: "numero",
            activeAverageMonthly: "numero",
            phaseOneActive: "numero",
            phaseOneSales: "numero",
            phaseTwoActive: "numero",
            phaseTwoSales: "numero",
            juneReservations: "numero",
            reservationsByModel: { tipo: "mapa", valor: "numero" },
          },
        },
        contracts: {
          tipo: "objeto",
          campos: {
            reviewed: "numero",
            pendingReview: "numero",
            linked: "numero",
            linking: "numero",
            signing: "numero",
            inReview: "numero",
            awaitingDocuments: "numero",
          },
        },
        collections: {
          tipo: "objeto",
          campos: {
            contracts: "numero",
            current: "numero",
            installmentsPending: "numero",
            overdue: "numero",
            overdueUsd: "numero",
            cutoff: { tipo: "texto", formato: "fecha", legado: ["06/07/2026"] },
            arrearsMaxPercent: { tipo: "numero", formato: "porcentaje" },
            collectedVsProjectedPercent: { tipo: "numero", formato: "porcentaje" },
          },
        },
        finance: {
          tipo: "objeto",
          campos: {
            budgetDop: "numero",
            executedDop: "numero",
            remainingDop: "numero",
            juneExecutedDop: "numero",
            incomeAccumulatedDop: "numero",
            paymentsAccumulatedDop: "numero",
            projectedCashDecemberDop: "numero",
            cxpDop: "numero",
            advancesPendingDop: "numero",
            liquidityDop: "numero",
            assetsDop: "numero",
            liabilitiesDop: "numero",
            equityDop: "numero",
            clientDepositsDop: "numero",
          },
        },
      },
    },
  },
  managementActions: { version: 1, esquema: { tipo: "lista", elemento: "texto", crece: false, encoge: true } },
  monthlyPlan: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          month: "texto",
          planned: { tipo: "numero", formato: "porcentaje" },
          actual: { tipo: "numero", nullable: true, formato: "porcentaje" },
          reprogrammed: { tipo: "numero", formato: "porcentaje", opcional: true, nullable: true },
          reprogrammedBuildingsProgress: { tipo: "numero", formato: "porcentaje", opcional: true },
          reprogrammedUrbanismProgress: { tipo: "numero", formato: "porcentaje", opcional: true },
          originalDocumentProgress: { tipo: "numero", formato: "porcentaje", opcional: true },
          cubicacionProgress: { tipo: "numero", formato: "porcentaje", opcional: true, nullable: true },
          actualProvisional: { tipo: "booleano", opcional: true },
        },
      },
      crece: true,
      encoge: true,
      identidad: "month",
    },
  },
  monthlyDeviationLines: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          name: "texto",
          originalDop: "numero",
          updatedDop: "numero",
          differenceDop: "numero",
          deviation: "numero",
          observation: "texto",
          buildingCount: "numero",
          projectImpactDop: "numero",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  payablesReconciliation: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { source: "texto", amount: "numero", role: "texto" } },
      crece: false,
      encoge: true,
    },
  },
  permits: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          entity: "texto",
          reference: "texto",
          status: { tipo: "texto", enum: { politica: "extensible", valores: ["Aprobado", "En proceso"] } },
          date: {
            tipo: "texto",
            formato: "fecha",
            legado: [
              "15/01/2024",
              "19/02/2024",
              "22/10/2023",
              "19/04/2024",
              "Sin fecha",
              "30/11/2023",
              "12/02/2024",
              "10/10/2024",
              "Consejo pendiente",
            ],
          },
        },
      },
      crece: false,
      encoge: true,
    },
  },
  procurementMonthlySchedule: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { month: "texto", amountDop: "numero", cumulativeDop: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  procurementPackages: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          name: "texto",
          supplier: "texto",
          unitPricePerBuildingDop: "numero",
          reportedContractDop: "numero",
          buildings: "numero",
          scheduledTotalDop: "numero",
        },
      },
      crece: false,
      encoge: true,
      identidad: "id",
    },
  },
  procurementQualityIssues: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          title: "texto",
          detail: "texto",
          severity: { tipo: "texto", enum: { politica: "cerrado", valores: ["critical", "warning"] } },
        },
      },
      crece: false,
      encoge: true,
    },
  },
  projectCertifications: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: { name: "texto", quantity: "numero", cutoff: { tipo: "texto", formato: "fecha" }, source: "texto" },
      },
      crece: false,
      encoge: true,
    },
  },
  projectSnapshot: {
    version: 1,
    esquema: {
      tipo: "objeto",
      campos: {
        project: "texto",
        declaredCutoff: { tipo: "texto", formato: "fecha", legado: ["31/07/2026"] },
        lastUpdated: { tipo: "texto", formato: "fecha", legado: ["31/07/2026"] },
        overallProgress: { tipo: "numero", formato: "porcentaje" },
        activeBuildingsProgress: { tipo: "numero", formato: "porcentaje" },
        apartmentAverageProgress: { tipo: "numero", formato: "porcentaje" },
        plannedProgress: { tipo: "numero", formato: "porcentaje" },
        scheduleProgress: { tipo: "numero", formato: "porcentaje" },
        deviationPoints: "numero",
        forecastFinish: { tipo: "texto", formato: "fecha", legado: ["07/06/2027"] },
        baselineFinish: { tipo: "texto", formato: "fecha", legado: ["31/05/2027"] },
        deviationDays: "numero",
        masterPlanBuildingCount: "numero",
        buildingCount: "numero",
        buildingsPendingIntegration: "numero",
        unitCount: "numero",
        urbanismProgress: { tipo: "numero", formato: "porcentaje" },
        urbanismPlanned: "numero",
        cubicacionesMeasured: "numero",
        cubicacionesAccounting: "numero",
        cubicacionesDifference: "numero",
        currency: { tipo: "texto", enum: { politica: "cerrado", valores: ["DOP", "USD"] } },
        buildings: {
          tipo: "lista",
          elemento: {
            tipo: "objeto",
            campos: {
              id: { tipo: "texto", formato: "identidad" },
              name: "texto",
              shortName: "texto",
              progress: { tipo: "numero", formato: "porcentaje" },
              planProgress: "nulo",
              deviationDays: "numero",
              forecastFinish: {
                tipo: "texto",
                formato: "fecha",
                legado: [
                  "12/11/2026",
                  "26/11/2026",
                  "03/12/2026",
                  "18/01/2027",
                  "10/02/2027",
                  "19/02/2027",
                  "02/03/2027",
                  "10/03/2027",
                  "19/03/2027",
                  "30/03/2027",
                  "07/04/2027",
                  "16/04/2027",
                  "27/04/2027",
                  "05/05/2027",
                  "14/05/2027",
                  "24/05/2027",
                  "01/06/2027",
                  "07/06/2027",
                  "Pendiente de programar",
                ],
              },
              phases: {
                tipo: "lista",
                elemento: {
                  tipo: "objeto",
                  campos: {
                    id: { tipo: "texto", formato: "identidad" },
                    name: "texto",
                    progress: { tipo: "numero", formato: "porcentaje" },
                  },
                },
                crece: false,
                encoge: true,
                identidad: "id",
                opcional: true,
              },
              units: {
                tipo: "lista",
                elemento: {
                  tipo: "objeto",
                  campos: {
                    id: { tipo: "texto", formato: "identidad" },
                    code: { tipo: "texto", formato: "identidad" },
                    floor: "numero",
                    progress: { tipo: "numero", formato: "porcentaje" },
                    status: {
                      tipo: "texto",
                      enum: { politica: "cerrado", valores: ["en_curso", "pendiente", "terminada", "bloqueada"] },
                    },
                    phase: { tipo: "texto", enum: { politica: "extensible", valores: ["Albañilería", "Obra común"] } },
                    deviationDays: "numero",
                    responsible: { tipo: "texto", opcional: true },
                    lastUpdated: { tipo: "texto", formato: "fecha", legado: ["30/07/2026"], opcional: true },
                    source: { tipo: "texto", opcional: true },
                    disciplines: {
                      tipo: "lista",
                      elemento: {
                        tipo: "objeto",
                        campos: {
                          id: { tipo: "texto", formato: "identidad" },
                          name: "texto",
                          progress: { tipo: "numero", formato: "porcentaje" },
                          status: { tipo: "texto", enum: { politica: "cerrado", valores: ["integrado", "pendiente", "conjunto"] } },
                        },
                      },
                      crece: false,
                      encoge: true,
                      identidad: "id",
                      opcional: true,
                    },
                    issues: {
                      tipo: "lista",
                      elemento: {
                        tipo: "objeto",
                        campos: {
                          id: { tipo: "texto", formato: "identidad" },
                          title: "texto",
                          severity: { tipo: "texto", enum: { politica: "cerrado", valores: ["media", "critica", "baja"] } },
                          status: { tipo: "texto", enum: { politica: "cerrado", valores: ["abierta", "resuelta"] } },
                        },
                      },
                      crece: false,
                      encoge: true,
                      identidad: "id",
                      opcional: true,
                    },
                    alignedProgress: { tipo: "numero", formato: "porcentaje", opcional: true },
                  },
                },
                crece: false,
                encoge: true,
                identidad: "id",
              },
              mapCoordinates: {
                tipo: "objeto",
                campos: {
                  visual: {
                    tipo: "objeto",
                    campos: { x: { tipo: "numero", formato: "coordenada" }, y: { tipo: "numero", formato: "coordenada" } },
                  },
                  technical: {
                    tipo: "objeto",
                    campos: { x: { tipo: "numero", formato: "coordenada" }, y: { tipo: "numero", formato: "coordenada" } },
                  },
                },
                opcional: true,
              },
              constructionDisciplines: {
                tipo: "lista",
                elemento: { tipo: "objeto", campos: { name: "texto", progress: { tipo: "numero", formato: "porcentaje" } } },
                crece: false,
                encoge: true,
                opcional: true,
              },
            },
          },
          crece: false,
          encoge: true,
          identidad: "id",
        },
        timeline: {
          tipo: "lista",
          elemento: {
            tipo: "objeto",
            campos: {
              id: { tipo: "texto", formato: "identidad" },
              date: { tipo: "texto", formato: "fecha", legado: ["30 jun", "14 jul", "31 may", "07 jun"] },
              time: "texto",
              type: "texto",
              title: "texto",
              detail: "texto",
              building: "texto",
              author: "texto",
            },
          },
          crece: false,
          encoge: true,
          identidad: "id",
        },
        suppliers: {
          tipo: "lista",
          elemento: {
            tipo: "objeto",
            campos: {
              id: { tipo: "texto", formato: "identidad" },
              name: "texto",
              category: "texto",
              contact: "texto",
              status: { tipo: "texto", enum: { politica: "cerrado", valores: ["al_dia", "revision", "retraso"] } },
              score: "numero",
              nextDelivery: { tipo: "texto", formato: "fecha" },
              amount: "texto",
            },
          },
          crece: false,
          encoge: true,
          identidad: "id",
        },
        metrics: {
          tipo: "lista",
          elemento: {
            tipo: "objeto",
            campos: {
              id: { tipo: "texto", formato: "identidad" },
              name: "texto",
              value: "texto",
              target: "texto",
              trend: "texto",
              unit: "texto",
              owner: "texto",
            },
          },
          crece: false,
          encoge: true,
          identidad: "id",
        },
        workPackages: {
          tipo: "lista",
          elemento: {
            tipo: "objeto",
            campos: {
              name: "texto",
              progress: { tipo: "numero", formato: "porcentaje" },
              finish: {
                tipo: "texto",
                formato: "fecha",
                legado: [
                  "07/10/2026",
                  "26/11/2026",
                  "04/12/2026",
                  "18/12/2026",
                  "12/01/2027",
                  "01/02/2027",
                  "09/02/2027",
                  "02/02/2027",
                  "21/12/2026",
                  "08/12/2026",
                  "27/05/2027",
                  "16/04/2027",
                  "03/05/2027",
                  "07/05/2027",
                  "11/05/2027",
                  "10/05/2027",
                  "13/05/2027",
                  "11/01/2027",
                  "03/02/2027",
                  "18/05/2027",
                  "07/06/2027",
                ],
              },
              baselineFinish: {
                tipo: "texto",
                formato: "fecha",
                legado: [
                  "10/08/2026",
                  "19/11/2026",
                  "27/11/2026",
                  "11/12/2026",
                  "29/12/2026",
                  "22/01/2027",
                  "02/02/2027",
                  "25/01/2027",
                  "14/12/2026",
                  "01/12/2026",
                  "20/05/2027",
                  "09/04/2027",
                  "26/04/2027",
                  "30/04/2027",
                  "04/05/2027",
                  "03/05/2027",
                  "06/05/2027",
                  "28/12/2026",
                  "27/01/2027",
                  "11/05/2027",
                  "31/05/2027",
                ],
              },
              deviationDays: "numero",
              critical: "booleano",
            },
          },
          crece: false,
          encoge: true,
        },
        urbanismAreas: {
          tipo: "lista",
          elemento: {
            tipo: "objeto",
            campos: {
              id: { tipo: "texto", formato: "identidad" },
              name: "texto",
              category: "texto",
              progress: { tipo: "numero", nullable: true, formato: "porcentaje" },
              planned: { tipo: "numero", nullable: true },
              status: { tipo: "texto", enum: { politica: "cerrado", valores: ["integrado", "pendiente"] } },
              source: "texto",
              detail: "texto",
              pendingFields: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
              mapCoordinates: {
                tipo: "objeto",
                campos: {
                  visual: {
                    tipo: "objeto",
                    campos: {
                      x: { tipo: "numero", formato: "coordenada" },
                      y: { tipo: "numero", formato: "coordenada" },
                      short: "texto",
                    },
                  },
                  technical: {
                    tipo: "objeto",
                    campos: {
                      x: { tipo: "numero", formato: "coordenada" },
                      y: { tipo: "numero", formato: "coordenada" },
                      short: "texto",
                    },
                  },
                },
                opcional: true,
              },
            },
          },
          crece: false,
          encoge: true,
          identidad: "id",
        },
        dataSources: {
          tipo: "lista",
          elemento: {
            tipo: "objeto",
            campos: {
              id: { tipo: "texto", formato: "identidad" },
              file: "texto",
              kind: "texto",
              declaredCutoff: {
                tipo: "texto",
                formato: "fecha",
                legado: [
                  "30/06/2026",
                  "Sin fecha de corte declarada",
                  "Mayo 2026",
                  "30/07/2026",
                  "29/07/2026",
                  "31/07/2026",
                  "01/01/2026–30/06/2026",
                  "01/06/2026–30/06/2026",
                ],
              },
              savedAt: {
                tipo: "texto",
                formato: "fecha",
                legado: [
                  "No indicado en celdas",
                  "14/07/2026 14:39",
                  "28/07/2026 17:26",
                  "29/07/2026 14:33",
                  "30/07/2026",
                  "29/07/2026",
                  "31/07/2026 12:17",
                  "20/07/2026",
                ],
              },
              status: { tipo: "texto", enum: { politica: "extensible", valores: ["observada", "validada"] } },
              records: "texto",
              notes: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
              downloadUrl: { tipo: "texto", opcional: true },
            },
          },
          crece: false,
          encoge: true,
          identidad: "id",
        },
      },
    },
  },
  reprogrammedFlowAudit: {
    version: 1,
    esquema: {
      tipo: "objeto",
      campos: {
        sourceFileId: { tipo: "texto", opcional: true },
        sourceName: { tipo: "texto", opcional: true },
        cutoff: { tipo: "texto", formato: "fecha", legado: ["31/07/2026"] },
        workbookSheetCount: "numero",
        formulaCount: "numero",
        formulaErrorCount: "numero",
        externalFormulaCount: "numero",
        originalTotalDop: "numero",
        reprogrammedTotalDop: "numero",
        totalCheckDifferenceDop: "numero",
        actualPeriodDop: "numero",
        actualToCutoffDop: "numero",
        remainingForecastDop: "numero",
        cumulativeVarianceRedistributedDop: "numero",
        augustAdjustmentDop: "numero",
        septemberAdjustmentDop: "numero",
        julyScopedActualDop: "numero",
      },
    },
  },
  reprogrammedFlowMonths: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          month: "texto",
          status: { tipo: "texto", enum: { politica: "cerrado", valores: ["actual", "forecast"] } },
          originalDop: "numero",
          currentDop: "numero",
          varianceDop: "numero",
          urbanismDop: "numero",
          buildingsDop: "numero",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  reprogrammedFlowQualityIssues: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          title: "texto",
          detail: "texto",
          severity: { tipo: "texto", enum: { politica: "cerrado", valores: ["warning", "info"] } },
        },
      },
      crece: false,
      encoge: true,
    },
  },
  reprogrammedFlowScopes: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          label: "texto",
          budgetPeriodDop: "numero",
          actualPeriodDop: "numero",
          varianceDop: "numero",
          varianceRatio: "numero",
          projectBudgetDop: "numero",
          priorActualDop: "numero",
          actualToCutoffDop: "numero",
          remainingForecastDop: "numero",
          advancesAccumulatedDop: { tipo: "numero", opcional: true },
          actualWithAdvancesDop: { tipo: "numero", opcional: true },
        },
      },
      crece: false,
      encoge: true,
      identidad: "id",
    },
  },
  safetyFindingTracking: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          finding: "texto",
          responsible: "texto",
          status: { tipo: "texto", enum: { politica: "cerrado", valores: ["Cerrado", "En proceso", "Abierto"] } },
          dueDate: { tipo: "texto", formato: "fecha" },
          evidence: "texto",
        },
      },
      crece: false,
      encoge: true,
    },
  },
  safetyFindings: { version: 1, esquema: { tipo: "lista", elemento: "texto", crece: false, encoge: true } },
  safetyMetrics: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { label: "texto", value: "texto", detail: "texto" } },
      crece: false,
      encoge: true,
    },
  },
  safetyWeeklySeries: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          week: "texto",
          startDate: { tipo: "texto", formato: "fecha" },
          endDate: { tipo: "texto", formato: "fecha" },
          cutoff: { tipo: "texto", formato: "fecha" },
          eventsWeek: { tipo: "numero", nullable: true },
          eventsCumulative: { tipo: "numero", nullable: true },
          personnel: { tipo: "numero", nullable: true },
          hoursWeek: { tipo: "numero", nullable: true },
          hoursCumulative: { tipo: "numero", nullable: true },
          observationsWeek: { tipo: "numero", nullable: true },
          observationsCumulative: { tipo: "numero", nullable: true },
          meetingsWeek: { tipo: "numero", nullable: true },
          meetingsCumulative: { tipo: "numero", nullable: true },
          inspectionsWeek: { tipo: "numero", nullable: true },
          inspectionsCumulative: { tipo: "numero", nullable: true },
          openActions: { tipo: "numero", nullable: true },
        },
      },
      crece: true,
      encoge: true,
    },
  },
  salesLocations: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: { name: "texto", total: "numero", garden: "numero", sunset: "numero", balcony: "numero" },
      },
      crece: false,
      encoge: true,
    },
  },
  salesModels: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { name: "texto", value: "numero", june: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  structuralDelay: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { building: "texto", days: "numero" } },
      crece: false,
      encoge: true,
    },
  },
  supplierComparisons: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          sheet: "texto",
          title: "texto",
          date: { tipo: "texto", formato: "fecha" },
          budgetDop: "numero",
          offers: {
            tipo: "lista",
            elemento: {
              tipo: "objeto",
              campos: { supplier: "texto", totalDop: "numero", score: { tipo: "numero", nullable: true } },
            },
            crece: false,
            encoge: true,
          },
          observations: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
        },
      },
      crece: false,
      encoge: true,
      identidad: "id",
    },
  },
  supplierDirectory: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          name: "texto",
          services: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          size: "texto",
          legalIds: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          addresses: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          contacts: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          phones: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          emails: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          relationships: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          creditTerms: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          creditLimitDop: "numero",
          sourceRows: { tipo: "lista", elemento: "numero", crece: false, encoge: true },
          qualityIssues: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
        },
      },
      crece: false,
      encoge: true,
      identidad: "id",
    },
  },
  timeline: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          date: { tipo: "texto", formato: "fecha", legado: ["30 jun", "14 jul", "31 may", "07 jun"] },
          time: "texto",
          type: "texto",
          title: "texto",
          detail: "texto",
          building: "texto",
          author: "texto",
        },
      },
      crece: false,
      encoge: true,
      identidad: "id",
    },
  },
  typeABudgetChapters: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: { name: "texto", originalDop: "numero", updatedDop: "numero", differenceDop: "numero", deviation: "numero" },
      },
      crece: false,
      encoge: true,
    },
  },
  urbanismAreas: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          id: { tipo: "texto", formato: "identidad" },
          name: "texto",
          category: "texto",
          progress: { tipo: "numero", nullable: true, formato: "porcentaje" },
          planned: { tipo: "numero", nullable: true },
          status: { tipo: "texto", enum: { politica: "cerrado", valores: ["integrado", "pendiente"] } },
          source: "texto",
          detail: "texto",
          pendingFields: { tipo: "lista", elemento: "texto", crece: false, encoge: true },
          mapCoordinates: {
            tipo: "objeto",
            campos: {
              visual: {
                tipo: "objeto",
                campos: {
                  x: { tipo: "numero", formato: "coordenada" },
                  y: { tipo: "numero", formato: "coordenada" },
                  short: "texto",
                },
              },
              technical: {
                tipo: "objeto",
                campos: {
                  x: { tipo: "numero", formato: "coordenada" },
                  y: { tipo: "numero", formato: "coordenada" },
                  short: "texto",
                },
              },
            },
            opcional: true,
          },
        },
      },
      crece: true,
      encoge: true,
      identidad: "id",
    },
  },
  urbanismReportAreas: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: { tipo: "objeto", campos: { name: "texto", progress: { tipo: "numero", formato: "porcentaje" } } },
      crece: true,
      encoge: true,
    },
  },
  workPackages: {
    version: 1,
    esquema: {
      tipo: "lista",
      elemento: {
        tipo: "objeto",
        campos: {
          name: "texto",
          progress: { tipo: "numero", formato: "porcentaje" },
          finish: {
            tipo: "texto",
            formato: "fecha",
            legado: [
              "07/10/2026",
              "26/11/2026",
              "04/12/2026",
              "18/12/2026",
              "12/01/2027",
              "01/02/2027",
              "09/02/2027",
              "02/02/2027",
              "21/12/2026",
              "08/12/2026",
              "27/05/2027",
              "16/04/2027",
              "03/05/2027",
              "07/05/2027",
              "11/05/2027",
              "10/05/2027",
              "13/05/2027",
              "11/01/2027",
              "03/02/2027",
              "18/05/2027",
              "07/06/2027",
            ],
          },
          baselineFinish: {
            tipo: "texto",
            formato: "fecha",
            legado: [
              "10/08/2026",
              "19/11/2026",
              "27/11/2026",
              "11/12/2026",
              "29/12/2026",
              "22/01/2027",
              "02/02/2027",
              "25/01/2027",
              "14/12/2026",
              "01/12/2026",
              "20/05/2027",
              "09/04/2027",
              "26/04/2027",
              "30/04/2027",
              "04/05/2027",
              "03/05/2027",
              "06/05/2027",
              "28/12/2026",
              "27/01/2027",
              "11/05/2027",
              "31/05/2027",
            ],
          },
          deviationDays: "numero",
          critical: "booleano",
        },
      },
      crece: false,
      encoge: true,
    },
  },
};
