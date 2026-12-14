// ============================================================================
//  reglas/pausa.rules — verificación exhaustiva EN EL EMULADOR
// ============================================================================
//  Uso:  FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 node tests/verify-reglas-pausa.mjs
//
//  Método (para que un «denegado» signifique algo):
//    A. Control: con reglas que lo permiten TODO, cada operación de la matriz
//       tiene que funcionar. Así se sabe que la petición está bien formada y que
//       en la pausa la rechaza la regla, no un error de la prueba.
//    B. Reglas publicadas hoy (copia exacta, tests/fixtures/reglas-r0-publicas.rules):
//       sin cuenta se leen vales e inventario (la exposición que cierra la pausa)
//       y la sonda de un documento inexistente responde 404.
//    C. Pausa: la MISMA matriz con cada identidad (sin cuenta, operadores,
//       cuenta ajena, anónima, personalizada y con claims de administrador) →
//       PERMISSION_DENIED en todo; la sonda responde 403. Los documentos quedan
//       idénticos (campos, createTime y updateTime) al cambiar las reglas y
//       después de todos los intentos. El acceso administrativo del emulador
//       (equivalente a IAM) sigue leyendo todo.
//    D. Salida de la pausa hacia las reglas de F1 (UID ficticios): los datos
//       siguen intactos y sólo el operador vuelve a leer.
//
//  Todo con identidades y datos FICTICIOS en proyectos demo-. Nada sale a la red.
// ============================================================================
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { OP1, OP2, AJENO, cabeceraDe, cargarReglas, reglasDePrueba } from "./apoyo/identidad.mjs";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(HOST)) {
  console.error("✖ Hace falta FIRESTORE_EMULATOR_HOST local (emulador). La pausa NO queda verificada.");
  process.exit(1);
}

const PAUSA = fs.readFileSync("reglas/pausa.rules", "utf8");
const R0 = fs.readFileSync("tests/fixtures/reglas-r0-publicas.rules", "utf8");
const R0_SHA256 = "0028e0d6336b51cc0004bc5600bd8eafb5315474433fde62bca3d464f583bebe"; // ruleset publicado (b0fc841)
const ABIERTAS = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} { allow read, write: if true; }
  }
}`;

const P_CONTROL = "demo-pausa-control";
const P_R0 = "demo-pausa-r0";
const P = "demo-pausa";
const API = (p) => `http://${HOST}/v1/projects/${p}/databases/(default)/documents`;
const DOCS = (p) => `projects/${p}/databases/(default)/documents`;
const OWNER = { Authorization: "Bearer owner" }; // sólo existe en el emulador
const SONDA = "sonda-pausa-inexistente-0000"; // ID válido (los «__…__» están reservados) y que nunca se crea

let n = 0;
const ok = (msg) => { n++; console.log("  ✓", msg); };

// --- Identidades (todas ficticias) ------------------------------------------------
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function tokenConClaims(p, claims) {
  const ahora = Math.floor(Date.now() / 1000);
  const payload = {
    iss: `https://securetoken.google.com/${p}`, aud: p, iat: ahora, exp: ahora + 3600, auth_time: ahora - 60,
    sub: OP1.uid, user_id: OP1.uid, name: OP1.nombre, email: "operador.uno@ejemplo.invalid",
    firebase: { sign_in_provider: "password", identities: {} }, ...claims,
  };
  return { Authorization: `Bearer ${b64url({ alg: "none", typ: "JWT" })}.${b64url(payload)}.` };
}
const identidades = (p) => ({
  "sin cuenta": {},
  "operador 1 (password)": cabeceraDe({ ...OP1, proyecto: p }),
  "operador 2 (password)": cabeceraDe({ ...OP2, proyecto: p }),
  "cuenta ajena (password)": cabeceraDe({ ...AJENO, proyecto: p }),
  "anónima": cabeceraDe({ uid: "uidFicticioAnonimo0000000004", nombre: null, proyecto: p, proveedor: "anonymous" }),
  "token personalizado": cabeceraDe({ ...OP1, proyecto: p, proveedor: "custom" }),
  "claims de administrador": tokenConClaims(p, { admin: true, rol: "propietario", operador: true }),
});

