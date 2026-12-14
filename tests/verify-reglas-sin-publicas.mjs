// ============================================================================
//  Comprobaciones estáticas: esta rama no puede desplegar reglas públicas
// ============================================================================
//  Ejecutar DESDE LA RAÍZ DEL REPO:   node tests/verify-reglas-sin-publicas.mjs
//
//  Las reglas anteriores (R0) dejaban leer `vales` e `inventario` sin cuenta,
//  y la imagen del QR basta para canjear. Volver a publicarlas no es un
//  rollback admisible (docs/acceso.md §8). Esta prueba es la red contra un
//  despliegue accidental DESDE ESTA RAMA:
//   · firebase.json sólo despliega firestore.rules (nada más, ningún otro archivo);
//   · firestore.rules no tiene lecturas ni escrituras sin cuenta de operador,
//     y termina denegando todo lo demás;
//   · la copia de R0 que usan las pruebas sólo vive en tests/fixtures y no
//     la referencia ninguna configuración de despliegue.
//  No protege otras ramas: ver docs/acceso.md §5 («Desde dónde se despliega»).
// ============================================================================
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";

if (!fs.existsSync("firestore.rules")) {
  console.error("Ejecuta este script desde la raíz del repo: node tests/verify-reglas-sin-publicas.mjs");
  process.exit(1);
}

let pass = 0;
const test = (name, fn) => {
  try { fn(); console.log("  ok   " + name); pass++; }
  catch (e) { console.log("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
};
const leer = (f) => fs.readFileSync(f, "utf8");
const sinComentarios = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

const R0_SHA = "0028e0d6336b51cc0004bc5600bd8eafb5315474433fde62bca3d464f583bebe";
const R0_FIXTURE = path.join("tests", "fixtures", "reglas-r0-publicas.rules");
const reglas = leer("firestore.rules");
const codigo = sinComentarios(reglas);

test("firebase.json sólo despliega reglas de Firestore, desde firestore.rules", () => {
  const cfg = JSON.parse(leer("firebase.json"));
  assert.deepEqual(Object.keys(cfg), ["firestore"], "firebase.json no debe configurar otros productos");
  assert.equal(cfg.firestore.rules, "firestore.rules");
  assert.ok(!JSON.stringify(cfg).includes("fixtures"), "firebase.json no puede apuntar a tests/fixtures");
});

test("no hay .firebaserc en el repo (el proyecto se nombra siempre con --project)", () => {
  assert.ok(!fs.existsSync(".firebaserc"), "un .firebaserc haría que «firebase deploy» apunte a producción sin decirlo");
});

test("firestore.rules no es la copia de R0", () => {
  assert.notEqual(sha256(reglas), R0_SHA);
});

test("firestore.rules no tiene condiciones abiertas («if true»)", () => {
  assert.doesNotMatch(codigo, /if\s+true\b/);
  assert.doesNotMatch(codigo, /if\s+request\.auth\s*!=\s*null\s*;/, "basta con tener cuenta: no es suficiente");
});

test("cada «allow» exige cuenta de operador o deniega", () => {
  const allows = [...codigo.matchAll(/allow\s+([a-z,\s]+):\s*if\s+([^;]+);/g)];
  assert.ok(allows.length >= 8, `se esperaban las reglas de vales e inventario (hay ${allows.length})`);
  for (const [linea, , condicion] of allows) {
    const c = condicion.trim();
    assert.ok(c === "false" || /^esOperador\(\)(\s*&&|$)/.test(c), "condición no permitida: " + linea.trim());
  }
  // Ningún «allow» sin condición («allow read;» equivale a permitir siempre).
  assert.doesNotMatch(codigo, /allow\s+[a-z,\s]+;/);
});

test("esOperador() exige cuenta con contraseña y UID de la lista", () => {
  const m = codigo.match(/function\s+esOperador\(\)\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(m, "falta esOperador()");
  assert.match(m[1], /request\.auth\s*!=\s*null/);
  assert.match(m[1], /operadores\(\)/);
  assert.match(m[1], /sign_in_provider\s*==\s*['"]password['"]/);
});

test("todo lo no listado se deniega (comodín final)", () => {
  assert.match(codigo, /match\s+\/\{document=\*\*\}\s*\{\s*allow\s+read,\s*write:\s*if\s+false;\s*\}/);
});

test("la copia de R0 sólo está en tests/fixtures y ningún despliegue la usa", () => {
  assert.equal(sha256(leer(R0_FIXTURE)), R0_SHA);
  const encontrados = [];
  (function recorrer(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", ".firebase"].includes(e.name) || e.name.startsWith("capturas")) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) recorrer(p);
      else if (/\.(rules|json)$/i.test(e.name) && /allow\s+read\s*:\s*if\s+true/.test(sinComentarios(leer(p)))) encontrados.push(p);
    }
  })(".");
  assert.deepEqual(encontrados, [R0_FIXTURE], "reglas públicas fuera de tests/fixtures: " + encontrados.join(", "));
});

console.log(process.exitCode ? "\n❌ Hay reglas que podrían reabrir el acceso" : `\n✅ ${pass} comprobaciones: esta rama no despliega reglas públicas`);
