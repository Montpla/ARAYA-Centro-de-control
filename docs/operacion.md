# Operación del Centro de Control ARAYA — pila de fases 0-5

Guía única para fusionar, desplegar, encender y revertir el arreglo por
fases del 13/12/2026, y para saber qué automatización queda viva y por
qué. Complementa `OPERATIONS.md` (uso diario del panel), `AGENTS.md`
(normas) y `HANDOFF.md` (estado e historial). Detalle de cada pieza:
`docs/cola-durable.md` (Fase 2), `docs/subida-directa-r2.md` (Fase 4) y
`docs/fase3-reglas-por-confirmar.md` (dudas de negocio de la Fase 3).

Normas que mandan también aquí: nunca importes en registros ni
documentación, nunca valores de secretos (sólo nombres), español.

## Estado de la pila (13/12/2026)

Nada está fusionado ni desplegado. Fusionar en `main` despliega
producción automáticamente (`deploy.yml`), así que cada fusión necesita
aprobación expresa del dueño y, antes, prueba en staging.

| Fase | PR | Rama | Qué trae | Interruptor |
| --- | --- | --- | --- | --- |
| 0 | #330 | `fase0-muse-registro-errores` | Registro `[araya-error]` saneado, métricas por estado | — (sólo observa) |
| 1 | #331 | `fase1-muse-panel-honesto` | Panel honesto: ETag tras aplicar, cinta según estado, raíces in situ | — |
| 2 | #332 | `fase2-muse-cola-durable` | Cola durable: outbox D1, lease, backoff, salida de contraste/observado; migraciones `0031` + `0032` (`auto_publish`) | `COLA_DURABLE=0`, `COLA_DURABLE_TIPOS=""` |
| 3 | #333 | `fase3-muse-contenido-esquema` | Huella de contenido, esquema declarado, publicación por grupos, corte explícito; migraciones `0033` + `0034` | — (reglas por confirmar) |
| 4 | #334 | `fase4-muse-subida-directa` | Subida directa a R2 con URL firmada y confirmación verificada; migración `0035` | `SUBIDA_DIRECTA_R2=0` |
| 5 | (esta) | `fase5-muse-limpieza` | Limpieza: inventario, retiradas seguras, vigilante tras interruptor, esta guía | — |

Los interruptores viven en `vars` de `wrangler.deploy.jsonc`
(producción) y `wrangler.staging.jsonc` (staging), apagados en ambos.
Cambiar un interruptor = editar `vars` y redesplegar ese entorno.

## Inventario de automatización (Fase 5)

Qué había, qué hueco cubría, si la cola durable + el registro de
errores (Fases 0-2) ya cubren su función, y la decisión. Regla aplicada:
como la cola sigue apagada y sin desplegar, nada que hoy sostenga
producción se retira sin más; o se apaga solo al encender la cola, o se
queda con motivo y paso de retirada posterior.

### Vigilantes, barridos y crons

