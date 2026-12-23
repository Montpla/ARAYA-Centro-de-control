import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  NOMBRE_TOKEN_R2,
  PASOS_MIGRACION,
  POLITICA_CORS_R2,
  aprovisionarProduccion,
} from "../scripts/deploy.mjs";

// Aprovisionamiento previo a publicar (fases 2-5): migraciones D1 0031-0035
// idempotentes con parada dura y Cloudflare best-effort. Todo se prueba con
// wrangler y la API de Cloudflare simulados: ningún valor real, ningún
// secreto de verdad y ninguna llamada a producción.

const CONFIGURACION = {
  worker: "araya-centro-control",
  baseDatos: "araya-centro-control-d1",
  bucket: "araya-centro-control-files",
};
const ENTORNO = {
  CLOUDFLARE_API_TOKEN: "token-de-despliegue-falso",
  CLOUDFLARE_ACCOUNT_ID: "cuenta-falsa",
};

function crearSimulacion(opciones = {}) {
  const estado = {
    objetos: new Set(opciones.objetos ?? []),
    columnas: new Set(opciones.columnas ?? ["id", "processing_stage"]),
    marcas: new Set(),
    contrasteConAutoPublish: opciones.contraste ?? 3,
    actualizacionesContraste: 0,
    colas: new Set(opciones.colas ?? []),
    secretos: new Map(Object.entries(opciones.secretos ?? {})),
    cors: null,
    llamadas: [],
    registro: [],
  };

  const ejecutarWrangler = (args, { input } = {}) => {
    estado.llamadas.push({ args, input });
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    const fallo = (stderr) => ({ status: 1, stdout: "", stderr });

    if (args[0] === "d1") {
      const sql = args[args.indexOf("--command") + 1];
      if (opciones.fallarSql && sql.includes(opciones.fallarSql)) {
        return fallo("error simulado de D1");
      }
      let results = [];
      if (sql.startsWith("SELECT name FROM sqlite_master")) {
        results = [...estado.objetos].map((name) => ({ name }));
      } else if (sql.startsWith("PRAGMA table_info")) {
        results = [...estado.columnas].map((name) => ({ name }));
      } else if (sql.startsWith("CREATE TABLE IF NOT EXISTS") || sql.startsWith("CREATE INDEX IF NOT EXISTS")
        || sql.startsWith("CREATE UNIQUE INDEX IF NOT EXISTS")) {
        estado.objetos.add(sql.match(/EXISTS (\S+)/)[1]);
      } else if (sql.startsWith("ALTER TABLE uploaded_files ADD")) {
        estado.columnas.add(sql.match(/ADD (\S+)/)[1]);
      } else if (sql.startsWith("SELECT clave FROM")) {
        results = [...estado.marcas].map((clave) => ({ clave }));
      } else if (sql.startsWith("SELECT COUNT(*)")) {
        results = [{ total: estado.contrasteConAutoPublish }];
      } else if (sql.startsWith("UPDATE uploaded_files SET auto_publish = 0")) {
        estado.actualizacionesContraste += 1;
        estado.contrasteConAutoPublish = 0;
      } else if (sql.startsWith("INSERT OR IGNORE INTO")) {
        estado.marcas.add(sql.match(/VALUES \('([^']+)'\)/)[1]);
      } else {
        return fallo(`SQL no simulado: ${sql}`);
      }
      return ok(JSON.stringify([{ results, success: true }]));
    }
    if (args[0] === "queues" && args[1] === "info") {
      return estado.colas.has(args[2]) ? ok(`Queue: ${args[2]}`) : fallo("queue not found");
    }
    if (args[0] === "queues" && args[1] === "create") {
      if (opciones.fallarColas) return fallo("permission denied simulado");
      estado.colas.add(args[2]);
      return ok("creada");
    }
    if (args[0] === "secret" && args[1] === "list") {
      if (opciones.fallarListaSecretos) return fallo("permission denied simulado");
      return ok(JSON.stringify([...estado.secretos.keys()].map((name) => ({ name, type: "secret_text" }))));
    }
    if (args[0] === "secret" && args[1] === "put") {
      estado.secretos.set(args[2], input);
      return ok("guardado");
    }
    if (args[0] === "r2" && args[2] === "cors") {
      if (opciones.fallarCors) return fallo("permission denied simulado");
      estado.cors = JSON.parse(readFileSync(args[args.indexOf("--file") + 1], "utf8"));
      return ok("cors aplicado");
    }
    return fallo(`comando no simulado: ${args.join(" ")}`);
  };

  const fetchImpl = async (url, init = {}) => {
    estado.llamadas.push({ url, init });
    const responder = (status, datos) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => datos,
    });
    if (opciones.fallarApiTokens) return responder(403, { success: false });
    if (url.includes("/tokens?")) {
      return responder(200, {
        success: true,
        result: opciones.tokenR2Existente ? [{ name: NOMBRE_TOKEN_R2 }] : [],
      });
    }
    if (url.includes("/tokens/permission_groups")) {
      return responder(200, {
        success: true,
        result: [{
          id: "grupo-falso",
          name: "Workers R2 Storage Bucket Item Write",
          scopes: ["com.cloudflare.edge.r2.bucket"],
          is_selectable: true,
        }],
      });
    }
    if (url.endsWith("/tokens") && init.method === "POST") {
      return responder(200, {
        success: true,
        result: { id: "access-key-falsa", value: "valor-token-r2-falso" },
      });
    }
    return responder(404, { success: false });
  };

  const opcionesAprovisionar = {
    ejecutarWrangler,
    fetchImpl,
    env: opciones.env ?? ENTORNO,
    configuracion: CONFIGURACION,
    generarSecreto: () => "secreto-cola-falso",
    log: (mensaje) => estado.registro.push(mensaje),
  };
  return { estado, opcionesAprovisionar };
}

