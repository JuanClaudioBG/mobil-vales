// ============================================================================
//  firestore.rules (F2): espacios independientes y registro global de códigos
// ============================================================================
//      FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 node tests/verify-reglas-espacios.mjs
//
//  Carga en un proyecto demo- del emulador el texto EXACTO de firestore.rules
//  (UID ficticios en operadores()) y comprueba:
//    1. el bloque de Personal es el gemelo generado del de Spectro;
//    2. aislamiento: un vale de un espacio nunca asigna, devuelve ni anula
//       existencias del otro; Personal registra y anula como Spectro, también
//       el carrito de 20 (y el perdedor recibe PERMISSION_DENIED, no un 500);
//    3. registro global: el mismo QR no entra dos veces (ni en el mismo
//       espacio ni en el otro, ni a la vez); el mismo folio con otro QR entra
//       en revisión (también con ceros a la izquierda); la huella la
//       recalculan las reglas; los registros no se modifican ni se borran;
//    4. QR ilegible: entra bloqueado y sólo se aprueba con una lectura válida
//       (D6); un folio con su código registrado se aprueba sin tocarlo;
//    5. Personal no importa hasta que control/registroGlobal está completo,
//       y ningún cliente puede escribirlo; Spectro importa siempre;
//    6. catálogo de beneficiarios de Personal: alta con categoría fija,
//       ocultar sí, borrar o cambiar la categoría no;
//    7. cliente de F1 contra reglas F2: registra y anula igual; su
//       importación (sin huella) ya no entra;
//    8. lecturas: sólo los operadores leen Personal y los registros;
//   10. categoría 'Titular': sólo en Personal y sólo para el beneficiario
//       predeterminado; Spectro y el catálogo no la admiten;
//    9. los documentos que construye el cliente (js/importacion-plan.js), en
//       lotes de 10, pasan tal cual;
//   10. recuperación: con las reglas de F1 (R2) de nuevo, Spectro registra y
//       anula y Personal y el registro quedan intactos; al volver a F2, todo
//       sigue funcionando.
// ============================================================================
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import * as plan from "../js/importacion-plan.js";
import { OP1, OP2, AJENO, cabeceraDe, cargarReglas, reglasDePrueba } from "./apoyo/identidad.mjs";
import { regenerar } from "../herramientas/reglas/espacios.mjs";
import { ESPACIOS } from "../js/espacio.js";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(HOST)) {
  console.error("✖ Hace falta FIRESTORE_EMULATOR_HOST local (emulador). Las reglas NO quedan verificadas.");
  process.exit(1);
}
const P = "demo-espacios";
const DOCS = `projects/${P}/databases/(default)/documents`;
const API = `http://${HOST}/v1/${DOCS}`;
const OWNER = { Authorization: "Bearer owner" };
const H1 = cabeceraDe({ ...OP1, proyecto: P });
const H2 = cabeceraDe({ ...OP2, proyecto: P });
const HAJENA = cabeceraDe({ ...AJENO, proyecto: P });
const AHORA = { setToServerValue: "REQUEST_TIME" };
const RUTA = { spectro: "", personal: "espacios/personal/" };
const MAX_VALES = Number(fs.readFileSync("js/app.js", "utf8").match(/const MAX_VALES = (\d+);/)[1]);