| Pieza | Qué hace / hueco que cubría | ¿Lo cubren cola + registro? | Decisión |
| --- | --- | --- | --- |
| Vigilante de Cloudflare (`lib/cloudflare-watchdog*.ts`, cron del Worker cada 15 min) | Mira D1 y pide a GitHub los barridos con trabajo pendiente, sin depender del programador de GitHub | Parcial: el barrido «subidas» sí (outbox + barrido de atascados); conversiones y verificaciones no | **Tras el interruptor**: con `COLA_DURABLE=1` para un tipo deja de pedir «subidas» para ese tipo (prueba en `tests/cloudflare-watchdog.test.mjs`). El resto de barridos se sigue pidiendo |
| Cron del Worker cada 15 min (`worker/index.ts`) | Vigilante + (Fase 2) barrido de atascados y drenado del outbox + (Fase 4) limpieza de subidas directas caducadas | Es la propia cobertura nueva | Se queda. Staging no lleva cron a propósito |
| `reintentar-subida-diferida.yml` (cron 6 h + disparo al diferir) | Reintenta desde GitHub expedientes en «recibido»/extracción caducada si el `waitUntil` murió | Sí, cuando la cola esté encendida para todos los tipos no pesados | **Se queda por ahora**: con la cola apagada es la red que sostiene producción. El disparo al diferir ya no se pide para tipos encolados (la ruta retorna antes). Paso posterior abajo |
| `reprocesar-obsoletos.yml` (cron 6 h) | Relee expedientes con versión de ingesta antigua; de paso reintenta fallos técnicos | La relectura por versión no; el reintento técnico sí | Se queda por la relectura por versión. Paso posterior: quitar `technicalRetryCandidate` cuando la cola cubra todos los tipos |
| `reintentar-verificaciones.yml` (cron 3 h) | Lanza verificaciones nunca hechas, revisiones de Claude sin terminar y PR de arreglo sin fusionar (máx. 3) | No: la cola procesa archivos, no verifica el panel ni retoma arreglos | Se queda |
| `convertir-mpp.yml`, `convertir-xls.yml`, `comprimir-pdf.yml`, `convertir-dwg.yml` (cron 6 h + disparo al subir) | Conversiones pesadas con binarios que el Worker no tiene | No, por diseño: la cola las excluye (`esConversionPesada`) | Se quedan |
| `auditoria-nocturna.yml` (diaria), `backup-produccion.yml` (diaria) | Auditoría de producción y copia con restauración de prueba | No | Se quedan |
| Barrido de atascados + drenado (Fase 2, en el cron) | Salida automática de contraste/observado/recibido con lease caducado | Es la cobertura nueva | Se queda; desde la Fase 5 respeta `COLA_DURABLE_TIPOS` y excluye conversiones pesadas, igual que la subida al diferir |

### Disparos fire-and-forget (`waitUntil` y disparos a GitHub)

| Pieza | Hueco | Decisión |
| --- | --- | --- |
| Procesado diferido en `waitUntil` con 3 intentos rápidos (`app/api/files/route.ts`) | No dejar el navegador esperando la extracción | Se queda para tipos no migrados; para tipos encolados ya no se usa (outbox). Retirarlo del todo exige cola encendida para todo y un periodo de observación |
| `lib/deferred-upload-retry-trigger.ts` | Pedir el reintento a GitHub por si el `waitUntil` muere | Se queda; ya no se dispara para tipos encolados. Su fallo queda en `[araya-error]` y en `fileActivity` (Fase 0) |
| `lib/upload-verification-trigger.ts` | Verificar cada carga al terminar | Se queda: la verificación no la hace la cola. Sin token ya no falla en silencio (Fase 0) |
| `lib/mpp-conversion-trigger.ts`, `lib/xls-conversion-trigger.ts`, `lib/pdf-compression-trigger.ts` | Conversión inmediata sin esperar al cron | Se quedan (conversiones pesadas) |
| `lib/notification-dispatch.ts` | Reparto del outbox de notificaciones tras cada mutación | Se queda; desde la Fase 5 su fallo queda en `[araya-error]` (antes se tragaba). Las filas durables se reintentan en el siguiente reparto |
| Disparos sin `GITHUB_ACTIONS_TOKEN` | Antes: silencio y expediente atascado sin motivo | Cubierto por la Fase 0: `[araya-error]` + `fileActivity` |

### Arreglo automático sin revisión humana

`verificar-carga.yml` tiene dos trabajos: verificar la carga y, si hay
anomalía (o un encargo), poner a Claude a arreglarla siguiendo
`.github/claude/arreglar-carga.md`: código + prueba + PR, CI, fusión,
despliegue, reproceso y aviso, sin que una persona revise el PR antes
de fusionar. `responder-carga.yml` convierte la respuesta del dueño en
la incidencia (`/A`, `/B`, `/deshacer`, `/decido …`) en un encargo por
el mismo circuito, y `reintentar-verificaciones.yml` retoma revisiones
y PR que no terminaron.

