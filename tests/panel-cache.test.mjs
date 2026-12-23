import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { panelCacheRoute, panelStamp, parsePanelVersions } from "../lib/panel-cache.ts";
import { servePanelCache } from "../lib/panel-cache-run.ts";

const raiz = new URL("../", import.meta.url);
const leer = (ruta) => readFile(new URL(ruta, raiz), "utf8");
const AHORA = Date.parse("2026-12-23T10:00:00Z");

// Base real (todas las migraciones) en memoria, con la forma de D1 y R2.
async function entorno(extra = {}) {
  const db = new DatabaseSync(":memory:");
  const diario = JSON.parse(await leer("drizzle/meta/_journal.json"));
  for (const entrada of diario.entries) {
    for (const sentencia of (await leer(`drizzle/${entrada.tag}.sql`)).split("--> statement-breakpoint")) {
      if (sentencia.trim()) db.exec(sentencia);
    }
  }
  const alta = (id, email, token, caduca = "2027-01-01T00:00:00.000Z") => {
    db.prepare("INSERT INTO app_users (id, email, display_name, role, area, active) VALUES (?, ?, ?, 'member', 'obra', 1)").run(id, email, email);
    db.prepare("INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(createHash("sha256").update(token).digest("hex"), id, caduca);
  };
  alta(1, "una@ejemplo.test", "sesion-una");
  alta(2, "otra@ejemplo.test", "sesion-otra");
  alta(3, "caducada@ejemplo.test", "sesion-caducada", "2026-01-01T00:00:00.000Z");
  let consultas = 0;
  const objetos = new Map();
  const env = {
    CACHE_PANEL: "1",
    CF_VERSION_METADATA: { id: "version-desplegada-1" },
    DB: { prepare: (sql) => ({ bind: (...valores) => ({ first: async () => {
      consultas += 1;
      return db.prepare(sql.replace(/\?1/g, "?")).get(...valores) ?? null;
    } }) }) },
    FILES: {
      get: async (clave) => {
        const objeto = objetos.get(clave);
        return objeto ? { body: new Response(objeto.cuerpo).body, customMetadata: objeto.opciones.customMetadata } : null;
      },
      put: async (clave, cuerpo, opciones) => { objetos.set(clave, { cuerpo, opciones }); },
    },
    ...extra,
  };
  const pendientes = [];
  const ctx = { waitUntil: (promesa) => pendientes.push(promesa) };
  let llamadas = 0;
  let ultima = null;
  const programa = async (request) => {
    llamadas += 1;
    ultima = request;
    return Response.json({ calculo: llamadas }, { headers: { ETag: `W/"programa-${llamadas}"` } });
  };
  const pedir = async (ruta, { token = "sesion-una", etag, ahora = AHORA, next = programa, metodo = "GET", cabeceras = {} } = {}) => {
    const headers = new Headers({ ...cabeceras, ...(token ? { Cookie: `otra=1; araya_session=${token}` } : {}) });
    if (etag) headers.set("If-None-Match", etag);
    const respuesta = await servePanelCache(new Request(`https://panel.test${ruta}`, { headers, method: metodo }), env, ctx, next, ahora);
    await Promise.all(pendientes.splice(0));
    return respuesta;
  };
  return { db, env, objetos, pedir, llamadas: () => llamadas, consultas: () => consultas, ultima: () => ultima };
}

test("sin cambios se responde sin ejecutar el programa; con cambios se recalcula una vez", async () => {
  const e = await entorno();
  const primera = await e.pedir("/api/control-room", { etag: 'W/"viejo"' });
  assert.equal(primera.status, 200);
  assert.equal(primera.headers.get("X-Araya-Cache"), "calculada");
  assert.deepEqual(await primera.json(), { calculo: 1 });
  // El programa recibe la petición sin la condición: hace falta el cuerpo entero.
  assert.equal(e.ultima().headers.get("If-None-Match"), null);
  const etag = primera.headers.get("ETag");

  const antes = e.consultas();
  const segunda = await e.pedir("/api/control-room", { etag });
  assert.equal(segunda.status, 304);
  assert.equal(e.consultas() - antes, 1, "un sondeo sin cambios cuesta una sola consulta");
  // Otra pestaña de la misma persona, sin ETag: la copia guardada.
  const tercera = await e.pedir("/api/control-room");
  assert.equal(tercera.headers.get("X-Araya-Cache"), "guardada");
  assert.deepEqual(await tercera.json(), { calculo: 1 });
  assert.equal(e.llamadas(), 1);

  // Una publicación cambia el sello.
  e.db.exec("INSERT INTO live_data_events (source_file_id, source_name, area, status, change_count, actor_email, actor_name) VALUES ('f', 'x.xlsx', 'obra', 'published', 1, 'a', 'a')");
  const cuarta = await e.pedir("/api/control-room", { etag });
  assert.equal(cuarta.status, 200);
  assert.deepEqual(await cuarta.json(), { calculo: 2 });
  assert.equal(e.objetos.size, 1, "una copia por persona y ruta: la nueva pisa a la anterior");
});

test("cada persona tiene su copia y un cambio de permisos la invalida", async () => {
  const e = await entorno();
  const una = await e.pedir("/api/live-data");
  const otra = await e.pedir("/api/live-data", { token: "sesion-otra", etag: una.headers.get("ETag") });
  assert.equal(otra.status, 200);
  assert.deepEqual(await otra.json(), { calculo: 2 }, "nunca se sirve la copia de otra persona");
  assert.equal(e.objetos.size, 2);

  // El último acceso se anota a menudo (lib/access-control.ts reescribe también
  // el nombre, sin cambiarlo) y no cambia lo que se ve.
  e.db.exec("UPDATE app_users SET display_name = display_name, last_login_at = '2026-12-23T09:59:00Z' WHERE id = 1");
  assert.equal((await e.pedir("/api/live-data", { etag: una.headers.get("ETag") })).status, 304);
  e.db.exec("UPDATE app_users SET finance_access = 1 WHERE id = 1");
  assert.equal((await e.pedir("/api/live-data", { etag: una.headers.get("ETag") })).status, 200);
});

test("sin sesión válida decide el programa, nunca la copia guardada", async () => {
  const e = await entorno();
  await e.pedir("/api/live-data");
  assert.equal(await e.pedir("/api/live-data", { token: "" }), null);
  assert.equal(await e.pedir("/api/live-data", { token: "inventada" }), null);
  assert.equal(await e.pedir("/api/live-data", { token: "sesion-caducada" }), null);
  e.db.exec("UPDATE app_users SET active = 0 WHERE id = 1");
  assert.equal(await e.pedir("/api/live-data"), null);
  e.db.exec("UPDATE app_users SET active = 1, deleted_at = '2026-12-23' WHERE id = 1");
  assert.equal(await e.pedir("/api/live-data"), null);
});

test("no se guarda un error, una respuesta de emergencia ni una petición no prevista", async () => {
  const e = await entorno();
  const fallo = await e.pedir("/api/live-data", { next: async () => Response.json({ healthy: false }, { status: 503 }) });
  assert.equal(fallo.status, 503);
  const emergencia = await e.pedir("/api/dashboard", { next: async () => Response.json({ metrics: [], demo: true }) });
  assert.equal(emergencia.status, 200);
  assert.equal(e.objetos.size, 0);
  assert.equal(await e.pedir("/api/live-data", { metodo: "POST" }), null);
  assert.equal(await e.pedir("/api/notifications?afterId=3"), null);
  assert.equal(await e.pedir("/api/files?limit=200"), null);
  assert.equal(await e.pedir("/"), null);
});

test("el pulso da las versiones con una consulta y exige sesión", async () => {
  const e = await entorno();
  const pulso = await (await e.pedir("/api/pulso")).json();
  assert.deepEqual(Object.keys(pulso.versiones).sort(), ["acciones", "actividad", "archivos", "avisos", "ia", "tablero", "usuarios", "vivo"]);
  assert.equal((await e.pedir("/api/pulso", { token: "" })).status, 401);
  e.db.exec("INSERT INTO custom_metrics (name, value) VALUES ('Indicador de prueba', '1')");
  const despues = await (await e.pedir("/api/pulso")).json();
  assert.equal(Number(despues.versiones.tablero), Number(pulso.versiones.tablero) + 1);
  assert.equal(despues.versiones.vivo, pulso.versiones.vivo);
});

test("sin la migración, sin versión desplegada o apagada, el panel sigue como antes", async () => {
  const e = await entorno();
  e.db.exec("DROP TRIGGER version_usuarios_cambio");
  const rota = { ...e.env.DB, prepare: () => ({ bind: () => ({ first: async () => { throw new Error("no such table: panel_versions"); } }) }) };
  const sinTabla = await entorno({ DB: rota });
  assert.equal(await sinTabla.pedir("/api/live-data"), null);
  assert.equal((await sinTabla.pedir("/api/pulso")).status, 503);
  const sinVersion = await entorno({ CF_VERSION_METADATA: undefined });
  assert.equal(await sinVersion.pedir("/api/live-data"), null);
  const apagada = await entorno({ CACHE_PANEL: "0" });
  assert.equal(await apagada.pedir("/api/live-data"), null);
  assert.equal(await apagada.pedir("/api/pulso"), null);
});

test("la página se monta una vez por persona y despliegue", async () => {
  const e = await entorno();
  const Accept = "text/html,application/xhtml+xml";
  let montajes = 0;
  const next = async () => new Response(`<html>${montajes += 1}</html>`, { headers: { "Content-Type": "text/html; charset=utf-8", Link: "</a.css>; rel=preload" } });
  const primera = await e.pedir("/", { cabeceras: { Accept }, next });
  assert.equal(await primera.text(), "<html>1</html>");
  // Una publicación de datos no cambia la página: llegan por los sondeos.
  e.db.exec("INSERT INTO live_data_events (source_file_id, source_name, area, status, change_count, actor_email, actor_name) VALUES ('f', 'x.xlsx', 'obra', 'published', 1, 'a', 'a')");
  const segunda = await e.pedir("/", { cabeceras: { Accept }, next });
  assert.equal(segunda.headers.get("X-Araya-Cache"), "guardada");
  assert.equal(segunda.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.equal(segunda.headers.get("Link"), "</a.css>; rel=preload");
  assert.equal(await segunda.text(), "<html>1</html>");
  // Otra persona, un despliegue nuevo o una petición interna del enrutador no
  // reciben esa copia; sin sesión, el programa redirige a la entrada.
  assert.equal(await (await e.pedir("/", { token: "sesion-otra", cabeceras: { Accept }, next })).text(), "<html>2</html>");
  e.env.CF_VERSION_METADATA = { id: "otra-version" };
  assert.equal(await (await e.pedir("/", { cabeceras: { Accept }, next })).text(), "<html>3</html>");
  assert.equal(await e.pedir("/", { cabeceras: { Accept, RSC: "1" }, next }), null);
  assert.equal(await e.pedir("/?vista=obra", { cabeceras: { Accept }, next }), null);
  assert.equal(await e.pedir("/", { token: "", cabeceras: { Accept }, next }), null);
});

test("la pantalla de obra usa su token y deja de servirse al revocarlo", async () => {
  const e = await entorno();
  const token = "t".repeat(40);
  e.db.prepare("INSERT INTO tv_device_tokens (id, token_hash, expires_at) VALUES (7, ?, '2027-01-01T00:00:00.000Z')").run(createHash("sha256").update(token).digest("hex"));
  const primera = await e.pedir(`/api/tv?token=${token}`, { token: "" });
  assert.equal(primera.headers.get("X-Araya-Cache"), "calculada");
  assert.equal((await e.pedir(`/api/tv?token=${token}`, { token: "", etag: primera.headers.get("ETag") })).status, 304);
  assert.ok([...e.objetos.keys()].every((clave) => !clave.includes(token)), "el token no se guarda");
  e.db.exec("UPDATE tv_device_tokens SET revoked_at = '2026-12-23' WHERE id = 7");
  assert.equal(await e.pedir(`/api/tv?token=${token}`, { token: "" }), null);
});

test("el sello caduca con el día, con cada despliegue y con cada ámbito de la ruta", () => {
  const ruta = panelCacheRoute("GET", new URL("https://x.test/api/dashboard"));
  const versiones = parsePanelVersions("tablero=4,usuarios=2,vivo=9");
  const base = panelStamp(ruta, versiones, "aaaaaaaa-1111", AHORA);
  assert.equal(panelStamp(ruta, { ...versiones, vivo: "10" }, "aaaaaaaa-1111", AHORA + 60_000), base);
  assert.notEqual(panelStamp(ruta, { ...versiones, tablero: "5" }, "aaaaaaaa-1111", AHORA), base);
  assert.notEqual(panelStamp(ruta, versiones, "bbbbbbbb-2222", AHORA), base);
  assert.notEqual(panelStamp(ruta, versiones, "aaaaaaaa-1111", AHORA + 24 * 3600_000), base);
  assert.equal(panelStamp(ruta, { usuarios: "2" }, "aaaaaaaa-1111", AHORA), null);
});

test("todas las tablas que alimentan una ruta guardada suben su contador", async () => {
  const e = await entorno();
  const versiones = () => Object.fromEntries(e.db.prepare("SELECT scope, version FROM panel_versions").all().map((fila) => [fila.scope, fila.version]));
  const disparadores = e.db.prepare("SELECT tbl_name AS tabla, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'version_%'").all();
  const ambitoDe = (tabla) => [...new Set(disparadores.filter((d) => d.tabla === tabla).map((d) => d.sql.match(/scope` = '(\w+)'/)[1]))];
  for (const [tabla, ambito] of [["live_data_events", "vivo"], ["live_data_history", "vivo"], ["uploaded_files", "archivos"], ["document_data_proposals", "archivos"],
    ["file_activity", "actividad"], ["control_actions", "acciones"], ["control_action_activity", "acciones"], ["report_snapshots", "acciones"],
    ["notification_events", "avisos"], ["notification_reads", "avisos"], ["custom_metrics", "tablero"], ["suppliers", "tablero"], ["app_users", "usuarios"],
    ["ai_usage_settings", "ia"], ["ingestion_agent_runs", "ia"], ["assistant_ai_runs", "ia"]]) {
    assert.deepEqual(ambitoDe(tabla), [ambito], tabla);
  }
  const antes = versiones();
  e.db.exec("INSERT INTO notification_reads (notification_id, user_email) VALUES (1, 'una@ejemplo.test')");
  assert.equal(versiones().avisos, antes.avisos + 1);
  // Un reparto de avisos en segundo plano no cambia la bandeja de nadie.
  e.db.exec("INSERT INTO notification_events (kind, title) VALUES ('x', 'x')");
  const conAviso = versiones().avisos;
  e.db.exec("UPDATE notification_events SET fanout_status = 'done'");
  assert.equal(versiones().avisos, conAviso);
});

test("el Worker pone la capa delante del programa y se puede apagar", async () => {
  const worker = await leer("worker/index.ts");
  assert.ok(worker.indexOf("servePanelCache(request") < worker.lastIndexOf("return handler.fetch(request, env, ctx);"));
  for (const archivo of ["wrangler.deploy.jsonc", "wrangler.staging.jsonc"]) {
    const texto = await leer(archivo);
    assert.match(texto, /"CACHE_PANEL": "1"/);
    assert.match(texto, /"version_metadata": \{ "binding": "CF_VERSION_METADATA" \}/);
  }
  // La hora de generación no puede volver a impedir el «sin cambios».
  assert.match(await leer("app/api/control-room/route.ts"), /conditionalJson\(request, payload, \{ volatile: \["generatedAt"\] \}\)/);
});