// --- REST -----------------------------------------------------------------------------
function enc(v) {
  if (v === null) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return { integerValue: String(v) };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  return { stringValue: String(v) };
}
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const dec = (f) => (!f ? undefined : "nullValue" in f ? null : "integerValue" in f ? Number(f.integerValue) : Object.values(f)[0]);
const nombre = (ruta) => `${DOCS}/${ruta}`;
async function commit(writes, headers = H1) {
  const r = await fetch(`${API}:commit`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ writes }) });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, code: body.error && body.error.status, body };
}
async function leer(ruta) {
  const r = await fetch(`${API}/${ruta}`, { headers: OWNER });
  if (r.status === 404) return null;
  const d = await r.json();
  return Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, dec(v)]));
}
async function leerComo(ruta, headers) {
  const r = await fetch(`${API}/${ruta}`, { headers });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok || r.status === 404, code: body.error && body.error.status };
}
async function sembrar(ruta, datos) {
  const r = await commit([{ update: { name: nombre(ruta), fields: fields(datos) } }], OWNER);
  assert.ok(r.ok, JSON.stringify(r.body));
}
async function limpiar() {
  await fetch(`http://${HOST}/emulator/v1/${DOCS}`, { method: "DELETE" });
}
function denegado(r, que) {
  assert.equal(r.ok, false, `${que}: debía rechazarse y se aceptó`);
  assert.equal(r.code, "PERMISSION_DENIED", `${que}: se esperaba PERMISSION_DENIED, llegó ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
}
// Un duplicado con la precondición de la app (exists: false) lo para el
// servidor antes que las reglas (ALREADY_EXISTS); sin la precondición se
// convierte en una actualización y lo tienen que parar las reglas.
const sinPrecondicion = (writes) => writes.map(({ currentDocument, ...w }) => w);
async function duplicadoRechazado(writes, que, headers = H1) {
  const r = await commit(writes, headers);
  assert.equal(r.ok, false, `${que}: debía rechazarse y se aceptó`);
  assert.ok(["PERMISSION_DENIED", "ALREADY_EXISTS"].includes(r.code), `${que}: llegó ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  denegado(await commit(sinPrecondicion(writes), headers), `${que} (sin precondición)`);
}
function aceptado(r, que) {
  assert.ok(r.ok, `${que}: ${JSON.stringify(r.body).slice(0, 600)}`);
}

// --- Datos ficticios ------------------------------------------------------------------
const huellaDe = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const canonDe = (f) => f.replace(/^0+(?=[0-9])/, "");
const qrDe = (folio, extra = "A") => `FICTICIO|${folio}|${extra}`;
const firma = (q = OP1) => ({ creadoPor: q.nombre, creadoPorUid: q.uid });
const autorImporta = (q = OP1) => ({ importadoPor: q.nombre, importadoPorUid: q.uid });
const autorAprueba = (q = OP1) => ({ aprobadoPor: q.nombre, aprobadoPorUid: q.uid });
const legado = (folio, extra = {}) => ({
  folio, monto: 200, status: "disponible", vencimiento: "2027-03-31", qrImageBase64: "UE5H",
  asignadoA: null, asignadoEn: null, batchId: null, importadoEn: new Date("2026-10-01T12:00:00Z"), importadoPor: "Histórico", ...extra,
});
const sembrarFolio = (esp, folio, extra) => sembrar(`${RUTA[esp]}inventario/${folio}`, legado(folio, extra));

function wInv(esp, folio, datos) {
  const d = { ...legado(folio), ...autorImporta(), ...datos };
  delete d.importadoEn;
  return {
    update: { name: nombre(`${RUTA[esp]}inventario/${folio}`), fields: fields(d) },
    updateTransforms: [{ fieldPath: "importadoEn", ...AHORA }],
    currentDocument: { exists: false },
  };
}
const wCodigo = (esp, folio, huella, q = OP1) => ({
  update: { name: nombre(`codigos/${huella}`), fields: fields({ espacio: esp, folio, ...firma(q) }) },
  updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }],
  currentDocument: { exists: false },
});
const wFolio = (esp, folio, huella, q = OP1) => ({
  update: { name: nombre(`folios/${canonDe(folio)}`), fields: fields({ espacio: esp, folio, huella, ...firma(q) }) },
  updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }],
  currentDocument: { exists: false },
});
/** Importación leída tal como la manda la app: disponible con sus dos registros. */
function importar(esp, folio, qr = qrDe(folio), q = OP1) {
  const huella = huellaDe(qr);
  return [
    wInv(esp, folio, { qrContenido: qr, huella, folioCanonico: canonDe(folio), ...autorImporta(q) }),
    wCodigo(esp, folio, huella, q),
    wFolio(esp, folio, huella, q),
  ];
}
/** Mismo folio con otro QR: entra en revisión, sólo con el registro del código. */
function importarRepetido(esp, folio, qr) {
  const huella = huellaDe(qr);
  return [
    wInv(esp, folio, { status: "revision_requerida", motivoRevision: "folio-repetido", qrContenido: qr, huella, folioCanonico: canonDe(folio) }),
    wCodigo(esp, folio, huella),
  ];
}
/** QR ilegible: bloqueado, sin huella ni registros. */
const importarIlegible = (esp, folio) => [wInv(esp, folio, {
  status: "revision_requerida", motivoRevision: "qr-ilegible", decodeError: true, decodedPayload: null, folioCanonico: canonDe(folio),
})];
function aprobar(esp, folio, datos = {}) {
  const d = { status: "disponible", ...autorAprueba(), ...datos };
  return {
    update: { name: nombre(`${RUTA[esp]}inventario/${folio}`), fields: fields(d) },
    updateMask: { fieldPaths: Object.keys(d) },
    currentDocument: { exists: true },
  };
}
function aprobarConLectura(esp, folio, qr = qrDe(folio, "CORREGIDO")) {
  const huella = huellaDe(qr);
  return [aprobar(esp, folio, { qrContenido: qr, huella, folioCanonico: canonDe(folio) }), wCodigo(esp, folio, huella)];
}

function wAsignar(esp, folio, valeId, lote, persona = "Persona Uno") {
  return {
    update: { name: nombre(`${RUTA[esp]}inventario/${folio}`), fields: fields({ status: "asignado", asignadoA: persona, batchId: lote, asignadoValeId: valeId }) },
    updateMask: { fieldPaths: ["status", "asignadoA", "batchId", "asignadoValeId"] },
    updateTransforms: [{ fieldPath: "asignadoEn", ...AHORA }],
    currentDocument: { exists: true },
  };
}
function wVale(esp, valeId, folio, lote, persona = "Persona Uno", categoria = "Empleado") {
  return {
    update: {
      name: nombre(`${RUTA[esp]}vales/${valeId}`),
      fields: fields({
        nombre: persona, categoria, monto: 200, fechaVale: new Date("2026-12-10T18:00:00Z"), anulado: false, esquema: 2,
        batchId: lote, qrCode: `FICTICIO-${folio}`, folio, vencimiento: "2027-03-31", registradoPor: OP1.nombre, registradoPorUid: OP1.uid,
      }),
    },
    updateTransforms: [{ fieldPath: "createdAt", ...AHORA }],
  };
}
const alta = (espVale, espInv, valeId, folio, lote) => [wAsignar(espInv, folio, valeId, lote), wVale(espVale, valeId, folio, lote)];
function wAnular(esp, valeId) {
  const d = { anulado: true, anuladoPor: OP1.nombre, anuladoPorUid: OP1.uid };
  return {
    update: { name: nombre(`${RUTA[esp]}vales/${valeId}`), fields: fields(d) },
    updateMask: { fieldPaths: Object.keys(d) },
    updateTransforms: [{ fieldPath: "anuladoEn", ...AHORA }],
    currentDocument: { exists: true },
  };
}
function wDevolver(esp, folio, valeId) {
  const d = { status: "disponible", asignadoA: null, asignadoEn: null, batchId: null, devueltoPorVale: valeId, asignadoValeId: null };
  return {
    update: { name: nombre(`${RUTA[esp]}inventario/${folio}`), fields: fields(d) },
    updateMask: { fieldPaths: Object.keys(d) },
    currentDocument: { exists: true },
  };
}
const abrirRegistro = () => sembrar("control/registroGlobal", { completo: true });