La cola durable y el registro de errores **no** cubren esto: arreglan
reintentos y visibilidad, no errores de código ni lectores que leen mal
un documento nuevo. Por eso **se queda**, pero es la pieza con más
riesgo de la automatización y conviene que el dueño lo decida con
conocimiento:

- Cómo desactivarlo sin tocar código: lanzar `verificar-carga.yml` con
  `arreglar=0` (verifica y avisa, no arregla). El disparo automático al
  subir no pasa `arreglar`, así que usa el valor por defecto (`1`):
  cambiar ese defecto, o retirar el secreto `CLAUDE_CODE_OAUTH_TOKEN`
  (sin él sólo avisa y deja la incidencia) o `AUTOMERGE_TOKEN` (sin él
  el PR no se fusiona solo), son las tres palancas. Ninguna se ha
  tocado en la Fase 5: es decisión del dueño.
- Salvaguardas que ya existen: prueba obligatoria, CI antes de
  fusionar, ensayo con archivos reales en el despliegue, reglas de
  prioridad escritas, aviso al dueño y `/deshacer`.

### Scripts de reintento/reproceso

`scripts/reintentar-subida.mjs`, `scripts/reprocesar-obsoletos.mjs`,
`scripts/reintentar-verificaciones.mjs` y `scripts/reprocesar.mjs`
siguen la misma suerte que sus workflows (arriba). El reproceso manual
(`reprocesar.yml`) se queda como herramienta: releer un archivo con el
lector de hoy es una operación legítima que la cola no sustituye.

### Retirado en la Fase 5 (36 → 31 workflows)

Sólo correcciones puntuales ya aplicadas, manuales (nunca se disparaban
solas), una por commit reversible:

| Retirado | Por qué era obsoleto |
| --- | --- |
| `corregir-urbanismo-electrica.yml` + script | Corrección de la revisión 100; el propio workflow decía «se elimina tras confirmarla» |
| `corregir-descubiertas-tema-semana4.yml` + SQL 24/08/2026 | SQL de un único fin ya aplicado |
| `reponer-raiz-discoveredsections.yml` + SQL 24/08/2026 | Segunda parte de la misma corrección de agosto |
| `ver-discovered-points.yml` + script | Diagnóstico con dos ids fijos en el código; equivalente general: `comprobar-cargas.yml` con `detalle=secciones`/`claves` |
| `cerrar-historico-junio.yml` + script | Cierre aplicado una vez (el script detectaba «ya está marcado»); la regla sigue en la prueba y en `historical/` |

Recuperar cualquiera: `git revert` de su commit o sacarlo del historial.

### Se queda, con paso de retirada posterior

Cuando la cola esté encendida para **todos** los tipos no pesados y
lleve un periodo de observación sin atascos (sugerido: dos semanas con
el outbox limpio), en este orden y un cambio por PR:

1. Quitar el cron de `reintentar-subida-diferida.yml` (dejar el
   `workflow_dispatch` como herramienta manual) y el barrido «subidas»
   del vigilante.
2. Quitar `technicalRetryCandidate` de `scripts/reprocesar-obsoletos.mjs`
   (dejar la relectura por versión).
3. Retirar el procesado diferido en `waitUntil` y
   `lib/deferred-upload-retry-trigger.ts` de la ruta de subida.
4. Revisar `adaptar-propuestas.yml`: si ya no quedan propuestas
   pendientes de antes de la publicación automática, retirarlo.

## Workflows que quedan (31)

Cómo desactivar cualquiera: GitHub → Actions → workflow → «···» →
*Disable workflow* (reversible), o quitar su bloque `schedule:` en un
PR si sólo se quiere parar el cron. Los manuales (`workflow_dispatch`)
no corren si nadie los lanza. Secretos: sólo nombres; los valores viven
en GitHub → Settings → Secrets y en los secretos del Worker.

