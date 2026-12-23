import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  CADUCIDAD_SUBIDA_DIRECTA_SEGUNDOS,
  LIMITES_SUBIDA_DIRECTA,
  Sha256Incremental,
  claveObjetoDirecto,
  configuracionQueFalta,
  contenidoCoincideConExtension,
  decidirConfirmacion,
  firmarSubidaDirectaR2,
  firmarUrlS3,
  hexABase64,
  leerConfiguracion,
  sesionParaLimpiar,
  sha256DeFlujo,
  subidaDirectaActiva,
  validarDeclaracion,
} from "../lib/subida-directa.ts";

const RAIZ = new URL("../", import.meta.url);
const HUELLA = "a".repeat(64);

test("interruptor apagado por defecto y configuración incompleta sin valores", () => {
  assert.equal(subidaDirectaActiva({}), false);
  assert.equal(subidaDirectaActiva({ SUBIDA_DIRECTA_R2: "0" }), false);
  assert.equal(subidaDirectaActiva({ SUBIDA_DIRECTA_R2: "1" }), true);
  assert.deepEqual(configuracionQueFalta({}), [
    "R2_ACCOUNT_ID",
    "R2_BUCKET_NAME",
    "R2_S3_ACCESS_KEY_ID",
    "R2_S3_SECRET_ACCESS_KEY",
  ]);
  assert.equal(leerConfiguracion({ R2_ACCOUNT_ID: "cuenta" }), null);
  const config = leerConfiguracion({
    R2_ACCOUNT_ID: "cuenta",
    R2_BUCKET_NAME: "bucket",
    R2_S3_ACCESS_KEY_ID: "clave",
    R2_S3_SECRET_ACCESS_KEY: "secreto",
  });
  assert.equal(config.bucket, "bucket");
});

test("límites por tipo con mensaje claro en español", () => {
  const pdfGrande = validarDeclaracion({
    fileName: "reporte.pdf",
    sizeBytes: 150 * 1024 * 1024,
    mimeType: "application/pdf",
    sha256: HUELLA,
  });
  assert.equal(pdfGrande.ok, true, "un PDF grande cabe por la vía directa");
  const pdfExcesivo = validarDeclaracion({
    fileName: "reporte.pdf",
    sizeBytes: LIMITES_SUBIDA_DIRECTA.pdf + 1,
    mimeType: "application/pdf",
    sha256: HUELLA,
  });
  assert.equal(pdfExcesivo.ok, false);
  assert.equal(pdfExcesivo.estadoHttp, 413);
  assert.match(pdfExcesivo.mensaje, /límite de 200 MB para archivos \.pdf/);
  const excelExcesivo = validarDeclaracion({
    fileName: "cubicacion.xlsx",
    sizeBytes: 60 * 1024 * 1024,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sha256: HUELLA,
  });
  assert.equal(excelExcesivo.ok, false);
  assert.match(excelExcesivo.mensaje, /límite de 50 MB para archivos \.xlsx/);
});

test("declaración: formato, vacío, tipo incoherente y huella inválida se rechazan", () => {
  assert.equal(validarDeclaracion({
    fileName: "programa.exe", sizeBytes: 10, mimeType: "", sha256: HUELLA,
  }).codigo, "formato_no_admitido");
  assert.equal(validarDeclaracion({
    fileName: "vacio.pdf", sizeBytes: 0, mimeType: "application/pdf", sha256: HUELLA,
  }).codigo, "archivo_vacio");
  const incoherente = validarDeclaracion({
    fileName: "foto.pdf", sizeBytes: 10, mimeType: "image/png", sha256: HUELLA,
  });
  assert.equal(incoherente.codigo, "tipo_no_coincide");
  assert.match(incoherente.mensaje, /no coincide con la extensión \.pdf/);
  assert.equal(validarDeclaracion({
    fileName: "ok.pdf", sizeBytes: 10, mimeType: "application/pdf", sha256: "xyz",
  }).codigo, "huella_no_valida");
  // Alias habituales y tipo genérico se aceptan; manda el canónico firmado.
  const alias = validarDeclaracion({
    fileName: "plano.dwg", sizeBytes: 10, mimeType: "application/acad", sha256: HUELLA,
  });
  assert.equal(alias.ok, true);
  assert.equal(alias.mimeCanonico, "image/vnd.dwg");
});