let n = 0;
async function prueba(titulo, fn) {
  await limpiar();
  await fn();
  n++;
  console.log("  ✓", titulo);
}

await cargarReglas(HOST, P, reglasDePrueba());

// ---------------------------------------------------------------------------------
console.log("\n== 1. Bloque gemelo ==");
await prueba("Personal es exactamente el bloque de Spectro con sus rutas", async () => {
  const texto = fs.readFileSync("firestore.rules", "utf8");
  assert.equal(regenerar(texto), texto, "ejecuta: node herramientas/reglas/espacios.mjs --escribir");
  assert.ok(texto.includes("match /espacios/personal/vales/{valeId}"));
  assert.ok(texto.includes("match /espacios/personal/inventario/{folio}"));
});

// ---------------------------------------------------------------------------------
console.log("\n== 2. Aislamiento entre inventarios ==");
await prueba("Personal registra, anula y devuelve en su propio inventario", async () => {
  await sembrarFolio("personal", "600001");
  aceptado(await commit(alta("personal", "personal", "PV1", "600001", "lote-p")), "alta en Personal");
  assert.equal((await leer("espacios/personal/inventario/600001")).asignadoValeId, "PV1");
  aceptado(await commit([wAnular("personal", "PV1"), wDevolver("personal", "600001", "PV1")]), "anular en Personal");
  assert.equal((await leer("espacios/personal/inventario/600001")).status, "disponible");
  assert.equal(await leer("vales/PV1"), null, "nada en Spectro");
});
await prueba("un vale de Personal no puede usar un folio de Spectro (ni al revés)", async () => {
  await sembrarFolio("spectro", "600002");
  await sembrarFolio("personal", "600003");
  denegado(await commit(alta("personal", "spectro", "X1", "600002", "lote-x")), "vale Personal + folio Spectro");
  denegado(await commit(alta("spectro", "personal", "X2", "600003", "lote-x")), "vale Spectro + folio Personal");
  // Aunque el mismo número exista en los dos inventarios.
  await sembrarFolio("personal", "600002");
  denegado(await commit(alta("personal", "spectro", "X3", "600002", "lote-x")), "mismo número, inventario equivocado");
  assert.equal((await leer("inventario/600002")).status, "disponible");
  assert.equal((await leer("espacios/personal/inventario/600002")).status, "disponible");
  assert.equal((await leer("espacios/personal/inventario/600003")).status, "disponible");
  assert.equal(await leer("espacios/personal/vales/X1"), null);
  assert.equal(await leer("vales/X2"), null);
});
await prueba("anular en un espacio no devuelve un folio del otro", async () => {
  await sembrarFolio("spectro", "600004");
  aceptado(await commit(alta("spectro", "spectro", "S1", "600004", "lote-s")), "alta Spectro");
  await sembrarFolio("personal", "600005");
  aceptado(await commit(alta("personal", "personal", "P1", "600005", "lote-p")), "alta Personal");
  denegado(await commit([wAnular("personal", "P1"), wDevolver("spectro", "600004", "P1")]), "anular Personal devolviendo Spectro");
  denegado(await commit([wAnular("spectro", "S1"), wDevolver("personal", "600005", "S1")]), "anular Spectro devolviendo Personal");
  assert.equal((await leer("inventario/600004")).asignadoValeId, "S1");
  assert.equal((await leer("espacios/personal/inventario/600005")).asignadoValeId, "P1");
  assert.equal((await leer("vales/S1")).anulado, false);
});
await prueba(`carrito máximo en Personal: ${MAX_VALES} vales + ${MAX_VALES} asignaciones`, async () => {
  assert.equal(MAX_VALES, 20);
  for (let i = 0; i < MAX_VALES; i++) await sembrarFolio("personal", String(610000 + i));
  const writes = [];
  for (let i = 0; i < MAX_VALES; i++) writes.push(...alta("personal", "personal", `PM${i}`, String(610000 + i), "lote-max"));
  aceptado(await commit(writes), "carrito máximo Personal");
  assert.equal((await leer("espacios/personal/inventario/610019")).asignadoValeId, "PM19");
});
await prueba("dos carritos máximos de Personal a la vez: uno gana, el otro PERMISSION_DENIED", async () => {
  const comun = "620000";
  await sembrarFolio("personal", comun);
  const carritos = [0, 1].map((c) => Array.from({ length: MAX_VALES }, (_, i) => ({ id: `C${c}V${i}`, folio: i === 0 ? comun : String(620100 + c * MAX_VALES + i), lote: `carrito-${c}` })));
  for (const carrito of carritos) for (const v of carrito.slice(1)) await sembrarFolio("personal", v.folio);
  const res = await Promise.all(carritos.map((carrito) => commit(carrito.flatMap((v) => alta("personal", "personal", v.id, v.folio, v.lote)))));
  assert.equal(res.filter((r) => r.ok).length, 1);
  const perdedor = res.find((r) => !r.ok);
  denegado(perdedor, "carrito perdedor en Personal");
});