Abreviaturas de secretos: `DEPLOY_VERIFY_*` =
`DEPLOY_VERIFY_EMAIL`/`DEPLOY_VERIFY_PIN` (cuenta del dueño para leer
producción); `CLOUDFLARE_*` = `CLOUDFLARE_API_TOKEN`/
`CLOUDFLARE_ACCOUNT_ID`; `STAGING_VERIFY_*` igual para staging.

### Automáticos

| Workflow | Qué hace | Cuándo | Secretos |
| --- | --- | --- | --- |
| `ci.yml` | Typecheck, lint, build y pruebas | Cada PR + manual | — |
| `deploy.yml` | Despliega producción (pruebas + ensayo con archivos reales + `wrangler deploy` + verificación) | Push a `main` + manual | `CLOUDFLARE_*`, `DEPLOY_VERIFY_*` |
| `verificar-carga.yml` | Verifica una carga, avisa y, si hay anomalía, circuito de arreglo con Claude (ver arriba) | Disparo del Worker al subir + manual | `DEPLOY_VERIFY_*`, `CLAUDE_CODE_OAUTH_TOKEN`, `AUTOMERGE_TOKEN` |
| `responder-carga.yml` | Convierte `/A`, `/deshacer`, `/decido …` del dueño en encargo | Comentario en incidencia de carga | — (token del workflow) |
| `procesar-cola.yml` | Lee y publica los archivos en cola con el Worker corriendo en el runner (`docs/plan-gratuito-cloudflare.md`) | Aviso del Worker al subir + vigilante cada 15 min + cron 6 h + manual | `CLOUDFLARE_*`, `DEPLOY_VERIFY_*`, `OPENAI_API_KEY` (opcional) |
| `reintentar-subida-diferida.yml` | Reintenta expedientes atascados en «recibido» | Cron 6 h (segunda red) + disparo al diferir + manual | `DEPLOY_VERIFY_*` |
| `reprocesar-obsoletos.yml` | Relee expedientes con lector antiguo (lotes de 5) | Cron 6 h (segunda red) + manual (simula por defecto) | `DEPLOY_VERIFY_*` |
| `convertir-mpp.yml` | Project `.mpp` → XML y lectura | Cron 6 h (segunda red) + disparo al subir + manual | `DEPLOY_VERIFY_*` |
| `convertir-xls.yml` | Excel antiguo `.xls` → `.xlsx` | Cron 6 h (segunda red) + disparo al subir + manual | `DEPLOY_VERIFY_*` |
| `comprimir-pdf.yml` | Comprime PDF > 15 MB y lee la copia ligera | Cron 6 h (segunda red) + disparo al subir + manual | `DEPLOY_VERIFY_*` |
| `convertir-dwg.yml` | DWG → vista PNG navegable reingerida | Cron 6 h (segunda red) + manual | `DEPLOY_VERIFY_*` |
| `reintentar-verificaciones.yml` | Verificaciones/revisiones/PR sin terminar (máx. 3 reintentos) | Cron 3 h + disparo del vigilante + manual | `CLOUDFLARE_*` |
| `auditoria-nocturna.yml` | Auditoría de producción; si falla, incidencia | Diaria 12:17 UTC + manual | `DEPLOY_VERIFY_*` |
| `backup-produccion.yml` | Copia de producción y restauración de prueba | Diaria 04:43 UTC + manual | `CLOUDFLARE_*`, `DEPLOY_VERIFY_*` |

Si una tarea programada falla, abre incidencia
(`.github/actions/avisar-fallo-cron`). Los cron de GitHub van en UTC y a
veces se retrasan horas: por eso existe el vigilante de Cloudflare.

### Manuales de operación y diagnóstico

