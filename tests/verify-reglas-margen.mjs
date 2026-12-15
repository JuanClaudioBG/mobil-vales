// ============================================================================
//  Margen de firestore.rules bajo el límite de 1000 EXPRESIONES por documento
// ============================================================================
//      FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 node tests/verify-reglas-margen.mjs
//
//  Firestore corta la evaluación de las reglas de un documento a las 1000
//  expresiones; pasado ese punto la escritura se RECHAZA aunque sea correcta.
//  El límite es por documento, no por lote: el umbral es el mismo con 1 vale
//  que con el carrito de 20. Las reglas de integridad ya consumen buena parte.
//
//  Cómo se mide: se añaden N comparaciones triviales (`k == k`) al principio
//  de los `allow` que intervienen en cada operación y se busca el mayor N con
//  el que la operación sigue saliendo como debe. Es una medida RELATIVA
//  (unidades de relleno, no expresiones exactas), útil para comparar
//  versiones de las reglas. Los `allow` de Personal son el mismo texto que
//  los de Spectro (bloque gemelo), así que el relleno entra en los dos.
//
//  La ruta de RECHAZO también cuenta: el emulador evalúa una escritura
//  denegada dos veces y en la primera no puede leer los datos, así que no
//  hay atajos y se recorre la regla entera. Si se pasa del límite, el
//  mensaje de error crece y con el carrito de 20 el emulador devuelve un 500
//  en lugar de PERMISSION_DENIED (la app lo trataría como fallo de red).
//
//  Medido el 14-dic-2026 (emulador 1.22.0):
//    reglas públicas anteriores (R0, b0fc841)  registro 83
//    reglas F1 (cuenta + autoría)              registro 75 · rechazo 13
//    reglas F2 (espacios + registro global)    registro 89 · rechazo 65
//  Esta prueba falla si algún margen baja de MARGEN_MINIMO: cualquier cambio
//  de reglas que se acerque al límite tiene que revisarse a propósito.
// ============================================================================
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { OP1, cabeceraDe, cargarReglas, reglasDePrueba } from "./apoyo/identidad.mjs";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(HOST)) {
  console.error("✖ Hace falta FIRESTORE_EMULATOR_HOST local.");
  process.exit(1);
}
const MARGEN_MINIMO = 60;
const base = reglasDePrueba();

const ALLOW = {
  valeCreate: "allow create: if esOperador() && isValidNewVale(valeId);",
  valeUpdate: "allow update: if esOperador() && isValidValeAnnulment(valeId);",
  invCreate: "allow create: if esOperador() && invIsValidNew();",
  invUpdate: "allow update: if esOperador() && invIsValidUpdate();",
  codigoCreate: "allow create: if esOperador() && codigoNuevo(huella);",
  folioCreate: "allow create: if esOperador() && folioNuevo(canon);",
};

function conRelleno(n, lineas) {
  // En bloques de 20: una sola expresión enorme no compila.
  const bloques = [];
  for (let i = 0; i < Math.max(1, n); i += 20) {
    bloques.push(Array.from({ length: Math.min(20, Math.max(1, n) - i) }, (_, k) => `${i + k} == ${i + k}`).join(" && "));
  }
  const rel = bloques.map((b, i) => `function rel${i}() { return ${b}; }`).join("\n    ") +
    `\n    function relleno() { return ${bloques.map((_, i) => `rel${i}()`).join(" && ")}; }`;
  let t = base.replace("    // --------- Funciones de ayuda ---------", `    ${rel}\n    // --------- Funciones de ayuda ---------`);
  let esperadas = 0;
  for (const l of lineas) {
    const veces = t.split(ALLOW[l]).length - 1;
    assert.ok(veces >= 1, `no se encontró ${ALLOW[l]}`);
    esperadas += veces;
    t = t.replaceAll(ALLOW[l], ALLOW[l].replace(": if ", ": if relleno() && "));
  }
  assert.equal(t.split("relleno() &&").length - 1, esperadas);
  return t;
}