// ---------------------------------------------------------------------------------
console.log("\n== 3. Registro global de códigos y folios ==");
await prueba("importación leída: folio + código + folio canónico en un lote", async () => {
  aceptado(await commit(importar("spectro", "700001")), "importar en Spectro");
  await abrirRegistro();
  aceptado(await commit(importar("personal", "700002")), "importar en Personal");
  const c = await leer(`codigos/${huellaDe(qrDe("700002"))}`);
  assert.equal(c.espacio, "personal");
  assert.equal(c.folio, "700002");
  assert.equal((await leer("folios/700002")).huella, huellaDe(qrDe("700002")));
});
await prueba("el mismo QR no entra dos veces: ni en el mismo espacio ni en el otro", async () => {
  await abrirRegistro();
  aceptado(await commit(importar("spectro", "700010")), "primera vez");
  const qr = qrDe("700010");
  await duplicadoRechazado(importar("personal", "700010", qr), "mismo QR en Personal");
  await duplicadoRechazado(importar("spectro", "0700010", qr), "mismo QR con otro ID en Spectro");
  denegado(await commit([wInv("personal", "700010", { status: "revision_requerida", motivoRevision: "folio-repetido", qrContenido: qr, huella: huellaDe(qr), folioCanonico: "700010" })]), "mismo QR sin registrarlo");
  assert.equal(await leer("espacios/personal/inventario/700010"), null);
  assert.equal(await leer("inventario/0700010"), null);
  assert.equal((await leer(`codigos/${huellaDe(qr)}`)).espacio, "spectro");
});
await prueba("el mismo QR importado a la vez en los dos espacios: sólo uno entra", async () => {
  await abrirRegistro();
  for (let ronda = 0; ronda < 5; ronda++) {
    const folio = String(701000 + ronda);
    const qr = qrDe(folio, "SIMULTANEO");
    const res = await Promise.all([commit(importar("spectro", folio, qr), H1), commit(importar("personal", folio, qr, OP2), H2)]);
    assert.equal(res.filter((r) => r.ok).length, 1, `ronda ${ronda}`);
    const enSpectro = await leer(`inventario/${folio}`);
    const enPersonal = await leer(`espacios/personal/inventario/${folio}`);
    assert.equal(Number(!!enSpectro) + Number(!!enPersonal), 1, "ningún documento parcial del perdedor");
  }
});
await prueba("mismo folio con otro QR (D5): revisión, también con ceros a la izquierda", async () => {
  await abrirRegistro();
  aceptado(await commit(importar("spectro", "702000")), "primero");
  const otro = qrDe("702000", "OTRO");
  // Disponible no puede: el folio canónico ya es de otro código.
  denegado(await commit([wInv("personal", "702000", { qrContenido: otro, huella: huellaDe(otro), folioCanonico: "702000" }), wCodigo("personal", "702000", huellaDe(otro))]), "disponible sin registro de folio");
  await duplicadoRechazado(importar("personal", "702000", otro), "disponible quitándole el folio al otro");
  aceptado(await commit(importarRepetido("personal", "702000", otro)), "en revisión");
  const ceros = qrDe("0702000", "CEROS");
  await duplicadoRechazado(importar("spectro", "0702000", ceros), "ceros a la izquierda disponibles");
  aceptado(await commit(importarRepetido("spectro", "0702000", ceros)), "ceros a la izquierda en revisión");
  assert.equal((await leer("folios/702000")).espacio, "spectro");
  assert.equal((await leer("espacios/personal/inventario/702000")).status, "revision_requerida");
});
await prueba("las reglas recalculan la huella y exigen el folio dentro del QR", async () => {
  const qr = qrDe("703000");
  const malas = [
    ["huella de otro contenido", { qrContenido: qr, huella: huellaDe(qr + "x") }],
    ["huella en mayúsculas", { qrContenido: qr, huella: huellaDe(qr).toUpperCase() }],
    ["QR sin el folio", { qrContenido: "FICTICIO|999999|A", huella: huellaDe("FICTICIO|999999|A") }],
    ["QR con espacios sobrantes", { qrContenido: ` ${qr}`, huella: huellaDe(` ${qr}`) }],
  ];
  for (const [que, lectura] of malas) {
    const h = lectura.huella;
    denegado(await commit([wInv("spectro", "703000", { ...lectura, folioCanonico: "703000" }), { ...wCodigo("spectro", "703000", h), update: { ...wCodigo("spectro", "703000", h).update, name: nombre(`codigos/${h}`) } }, wFolio("spectro", "703000", h)]), que);
  }
  denegado(await commit([wInv("spectro", "703000", { qrContenido: qr, huella: huellaDe(qr), folioCanonico: "73000" }), wCodigo("spectro", "703000", huellaDe(qr))]), "folio canónico que no corresponde");
  denegado(await commit([wInv("spectro", "703000", { qrContenido: qr, huella: huellaDe(qr), folioCanonico: "703000" })]), "sin registrar el código");
  denegado(await commit([wCodigo("spectro", "703000", huellaDe(qr))]), "registro sin folio que lo lleve");
  assert.equal(await leer("inventario/703000"), null);
});
await prueba("un código no se registra para un folio que ya existía con huella, ni a nombre de otro espacio", async () => {
  aceptado(await commit(importar("spectro", "704000")), "importar");
  const qr2 = qrDe("704000", "B");
  denegado(await commit([{ update: { name: nombre("inventario/704000"), fields: fields({ qrContenido: qr2, huella: huellaDe(qr2) }) }, updateMask: { fieldPaths: ["qrContenido", "huella"] } }, wCodigo("spectro", "704000", huellaDe(qr2))]), "cambiar la huella de un folio");
  const qr3 = qrDe("704001");
  denegado(await commit([wInv("spectro", "704001", { qrContenido: qr3, huella: huellaDe(qr3), folioCanonico: "704001" }), wCodigo("personal", "704001", huellaDe(qr3)), wFolio("spectro", "704001", huellaDe(qr3))]), "registro a nombre de Personal");
});
await prueba("los registros no se modifican ni se borran", async () => {
  aceptado(await commit(importar("spectro", "705000")), "importar");
  const h = huellaDe(qrDe("705000"));
  denegado(await commit([{ update: { name: nombre(`codigos/${h}`), fields: fields({ espacio: "personal" }) }, updateMask: { fieldPaths: ["espacio"] } }]), "modificar código");
  denegado(await commit([{ delete: nombre(`codigos/${h}`) }]), "borrar código");
  denegado(await commit([{ update: { name: nombre("folios/705000"), fields: fields({ huella: "0".repeat(64) }) }, updateMask: { fieldPaths: ["huella"] } }]), "modificar folio");
  denegado(await commit([{ delete: nombre("folios/705000") }]), "borrar folio");
  denegado(await commit([{ delete: nombre("inventario/705000") }]), "borrar el folio del inventario");
});