test("magic bytes: el contenido manda sobre el nombre", () => {
  const casos = [
    [Buffer.from("%PDF-1.7 resto"), "pdf", true],
    [Buffer.from("MZ ejecutable"), "pdf", false],
    [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), "png", true],
    [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), "jpg", true],
    [Buffer.from("PK\x03\x04 resto"), "xlsx", true],
    [Buffer.from("PK\x03\x04 resto"), "docx", true],
    [Buffer.from("%PDF-1.7"), "xlsx", false],
    [Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1]), "xls", true],
    [Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1]), "mpp", true],
    [Buffer.from("AC1032 resto"), "dwg", true],
    [Buffer.from("no es un plano"), "dwg", false],
    [Buffer.from('{"a":1}'), "json", true],
    [Buffer.from("<html></html>"), "json", false],
    [Buffer.from("<?xml version=\"1.0\"?>"), "xml", true],
    [Buffer.from("a,b,c\n1,2,3\n"), "csv", true],
    [Buffer.from([0x00, 0x01, 0x02, 0x03]), "csv", false],
    [Buffer.alloc(0), "pdf", false],
  ];
  for (const [bytes, extension, esperado] of casos) {
    assert.equal(
      contenidoCoincideConExtension(new Uint8Array(bytes), extension).ok,
      esperado,
      `${extension} con ${bytes.subarray(0, 8)}`,
    );
  }
  assert.match(
    contenidoCoincideConExtension(new Uint8Array(Buffer.from("MZ")), "pdf").mensaje,
    /no corresponde a un \.pdf/,
  );
});

test("SHA-256 incremental coincide con la huella de referencia por trozos", async () => {
  for (const tamano of [0, 1, 55, 56, 64, 65, 119, 128, 1_000, 100_000]) {
    const datos = randomBytes(tamano);
    const huella = new Sha256Incremental();
    for (let i = 0; i < datos.length; i += 7) {
      huella.actualizar(datos.subarray(i, i + 7));
    }
    assert.equal(
      huella.digestHex(),
      createHash("sha256").update(datos).digest("hex"),
      `tamaño ${tamano}`,
    );
  }
  const datos = randomBytes(50_000);
  const flujo = new ReadableStream({
    start(controlador) {
      for (let i = 0; i < datos.length; i += 4_096) {
        controlador.enqueue(datos.subarray(i, i + 4_096));
      }
      controlador.close();
    },
  });
  const resultado = await sha256DeFlujo(flujo);
  assert.equal(resultado.bytes, datos.length);
  assert.equal(resultado.sha256, createHash("sha256").update(datos).digest("hex"));
});

