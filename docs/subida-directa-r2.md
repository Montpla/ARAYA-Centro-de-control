# Subida directa a R2 (Fase 4)

Estado: código en el repositorio, **interruptor apagado**
(`SUBIDA_DIRECTA_R2: "0"` en `vars` de `wrangler.deploy.jsonc` y
`wrangler.staging.jsonc`) y **sin credenciales S3 de R2 todavía**: no
existen en el repo ni consta que existan en la cuenta de Cloudflare.
Con el interruptor apagado, o encendido pero sin credenciales, el panel
sigue usando la subida habitual por el Worker y nada cambia. La vía
directa no está activa hasta completar los pasos manuales de abajo y
probarla en staging.

## Cómo funciona cuando se enciende

1. El panel huella el archivo en streaming (SHA-256 incremental,
   `lib/subida-directa.ts`) y pide autorización a
   `POST /api/files/direct-upload`. Solo personas con sesión y permiso de
   subida; la entrega financiera exige el mismo permiso que hoy.
2. El servidor valida lo declarado (extensión en lista blanca, límite por
   tipo, tipo MIME coherente, huella), guarda la sesión en D1
   (`direct_upload_sessions`, migración `0035`) y firma un PUT directo a
   R2 (SigV4 con WebCrypto, sin dependencias): clave fijada por el
   servidor `direct-uploads/<id>/<nombre>`, tipo canónico, tamaño exacto
   y suma SHA-256 atados en la firma, caducidad de 30 minutos. El id de
   la sesión es el id del expediente que nacerá al confirmar.
3. El navegador sube el archivo directo a R2. Los bytes no pasan por la
   memoria del Worker.
4. El panel confirma en `POST /api/files/direct-upload/confirm`. El
   servidor verifica el objeto real antes de crear nada: existencia,
   tamaño real igual al declarado, content-type igual al firmado, magic
   bytes acordes a la extensión y SHA-256 igual al declarado. La huella
   se comprueba con la suma que R2 expone del objeto cuando la trae (la
   firma ató `x-amz-checksum-sha256`, así que R2 ya la validó al recibir
   el PUT); si R2 no la expone, se calcula en streaming sin cargar el
   archivo entero. El ETag no se usa como huella: es un MD5 del objeto
   simple y no identifica el contenido con la garantía de SHA-256.
5. Solo entonces nace el expediente en «recibido» (provisional y
   fail-closed, como hoy) y su procesado sigue por el circuito de
   siempre: cola durable si está encendida para ese tipo, conversiones
   pesadas (.mpp, .xls, PDF grande) a GitHub Actions, .dwg al vigilante,
   y si no el reintento diferido que ya rescata expedientes en
   «recibido». Un duplicado por huella no crea otra copia y su objeto
   directo se borra.
6. La confirmación solo vale para la persona a la que se emitió la
   autorización, sin caducar y una sola vez (reclamo CAS en D1; una
   segunda confirmación responde «ya confirmada» con el mismo
   expediente, sin duplicarlo).
7. Subida nunca confirmada: al caducar (30 min) más 15 min de gracia, el
   barrido del cron de 15 minutos borra el objeto y marca la sesión
   expirada; las rechazadas se borran al rechazar y el barrido reintenta
   si ese borrado falló. Antes de borrar se comprueba que ningún
   expediente usa esa clave. El barrido corre aunque el interruptor se
   apague con sesiones vivas, y no hace nada si la tabla aún no existe.

## Límites por tipo

Acordes al lector que procesa cada tipo, con mensaje claro antes de
subir (nunca un 503 genérico a mitad):

| Tipos | Límite | Por qué |
| --- | --- | --- |
| PDF, DWG | 200 MB | Su procesado pesado ya sale del Worker (compresión/conversión en GitHub) |
| MPP | 100 MB | Conversión fuera del Worker |
| ZIP, XLSX, XLS, DOCX, DOC, PPTX, PPT | 50 MB | Se leen dentro del Worker; techo actual |
| PNG, JPG/JPEG, CSV, JSON, XML, HTML/HTM | 25 MB | No necesitan más para su lector |

Convivencia: si la vía directa no está disponible (interruptor apagado,
sin configurar, firma fallida o PUT fallido) y el archivo cabe en la
vía habitual (≤ 50 MB), el panel sube por la habitual sin mostrar error.
Un rechazo de validación (límite, tipo, huella) se muestra tal cual y no
se reintenta por la otra vía.

Ojo: la vía directa quita los bytes del camino de **subida**, no del de
extracción. Los tipos que se leen en el Worker siguen cargándose allí al
procesar (por eso conservan su techo); los grandes de verdad (PDF, DWG,
MPP) ya se procesaban fuera.

## Pasos manuales que faltan en Cloudflare (una vez, por entorno)

### 1. Crear el token R2 con permisos acotados al bucket

En el panel de Cloudflare: **R2 → Manage R2 API Tokens → Create API
token**.

- Nombre: `araya-subida-directa-produccion` (y otro
  `araya-subida-directa-staging` para preproducción).