const enc = (v) => (v === null ? { nullValue: null } : typeof v === "boolean" ? { booleanValue: v } : typeof v === "number" ? { integerValue: String(v) } : v instanceof Date ? { timestampValue: v.toISOString() } : { stringValue: v });
const f = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const AHORA = { setToServerValue: "REQUEST_TIME" };
const huellaDe = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const RUTA = { spectro: "", personal: "espacios/personal/" };
const firma = { creadoPor: OP1.nombre, creadoPorUid: OP1.uid };

// --- Operaciones medidas (cada una: semilla con el SDK de administración y
// --- el commit tal como lo manda la app) ---------------------------------------
const disponible = (folio) => ({ folio, monto: 200, status: "disponible", vencimiento: "2027-03-31", qrImageBase64: "UE5H", asignadoA: null, asignadoEn: null, batchId: null, importadoEn: new Date(), importadoPor: "X" });
function registro(espacio, cuantos) {
  const r = RUTA[espacio];
  return {
    lineas: ["valeCreate", "invUpdate"],
    semilla: (D) => Array.from({ length: cuantos }, (_, i) => ({ update: { name: `${D}/${r}inventario/${200000 + i}`, fields: f(disponible(String(200000 + i))) } })),
    escrituras: (D) => Array.from({ length: cuantos }, (_, i) => {
      const folio = String(200000 + i);
      return [
        { update: { name: `${D}/${r}inventario/${folio}`, fields: f({ status: "asignado", asignadoA: "P", batchId: "L", asignadoValeId: `V${i}` }) }, updateMask: { fieldPaths: ["status", "asignadoA", "batchId", "asignadoValeId"] }, updateTransforms: [{ fieldPath: "asignadoEn", ...AHORA }], currentDocument: { exists: true } },
        { update: { name: `${D}/${r}vales/V${i}`, fields: f({ nombre: "P", categoria: "Empleado", monto: 200, fechaVale: new Date(), anulado: false, esquema: 2, batchId: "L", qrCode: "C", folio, vencimiento: "2027-03-31", registradoPor: OP1.nombre, registradoPorUid: OP1.uid }) }, updateTransforms: [{ fieldPath: "createdAt", ...AHORA }] },
      ];
    }).flat(),
    sale: (st) => st === 200,
  };
}
function rechazo(espacio) {
  // El folio ya es de otro vale: la asignación se tiene que DENEGAR (403),
  // no romper por el límite (mensaje «maximum of 1000» o HTTP 500).
  const r = RUTA[espacio];
  return {
    lineas: ["invUpdate"],
    semilla: (D) => [{ update: { name: `${D}/${r}inventario/125000`, fields: f({ ...disponible("125000"), status: "asignado", asignadoA: "Otro", asignadoEn: new Date(), batchId: "carrito-0", asignadoValeId: "C0V0" }) } }],
    escrituras: (D) => [{ update: { name: `${D}/${r}inventario/125000`, fields: f({ status: "asignado", asignadoA: "Fixture", batchId: "carrito-1", asignadoValeId: "C1V0" }) }, updateMask: { fieldPaths: ["status", "asignadoA", "batchId", "asignadoValeId"] }, updateTransforms: [{ fieldPath: "asignadoEn", ...AHORA }], currentDocument: { exists: true } }],
    sale: (st, texto) => st === 403 && !texto.includes("maximum of 1000"),
  };
}
function importacion(espacio, cuantos) {
  // Un lote de importación (D8: 10 folios) con su registro global.
  const r = RUTA[espacio];
  return {
    lineas: ["invCreate", "codigoCreate", "folioCreate"],
    semilla: (D) => [{ update: { name: `${D}/control/registroGlobal`, fields: f({ completo: true }) } }],
    escrituras: (D) => Array.from({ length: cuantos }, (_, i) => {
      const folio = String(300000 + i);
      const qr = `FICTICIO|${folio}|MARGEN`;
      const huella = huellaDe(qr);
      const datos = { ...disponible(folio), importadoPor: OP1.nombre, importadoPorUid: OP1.uid, folioCanonico: folio, qrContenido: qr, huella };
      delete datos.importadoEn;
      return [
        { update: { name: `${D}/${r}inventario/${folio}`, fields: f(datos) }, updateTransforms: [{ fieldPath: "importadoEn", ...AHORA }], currentDocument: { exists: false } },
        { update: { name: `${D}/codigos/${huella}`, fields: f({ espacio, folio, ...firma }) }, updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }], currentDocument: { exists: false } },
        { update: { name: `${D}/folios/${folio}`, fields: f({ espacio, folio, huella, ...firma }) }, updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }], currentDocument: { exists: false } },
      ];
    }).flat(),
    sale: (st) => st === 200,
  };
}
function aprobacionConLectura(espacio) {
  // D6: un folio en revisión sin huella se aprueba aportando una lectura.
  const r = RUTA[espacio];
  const folio = "400000";
  const qr = `FICTICIO|${folio}|MARGEN`;
  const huella = huellaDe(qr);
  return {
    lineas: ["invUpdate", "codigoCreate"],
    semilla: (D) => [{ update: { name: `${D}/${r}inventario/${folio}`, fields: f({ ...disponible(folio), status: "revision_requerida", decodeError: true, decodedPayload: null }) } }],
    escrituras: (D) => [
      { update: { name: `${D}/${r}inventario/${folio}`, fields: f({ status: "disponible", aprobadoPor: OP1.nombre, aprobadoPorUid: OP1.uid, qrContenido: qr, huella, folioCanonico: folio }) }, updateMask: { fieldPaths: ["status", "aprobadoPor", "aprobadoPorUid", "qrContenido", "huella", "folioCanonico"] }, currentDocument: { exists: true } },
      { update: { name: `${D}/codigos/${huella}`, fields: f({ espacio, folio, ...firma }) }, updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }], currentDocument: { exists: false } },
    ],
    sale: (st) => st === 200,
  };
}

