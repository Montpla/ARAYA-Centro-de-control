import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { buildUploadNotices } from "../lib/upload-notice.ts";

const ARCHIVO = "Cubicacion_12_Araya_Nov.xlsx";
const ok = { verdict: "ok", checks: [{ id: "integrado", severity: "ok", detail: "Datos publicados en la revisión 150 (78 de 80 propuestos; el resto ya coincidía o era más antiguo)." }], summary: "" };
const curva = { id: "curva_atrasada", severity: "aviso", detail: "La Curva S se quedó en 2026-10 y el corte vigente es 2026-11: falta subir el Excel de la curva reprogramada de ese mes, que fija el ejecutado." };
const avisos = (result, extra = {}) => buildUploadNotices({ fileId: "f1", fileName: ARCHIVO, result, ...extra });

test("un archivo integrado da un solo aviso, con su nombre", () => {
  const [aviso, ...resto] = avisos(ok);
  assert.deepEqual(resto, []);
  assert.equal(aviso.title, `✔ Integrado: ${ARCHIVO}`);
  assert.equal(aviso.kind, "upload_verified");
  assert.match(aviso.body, /revisión 150/);
  // El identificador no cambia entre relecturas: el aviso no se repite.
  assert.equal(aviso.subjectId, "f1:integrado");
  assert.equal(avisos({ ...ok, checks: [{ ...ok.checks[0], detail: "Datos publicados en la revisión 151." }] })[0].subjectId, "f1:integrado");
});

test("si sólo falta el Excel de la curva, el archivo está integrado y el documento que falta se avisa aparte, una vez por mes", () => {
  const resultado = { verdict: "aviso", checks: [curva], summary: "1 punto(s) a revisar: curva_atrasada." };
  const [archivo, falta] = avisos(resultado);
  assert.equal(archivo.title, `✔ Integrado: ${ARCHIVO}`);
  assert.equal(archivo.category, "integrado");
  assert.equal(falta.title, "⚠ Falta el Excel de la curva de noviembre");
  assert.match(falta.body, /provisional.*hasta que la oficina suba el Excel de la curva reprogramada/);
  // Mismo identificador para cualquier archivo del mes: sólo sale una vez.
  assert.equal(falta.subjectId, "falta-curva:2026-11");
  assert.equal(buildUploadNotices({ fileId: "f2", fileName: "otro.pdf", result: resultado })[1].subjectId, "falta-curva:2026-11");
});

test("un reporte que no coincide consigo mismo es para la oficina, con el motivo en claro", () => {
  const [aviso] = avisos({
    verdict: "anomalia",
    checks: [{ id: "autocomprobacion", severity: "anomalia", detail: "Autocomprobación fallida en el reporte semanal de Seguridad: «horas trabajadas» suma 106 por semanas y el propio reporte dice 120 en total." }, curva],
    summary: "2 punto(s) a revisar: autocomprobacion, curva_atrasada.",
  });
  assert.equal(aviso.title, `⚠ La oficina debe revisar este reporte: ${ARCHIVO}`);
  assert.equal(aviso.body, "No se ha publicado porque el documento no coincide consigo mismo: «horas trabajadas» suma 106 por semanas y el propio reporte dice 120 en total. Hay que corregirlo y volver a subirlo.");
  assert.equal(aviso.subjectId, "f1:revisar_oficina");
  assert.equal(aviso.kind, "upload_verification_attention");
});

test("otro problema se explica con su frase, no con identificadores", () => {
  const [aviso] = avisos({
    verdict: "anomalia",
    checks: [
      { id: "fallo_tecnico", severity: "anomalia", detail: "La lectura falló: el archivo no se pudo abrir" },
      { id: "sin_corte", severity: "aviso", detail: "Se publicaron datos sin fecha de corte detectada." },
    ],
    summary: "2 punto(s) a revisar: fallo_tecnico, sin_corte.",
  });
  assert.equal(aviso.title, `⚠ Revisar carga: ${ARCHIVO}`);
  assert.equal(aviso.body, "La lectura falló: el archivo no se pudo abrir (y 1 punto(s) más).");
  assert.doesNotMatch(aviso.body, /fallo_tecnico|sin_corte/);
});

test("el resultado de un arreglo automático sí llega, aunque el archivo ya tuviera aviso", () => {
  const antes = avisos(ok)[0];
  const despues = avisos(ok, { note: "Arreglado automáticamente: se corrigió el lector de la carátula." })[0];
  assert.notEqual(despues.subjectId, antes.subjectId);
  assert.equal(despues.body, "Arreglado automáticamente: se corrigió el lector de la carátula.");
  // La misma nota no genera un segundo aviso.
  assert.equal(avisos(ok, { note: "Arreglado automáticamente: se corrigió el lector de la carátula." })[0].subjectId, despues.subjectId);
});

test("la verificación emite los avisos de lib/upload-notice y ya no uno por relectura", async () => {
  const route = await readFile(new URL("../app/api/files/verification/route.ts", import.meta.url), "utf8");
  assert.match(route, /emitMissingNotifications\(buildUploadNotices\(\{ fileId, fileName: file\.originalName, result, note \}\)/);
  assert.doesNotMatch(route, /subjectId: `\$\{fileId\}:\$\{file\.updatedAt\}/);
});