// ---------------------------------------------------------------------------------
console.log("\n== 4. Revisión y aprobación (D5, D6) ==");
await prueba("QR ilegible: entra bloqueado y sólo se aprueba con una lectura válida", async () => {
  await abrirRegistro();
  for (const esp of ["spectro", "personal"]) {
    aceptado(await commit(importarIlegible(esp, "706000")), `ilegible en ${esp}`);
    denegado(await commit([aprobar(esp, "706000")]), `aprobar sin lectura en ${esp}`);
    denegado(await commit([aprobar(esp, "706000", { qrContenido: qrDe("706000", esp), huella: huellaDe(qrDe("706000", esp)), folioCanonico: "706000" })]), `lectura sin registrar en ${esp}`);
    aceptado(await commit(aprobarConLectura(esp, "706000", qrDe("706000", esp))), `aprobar con lectura en ${esp}`);
    assert.equal((await leer(`${RUTA[esp]}inventario/706000`)).status, "disponible");
  }
  // Ilegible que dice traer huella: no.
  denegado(await commit([wInv("spectro", "706001", { status: "revision_requerida", motivoRevision: "qr-ilegible", decodeError: true, decodedPayload: null, folioCanonico: "706001", huella: huellaDe("x") })]), "ilegible con huella");
});
await prueba("al aprobar con lectura, el folio libre queda registrado; uno ajeno no se toca", async () => {
  // Como la app: lectura + código + folio (si nadie lo tiene aún) en un lote.
  await abrirRegistro();
  for (const esp of ["spectro", "personal"]) {
    aceptado(await commit(importarIlegible(esp, "706100")), `ilegible en ${esp}`);
    const qr = qrDe("706100", `A-${esp}`);
    const [inv, cod] = aprobarConLectura(esp, "706100", qr);
    if (esp === "spectro") {
      aceptado(await commit([inv, cod, wFolio(esp, "706100", huellaDe(qr))]), "aprobar y reclamar el folio libre");
      assert.equal((await leer("folios/706100")).huella, huellaDe(qr));
    } else {
      // Ya lo tiene Spectro: el folio global no se puede pisar.
      await duplicadoRechazado([inv, cod, wFolio(esp, "706100", huellaDe(qr))], "reclamar un folio ajeno");
      aceptado(await commit([inv, cod]), "aprobar sin reclamarlo");
      assert.equal((await leer("folios/706100")).espacio, "spectro");
    }
  }
  // El folio sólo puede apuntar a la huella que el vale tiene DESPUÉS del lote.
  aceptado(await commit(importarIlegible("spectro", "706200")), "ilegible");
  const [inv, cod] = aprobarConLectura("spectro", "706200", qrDe("706200", "B"));
  denegado(await commit([inv, cod, wFolio("spectro", "706200", huellaDe(qrDe("706200", "C")))]), "folio con otra huella");
});
await prueba("la corrección no puede usar un código que ya es de otro folio", async () => {
  aceptado(await commit(importar("spectro", "707000")), "importar");
  aceptado(await commit(importarIlegible("spectro", "707001")), "ilegible");
  await duplicadoRechazado(aprobarConLectura("spectro", "707001", qrDe("707000")), "código ajeno");
  assert.equal((await leer("inventario/707001")).status, "revision_requerida");
});
await prueba("folio repetido: se aprueba sin tocar su lectura; no se puede cambiar al aprobar", async () => {
  aceptado(await commit(importar("spectro", "708000")), "primero");
  const otro = qrDe("0708000", "OTRO");
  aceptado(await commit(importarRepetido("spectro", "0708000", otro)), "repetido");
  const otra = qrDe("0708000", "TERCERO");
  denegado(await commit(aprobarConLectura("spectro", "0708000", otra)), "cambiar la lectura al aprobar");
  aceptado(await commit([aprobar("spectro", "0708000")]), "aprobar tal cual");
  assert.equal((await leer("inventario/0708000")).huella, huellaDe(otro));
});
await prueba("folio en revisión anterior a F2 (sin huella): se aprueba aportando la lectura", async () => {
  await sembrarFolio("spectro", "709000", { status: "revision_requerida", decodeError: false, decodedPayload: "FICTICIO|OTRA-COSA" });
  denegado(await commit([aprobar("spectro", "709000")]), "como el cliente de F1");
  aceptado(await commit(aprobarConLectura("spectro", "709000")), "con lectura");
});

