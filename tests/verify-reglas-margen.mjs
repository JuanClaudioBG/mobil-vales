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
//  de `allow create` de vales y de `allow update` de inventario, y se busca
//  el mayor N con el que un registro (alta + asignación) sigue pasando. Es una
//  medida RELATIVA (unidades de relleno, no expresiones exactas), útil para
//  comparar versiones de las reglas.
//
//  Medido el 12-dic-2026 (emulador 1.22.0):
//    reglas públicas anteriores (R0, b0fc841)  margen 83
//    reglas F1 (cuenta + autoría)              margen 75
//  Esta prueba falla si el margen baja de MARGEN_MINIMO: cualquier cambio de
//  reglas que se acerque al límite tiene que revisarse a propósito.
// ============================================================================
import assert from "node:assert/strict";
import { OP1, cabeceraDe, cargarReglas, reglasDePrueba } from "./apoyo/identidad.mjs";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(HOST)) {
  console.error("✖ Hace falta FIRESTORE_EMULATOR_HOST local.");
  process.exit(1);
}
const MARGEN_MINIMO = 60;
const P = "demo-margen";
const base = reglasDePrueba();

function conRelleno(n) {
  // En bloques de 20: una sola expresión enorme no compila.
  const bloques = [];
  for (let i = 0; i < Math.max(1, n); i += 20) {
    bloques.push(Array.from({ length: Math.min(20, Math.max(1, n) - i) }, (_, k) => `${i + k} == ${i + k}`).join(" && "));
  }
  const rel = bloques.map((b, i) => `function rel${i}() { return ${b}; }`).join("\n    ") +
    `\n    function relleno() { return ${bloques.map((_, i) => `rel${i}()`).join(" && ")}; }`;
  let t = base.replace("    // --------- Funciones de ayuda ---------", `    ${rel}\n    // --------- Funciones de ayuda ---------`);
  t = t.replace("allow create: if esOperador() && isValidNewVale(valeId);", "allow create: if relleno() && esOperador() && isValidNewVale(valeId);");
  t = t.replace("allow update: if esOperador() && invIsValidUpdate();", "allow update: if relleno() && esOperador() && invIsValidUpdate();");
  assert.equal(t.split("relleno() &&").length, 3, "no se encontraron los dos allow a medir");
  return t;
}

const enc = (v) => (v === null ? { nullValue: null } : typeof v === "boolean" ? { booleanValue: v } : typeof v === "number" ? { integerValue: String(v) } : v instanceof Date ? { timestampValue: v.toISOString() } : { stringValue: v });
const f = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const API = `http://${HOST}/v1/projects/${P}/databases/(default)/documents`;
const D = `projects/${P}/databases/(default)/documents`;

async function registroPasa(n, cuantos) {
  try {
    await cargarReglas(HOST, P, conRelleno(n));
  } catch {
    return false;
  }
  await fetch(`http://${HOST}/emulator/v1/${D}`, { method: "DELETE" });
  const semilla = Array.from({ length: cuantos }, (_, i) => ({
    update: { name: `${D}/inventario/${200000 + i}`, fields: f({ folio: String(200000 + i), monto: 200, status: "disponible", vencimiento: "2027-03-31", qrImageBase64: "UE5H", asignadoA: null, asignadoEn: null, batchId: null, importadoEn: new Date(), importadoPor: "X" }) },
  }));
  await fetch(`${API}:commit`, { method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify({ writes: semilla }) });
  const writes = [];
  for (let i = 0; i < cuantos; i++) {
    const folio = String(200000 + i);
    writes.push(
      { update: { name: `${D}/inventario/${folio}`, fields: f({ status: "asignado", asignadoA: "P", batchId: "L", asignadoValeId: `V${i}` }) }, updateMask: { fieldPaths: ["status", "asignadoA", "batchId", "asignadoValeId"] }, updateTransforms: [{ fieldPath: "asignadoEn", setToServerValue: "REQUEST_TIME" }], currentDocument: { exists: true } },
      { update: { name: `${D}/vales/V${i}`, fields: f({ nombre: "P", categoria: "Empleado", monto: 200, fechaVale: new Date(), anulado: false, esquema: 2, batchId: "L", qrCode: "C", folio, vencimiento: "2027-03-31", registradoPor: OP1.nombre, registradoPorUid: OP1.uid }) }, updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] },
    );
  }
  const r = await fetch(`${API}:commit`, { method: "POST", headers: { "Content-Type": "application/json", ...cabeceraDe({ ...OP1, proyecto: P }) }, body: JSON.stringify({ writes }) });
  await r.text();
  return r.ok;
}
async function margen(cuantos) {
  assert.ok(await registroPasa(0, cuantos), "el registro tiene que pasar sin relleno");
  let lo = 0;
  let hi = 400;
  assert.equal(await registroPasa(hi, cuantos), false, "con 400 de relleno debería superarse el límite");
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (await registroPasa(m, cuantos)) lo = m;
    else hi = m;
  }
  return lo;
}

const uno = await margen(1);
const veinte = await margen(20);
console.log(`  margen con 1 vale: ${uno} · con el carrito de 20: ${veinte} (mínimo exigido ${MARGEN_MINIMO})`);
assert.equal(uno, veinte, "el límite es por documento: el margen no depende del tamaño del lote");
assert.ok(uno >= MARGEN_MINIMO, `margen ${uno} por debajo de ${MARGEN_MINIMO}: las reglas se acercan al límite de 1000 expresiones`);
console.log(`\n✅ Margen de expresiones OK (${uno} ≥ ${MARGEN_MINIMO})`);