test("primera vez: aplica 0031-0035, protege el contraste y aprovisiona Cloudflare", async () => {
  const { estado, opcionesAprovisionar } = crearSimulacion();
  const { pendientes } = await aprovisionarProduccion(opcionesAprovisionar);

  assert.deepEqual(pendientes, []);
  for (const paso of PASOS_MIGRACION) {
    if (paso.tipo === "objeto") assert.ok(estado.objetos.has(paso.nombre), paso.nombre);
    if (paso.tipo === "columna") assert.ok(estado.columnas.has(paso.nombre), paso.nombre);
  }
  assert.equal(estado.actualizacionesContraste, 1);
  assert.equal(estado.contrasteConAutoPublish, 0);
  assert.match(estado.registro.join("\n"), /Contraste histórico protegido: 3 expediente\(s\)/);

  assert.deepEqual([...estado.colas].sort(), ["araya-archivos", "araya-archivos-dlq"]);
  assert.equal(estado.secretos.get("COLA_INTERNA_TOKEN"), "secreto-cola-falso");
  assert.deepEqual(estado.cors, POLITICA_CORS_R2);

  // Token R2 acotado a un solo bucket y secretos derivados sin imprimirlos.
  const creacion = estado.llamadas.find((l) => l.url?.endsWith("/tokens") && l.init.method === "POST");
  const cuerpo = JSON.parse(creacion.init.body);
  assert.equal(cuerpo.name, NOMBRE_TOKEN_R2);
  assert.deepEqual(cuerpo.policies[0].permission_groups, [{ id: "grupo-falso" }]);
  assert.deepEqual(Object.keys(cuerpo.policies[0].resources), [
    "com.cloudflare.edge.r2.bucket.cuenta-falsa_default_araya-centro-control-files",
  ]);
  assert.equal(estado.secretos.get("R2_S3_ACCESS_KEY_ID"), "access-key-falsa");
  assert.equal(
    estado.secretos.get("R2_S3_SECRET_ACCESS_KEY"),
    createHash("sha256").update("valor-token-r2-falso").digest("hex"),
  );
  assert.equal(estado.secretos.get("R2_ACCOUNT_ID"), "cuenta-falsa");

  const registro = estado.registro.join("\n");
  for (const valor of ["token-de-despliegue-falso", "secreto-cola-falso", "access-key-falsa", "valor-token-r2-falso"]) {
    assert.ok(!registro.includes(valor), `el registro no debe contener ${valor}`);
  }
});

test("segunda vez: todo ya existía y el contraste nuevo no se toca", async () => {
  const { estado, opcionesAprovisionar } = crearSimulacion();
  await aprovisionarProduccion(opcionesAprovisionar);
  const llamadasTrasPrimera = estado.llamadas.length;

  // Un contraste nuevo con publicación automática pedida tras la primera vez:
  // desplegar de nuevo no debe apagarlo (la protección es de una sola vez).
  estado.contrasteConAutoPublish = 2;
  const { pendientes } = await aprovisionarProduccion(opcionesAprovisionar);

  assert.deepEqual(pendientes, []);
  assert.equal(estado.actualizacionesContraste, 1);
  assert.equal(estado.contrasteConAutoPublish, 2);
  const segunda = estado.llamadas.slice(llamadasTrasPrimera);
  assert.ok(!segunda.some((l) => l.args?.[0] === "secret" && l.args[1] === "put"), "no se rota ningún secreto");
  assert.ok(!segunda.some((l) => l.url), "con los secretos R2 presentes no se llama a la API de tokens");
  assert.match(estado.registro.join("\n"), /ya estaba protegido/);
});