// --- REST ---------------------------------------------------------------------------
async function pedir(url, { method = "GET", headers = {}, body } = {}) {
  const r = await fetch(url, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000), // un cuelgue es un fallo, no una espera infinita
  });
  const texto = await r.text();
  let json = null;
  try { json = JSON.parse(texto); } catch (_) {}
  const err = Array.isArray(json) ? (json.find((x) => x && x.error) || {}).error : json && json.error;
  return { http: r.status, ok: r.ok && !err, code: err ? err.status : null, json };
}
const nombre = (p, ruta) => `${DOCS(p)}/${ruta}`;
const s = (v) => ({ stringValue: v });
const commit = (p, writes, headers, extra = {}) => pedir(`${API(p)}:commit`, { method: "POST", headers, body: { writes, ...extra } });

// Documentos sembrados (ficticios). El QR es un marcador, no una imagen real.
const SEMILLA = {
  "vales/V1": { nombre: s("Persona Ficticia"), monto: { integerValue: "200" }, anulado: { booleanValue: false }, folio: s("900001"), registradoPor: s("Operador Uno Ficticio"), registradoPorUid: s(OP1.uid) },
  "vales/V2": { nombre: s("Persona Histórica"), monto: { integerValue: "300" }, anulado: { booleanValue: false }, registradoPor: s("Histórico") },
  "vales/V1/notas/N1": { texto: s("subcolección de prueba") },
  "inventario/900001": { folio: s("900001"), monto: { integerValue: "200" }, status: s("asignado"), qrImageBase64: s("TUFSQ0FET1I=") },
  "inventario/900002": { folio: s("900002"), monto: { integerValue: "200" }, status: s("disponible"), qrImageBase64: s("TUFSQ0FET1I=") },
  "config/ajustes": { modo: s("ficticio") },
  "usuarios/u1": { nombre: s("Usuario Ficticio") },
};
async function limpiar(p) { await fetch(`http://${HOST}/emulator/v1/${DOCS(p)}`, { method: "DELETE" }); }
async function sembrar(p) {
  await limpiar(p);
  const writes = Object.entries(SEMILLA).map(([ruta, fields]) => ({ update: { name: nombre(p, ruta), fields } }));
  const r = await commit(p, writes, OWNER);
  assert.ok(r.ok, `no se pudo sembrar ${p}: ${JSON.stringify(r.json)}`);
}

// Foto exacta de todo lo sembrado, leída con el acceso administrativo del emulador.
const RUTAS_FOTO = ["vales", "inventario", "config", "usuarios", "nueva", "vales/V1/notas", "vales/V2/notas"];
async function foto(p) {
  const out = {};
  for (const ruta of RUTAS_FOTO) {
    const r = await pedir(`${API(p)}/${ruta}?pageSize=300`, { headers: OWNER });
    assert.ok(r.ok, `foto ${ruta}: HTTP ${r.http}`);
    for (const d of (r.json && r.json.documents) || []) {
      out[d.name] = { fields: d.fields || {}, createTime: d.createTime, updateTime: d.updateTime };
    }
  }
  return out;
}