test("firma SigV4 reproduce el vector conocido de la documentación de AWS", async () => {
  const url = await firmarUrlS3({
    metodo: "GET",
    host: "examplebucket.s3.amazonaws.com",
    ruta: "/test.txt",
    cabeceras: {},
    expiraSegundos: 86_400,
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
    ahora: new Date("2013-05-24T00:00:00Z"),
  });
  assert.equal(
    url,
    "https://examplebucket.s3.amazonaws.com/test.txt"
      + "?X-Amz-Algorithm=AWS4-HMAC-SHA256"
      + "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request"
      + "&X-Amz-Date=20130524T000000Z"
      + "&X-Amz-Expires=86400"
      + "&X-Amz-SignedHeaders=host"
      + "&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});

test("la URL de subida ata clave, tipo, tamaño exacto y huella, con caducidad corta", async () => {
  const sha256 = createHash("sha256").update("contenido").digest("hex");
  const firmada = await firmarSubidaDirectaR2({
    config: {
      accountId: "cuenta-ejemplo",
      bucket: "araya-centro-control-files",
      accessKeyId: "clave-ejemplo",
      secretAccessKey: "secreto-ejemplo",
    },
    claveObjeto: claveObjetoDirecto("expediente-1", "reporte.pdf"),
    mimeCanonico: "application/pdf",
    sizeBytes: 123_456,
    sha256,
    fileId: "expediente-1",
    ahora: new Date("2026-12-13T12:00:00Z"),
  });
  const url = new URL(firmada.url);
  assert.equal(url.hostname, "araya-centro-control-files.cuenta-ejemplo.r2.cloudflarestorage.com");
  assert.equal(url.pathname, "/direct-uploads/expediente-1/reporte.pdf");
  assert.equal(url.searchParams.get("X-Amz-Expires"), String(CADUCIDAD_SUBIDA_DIRECTA_SEGUNDOS));
  assert.ok(CADUCIDAD_SUBIDA_DIRECTA_SEGUNDOS <= 30 * 60);
  const firmadas = url.searchParams.get("X-Amz-SignedHeaders");
  for (const cabecera of [
    "host", "content-type", "content-length",
    "x-amz-checksum-sha256", "x-amz-meta-araya-file-id", "x-amz-meta-araya-sha256",
  ]) {
    assert.ok(firmadas.split(";").includes(cabecera), `falta firmar ${cabecera}`);
  }
  assert.equal(firmada.cabeceras["Content-Type"], "application/pdf");
  assert.equal(firmada.cabeceras["x-amz-checksum-sha256"], hexABase64(sha256));
  assert.equal(firmada.cabeceras["x-amz-meta-araya-file-id"], "expediente-1");
  assert.ok(!("Content-Length" in firmada.cabeceras), "el navegador pone el tamaño según el cuerpo");
  assert.equal(firmada.expiraEn, "2026-12-13T12:30:00.000Z");
  assert.ok(!firmada.url.includes("secreto-ejemplo"), "el secreto nunca viaja en la URL");
});

test("confirmación: solo la persona emisora, sin caducar y una sola vez", () => {
  const ahora = new Date("2026-12-13T12:00:00Z");
  const sesion = {
    id: "s1",
    uploaderEmail: "obra@ejemplo.es",
    status: "pendiente",
    expiresAt: "2026-12-13T12:30:00.000Z",
    cleanedAt: "",
  };
  assert.equal(decidirConfirmacion({ sesion, emailUsuario: "obra@ejemplo.es", ahora }).accion, "confirmar");
  const ajena = decidirConfirmacion({ sesion, emailUsuario: "otra@ejemplo.es", ahora });
  assert.equal(ajena.accion, "rechazar");
  assert.equal(ajena.estadoHttp, 403);
  const caducada = decidirConfirmacion({
    sesion, emailUsuario: "obra@ejemplo.es", ahora: new Date("2026-12-13T12:31:00Z"),
  });
  assert.equal(caducada.codigo, "sesion_caducada");
  assert.equal(
    decidirConfirmacion({ sesion: { ...sesion, status: "confirmada" }, emailUsuario: "obra@ejemplo.es", ahora }).accion,
    "ya_confirmada",
  );
  assert.equal(
    decidirConfirmacion({ sesion: { ...sesion, status: "rechazada" }, emailUsuario: "obra@ejemplo.es", ahora }).codigo,
    "sesion_rechazada",
  );
});

test("limpieza: caducadas sin confirmar y rechazadas sin borrar; confirmadas jamás", () => {
  const base = {
    id: "s1",
    uploaderEmail: "obra@ejemplo.es",
    expiresAt: "2026-12-13T12:00:00.000Z",
    cleanedAt: "",
  };
  // Aún dentro del margen de gracia: no se toca.
  assert.equal(sesionParaLimpiar(
    { ...base, status: "pendiente" }, new Date("2026-12-13T12:10:00Z")), false);
  // Caducada y pasado el margen: huérfano a borrar.
  assert.equal(sesionParaLimpiar(
    { ...base, status: "pendiente" }, new Date("2026-12-13T12:16:00Z")), true);
  assert.equal(sesionParaLimpiar(
    { ...base, status: "confirmando" }, new Date("2026-12-13T13:00:00Z")), true);
  assert.equal(sesionParaLimpiar(
    { ...base, status: "rechazada" }, new Date("2026-12-13T12:01:00Z")), true);
  assert.equal(sesionParaLimpiar(
    { ...base, status: "rechazada", cleanedAt: "2026-12-13T12:02:00.000Z" },
    new Date("2026-12-13T13:00:00Z")), false);
  assert.equal(sesionParaLimpiar(
    { ...base, status: "confirmada" }, new Date("2026-12-14T12:00:00Z")), false);
});

test("contrato: subida directa encendida en producción, apagada en staging, bucket propio", async () => {
  const deploy = JSON.parse(await readFile(new URL("wrangler.deploy.jsonc", RAIZ), "utf8"));
  assert.equal(deploy.vars.SUBIDA_DIRECTA_R2, "1");
  assert.equal(
    deploy.vars.R2_BUCKET_NAME,
    deploy.r2_buckets.find((bucket) => bucket.binding === "FILES").bucket_name,
  );
  const staging = await readFile(new URL("wrangler.staging.jsonc", RAIZ), "utf8");
  assert.match(staging, /"SUBIDA_DIRECTA_R2": "0"/);
  assert.match(staging, /"R2_BUCKET_NAME": "araya-centro-control-staging-files"/);
});

test("contrato: rutas con sesión, verificación antes de crear y barrido en el cron", async () => {
  const autorizar = await readFile(new URL("app/api/files/direct-upload/route.ts", RAIZ), "utf8");
  const confirmar = await readFile(new URL("app/api/files/direct-upload/confirm/route.ts", RAIZ), "utf8");
  assert.match(autorizar, /requireApiUser\(\)/);
  assert.match(confirmar, /requireApiUser\(\)/);
  assert.doesNotMatch(autorizar + confirmar, /readUploadAgentToken/,
    "la vía directa es solo para personas con sesión, no tokens automáticos");

  const run = await readFile(new URL("lib/subida-directa-run.ts", RAIZ), "utf8");
  assert.match(run, /subida_directa_apagada/);
  assert.match(run, /subida_directa_sin_configurar/);
  assert.match(run, /files\.head\(sesion\.storageKey\)/);
  assert.match(run, /contenidoCoincideConExtension/);
  assert.match(run, /sha256DeFlujo/);
  assert.match(run, /encolarProcesado/);
  assert.match(run, /triggerDeferredUploadRetry/);
  // La verificación va antes de insertar el expediente.
  assert.ok(
    run.indexOf("contenidoCoincideConExtension") < run.indexOf("insert(uploadedFiles)"),
    "ningún expediente nace sin verificar el objeto",
  );

  const worker = await readFile(new URL("worker/index.ts", RAIZ), "utf8");
  assert.match(worker, /limpiarSubidasDirectasCaducadas/);
});

test("contrato: el panel cae a la subida habitual si la directa no está disponible", async () => {
  const panel = await readFile(new URL("app/dashboard-client.tsx", RAIZ), "utf8");
  assert.match(panel, /uploadProjectFileDirecto/);
  assert.match(panel, /subida_directa_apagada/);
  assert.match(panel, /subida_directa_sin_configurar/);
  // La vía habitual sigue existiendo como respaldo.
  assert.match(panel, /fetch\("\/api\/files", \{ method: "POST", body: formData \}\)/);
  // Y la confirmación reintenta sin duplicar (un solo uso en servidor).
  assert.match(panel, /ya_confirmada/);
});

test("migración 0035 aditiva con la tabla de sesiones y su diario", async () => {
  const sql = await readFile(new URL("drizzle/0035_subida_directa_r2.sql", RAIZ), "utf8");
  assert.match(sql, /CREATE TABLE `direct_upload_sessions`/);
  assert.doesNotMatch(sql, /DROP|DELETE FROM|ALTER TABLE `uploaded_files`/);
  const diario = JSON.parse(await readFile(new URL("drizzle/meta/_journal.json", RAIZ), "utf8"));
  assert.ok(diario.entries.some((entry) => entry.tag === "0035_subida_directa_r2"));
  const esquema = await readFile(new URL("db/schema.ts", RAIZ), "utf8");
  assert.match(esquema, /directUploadSessions = sqliteTable/);
});
