// ============================================================================
//  Comprobaciones estáticas: el código PÚBLICO no lleva PIN, correos ni
//  configuración de emuladores
// ============================================================================
//  Ejecutar DESDE LA RAÍZ DEL REPO:   node tests/verify-sin-secretos.mjs
//
//  GitHub Pages publica el repositorio tal cual. Desde F1:
//   · el PIN es local de cada teléfono (derivación PBKDF2): ningún PIN fijo
//     en el código, y los que estuvieron publicados no reaparecen;
//   · las cuentas viven en Firebase: ningún correo real en el repositorio
//     (las pruebas usan sólo @ejemplo.invalid);
//   · js/config.js de producción no apunta a emuladores;
//   · el acceso no usa ventanas emergentes, redirecciones ni cuentas anónimas.
//  No sustituye a revisar el diff: es una red para descuidos.
// ============================================================================
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

if (!fs.existsSync("js/app.js")) {
  console.error("Ejecuta este script desde la raíz del repo: node tests/verify-sin-secretos.mjs");
  process.exit(1);
}

let pass = 0;
const test = (name, fn) => {
  try { fn(); console.log("  ok   " + name); pass++; }
  catch (e) { console.log("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
};
const leer = (f) => fs.readFileSync(f, "utf8");
const soloCodigo = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// Archivos de texto del árbol (sin .git, dependencias ni capturas generadas).
const TEXTO = /\.(m?js|cjs|html|css|json|rules|md|txt|sh|yml|yaml)$/i;
function recorrer(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if ([".git", "node_modules", ".firebase"].includes(e.name) || e.name.startsWith("capturas")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) recorrer(p, out);
    else if (TEXTO.test(e.name)) out.push(p);
  }
  return out;
}
const archivos = recorrer(".");
const publicos = archivos.filter((f) => /^(js\/|index\.html$|css\/|firestore\.rules$|reglas\/|version\.json$|manifest)/.test(f));
// Que la red no pase en vacío por una ruta mal escrita.
assert.ok(archivos.filter((f) => f.startsWith("js/")).length >= 8, "no se encontraron los módulos de js/");
assert.ok(publicos.includes("index.html") && publicos.includes("firestore.rules") && publicos.includes("js/acceso.js"));
assert.ok(archivos.some((f) => f.startsWith("tests/")), "no se recorrió tests/");

console.log("\n== PIN ==");
test("config.js: ACCESS_PIN y ADMIN_PIN existen sólo como null (compatibilidad con cachés)", () => {
  const c = soloCodigo(leer("js/config.js"));
  assert.match(c, /export const ACCESS_PIN = null;/);
  assert.match(c, /export const ADMIN_PIN = null;/);
});
test("ningún PIN fijo en js/: ni constantes *PIN = \"…\" ni los PIN que estuvieron publicados", () => {
  for (const f of archivos.filter((f) => f.startsWith("js/"))) {
    const c = soloCodigo(leer(f));
    assert.doesNotMatch(c, /PIN\w*\s*=\s*["'`]\d+["'`]/, `${f} define un PIN fijo`);
    assert.doesNotMatch(c, /["'`](2026|7001)["'`]/, `${f} contiene un PIN publicado anteriormente`);
  }
});
test("sólo js/acceso.js y js/pin-local.js tocan localStorage (donde vive la derivación del PIN)", () => {
  for (const f of archivos.filter((f) => f.startsWith("js/") && !/js\/(acceso|pin-local)\.js$/.test(f))) {
    assert.doesNotMatch(soloCodigo(leer(f)), /localStorage/, `${f} usa localStorage`);
  }
});

console.log("\n== Correos y cuentas ==");
const RE_CORREO = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
test("ningún correo en lo que se publica (js, html, css, reglas)", () => {
  for (const f of publicos) {
    const hallados = leer(f).match(RE_CORREO) || [];
    assert.deepEqual(hallados, [], `${f} contiene correos`);
  }
});
test("en el resto del repositorio, sólo correos ficticios @ejemplo.invalid", () => {
  for (const f of archivos) {
    const reales = (leer(f).match(RE_CORREO) || []).filter((c) => !c.endsWith("@ejemplo.invalid"));
    assert.deepEqual(reales, [], `${f} contiene correos que no son de prueba`);
  }
});
test("firestore.rules: operadores() sólo lleva UID → número (sin nombres ni correos)", () => {
  const r = leer("firestore.rules");
  const m = r.match(/function operadores\(\) \{\s*return \{([\s\S]*?)\};/);
  assert.ok(m, "no se encontró function operadores()");
  const cuerpo = m[1].replace(/\/\/.*$/gm, "").trim();
  const entradas = cuerpo.split(",").map((e) => e.trim()).filter(Boolean);
  assert.equal(entradas.length, 2, "dos operadores");
  for (const e of entradas) assert.match(e, /^'[A-Za-z0-9-]{10,128}': \d+$/, `entrada inesperada: ${e}`);
});

console.log("\n== Configuración y modo de acceso ==");
test("js/config.js de producción no apunta a emuladores", () => {
  assert.doesNotMatch(leer("js/config.js"), /EMULADORES|127\.0\.0\.1|localhost/);
});
test("js/acceso.js: initializeAuth sin ventanas emergentes, redirecciones ni cuentas anónimas", () => {
  const a = soloCodigo(leer("js/acceso.js"));
  assert.match(a, /initializeAuth\(app, \{ persistence: \[indexedDBLocalPersistence, browserLocalPersistence\] \}\)/);
  for (const prohibido of ["getAuth", "signInAnonymously", "signInWithPopup", "signInWithRedirect", "PopupRedirectResolver", "createUserWithEmailAndPassword"]) {
    assert.ok(!a.includes(prohibido), `js/acceso.js usa ${prohibido}`);
  }
});
test("index.html: los campos de PIN son numéricos de 4 y la contraseña no se autocompleta como nueva", () => {
  const h = leer("index.html");
  for (const id of ["pin-input", "pin-nuevo", "pin-nuevo-2", "admin-pin-input"]) {
    const etiqueta = h.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`, "s"));
    assert.ok(etiqueta, `falta #${id}`);
    assert.match(etiqueta[0], /type="password"/, `#${id} se oculta`);
    assert.match(etiqueta[0], /inputmode="numeric"/, `#${id} con teclado numérico`);
    assert.match(etiqueta[0], /maxlength="4"/, `#${id} de 4 dígitos`);
    assert.match(etiqueta[0], /autocomplete="off"/, `#${id} sin autocompletar`);
  }
  assert.match(h, /id="login-password"[^>]*autocomplete="current-password"/);
  assert.doesNotMatch(h, /<input[^>]*id="registradoPor"/, "«Registrado por» ya no es un campo editable");
});

console.log(process.exitCode ? "\n❌ Hay fallos" : `\n✅ ${pass} comprobaciones sin secretos OK`);