// ---------------------------------------------------------------------------------
console.log("\n== 5. Importación de Personal cerrada hasta el registro global ==");
await prueba("sin control/registroGlobal completo, Personal no importa; Spectro sí", async () => {
  denegado(await commit(importar("personal", "710000")), "Personal sin registro");
  denegado(await commit(importarIlegible("personal", "710001")), "Personal ilegible sin registro");
  aceptado(await commit(importar("spectro", "710002")), "Spectro sin registro");
  await sembrar("control/registroGlobal", { completo: false });
  denegado(await commit(importar("personal", "710000")), "Personal con registro incompleto");
  await abrirRegistro();
  aceptado(await commit(importar("personal", "710000")), "Personal con registro completo");
});
await prueba("ningún cliente escribe control/registroGlobal", async () => {
  for (const h of [H1, H2]) {
    denegado(await commit([{ update: { name: nombre("control/registroGlobal"), fields: fields({ completo: true }) } }], h), "abrir el registro");
  }
  await abrirRegistro();
  denegado(await commit([{ delete: nombre("control/registroGlobal") }]), "borrarlo");
  denegado(await commit([{ update: { name: nombre("control/otro"), fields: fields({ x: 1 }) } }]), "otro documento de control");
});

// ---------------------------------------------------------------------------------
console.log("\n== 6. Catálogo de beneficiarios de Personal ==");
const wBen = (id, datos, q = OP1) => ({
  update: { name: nombre(`espacios/personal/beneficiarios/${id}`), fields: fields({ activo: true, ...firma(q), ...datos }) },
  updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }],
  currentDocument: { exists: false },
});
const wBenActivo = (id, activo) => ({
  update: { name: nombre(`espacios/personal/beneficiarios/${id}`), fields: fields({ activo, actualizadoPor: OP2.nombre, actualizadoPorUid: OP2.uid }) },
  updateMask: { fieldPaths: ["activo", "actualizadoPor", "actualizadoPorUid"] },
  updateTransforms: [{ fieldPath: "actualizadoEn", ...AHORA }],
  currentDocument: { exists: true },
});
await prueba("alta con categoría, ocultar y volver a mostrar; sin borrar ni cambiar categoría", async () => {
  aceptado(await commit([wBen("ana-perez", { nombre: "Ana Pérez", categoria: "Socio" })]), "alta");
  await duplicadoRechazado([wBen("ana-perez", { nombre: "Ana Pérez", categoria: "Familia" })], "alta repetida");
  denegado(await commit([{ update: { name: nombre("espacios/personal/beneficiarios/ana-perez"), fields: fields({ categoria: "Familia" }) }, updateMask: { fieldPaths: ["categoria"] } }]), "cambiar categoría");
  aceptado(await commit([wBenActivo("ana-perez", false)], H2), "ocultar");
  aceptado(await commit([wBenActivo("ana-perez", true)], H2), "volver a mostrar");
  denegado(await commit([{ delete: nombre("espacios/personal/beneficiarios/ana-perez") }]), "borrar");
  const b = await leer("espacios/personal/beneficiarios/ana-perez");
  assert.equal(b.categoria, "Socio");
  assert.equal(b.creadoPorUid, OP1.uid);
});
await prueba("altas inválidas del catálogo", async () => {
  const casos = [
    ["categoría inventada", "luis", { nombre: "Luis", categoria: "Proveedor" }],
    ["sin categoría", "luis", { nombre: "Luis" }],
    ["ID con mayúsculas", "Luis", { nombre: "Luis", categoria: "Empleado" }],
    ["nombre con espacios sobrantes", "luis", { nombre: " Luis", categoria: "Empleado" }],
    ["nombre de una letra", "l", { nombre: "L", categoria: "Empleado" }],
    ["nace oculto", "luis", { nombre: "Luis", categoria: "Empleado", activo: false }],
    ["campo extra", "luis", { nombre: "Luis", categoria: "Empleado", saldo: 5 }],
  ];
  for (const [que, id, d] of casos) denegado(await commit([wBen(id, d)]), que);
  denegado(await commit([wBen("luis", { nombre: "Luis", categoria: "Empleado", creadoPor: OP2.nombre })]), "firmado con otro nombre");
  denegado(await commit([{ update: { name: nombre("beneficiarios/luis"), fields: fields({ nombre: "Luis", categoria: "Empleado", activo: true, ...firma() }) }, updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }] }]), "catálogo fuera de Personal");
});

