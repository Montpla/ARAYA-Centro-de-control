# El Centro de Control en el plan gratuito de Cloudflare

Objetivo del dueño (23/12/2026): no pagar nada. El plan gratuito da 10 ms de
CPU por invocación, 5 M de filas leídas en D1 al día y 100.000 peticiones al
día. Medido entre el 13 y el 23/12/2026, lo que no cabía era la CPU (mediana
de 42 ms por petición y 17 ms por tarea programada) y, en un día de uso, las
filas leídas (13,5 M).

## Cómo cabe

| Pieza | Antes | Ahora |
| --- | --- | --- |
| Sondeos del panel | 4 rutas cada 5 s, recalculadas enteras | Un pulso cada 10 s (`/api/pulso`), y sólo lo que cambió |
| Respuestas sin cambios | 18–46 ms | Una consulta a D1 y «304» (`lib/panel-cache.ts`) |
| Página principal | 74 ms por visita | Copia guardada en R2 por persona y despliegue |
| Lectura de archivos | Segundos dentro del Worker | GitHub Actions (`procesar-cola.yml`), gratis en un repositorio público |
| Tarea programada | Cada 15 min: vigilante, barrido, cola y limpieza | Cada hora: sólo el vigilante, con una única consulta si no hay nada pendiente (`lib/vigilante-rapido.ts`); el resto en `procesar-cola.yml` |

**Contadores de versión.** La migración `0037` crea `panel_versions` y unos
disparadores que suben el contador de cada ámbito con cualquier escritura que
cambie lo que se ve. Si una ruta guardada empieza a leer otra tabla, añade su
disparador y su ámbito en `lib/panel-cache.ts`: si no, serviría datos viejos.

**El Worker dentro de GitHub.** `scripts/worker-en-github.mjs` arranca el mismo
código compilado (`wrangler dev`) con la base D1 y el almacén R2 remotos. La
acción `.github/actions/worker-local` lo prepara y deja su dirección en
`PANEL_API_URL`, que leen los scripts que procesan archivos. No hay dos
lectores que mantener. No envía avisos al móvil (no tiene las claves): los deja
pendientes para el Worker publicado.

## Interruptores (`vars` de `wrangler.deploy.jsonc`)

- `CACHE_PANEL=0`: vuelve a calcular cada petición, como antes.
- `PROCESADO_EN_GITHUB=0`: la lectura vuelve al Worker (sólo sirve en el plan
  de pago).

## Orden de puesta en marcha

Los pasos 1 y 2 se hicieron el 23/12/2026; las medidas y lo pendiente están al
principio de `HANDOFF.md`.

1. Migración `0037` con `migrate-d1.yml` (aditiva). Sin ella el panel sigue
   funcionando como antes, sin ahorro.
2. Fusionar y desplegar.
3. Medir unos días con `comprobar-cargas.yml`: `detalle=uso-cloudflare` (por
   día) y `detalle=cpu-rutas` (por tipo de petición);
   `detalle=panel-cache` comprueba que lo guardado es igual a lo calculado.
4. Sólo entonces cancelar Workers Paid.

## Lo que sigue por encima de 10 ms

La primera petición tras cada cambio (recalcula y guarda), entrar con el PIN y
publicar o aprobar a mano. Son pocas al día; Cloudflare tolera excesos
puntuales y corta los Workers que se pasan de forma habitual, sin publicar una
cifra. Por eso se mide antes de cancelar.