- Permiso: **Object Read & Write** (nunca Admin).
- Alcance: **Apply to specific buckets only** → solo
  `araya-centro-control-files` (en staging, solo
  `araya-centro-control-staging-files`). Un token por entorno: el de
  staging no debe poder tocar el bucket de producción.
- Caducidad: la que se prefiera, anotando la fecha de rotación.

Al crearlo, Cloudflare muestra una sola vez el **Access Key ID** y el
**Secret Access Key**. No se escriben en el repo ni en el chat.

### 2. Guardar los secretos en el Worker

Nombres exactos que espera el código:

- `R2_S3_ACCESS_KEY_ID` — Access Key ID del token.
- `R2_S3_SECRET_ACCESS_KEY` — Secret Access Key del token.
- `R2_ACCOUNT_ID` — id de la cuenta de Cloudflare (el del endpoint S3
  `https://<cuenta>.r2.cloudflarestorage.com`).

El nombre del bucket no es secreto y ya va en `vars` como
`R2_BUCKET_NAME` en cada configuración.

```bash
npx wrangler secret put R2_S3_ACCESS_KEY_ID --config wrangler.deploy.jsonc
npx wrangler secret put R2_S3_SECRET_ACCESS_KEY --config wrangler.deploy.jsonc
npx wrangler secret put R2_ACCOUNT_ID --config wrangler.deploy.jsonc
# y lo mismo con --config wrangler.staging.jsonc y el token de staging
```

### 3. Política CORS del bucket

Sin CORS, el navegador bloquea el PUT directo aunque la firma sea
válida. En **R2 → bucket → Settings → CORS policy**, una regla por
entorno con el origen exacto del panel (nunca `*`):

Producción (`araya-centro-control-files`):

```json
[
  {
    "AllowedOrigins": ["https://araya-centro-control.grupobricket.workers.dev"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": [
      "content-type",
      "x-amz-checksum-sha256",
      "x-amz-meta-araya-file-id",
      "x-amz-meta-araya-sha256"
    ],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

Staging (`araya-centro-control-staging-files`): igual, con
`https://araya-centro-control-staging.grupobricket.workers.dev`.

### 4. Migración y encendido, staging primero

1. Desplegar con el interruptor aún apagado (la migración `0035` es
   aditiva; el barrido no hace nada hasta que la tabla existe).
2. Completar token, secretos y CORS **solo en staging**, poner
   `"SUBIDA_DIRECTA_R2": "1"` en `wrangler.staging.jsonc` y redesplegar
   staging.
3. Probar en staging, como mínimo:
   - PDF grande (> 50 MB y > 15 MB) y DWG grande: suben, nace el
     expediente y entra su conversión/compresión.
   - Excel, CSV e imagen normales: expediente creado y procesado igual
     que por la vía habitual.
   - Archivo renombrado (p. ej. un ZIP como `.pdf`): rechazado al
     confirmar con motivo claro y sin expediente ni objeto huérfano.
   - Autorización caducada y confirmación repetida: rechazada / «ya
     confirmada» sin duplicar.
   - Subida abandonada sin confirmar: el barrido borra el objeto tras
     caducidad + gracia.
   - Con el interruptor apagado: el panel sube por la vía habitual.
   - Comprobar en el navegador que el PUT directo no falla por CORS ni
     por cabeceras firmadas (en especial `x-amz-checksum-sha256` y el
     `Content-Length` firmado, que pone el navegador según el cuerpo).
4. Solo con staging en verde y aprobación expresa: repetir token,
   secretos y CORS en producción y poner `"SUBIDA_DIRECTA_R2": "1"` en
   `wrangler.deploy.jsonc`.

## Reversión

Poner `"SUBIDA_DIRECTA_R2": "0"` y redesplegar: las subidas nuevas
vuelven a la vía habitual al instante. Las sesiones vivas caducan y el
barrido limpia sus objetos; los expedientes ya confirmados son
indistinguibles de los demás (su original vive bajo
`direct-uploads/<id>/…`, clave que el resto del sistema trata como
cualquier otra). La tabla `direct_upload_sessions` puede quedarse sin
usarse sin dañar nada.

## Riesgos conocidos

- **Firma y CORS sin probar contra R2 real**: la firma SigV4 está
  probada contra el vector conocido de AWS y las cabeceras firmadas son
  las documentadas, pero el PUT directo solo se demuestra en staging
  (paso 4.3). Por eso el interruptor nace apagado.
- **Huella en streaming como respaldo**: si R2 no expone la suma SHA-256
  del objeto, confirmar un archivo de 200 MB calcula la huella en el
  Worker por trozos (memoria acotada, pero CPU proporcional al tamaño).
  Si en staging eso tardara demasiado, la salida es fiarse de la suma
  validada por R2 al recibir el PUT y retirar el respaldo.
- **Extracción sin cambios**: un XLSX de 50 MB sigue leyéndose en el
  Worker; esta fase no promete memoria de extracción, solo de subida.