| Workflow | Qué hace | Secretos |
| --- | --- | --- |
| `comprobar-cargas.yml` | Diagnóstico principal: `detalle` = `0`, `auditoria-flujo`, `claves`, `secciones`, `vigilante`, `ensayo`, `informe`, `seguridad`, `texto-pdf`, `migrar-cortes`… Sin importes | `DEPLOY_VERIFY_*`, `CLOUDFLARE_*` |
| `migrate-d1.yml` | Aplica UNA migración de `drizzle/` a producción, con confirmación escrita. **Pendiente**: entrada `entorno` para staging (ver abajo) | `CLOUDFLARE_*` |
| `reprocesar.yml` | Relee un archivo con el pipeline actual (simula por defecto) | `DEPLOY_VERIFY_*` |
| `diagnostico-reproceso.yml` | Estado de ingesta de un archivo (sólo estados y nombres de clave) | `DEPLOY_VERIFY_*` |
| `leer-verificacion-posterior.yml` | Por qué una revisión quedó `verificacion_posterior_fallida` (sólo lectura D1) | `CLOUDFLARE_*` |
| `buscar-candidato.yml` | Busca candidatos de sección por etiqueta en D1 (sólo lectura) | `CLOUDFLARE_*` |
| `ver-seccion-descubierta.yml` | Contenido de una sección descubierta (cifras ocultas) | `DEPLOY_VERIFY_*` |
| `aprobar.yml` | Publica propuestas preparadas de un expediente (simula por defecto) | `DEPLOY_VERIFY_*` |
| `adaptar-propuestas.yml` | Recupera propuestas anteriores a la publicación automática (simula por defecto) | `DEPLOY_VERIFY_*` |
| `reconocer-revisiones.yml` | Cierra avisos de revisión ya diagnosticados, sin tocar datos (simula por defecto) | `DEPLOY_VERIFY_*` |
| `restaurar.yml` | Restaura expedientes retirados y recompone datos (simula por defecto) | `DEPLOY_VERIFY_*` |
| `recuperar-ventas.yml` | Deshace un reemplazo que no publicó (simula por defecto) | `DEPLOY_VERIFY_*` |
| `subir-lote.yml` | Sube un directorio de archivos por la API real | `DEPLOY_VERIFY_*` |
| `configure-push-keys.yml` | Genera claves VAPID y las guarda como secretos del Worker. **Sustituye las existentes: rompe suscripciones push** | `CLOUDFLARE_*` |

### Staging

| Workflow | Qué hace | Secretos |
| --- | --- | --- |
| `staging-provisionar.yml` | Crea D1 + R2 de staging y aplica **toda** la cadena de migraciones (sólo primera vez: sobre una base ya creada falla) | `CLOUDFLARE_*` |
| `staging-configurar-secretos.yml` | Secretos del Worker de staging | `CLOUDFLARE_*`, `STAGING_VERIFY_*` |
| `staging-deploy.yml` | Despliega la rama elegida al Worker de staging | `CLOUDFLARE_*` |
| `staging-probar.yml` | Sube los fixtures a staging por su API real | `STAGING_VERIFY_*` |

## Orden de fusión y despliegue de la pila

1. **Revisar y fusionar en orden**: #330 → #331 → #332 → #333 → #334 →
   Fase 5. Cada PR está apilado sobre el anterior; al fusionar uno,
   GitHub re-apunta el siguiente. Fusión con squash, CI verde.
   Ojo: cada fusión en `main` **despliega producción** (`deploy.yml`).
   Con los interruptores apagados el comportamiento no cambia, pero el
   código nuevo sí entra: fusionar de uno en uno y mirar el despliegue
   y el panel entre fase y fase, no las seis seguidas.