// ---------------------------------------------------------------------------------
console.log("\n== 7. Cliente de F1 durante la transición ==");
await prueba("registra y anula igual que antes (folios sin huella)", async () => {
  await sembrarFolio("spectro", "711000");
  aceptado(await commit(alta("spectro", "spectro", "F1V", "711000", "lote-f1")), "alta F1");
  aceptado(await commit([wAnular("spectro", "F1V"), wDevolver("spectro", "711000", "F1V")]), "anulación F1");
  // Folio importado con F2 (con huella): el cliente de F1 lo asigna igual.
  aceptado(await commit(importar("spectro", "711001")), "importar F2");
  aceptado(await commit(alta("spectro", "spectro", "F1W", "711001", "lote-f1b")), "alta F1 sobre folio F2");
});
await prueba("su importación (sin lectura registrada) ya no entra", async () => {
  denegado(await commit([wInv("spectro", "712000", { folioCanonico: undefined })].map((w) => {
    delete w.update.fields.folioCanonico;
    return w;
  })), "importación F1");
});

// ---------------------------------------------------------------------------------
console.log("\n== 8. Lecturas ==");
await prueba("sólo los operadores leen Personal, los registros y el control", async () => {
  await abrirRegistro();
  aceptado(await commit(importar("personal", "713000")), "importar");
  const rutas = ["espacios/personal/inventario/713000", `codigos/${huellaDe(qrDe("713000"))}`, "folios/713000", "control/registroGlobal", "espacios/personal/beneficiarios/nadie"];
  for (const ruta of rutas) {
    assert.ok((await leerComo(ruta, H2)).ok, `operador lee ${ruta}`);
    assert.equal((await leerComo(ruta, HAJENA)).code, "PERMISSION_DENIED", `ajena no lee ${ruta}`);
    assert.equal((await leerComo(ruta, {})).code, "PERMISSION_DENIED", `sin cuenta no lee ${ruta}`);
  }
});

// ---------------------------------------------------------------------------------
console.log("\n== 9. Documentos del cliente ==");
function lotesDelCliente(espacio, importar) {
  // Lo mismo que escribirLote() de js/importacion.js, por REST.
  return plan.partirEnLotes(importar).map((lote) => lote.flatMap((item) => {
    const { v, tipo } = item;
    const d = plan.documentoInventario(item, OP1);
    const w = [{
      update: { name: nombre(`${RUTA[espacio]}inventario/${v.folio}`), fields: fields(d) },
      updateTransforms: [{ fieldPath: "importadoEn", ...AHORA }],
    }];
    if (tipo !== "ilegible") w.push({ ...wCodigo(espacio, v.folio, v.huella), currentDocument: undefined });
    if (tipo === "disponible") w.push({ ...wFolio(espacio, v.folio, v.huella), currentDocument: undefined });
    return w.map(({ currentDocument, ...x }) => x);
  }));
}
await prueba("importación del cliente en Personal: lotes de 10 con disponibles, repetidos e ilegibles", async () => {
  await abrirRegistro();
  aceptado(await commit(importar("spectro", "720050", qrDe("720050", "ORIGINAL"))), "folio ya registrado en Spectro");
  const vouchers = [
    ...Array.from({ length: 12 }, (_, i) => ({ folio: String(720000 + i), monto: i % 2 ? 500 : 200, vencimiento: "2027-03-31", qrImageBase64: "UE5H", decodedPayload: qrDe(String(720000 + i), "PDF"), decodeError: false })),
    { folio: "0720050", monto: 200, vencimiento: null, qrImageBase64: "UE5H", decodedPayload: qrDe("0720050", "OTRO"), decodeError: false },
    { folio: "720099", monto: 1000, vencimiento: "2027-03-31", qrImageBase64: "UE5H", decodedPayload: null, decodeError: true },
  ];
  const vales = await plan.prepararVales(vouchers, webcrypto.subtle);
  const { importar: items, omitir } = plan.clasificar(vales, {
    espacio: "personal", enEsteEspacio: new Set(), montos: [200, 300, 500, 1000],
    codigos: new Map(), folios: new Map([["720050", { espacio: "spectro", folio: "720050", huella: huellaDe(qrDe("720050", "ORIGINAL")) }]]),
  });
  assert.equal(omitir.length, 0);
  assert.deepEqual(items.map((i) => i.tipo).filter((t) => t !== "disponible"), ["repetido", "ilegible"]);
  const lotes = lotesDelCliente("personal", items);
  assert.equal(lotes.length, 2);
  for (const [i, l] of lotes.entries()) aceptado(await commit(l), `lote ${i + 1}`);
  assert.equal((await leer("espacios/personal/inventario/720011")).status, "disponible");
  assert.equal((await leer("espacios/personal/inventario/0720050")).motivoRevision, "folio-repetido");
  assert.equal((await leer("espacios/personal/inventario/720099")).motivoRevision, "qr-ilegible");
  assert.equal((await leer(`codigos/${huellaDe(qrDe("720003", "PDF"))}`)).espacio, "personal");
  // Repetir el mismo lote (p. ej. una pestaña que no se enteró): se rechaza entero.
  denegado(await commit(lotes[1]), "lote repetido");
});

// ---------------------------------------------------------------------------------
console.log("\n== 10. Recuperación: volver a las reglas de F1 (R2) y regresar a F2 ==");
// R2 = el ruleset publicado antes de F2 (ab533e83), byte a byte.
const R2 = "tests/fixtures/reglas-r2-f1.rules";
assert.equal(createHash("sha256").update(fs.readFileSync(R2)).digest("hex"),
  "743b0b6748fc15dc95276b9d03b92f03284f62576136869e8054f235df11f9fa", "la copia de R2 no es la publicada");