test("si una migración falla, se detiene antes de tocar Cloudflare", async () => {
  const { estado, opcionesAprovisionar } = crearSimulacion({ fallarSql: "ADD auto_publish" });
  await assert.rejects(aprovisionarProduccion(opcionesAprovisionar), /wrangler d1 execute falló/);
  assert.ok(!estado.llamadas.some((l) => l.args?.[0] === "queues"));
  assert.ok(!estado.llamadas.some((l) => l.args?.[0] === "secret"));
});

test("Cloudflare sin permiso avisa como pendiente y no detiene el despliegue", async () => {
  const { estado, opcionesAprovisionar } = crearSimulacion({
    fallarColas: true,
    fallarListaSecretos: true,
    fallarCors: true,
  });
  const { pendientes } = await aprovisionarProduccion(opcionesAprovisionar);
  assert.ok(pendientes.some((p) => p.includes("cola araya-archivos")));
  assert.ok(pendientes.some((p) => p.includes("listar los secretos")));
  assert.ok(pendientes.some((p) => p.includes("CORS")));
  // Sin lista de secretos no se crea ninguno a ciegas.
  assert.equal(estado.secretos.size, 0);
  // Las migraciones sí quedaron aplicadas.
  assert.ok(estado.columnas.has("auto_publish"));
});

test("sin permiso para tokens de cuenta, las credenciales R2 quedan pendientes y documentadas", async () => {
  const { estado, opcionesAprovisionar } = crearSimulacion({ fallarApiTokens: true });
  const { pendientes } = await aprovisionarProduccion(opcionesAprovisionar);
  assert.ok(pendientes.some((p) => p.includes("docs/subida-directa-r2.md") && p.includes("no está activa")));
  assert.ok(!estado.secretos.has("R2_S3_ACCESS_KEY_ID"));
  // El resto sí se aprovisionó.
  assert.equal(estado.secretos.get("COLA_INTERNA_TOKEN"), "secreto-cola-falso");
  assert.deepEqual([...estado.colas].sort(), ["araya-archivos", "araya-archivos-dlq"]);
});

test("si ya existe un token R2 sin secretos en el Worker, no se crea otro", async () => {
  const { estado, opcionesAprovisionar } = crearSimulacion({ tokenR2Existente: true });
  const { pendientes } = await aprovisionarProduccion(opcionesAprovisionar);
  assert.ok(pendientes.some((p) => p.includes("no se crea otro")));
  assert.ok(!estado.llamadas.some((l) => l.url?.endsWith("/tokens") && l.init.method === "POST"));
});

test("el SQL embebido es idempotente y el CORS es el documentado, sin comodines", () => {
  for (const paso of PASOS_MIGRACION) {
    if (paso.tipo === "objeto") assert.match(paso.sql, /CREATE (UNIQUE )?INDEX IF NOT EXISTS|CREATE TABLE IF NOT EXISTS/);
  }
  assert.deepEqual(
    PASOS_MIGRACION.filter((p) => p.tipo === "columna").map((p) => p.nombre),
    ["auto_publish", "detected_profiles_json", "cutoff_source"],
  );
  assert.deepEqual(POLITICA_CORS_R2.rules[0].allowed.origins, [
    "https://araya-centro-control.grupobricket.workers.dev",
  ]);
  assert.deepEqual(POLITICA_CORS_R2.rules[0].allowed.methods, ["PUT"]);
});

test("el aprovisionamiento corre tras el ensayo y antes de publicar, sin tocar interruptores", async () => {
  const deploy = await readFile(new URL("../scripts/deploy.mjs", import.meta.url), "utf8");
  const ensayo = deploy.indexOf('run("Ensayo con archivos reales"');
  const aprovisionamiento = deploy.indexOf("await aprovisionarProduccion();");
  const publicar = deploy.indexOf('run("Despliegue a Cloudflare Workers"');
  assert.ok(ensayo >= 0 && aprovisionamiento > ensayo && publicar > aprovisionamiento);
  // El encendido de la cola y de la subida directa va en otro cambio.
  assert.doesNotMatch(deploy, /["']?COLA_DURABLE["']?\s*[:=]\s*["']1["']/);
  assert.doesNotMatch(deploy, /["']?SUBIDA_DIRECTA_R2["']?\s*[:=]\s*["']1["']/);
});