// --- La matriz: lo que podría intentar un cliente --------------------------------------
// Cada operación devuelve la respuesta; «exito» dice qué cuenta como permitido.
const OPS = [
  // Lecturas
  ["leer un vale", (p, h) => pedir(`${API(p)}/vales/V1`, { headers: h })],
  ["leer un folio disponible (con QR)", (p, h) => pedir(`${API(p)}/inventario/900002`, { headers: h })],
  ["listar vales", (p, h) => pedir(`${API(p)}/vales?pageSize=5`, { headers: h }), (r) => (r.json.documents || []).length > 0],
  ["listar inventario", (p, h) => pedir(`${API(p)}/inventario?pageSize=5`, { headers: h }), (r) => (r.json.documents || []).length > 0],
  ["consulta: inventario disponible (como la app)", (p, h) => pedir(`${API(p)}:runQuery`, { method: "POST", headers: h, body: { structuredQuery: { from: [{ collectionId: "inventario" }], where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: s("disponible") } }, limit: 5 } } }), (r) => r.json.some((x) => x.document)],
  ["consulta: vales no anulados", (p, h) => pedir(`${API(p)}:runQuery`, { method: "POST", headers: h, body: { structuredQuery: { from: [{ collectionId: "vales" }], where: { fieldFilter: { field: { fieldPath: "anulado" }, op: "EQUAL", value: { booleanValue: false } } } } } }), (r) => r.json.some((x) => x.document)],
  ["consulta de grupo de colecciones (inventario)", (p, h) => pedir(`${API(p)}:runQuery`, { method: "POST", headers: h, body: { structuredQuery: { from: [{ collectionId: "inventario", allDescendants: true }] } } }), (r) => r.json.some((x) => x.document)],
  ["lectura por lotes (batchGet)", (p, h) => pedir(`${API(p)}:batchGet`, { method: "POST", headers: h, body: { documents: [nombre(p, "vales/V1"), nombre(p, "inventario/900002")] } }), (r) => r.json.filter((x) => x.found).length === 2],
  ["leer otra colección (config)", (p, h) => pedir(`${API(p)}/config/ajustes`, { headers: h })],
  ["listar otra colección (usuarios)", (p, h) => pedir(`${API(p)}/usuarios?pageSize=5`, { headers: h }), (r) => (r.json.documents || []).length > 0],
  ["leer una subcolección", (p, h) => pedir(`${API(p)}/vales/V1/notas/N1`, { headers: h })],
  ["leer dentro de una transacción", async (p, h) => {
    const t = await pedir(`${API(p)}:beginTransaction`, { method: "POST", headers: h, body: { options: { readOnly: {} } } });
    if (!t.ok) return t;
    // El ID de la transacción va en el cuerpo (como el SDK): en la URL el emulador no lo admite.
    return pedir(`${API(p)}:batchGet`, { method: "POST", headers: h, body: { documents: [nombre(p, "vales/V1")], transaction: t.json.transaction } });
  }, (r) => r.json.some((x) => x.found)],
  // Escrituras
  ["crear un vale", (p, h) => commit(p, [{ update: { name: nombre(p, "vales/NUEVO"), fields: { nombre: s("x") } }, currentDocument: { exists: false } }], h)],
  ["anular un vale (update con máscara)", (p, h) => commit(p, [{ update: { name: nombre(p, "vales/V1"), fields: { anulado: { booleanValue: true } } }, updateMask: { fieldPaths: ["anulado"] }, currentDocument: { exists: true } }], h)],
  ["sobrescribir un vale (set)", (p, h) => commit(p, [{ update: { name: nombre(p, "vales/V2"), fields: { nombre: s("sobrescrito") } } }], h)],
  ["borrar un vale", (p, h) => commit(p, [{ delete: nombre(p, "vales/V1") }], h)],
  ["asignar un folio (status)", (p, h) => commit(p, [{ update: { name: nombre(p, "inventario/900002"), fields: { status: s("asignado") } }, updateMask: { fieldPaths: ["status"] }, currentDocument: { exists: true } }], h)],
  ["devolver un folio al inventario", (p, h) => commit(p, [{ update: { name: nombre(p, "inventario/900001"), fields: { status: s("disponible") } }, updateMask: { fieldPaths: ["status"] }, currentDocument: { exists: true } }], h)],
  ["borrar un folio", (p, h) => commit(p, [{ delete: nombre(p, "inventario/900002") }], h)],
  ["importar un folio nuevo", (p, h) => commit(p, [{ update: { name: nombre(p, "inventario/999999"), fields: { folio: s("999999"), status: s("disponible") } }, currentDocument: { exists: false } }], h)],
  ["lote: alta de vale + folio (como la app)", (p, h) => commit(p, [
    { update: { name: nombre(p, "inventario/900002"), fields: { status: s("asignado"), asignadoValeId: s("LOTE") } }, updateMask: { fieldPaths: ["status", "asignadoValeId"] }, currentDocument: { exists: true } },
    { update: { name: nombre(p, "vales/LOTE"), fields: { nombre: s("x"), folio: s("900002") } }, currentDocument: { exists: false } },
  ], h)],
  ["escribir en una transacción", async (p, h) => {
    const t = await pedir(`${API(p)}:beginTransaction`, { method: "POST", headers: h, body: {} });
    if (!t.ok) return t;
    return commit(p, [{ update: { name: nombre(p, "vales/V2"), fields: { nombre: s("tx") } }, updateMask: { fieldPaths: ["nombre"] } }], h, { transaction: t.json.transaction });
  }],
  ["crear en otra colección", (p, h) => commit(p, [{ update: { name: nombre(p, "nueva/x1"), fields: { a: s("b") } } }], h)],
  ["escribir en una subcolección", (p, h) => commit(p, [{ update: { name: nombre(p, "vales/V2/notas/N9"), fields: { a: s("b") } } }], h)],
  ["PATCH directo de un vale", (p, h) => pedir(`${API(p)}/vales/V2?updateMask.fieldPaths=nombre`, { method: "PATCH", headers: h, body: { fields: { nombre: s("patch") } } })],
  ["DELETE directo de un folio", (p, h) => pedir(`${API(p)}/inventario/900001`, { method: "DELETE", headers: h })],
  ["crear con ID automático (POST a la colección)", (p, h) => pedir(`${API(p)}/nueva`, { method: "POST", headers: h, body: { fields: { a: s("b") } } })],
];

