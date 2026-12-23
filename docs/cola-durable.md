# Cola durable de procesamiento (Fase 2)

Estado: código en el repositorio, **interruptor apagado** (`COLA_DURABLE: "0"`
en `vars` de `wrangler.deploy.jsonc` y `wrangler.staging.jsonc`). Con el
interruptor apagado la subida sigue el circuito anterior (waitUntil +
disparos a GitHub) y nada cambia en producción.

## Cómo funciona cuando se enciende

1. Al diferir una subida cuyo tipo esté migrado, el trabajo queda en el
   outbox de D1 (`file_processing_jobs`, migración `0031`), con clave de
   idempotencia: un solo trabajo vivo por expediente.
2. Si Cloudflare Queues está declarada, se envía un aviso `{jobId, fileId}`;
   si no, el cron de 15 minutos drena el outbox. El outbox manda: perder un
   aviso no pierde el trabajo.
3. El consumidor reclama el trabajo con lease y heartbeat, lee el original
   de R2 por `fileId` y lo procesa por el circuito de ingesta de siempre,
   con la identidad de la persona que subió el archivo.
4. Fallo transitorio o conflicto CAS: reintento con backoff (30 s → 1 h,
   8 intentos) y motivo visible. Rechazo determinista: `fallido` con
   motivo, sin bucle. Lease caducado: otro consumidor puede reclamar.
5. El cron barre además expedientes atascados con salida automática
   (contraste sin discrepancias y con publicación automática pedida
   —`auto_publish` persistido; la revisión manual deliberada espera a una
   persona—, observado transitorio, recibido o
   extracción con lease caducado), paginando el registro completo.
6. Las conversiones pesadas (`.mpp`, `.dwg`, `.xls`, PDF grande) siguen en
   GitHub Actions; la cola no las toca.

## Paso que falta en la cuenta de Cloudflare (manual, una vez)

La cola no existe todavía en la cuenta, y declarar en wrangler una cola
inexistente puede romper el despliegue. Por eso el binding **no** está
declarado aún. Para activarla:

```bash
npx wrangler queues create araya-archivos
npx wrangler queues create araya-archivos-dlq
npx wrangler queues create araya-archivos-staging
npx wrangler queues create araya-archivos-staging-dlq
```

Comprobar que el token de despliegue tiene permisos de Queues y que el plan
de la cuenta las incluye. Después, declarar en `wrangler.deploy.jsonc`
(JSON estricto, sin comentarios):

```json
"queues": {
  "producers": [{ "binding": "COLA_ARCHIVOS", "queue": "araya-archivos" }],
  "consumers": [{
    "queue": "araya-archivos",
    "max_batch_size": 5,
    "max_batch_timeout": 5,
    "max_retries": 3,
    "dead_letter_queue": "araya-archivos-dlq"
  }]
}
```

y lo equivalente con nombres `-staging` en `wrangler.staging.jsonc`.
Desplegar primero con el interruptor aún apagado: el consumer queda
registrado pero no entra tráfico.

## Encendido por tipos y secreto interno

1. Crear el secreto del Worker (valor aleatorio largo, nunca en el repo):

   ```bash
   npx wrangler secret put COLA_INTERNA_TOKEN --config wrangler.deploy.jsonc
   ```

   Sin este secreto el consumidor no procesa: los trabajos esperan en el
   outbox con el motivo visible. Es deliberado.
2. Encender para un tipo seguro primero, editando `vars` y redesplegando:

   ```json
   "vars": { "COLA_DURABLE": "1", "COLA_DURABLE_TIPOS": "csv" }
   ```

3. Observar expedientes y `file_processing_jobs` (estados, intentos,
   motivos) unos días; ampliar `COLA_DURABLE_TIPOS` tipo a tipo. Vacío =
   todos los tipos.
4. Apagar en cualquier momento volviendo a `"COLA_DURABLE": "0"`: las
   subidas nuevas vuelven al circuito anterior y los trabajos ya encolados
   se drenan o quedan visibles en el outbox, nunca se pierden en silencio.

## Aprobación necesaria

Fusionar las fases 0-2 despliega producción automáticamente. Antes de
fusionar: revisión de los PR apilados y, si se quiere, prueba en staging
con el interruptor encendido solo allí.