let k = 0;
async function sale(op, n) {
  const P = `demo-margen-${k++}`;
  try {
    await cargarReglas(HOST, P, conRelleno(n, op.lineas));
  } catch {
    return false;
  }
  const D = `projects/${P}/databases/(default)/documents`;
  const API = `http://${HOST}/v1/${D}`;
  const s = await fetch(`${API}:commit`, { method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify({ writes: op.semilla(D) }) });
  assert.ok(s.ok, `semilla: ${await s.text()}`);
  const r = await fetch(`${API}:commit`, { method: "POST", headers: { "Content-Type": "application/json", ...cabeceraDe({ ...OP1, proyecto: P }) }, body: JSON.stringify({ writes: op.escrituras(D) }) });
  const texto = await r.text();
  await fetch(`http://${HOST}/emulator/v1/${D}`, { method: "DELETE" });
  return op.sale(r.status, texto);
}
async function margen(op) {
  assert.ok(await sale(op, 0), "la operación tiene que salir bien sin relleno");
  let lo = 0;
  let hi = 400;
  assert.equal(await sale(op, hi), false, "con 400 de relleno debería superarse el límite");
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (await sale(op, m)) lo = m;
    else hi = m;
  }
  return lo;
}

const medidas = [
  ["registro Spectro, 1 vale", registro("spectro", 1)],
  ["registro Spectro, carrito de 20", registro("spectro", 20)],
  ["registro Personal, carrito de 20", registro("personal", 20)],
  ["rechazo Spectro (folio ya asignado)", rechazo("spectro")],
  ["rechazo Personal (folio ya asignado)", rechazo("personal")],
  ["importación Spectro, lote de 10", importacion("spectro", 10)],
  ["importación Personal, lote de 10", importacion("personal", 10)],
  ["aprobación con lectura, Personal", aprobacionConLectura("personal")],
];
const res = {};
for (const [nombre, op] of medidas) {
  res[nombre] = await margen(op);
  console.log(`  ${nombre}: margen ${res[nombre]}`);
}
assert.equal(res["registro Spectro, 1 vale"], res["registro Spectro, carrito de 20"], "el límite es por documento: el margen no depende del tamaño del lote");
assert.equal(res["registro Spectro, carrito de 20"], res["registro Personal, carrito de 20"], "los dos espacios tienen las mismas reglas");
const minimo = Math.min(...Object.values(res));
assert.ok(minimo >= MARGEN_MINIMO, `margen ${minimo} por debajo de ${MARGEN_MINIMO}: las reglas se acercan al límite de 1000 expresiones`);
console.log(`\n✅ Margen de expresiones OK (mínimo ${minimo} ≥ ${MARGEN_MINIMO})`);