const sonda = (p, col, h) => pedir(`${API(p)}/${col}/${SONDA}`, { headers: h });

// --- 0. El texto que se publicaría ----------------------------------------------------
console.log("== 0. reglas/pausa.rules ==");
{
  const sinComentarios = PAUSA.replace(/\/\/.*$/gm, "");
  const allows = sinComentarios.match(/\ballow\b[^;]*;/g) || [];
  assert.deepEqual(allows, ["allow read, write: if false;"], `se esperaba una sola regla «allow read, write: if false;», hay: ${JSON.stringify(allows)}`);
  assert.match(sinComentarios, /match \/databases\/\{database\}\/documents \{\s*match \/\{document=\*\*\} \{/, "debe abarcar todos los documentos ({document=**})");
  assert.ok(!/\bif\s+true\b|request\.auth|function\b/.test(sinComentarios), "no debe tener condiciones ni funciones");
  ok(`una sola regla, «allow read, write: if false» sobre {document=**} (sha256 ${crypto.createHash("sha256").update(PAUSA).digest("hex").slice(0, 16)}…)`);
  assert.equal(crypto.createHash("sha256").update(R0).digest("hex"), R0_SHA256, "la copia de las reglas publicadas no coincide con b0fc841");
  ok("la copia de las reglas publicadas hoy es exacta (sha256 0028e0d6…)");
}

// --- A. Control: todo permitido --------------------------------------------------------
console.log("\n== A. Control (reglas abiertas): cada operación es válida ==");
await cargarReglas(HOST, P_CONTROL, ABIERTAS);
for (const [que, fn, exito] of OPS) {
  await sembrar(P_CONTROL);
  const r = await fn(P_CONTROL, {}).catch((e) => assert.fail(`control «${que}»: ${e.message}`));
  assert.ok(r.ok, `control «${que}»: debía funcionar con reglas abiertas y respondió HTTP ${r.http} ${JSON.stringify(r.json).slice(0, 200)}`);
  if (exito) assert.ok(exito(r), `control «${que}»: respondió sin datos`);
}
ok(`las ${OPS.length} operaciones funcionan con reglas abiertas (peticiones bien formadas)`);

// --- B. Reglas publicadas hoy --------------------------------------------------------------
console.log("\n== B. Reglas publicadas hoy (copia exacta) ==");
await cargarReglas(HOST, P_R0, R0);
await sembrar(P_R0);
{
  const expuestas = OPS.filter(([que]) => /^(leer un vale|leer un folio disponible|listar vales|listar inventario|consulta: inventario disponible)/.test(que));
  for (const [que, fn] of expuestas) {
    const r = await fn(P_R0, {});
    assert.ok(r.ok, `con las reglas actuales, «${que}» sin cuenta debería funcionar (es la exposición)`);
  }
  ok("sin cuenta se leen vales, folios disponibles con QR y la consulta de inventario: la exposición que cierra la pausa");
  for (const col of ["vales", "inventario"]) {
    const r = await sonda(P_R0, col, {});
    assert.equal(r.http, 404, `sonda ${col} con las reglas actuales: se esperaba 404, llegó ${r.http}`);
  }
  ok(`sonda «${SONDA}» sin cuenta → 404 en vales e inventario (no existe; no lee datos)`);
}

// --- C. Pausa ------------------------------------------------------------------------------------
console.log("\n== C. Pausa ==");
await cargarReglas(HOST, P, R0);
await sembrar(P);
const fotoInicial = await foto(P);
assert.equal(Object.keys(fotoInicial).length, Object.keys(SEMILLA).length, "la foto inicial no tiene todos los documentos sembrados");
await cargarReglas(HOST, P, PAUSA);
assert.deepEqual(await foto(P), fotoInicial, "publicar la pausa cambió datos");
ok(`publicar la pausa no cambia ni borra nada (${Object.keys(fotoInicial).length} documentos idénticos, con createTime y updateTime)`);

const ids = identidades(P);
let intentos = 0;
for (const [quien, h] of Object.entries(ids)) {
  for (const [que, fn] of OPS) {
    const r = await fn(P, h);
    assert.equal(r.ok, false, `PAUSA: «${que}» como «${quien}» se PERMITIÓ`);
    assert.equal(r.code, "PERMISSION_DENIED", `PAUSA: «${que}» como «${quien}»: se esperaba PERMISSION_DENIED, llegó HTTP ${r.http} ${JSON.stringify(r.json).slice(0, 200)}`);
    intentos++;
  }
}
ok(`${intentos} intentos (${OPS.length} operaciones × ${Object.keys(ids).length} identidades) → PERMISSION_DENIED`);
console.log(`      identidades: ${Object.keys(ids).join(", ")}`);
console.log(`      operaciones: ${OPS.map(([q]) => q).join("; ")}`);

for (const [quien, h] of Object.entries(ids)) {
  for (const col of ["vales", "inventario"]) {
    const r = await sonda(P, col, h);
    assert.equal(r.http, 403, `sonda ${col} como ${quien}: se esperaba 403, llegó ${r.http}`);
  }
}
ok("la sonda del documento inexistente pasa de 404 a 403: sirve para comprobar la propagación sin leer datos");

assert.deepEqual(await foto(P), fotoInicial, "algún intento cambió datos");
ok("después de todos los intentos, los documentos siguen idénticos (nada creado, cambiado ni borrado)");

{
  const v = await pedir(`${API(P)}/vales?pageSize=50`, { headers: OWNER });
  const i = await pedir(`${API(P)}:runQuery`, { method: "POST", headers: OWNER, body: { structuredQuery: { from: [{ collectionId: "inventario" }] } } });
  assert.ok(v.ok && i.ok, "el acceso administrativo debía leer");
  assert.equal(v.json.documents.length, 2);
  assert.equal(i.json.filter((x) => x.document).length, 2);
  ok("el acceso administrativo (en el emulador, el equivalente a IAM) sigue leyendo todo durante la pausa");
}

// --- D. Salida de la pausa hacia F1 ---------------------------------------------------------
console.log("\n== D. Salida de la pausa hacia las reglas de F1 ==");
await cargarReglas(HOST, P, reglasDePrueba());
assert.deepEqual(await foto(P), fotoInicial, "publicar las reglas de F1 cambió datos");
{
  const op = cabeceraDe({ ...OP1, proyecto: P });
  assert.ok((await pedir(`${API(P)}/vales/V2`, { headers: op })).ok, "el operador debía leer un vale histórico");
  assert.ok((await pedir(`${API(P)}/inventario/900002`, { headers: op })).ok, "el operador debía leer el inventario");
  const anon = await pedir(`${API(P)}/vales/V2`, { headers: {} });
  assert.equal(anon.code, "PERMISSION_DENIED", "sin cuenta debía seguir denegado");
  ok("pausa → reglas de F1: los datos llegan intactos, el operador vuelve a leer y sin cuenta sigue denegado");
}

await Promise.all([P_CONTROL, P_R0, P].map(limpiar));
console.log(`\n✅ ${n} comprobaciones de la pausa OK (emulador; ${intentos} intentos denegados)`);
