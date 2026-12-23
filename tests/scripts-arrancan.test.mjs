import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const raiz = new URL("../", import.meta.url);

// Node no resuelve importaciones sin extensión («../app/demo-data»), que en el
// Worker sí funcionan. El 13/12/2026 un módulo compartido empezó a usarlas y
// scripts/verificar-carga.mjs dejó de arrancar: ninguna carga se verificaba y
// nadie lo vio hasta el 23/12. Un script que las necesite se lanza con tsx.
test("todo script que los workflows lanzan con node puede cargar sus módulos", async () => {
  const workflows = await Promise.all((await readdir(new URL(".github/workflows/", raiz)))
    .map((nombre) => readFile(new URL(`.github/workflows/${nombre}`, raiz), "utf8")));
  const conNode = new Set(workflows.flatMap((texto) => [...texto.matchAll(/(?<!tsx )(?:^|[\s;&|])node (scripts\/[\w-]+\.mjs)/gm)].map((m) => m[1])));
  assert.ok(conNode.size > 20);
  const fallos = [];
  for (const script of conNode) {
    const fuente = await readFile(new URL(script, raiz), "utf8");
    for (const [, modulo] of fuente.matchAll(/(?:from|import\()\s*"\.\.\/((?:lib|app)\/[^"]+?)"/g)) {
      if (modulo.endsWith(".json")) continue;
      try {
        await import(new URL(modulo, raiz).href);
      } catch (error) {
        fallos.push(`${script} → ${modulo}: ${error.code ?? error.message}`);
      }
    }
  }
  assert.deepEqual(fallos, []);
});