await prueba("con R2 Spectro registra y anula; nada se pierde; al volver a F2 todo sigue", async () => {
  await abrirRegistro();
  await sembrarFolio("spectro", "720000");
  aceptado(await commit(importar("spectro", "720001")), "importación F2 en Spectro");
  aceptado(await commit(importar("personal", "720002")), "importación en Personal");
  aceptado(await commit(alta("personal", "personal", "PV", "720002", "lote-p")), "vale en Personal");
  const rutas = ["espacios/personal/inventario/720002", "espacios/personal/vales/PV", "inventario/720001",
    `codigos/${huellaDe(qrDe("720001"))}`, "folios/720002", "control/registroGlobal"];
  const antes = await Promise.all(rutas.map(leer));
  await cargarReglas(HOST, P, reglasDePrueba(undefined, R2));
  try {
    aceptado(await commit(alta("spectro", "spectro", "R2V", "720000", "lote-r2")), "R2: alta de un folio anterior a F2");
    aceptado(await commit([wAnular("spectro", "R2V"), wDevolver("spectro", "720000", "R2V")]), "R2: anulación");
    // Límite conocido: un folio importado con F2 lleva campos que R2 no admite.
    denegado(await commit(alta("spectro", "spectro", "R2W", "720001", "lote-r2b")), "R2: folio importado con F2");
    assert.equal((await leerComo("espacios/personal/inventario/720002", H1)).code, "PERMISSION_DENIED", "R2 no abre Personal");
    assert.equal((await leerComo("codigos/" + huellaDe(qrDe("720001")), H1)).code, "PERMISSION_DENIED");
    assert.deepEqual(await Promise.all(rutas.map(leer)), antes, "Personal y el registro siguen intactos");
  } finally {
    await cargarReglas(HOST, P, reglasDePrueba());
  }
  aceptado(await commit(alta("spectro", "spectro", "F2W", "720001", "lote-f2")), "F2 otra vez: el folio importado con F2 se asigna");
  aceptado(await commit([wAnular("personal", "PV"), wDevolver("personal", "720002", "PV")]), "F2 otra vez: Personal anula");
  aceptado(await commit(importar("personal", "720003")), "F2 otra vez: Personal importa");
});

// ---------------------------------------------------------------------------------
console.log("\n== 10. Categoría Titular (sólo Personal, sólo el predeterminado) ==");
{
  const TIT = ESPACIOS.personal.predeterminado;
  assert.equal(TIT.categoria, "Titular");
  assert.equal(ESPACIOS.spectro.predeterminado, null);
  const altaDe = (esp, valeId, folio, lote, persona, categoria) =>
    [wAsignar(esp, folio, valeId, lote, persona), wVale(esp, valeId, folio, lote, persona, categoria)];
  await prueba("Personal: el titular con 'Titular' se registra y se anula", async () => {
    await sembrarFolio("personal", "730001");
    aceptado(await commit(altaDe("personal", "TV1", "730001", "lote-t", TIT.nombre, "Titular")), "alta del titular");
    assert.equal((await leer("espacios/personal/vales/TV1")).categoria, "Titular");
    aceptado(await commit([wAnular("personal", "TV1"), wDevolver("personal", "730001", "TV1")]), "anular al titular");
  });
  await prueba("Personal: 'Titular' con otro nombre se rechaza; las tres de siempre siguen", async () => {
    await sembrarFolio("personal", "730002");
    denegado(await commit(altaDe("personal", "TV2", "730002", "lote-t2", "Ana Pérez", "Titular")), "otra persona como Titular");
    denegado(await commit(altaDe("personal", "TV2", "730002", "lote-t2", TIT.nombre.toLowerCase(), "Titular")), "otra grafía del nombre");
    for (const [i, c] of ["Empleado", "Familia", "Socio"].entries()) {
      await sembrarFolio("personal", `73001${i}`);
      aceptado(await commit(altaDe("personal", `TC${i}`, `73001${i}`, `lote-c${i}`, "Ana Pérez", c)), `Personal · ${c}`);
    }
    denegado(await commit(altaDe("personal", "TV3", "730002", "lote-t3", "Ana Pérez", "Otra")), "categoría inexistente");
  });
  await prueba("Spectro no admite 'Titular' (ni para el titular); su categoría de siempre sí", async () => {
    await sembrarFolio("spectro", "730003");
    denegado(await commit(altaDe("spectro", "SV1", "730003", "lote-s", TIT.nombre, "Titular")), "Spectro · Titular");
    aceptado(await commit(altaDe("spectro", "SV1", "730003", "lote-s", TIT.nombre, "Familia")), "Spectro · Familia");
    assert.equal(await leer("espacios/personal/vales/SV1"), null);
  });
  await prueba("el catálogo de beneficiarios no admite 'Titular'", async () => {
    denegado(await commit([wBen("otra-persona", { nombre: "Otra Persona", categoria: "Titular" })]), "alta como Titular");
    aceptado(await commit([wBen("otra-persona", { nombre: "Otra Persona", categoria: "Familia" })]), "alta normal");
    denegado(await commit([{ update: { name: nombre("espacios/personal/beneficiarios/otra-persona"), fields: fields({ categoria: "Titular" }) }, updateMask: { fieldPaths: ["categoria"] } }]), "pasar a Titular");
  });
}

console.log(`\n✅ ${n} comprobaciones de espacios y registro global OK (emulador; datos ficticios)`);