2. **Migraciones antes que el código que las usa.** Las migraciones no
   van en el despliegue: se aplican a mano con `migrate-d1.yml`
   (confirmación `aplicar`), una a una y en orden:
   `0031_cola_durable_outbox.sql`, `0032_auto_publish_expediente.sql`,
   `0033_perfiles_detectados.sql`, `0034_corte_explicito.sql`,
   `0035_subida_directa_r2.sql`. Todas aditivas. Aplicar primero en
   staging, probar, y después en producción, antes
   de fusionar la fase que las necesita (0031-0032 antes de #332,
   0033-0034 antes de #333, 0035 antes de #334). Reaplicar una ya
   aplicada falla en voz alta sin dejar la base a medias.
   Nota: el Worker selecciona columnas nuevas desde el arranque; si se
   despliega código sin su migración, fallará. Por eso el orden es
   migración → fusión.
   **Hueco conocido**: `migrate-d1.yml` hoy sólo aplica a producción.
   La Fase 5 preparó una entrada `entorno` (produccion/staging), pero
   la integración de GitHub usada para subir la rama no puede crear ni
   actualizar archivos de workflow (403), así que ese cambio **no va en
   el PR** y hay que aplicarlo con credenciales git normales o a mano
   en la web de GitHub antes de migrar staging por esta vía. Mientras
   tanto, staging se migra desde un ordenador con credenciales de
   Cloudflare:
   `npx wrangler d1 execute araya-centro-control-d1-staging --remote --file=drizzle/<archivo> --config wrangler.staging.jsonc`,
   una migración cada vez y en orden. No usar
   `staging-provisionar.yml` para esto: reaplica la cadena entera y
   falla sobre una base ya creada.
3. **Staging primero en cada fase**: `staging-deploy.yml` desde la rama
   del PR + `staging-probar.yml`, y sólo después fusionar.

## Pasos manuales en Cloudflare (una vez, por entorno)

Nada de esto consta hecho todavía; sin estos pasos la cola y la subida
directa responden «sin configurar» y se usa el circuito de siempre.

### Cola durable (Fase 2)

```bash
npx wrangler queues create araya-archivos
npx wrangler queues create araya-archivos-dlq
npx wrangler queues create araya-archivos-staging
npx wrangler queues create araya-archivos-staging-dlq
npx wrangler secret put COLA_INTERNA_TOKEN --config wrangler.deploy.jsonc
# y lo mismo con --config wrangler.staging.jsonc (otro valor)
```

Después declarar producer/consumer en `wrangler.deploy.jsonc` y
`wrangler.staging.jsonc` (JSON exacto en `docs/cola-durable.md`) y
desplegar con el interruptor aún apagado. Sin `COLA_INTERNA_TOKEN` el
consumidor no procesa y los trabajos esperan visibles en el outbox: es
deliberado. Sin colas declaradas, el cron de 15 min drena el outbox
igual (durable, más lento): las colas aceleran, no son requisito para
encender en staging.

### Subida directa a R2 (Fase 4)

Token R2 *Object Read & Write* acotado a un solo bucket por entorno,
secretos `R2_S3_ACCESS_KEY_ID`, `R2_S3_SECRET_ACCESS_KEY` y
`R2_ACCOUNT_ID` en cada Worker, y política CORS del bucket con el
origen exacto del panel (nunca `*`). Pasos exactos en
`docs/subida-directa-r2.md`.

## Encendido (staging primero, por tipos)

1. **Antes de encender la cola, revisar los contrastes históricos.**
   La migración `0032` pone `auto_publish=1` por defecto, también en
   expedientes antiguos que quedaron en «contraste» esperando revisión
   manual deliberada: al encender, el barrido encolaría su publicación
   automática si no tienen discrepancias. Contar antes (sólo recuentos,
   sin importes), p. ej. con `comprobar-cargas.yml` o una consulta D1
   de recuento por estado, y decidir caso a caso: los que deban seguir
   esperando a una persona necesitan `auto_publish=0` antes del
   encendido. Desde la Fase 5 el barrido respeta `COLA_DURABLE_TIPOS`,
   así que encender sólo para `csv` no toca contrastes de otros tipos:
   revisar por tipo antes de ampliar cada uno.
2. **Cola en staging**: `COLA_DURABLE=1`, `COLA_DURABLE_TIPOS=csv` en
   `wrangler.staging.jsonc`, desplegar staging, subir un CSV real y
   comprobar expediente, `file_processing_jobs` y aviso. Ampliar tipos
   uno a uno. Staging no tiene cron: el drenado allí depende del
   consumer de Queues si está declarado; sin él, los trabajos esperan
   en el outbox (visible, no perdido).
3. **Cola en producción**: mismo orden, tipo seguro primero
   (`csv`), observar unos días estados/intentos/motivos del outbox y el
   vigilante (`comprobar-cargas.yml` → `detalle=vigilante`), y ampliar
   `COLA_DURABLE_TIPOS` hasta vacío (= todos). Al ampliar, el vigilante
   deja de pedir el barrido «subidas» para los tipos migrados solo.
4. **Subida directa**: sólo en staging primero
   (`SUBIDA_DIRECTA_R2=1` en staging, con token/CORS de staging),
   probar subida grande y confirmación, y después producción. Con el
   interruptor apagado o sin credenciales el panel usa la vía habitual.

## Si un archivo falla: qué mirar

1. **El expediente en el panel**: estado, resumen y motivo visible. Un
   rechazo determinista queda «observado» con su motivo y no se
   reintenta en bucle; una revisión manual deliberada espera a una
   persona, no a un reintento.
2. **Registro del Worker**: buscar `[araya-error]` (JSON con `fileId`,
   `etapa`, `motivo` saneado y `hora`) en los registros de Cloudflare.
   Etapas típicas: `disparo_*_sin_token`, `cola_*`,
   `subida_directa_*`, `reparto_notificaciones`.
3. **Outbox** (con la cola encendida): `file_processing_jobs` por
   `file_id` — estado (`pendiente`, `en_curso`, `reintentando`,
   `completado`, `fallido`, `descartado`), intentos (máx. 8, backoff
   30 s → 1 h), lease y `last_error`. `fallido` = sin presupuesto o
   rechazo determinista, con motivo.
4. **Métricas por estado**: `lib/metricas-expedientes.ts` cuenta
   expedientes por estado y los atascados > 48 h en estados no finales
   (todavía no expuesta en una ruta; la función y su prueba existen).
   Mientras tanto: `comprobar-cargas.yml` (`detalle=auditoria-flujo`,
   `detalle=vigilante`) y la incidencia «🔎 Revisar carga» si la
   verificación encontró anomalía.
5. **Nunca** volver a subir el archivo para «forzar» una cifra, ni
   tocar datos de producción a mano: arreglo por código + prueba + PR,
   o reproceso con `reprocesar.yml` simulando antes.

## Cómo revertir cada fase

Interruptores primero (minutos, sin desplegar código nuevo salvo el
cambio de `vars`), revert de PR después. Las migraciones son aditivas
y **no se deshacen**: una tabla/columna nueva sin uso no hace daño y
borrarla sí podría.

| Fase | Reversión inmediata | Reversión completa |
| --- | --- | --- |
| 0 | — (sólo registra) | Revert del PR |
| 1 | — | Revert del PR |
| 2 | `COLA_DURABLE=0` y redesplegar: las subidas nuevas vuelven al circuito anterior; lo ya encolado se drena o queda visible en el outbox | Revert del PR (0031/0032 quedan, inertes) |
| 3 | — (sin interruptor: la huella manda al desplegar) | Revert del PR (0033/0034 quedan, inertes). Por eso staging y las reglas por confirmar van antes |
| 4 | `SUBIDA_DIRECTA_R2=0`: el panel vuelve a la vía habitual; el barrido sigue limpiando sesiones caducadas | Revert del PR (0035 queda, inerte); revocar el token R2 si se creó |
| 5 | — | Revert por commit: cada retirada y el cambio del vigilante son commits separados |

Si un despliegue falla por red, relanzar `deploy.yml` a mano. Si el
ensayo con archivos reales detiene un despliegue por un cambio de
lector intencionado, `ENSAYO_SOLO_AVISA=1` lo deja en aviso (ver
`AGENTS.md`).
