// ============================================================================
//  firestore.rules (F1/F2): QUIÉN puede leer y escribir  —  contra el EMULADOR
// ============================================================================
//      FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 node tests/verify-reglas-acceso.mjs
//
//  Carga en proyectos demo- del emulador el texto EXACTO de firestore.rules con
//  UID ficticios en operadores() (tests/apoyo/identidad.mjs) y comprueba:
//    1. matriz de identidades × operaciones: sólo los dos operadores, con
//       contraseña y sesión vigente, leen y escriben; sin cuenta, anónima,
//       personalizada, ajena, sin nombre o revocada → PERMISSION_DENIED;
//    2. revocación por sesionDesde: el mismo UID con una sesión anterior se
//       rechaza y una sesión nueva entra;
//    3. autoría: no se puede firmar como el otro operador ni con otro nombre;
//       el cliente anterior (sin autoría) ya no escribe;
//    4. compatibilidad: históricos (fecha legacy, con folio sin esquema,
//       esquema 2 sin autoría, inventario sin importadoPorUid) se siguen
//       anulando, devolviendo, asignando y aprobando;
//    5. carrito máximo (20 + 20) con cuenta: el presupuesto no cambió;
//    6. reglas/pausa.rules: todo cerrado, también para los operadores;
//    7. estático: esOperador()/autoria() sin get/exists/getAfter, ningún
//       `if true`, y el mapa real tiene 2 entradas bien formadas.
//  Las garantías de asignación/anulación/devolución en detalle: verify-reglas.mjs.
// ============================================================================
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  OP1, OP2, AJENO, cabeceraDe, cargarReglas, operadoresDe, reglasConOperadores, reglasDePrueba,
} from "./apoyo/identidad.mjs";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(HOST)) {
  console.error("✖ Hace falta FIRESTORE_EMULATOR_HOST local (emulador). Las reglas NO quedan verificadas.");
  process.exit(1);
}
const P = "demo-acceso";
const P_PAUSA = "demo-acceso-pausa";
const API = (p) => `http://${HOST}/v1/projects/${p}/databases/(default)/documents`;
const DOCS = (p) => `projects/${p}/databases/(default)/documents`;
const OWNER = { Authorization: "Bearer owner" };
const AHORA_S = Math.floor(Date.now() / 1000);
const REVOCADO_DESDE = AHORA_S - 3600; // OP1: sólo valen sesiones de la última hora

// --- Identidades (todas ficticias) ---------------------------------------------
const ID = {
  sinCuenta: {},
  op1: cabeceraDe({ ...OP1, proyecto: P }),
  op2: cabeceraDe({ ...OP2, proyecto: P }),
  op1Revocada: cabeceraDe({ ...OP1, proyecto: P, authTime: REVOCADO_DESDE - 60 }),
  op1Anonima: cabeceraDe({ ...OP1, proyecto: P, proveedor: "anonymous" }),
  op1Personalizada: cabeceraDe({ ...OP1, proyecto: P, proveedor: "custom" }),
  op1SinNombre: cabeceraDe({ uid: OP1.uid, nombre: null, proyecto: P }),
  ajena: cabeceraDe({ ...AJENO, proyecto: P }),
};
const NOMBRE = { op1: OP1, op2: OP2, op1Revocada: OP1, op1Anonima: OP1, op1Personalizada: OP1, op1SinNombre: OP1, ajena: AJENO, sinCuenta: OP1 };

// --- REST ---------------------------------------------------------------------------
function enc(v) {
  if (v === null) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return { integerValue: String(v) };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  return { stringValue: String(v) };
}
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const dec = (f) => (!f ? undefined : "nullValue" in f ? null : Object.values(f)[0]);
const nombreDoc = (p, col, id) => `${DOCS(p)}/${col}/${id}`;
const AHORA = { setToServerValue: "REQUEST_TIME" };

async function commit(p, writes, headers) {
  const r = await fetch(`${API(p)}:commit`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ writes }) });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok, code: body.error && body.error.status, body };
}
async function getDoc(p, col, id, headers) {
  const r = await fetch(`${API(p)}/${col}/${id}`, { headers });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok, code: body.error && body.error.status };
}
async function listar(p, col, headers) {
  const r = await fetch(`${API(p)}/${col}?pageSize=5`, { headers });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok, code: body.error && body.error.status };
}
async function leer(p, col, id) {
  const r = await fetch(`${API(p)}/${col}/${id}`, { headers: OWNER });
  if (r.status === 404) return null;
  const d = await r.json();
  return Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, dec(v)]));
}
async function sembrar(p, col, id, datos) {
  const r = await commit(p, [{ update: { name: nombreDoc(p, col, id), fields: fields(datos) } }], OWNER);
  assert.ok(r.ok, JSON.stringify(r.body));
}
async function limpiar(p) {
  await fetch(`http://${HOST}/emulator/v1/${DOCS(p)}`, { method: "DELETE" });
}

// --- Escrituras como las manda la app con F1 ------------------------------------------
const folioDoc = (folio, extra = {}) => ({
  folio, monto: 200, status: "disponible", vencimiento: "2027-03-31", qrImageBase64: "UE5H",
  asignadoA: null, asignadoEn: null, batchId: null, importadoEn: new Date("2026-10-01T12:00:00Z"), importadoPor: "Histórico", ...extra,
});
function wAlta(p, valeId, folio, lote, autor) {
  return [
    {
      update: { name: nombreDoc(p, "inventario", folio), fields: fields({ status: "asignado", asignadoA: "Persona Uno", batchId: lote, asignadoValeId: valeId }) },
      updateMask: { fieldPaths: ["status", "asignadoA", "batchId", "asignadoValeId"] },
      updateTransforms: [{ fieldPath: "asignadoEn", ...AHORA }],
      currentDocument: { exists: true },
    },
    {
      update: {
        name: nombreDoc(p, "vales", valeId),
        fields: fields({
          nombre: "Persona Uno", categoria: "Empleado", monto: 200, fechaVale: new Date("2026-12-10T18:00:00Z"),
          anulado: false, esquema: 2, batchId: lote, qrCode: `COMBUSA-${folio}`, folio, vencimiento: "2027-03-31",
          ...autor,
        }),
      },
      updateTransforms: [{ fieldPath: "createdAt", ...AHORA }],
    },
  ];
}
function wAnular(p, valeId, autor) {
  const datos = { anulado: true, ...autor };
  return {
    update: { name: nombreDoc(p, "vales", valeId), fields: fields(datos) },
    updateMask: { fieldPaths: Object.keys(datos) },
    updateTransforms: [{ fieldPath: "anuladoEn", ...AHORA }],
    currentDocument: { exists: true },
  };
}
function wDevolver(p, folio, valeId) {
  const datos = { status: "disponible", asignadoA: null, asignadoEn: null, batchId: null, devueltoPorVale: valeId, asignadoValeId: null };
  return {
    update: { name: nombreDoc(p, "inventario", folio), fields: fields(datos) },
    updateMask: { fieldPaths: Object.keys(datos) },
    currentDocument: { exists: true },
  };
}
// F2: cada importación lleva la lectura del QR (contenido, huella SHA-256 y
// folio canónico) y, en el MISMO commit, los registros globales codigos/ y
// folios/, firmados por quien importa. `firma` permite firmar los registros
// con la cuenta correcta y la importación con otra (casos de suplantación).
const huellaDe = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const canonDe = (f) => f.replace(/^0+(?=[0-9])/, "");
const qrDe = (folio) => `FICTICIO|${folio}|PRUEBA`;
const lecturaDe = (folio, qr = qrDe(folio)) => ({ qrContenido: qr, huella: huellaDe(qr), folioCanonico: canonDe(folio) });
const firmaDe = (q) => ({ creadoPor: q.nombre, creadoPorUid: q.uid });
function wCodigo(p, folio, lectura, firma) {
  return {
    update: { name: nombreDoc(p, "codigos", lectura.huella), fields: fields({ espacio: "spectro", folio, ...firma }) },
    updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }],
    currentDocument: { exists: false },
  };
}
function wFolioGlobal(p, folio, lectura, firma) {
  return {
    update: { name: nombreDoc(p, "folios", lectura.folioCanonico), fields: fields({ espacio: "spectro", folio, huella: lectura.huella, ...firma }) },
    updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }],
    currentDocument: { exists: false },
  };
}
function wImportar(p, folio, autor, firma = { creadoPor: autor.importadoPor, creadoPorUid: autor.importadoPorUid }) {
  const lectura = lecturaDe(folio);
  const datos = { ...folioDoc(folio), ...lectura, ...autor };
  delete datos.importadoEn; // lo pone el servidor (serverTimestamp)
  return [
    {
      update: { name: nombreDoc(p, "inventario", folio), fields: fields(datos) },
      updateTransforms: [{ fieldPath: "importadoEn", ...AHORA }],
      currentDocument: { exists: false },
    },
    wCodigo(p, folio, lectura, firma),
    wFolioGlobal(p, folio, lectura, firma),
  ];
}
// Aprobación SIN lectura: sólo vale para un folio que ya tiene su código
// registrado (D6). El cliente de F1 aprueba así.
function wAprobar(p, folio, autor) {
  const datos = { status: "disponible", ...autor };
  return {
    update: { name: nombreDoc(p, "inventario", folio), fields: fields(datos) },
    updateMask: { fieldPaths: Object.keys(datos) },
    currentDocument: { exists: true },
  };
}
// Aprobación CON lectura válida (corrección segura de un QR ilegible o de un
// folio anterior a F2): aporta contenido, huella y folio canónico y registra
// el código en el mismo commit.
function wAprobarConLectura(p, folio, autor, firma = { creadoPor: autor.aprobadoPor, creadoPorUid: autor.aprobadoPorUid }) {
  const lectura = lecturaDe(folio);
  const datos = { status: "disponible", ...lectura, ...autor };
  return [
    {
      update: { name: nombreDoc(p, "inventario", folio), fields: fields(datos) },
      updateMask: { fieldPaths: Object.keys(datos) },
      currentDocument: { exists: true },
    },
    wCodigo(p, folio, lectura, firma),
  ];
}
const autorAlta = (q) => ({ registradoPor: q.nombre, registradoPorUid: q.uid });
const autorAnula = (q) => ({ anuladoPor: q.nombre, anuladoPorUid: q.uid });
const autorImporta = (q) => ({ importadoPor: q.nombre, importadoPorUid: q.uid });
const autorAprueba = (q) => ({ aprobadoPor: q.nombre, aprobadoPorUid: q.uid });

let n = 0;
async function prueba(nombre, fn) {
  await limpiar(P);
  await fn();
  n++;
  console.log("  ✓", nombre);
}
function denegado(r, que) {
  assert.equal(r.ok, false, `${que}: debía rechazarse y se aceptó`);
  assert.equal(r.code, "PERMISSION_DENIED", `${que}: se esperaba PERMISSION_DENIED, llegó ${JSON.stringify(r.body || r)}`);
}

// Las reglas del proyecto de prueba: OP1 revocado hasta hace una hora.
const REGLAS = fs.readFileSync("firestore.rules", "utf8");
await cargarReglas(HOST, P, reglasConOperadores(REGLAS, { [OP1.uid]: REVOCADO_DESDE, [OP2.uid]: 0 }));
await cargarReglas(HOST, P_PAUSA, fs.readFileSync("reglas/pausa.rules", "utf8"));

console.log(`\nReglas F1: acceso por cuenta (emulador ${HOST})\n`);

// ---------------------------------------------------------------------------------
console.log("== 1. Matriz de identidades ==");
const OPERACIONES = {
  "leer un vale": async (h) => getDoc(P, "vales", "H1", h),
  "listar vales": async (h) => listar(P, "vales", h),
  "leer un folio (QR)": async (h) => getDoc(P, "inventario", "100000", h),
  "listar inventario": async (h) => listar(P, "inventario", h),
  "registrar un vale": async (h, q) => commit(P, wAlta(P, "NUEVO", "100001", "lote-n", autorAlta(q)), h),
  "anular y devolver": async (h, q) => commit(P, [wAnular(P, "ACTIVO", autorAnula(q)), wDevolver(P, "100002", "ACTIVO")], h),
  "importar un folio": async (h, q) => commit(P, wImportar(P, "100003", autorImporta(q)), h),
  "aprobar un folio en revisión": async (h, q) => commit(P, wAprobarConLectura(P, "100004", autorAprueba(q)), h),
};
async function sembrarEscenario() {
  await sembrar(P, "vales", "H1", { nombre: "Persona Uno", categoria: "Empleado", monto: 200, registradoPor: "Histórico", fechaVale: new Date("2026-11-01T12:00:00Z"), anulado: false });
  await sembrar(P, "inventario", "100000", folioDoc("100000"));
  await sembrar(P, "inventario", "100001", folioDoc("100001"));
  await sembrar(P, "inventario", "100002", folioDoc("100002", { status: "asignado", asignadoA: "Persona Uno", asignadoEn: new Date("2026-12-01T12:00:00Z"), batchId: "lote-a", asignadoValeId: "ACTIVO" }));
  await sembrar(P, "vales", "ACTIVO", { nombre: "Persona Uno", categoria: "Empleado", monto: 200, registradoPor: "Histórico", fechaVale: new Date("2026-12-01T12:00:00Z"), createdAt: new Date("2026-12-01T12:00:00Z"), anulado: false, esquema: 2, batchId: "lote-a", folio: "100002", qrCode: "COMBUSA-100002" });
  await sembrar(P, "inventario", "100004", folioDoc("100004", { status: "revision_requerida", decodeError: true, decodedPayload: null }));
}
// Qué puede cada identidad: los dos operadores, todo; la cuenta de un
// operador SIN nombre (alta a medias) puede leer pero no firmar escrituras;
// el resto, nada.
const PERMITIDOS = new Set(["op1", "op2"]);
const esLectura = (op) => op.startsWith("leer") || op.startsWith("listar");
const permitido = (quien, op) => PERMITIDOS.has(quien) || (quien === "op1SinNombre" && esLectura(op));
for (const [quien, cabecera] of Object.entries(ID)) {
  const etiqueta = PERMITIDOS.has(quien) ? "todo permitido" : quien === "op1SinNombre" ? "lee, pero no escribe" : "todo denegado";
  await prueba(`${quien}: ${etiqueta}`, async () => {
    for (const [op, fn] of Object.entries(OPERACIONES)) {
      await sembrarEscenario();
      const r = await fn(cabecera, NOMBRE[quien]);
      if (permitido(quien, op)) assert.ok(r.ok, `${quien} · ${op}: ${JSON.stringify(r.body || r)}`);
      else denegado(r, `${quien} · ${op}`);
    }
    if (!PERMITIDOS.has(quien)) {
      // Nada cambió: ni alta, ni anulación, ni importación, ni aprobación.
      assert.equal(await leer(P, "vales", "NUEVO"), null);
      assert.equal((await leer(P, "vales", "ACTIVO")).anulado, false);
      assert.equal(await leer(P, "inventario", "100003"), null);
      assert.equal((await leer(P, "inventario", "100004")).status, "revision_requerida");
    }
  });
}

await prueba("lo escrito queda firmado con el UID y el nombre de la cuenta", async () => {
  await sembrarEscenario();
  assert.ok((await commit(P, wAlta(P, "NUEVO", "100001", "lote-n", autorAlta(OP2)), ID.op2)).ok);
  const v = await leer(P, "vales", "NUEVO");
  assert.equal(v.registradoPorUid, OP2.uid);
  assert.equal(v.registradoPor, OP2.nombre);
  assert.ok((await commit(P, wAprobarConLectura(P, "100004", autorAprueba(OP1)), ID.op1)).ok);
  assert.equal((await leer(P, "inventario", "100004")).aprobadoPorUid, OP1.uid);
  assert.ok((await commit(P, wImportar(P, "100003", autorImporta(OP2)), ID.op2)).ok);
  assert.equal((await leer(P, "codigos", huellaDe(qrDe("100003")))).creadoPorUid, OP2.uid);
});

// ---------------------------------------------------------------------------------
console.log("\n== 2. Revocación por sesionDesde ==");
await prueba("misma cuenta: sesión anterior rechazada, sesión nueva aceptada", async () => {
  await sembrarEscenario();
  denegado(await getDoc(P, "vales", "H1", ID.op1Revocada), "sesión anterior a sesionDesde");
  assert.ok((await getDoc(P, "vales", "H1", ID.op1)).ok, "tras volver a entrar con la contraseña");
  // Justo en el límite: auth_time == sesionDesde también se rechaza (estrictamente posterior).
  denegado(await getDoc(P, "vales", "H1", cabeceraDe({ ...OP1, proyecto: P, authTime: REVOCADO_DESDE })), "auth_time == sesionDesde");
});
await prueba("revocar a un operador no afecta al otro", async () => {
  await sembrarEscenario();
  assert.ok((await getDoc(P, "vales", "H1", cabeceraDe({ ...OP2, proyecto: P, authTime: REVOCADO_DESDE - 60 }))).ok);
});

// ---------------------------------------------------------------------------------
console.log("\n== 3. Autoría ==");
await prueba("no se puede registrar, anular, importar ni aprobar a nombre del otro", async () => {
  const casos = [
    ["alta con el UID del otro", () => commit(P, wAlta(P, "NUEVO", "100001", "lote-n", autorAlta(OP2)), ID.op1)],
    ["alta con otro nombre", () => commit(P, wAlta(P, "NUEVO", "100001", "lote-n", { registradoPor: "Otra persona", registradoPorUid: OP1.uid }), ID.op1)],
    ["alta del cliente anterior (sin autoría)", () => commit(P, wAlta(P, "NUEVO", "100001", "lote-n", { registradoPor: OP1.nombre }), ID.op1)],
    ["alta que nace anulada por alguien", () => commit(P, wAlta(P, "NUEVO", "100001", "lote-n", { ...autorAlta(OP1), ...autorAnula(OP1) }), ID.op1)],
    ["anular con el UID del otro", () => commit(P, [wAnular(P, "ACTIVO", autorAnula(OP2)), wDevolver(P, "100002", "ACTIVO")], ID.op1)],
    ["anular sin autoría (cliente anterior)", () => commit(P, [wAnular(P, "ACTIVO", {}), wDevolver(P, "100002", "ACTIVO")], ID.op1)],
    ["anular cambiando registradoPorUid", () => commit(P, [wAnular(P, "ACTIVO", { ...autorAnula(OP1), registradoPorUid: OP1.uid }), wDevolver(P, "100002", "ACTIVO")], ID.op1)],
    ["importar con el UID del otro", () => commit(P, wImportar(P, "100003", autorImporta(OP2), firmaDe(OP1)), ID.op1)],
    ["importar sin autoría", () => commit(P, wImportar(P, "100003", { importadoPor: OP1.nombre }, firmaDe(OP1)), ID.op1)],
    ["importar ya aprobado", () => commit(P, wImportar(P, "100003", { ...autorImporta(OP1), ...autorAprueba(OP1) }), ID.op1)],
    ["registro del código a nombre del otro", () => commit(P, wImportar(P, "100003", autorImporta(OP1), firmaDe(OP2)), ID.op1)],
    ["aprobar sin autoría (cliente anterior)", () => commit(P, wAprobarConLectura(P, "100004", {}, firmaDe(OP1)), ID.op1)],
    ["aprobar con otro nombre", () => commit(P, wAprobarConLectura(P, "100004", { aprobadoPor: "Otro", aprobadoPorUid: OP1.uid }, firmaDe(OP1)), ID.op1)],
    ["aprobar un QR ilegible sin lectura (D6)", () => commit(P, [wAprobar(P, "100004", autorAprueba(OP1))], ID.op1)],
    ["cuenta sin nombre", () => commit(P, wAlta(P, "NUEVO", "100001", "lote-n", { registradoPor: OP1.nombre, registradoPorUid: OP1.uid }), ID.op1SinNombre)],
  ];
  for (const [que, fn] of casos) {
    await sembrarEscenario();
    denegado(await fn(), que);
  }
  assert.equal(await leer(P, "vales", "NUEVO"), null);
  assert.equal((await leer(P, "vales", "ACTIVO")).anulado, false);
});

// ---------------------------------------------------------------------------------
console.log("\n== 4. Compatibilidad con documentos históricos ==");
await prueba("vale con 'fecha' legacy, sin folio: se anula (con autoría)", async () => {
  await sembrar(P, "vales", "VIEJO", { nombre: "Persona Uno", categoria: "Familia", monto: 4000, registradoPor: "Histórico", fecha: new Date("2025-03-01T12:00:00Z"), anulado: false });
  assert.ok((await commit(P, [wAnular(P, "VIEJO", autorAnula(OP2))], ID.op2)).ok);
  const v = await leer(P, "vales", "VIEJO");
  assert.equal(v.anulado, true);
  assert.equal(v.anuladoPorUid, OP2.uid);
  assert.equal(v.registradoPor, "Histórico", "el nombre histórico no se toca");
});
await prueba("histórico con folio (sin esquema): se anula y devuelve", async () => {
  await sembrar(P, "inventario", "100010", folioDoc("100010", { status: "asignado", asignadoA: "Persona Uno", asignadoEn: new Date("2026-08-01T12:00:00Z"), batchId: "lote-h" }));
  await sembrar(P, "vales", "HF", { nombre: "Persona Uno", categoria: "Empleado", monto: 200, registradoPor: "Histórico", fechaVale: new Date("2026-08-01T12:00:00Z"), anulado: false, batchId: "lote-h", folio: "100010" });
  assert.ok((await commit(P, [wAnular(P, "HF", autorAnula(OP1)), wDevolver(P, "100010", "HF")], ID.op1)).ok);
  assert.equal((await leer(P, "inventario", "100010")).status, "disponible");
});
await prueba("esquema 2 anterior a F1 (sin registradoPorUid): se anula y devuelve", async () => {
  await sembrarEscenario();
  assert.ok((await commit(P, [wAnular(P, "ACTIVO", autorAnula(OP1)), wDevolver(P, "100002", "ACTIVO")], ID.op1)).ok);
});
await prueba("inventario importado antes de F1 (sin importadoPorUid): se asigna y se aprueba", async () => {
  await sembrarEscenario();
  assert.ok((await commit(P, wAlta(P, "NUEVO", "100001", "lote-n", autorAlta(OP1)), ID.op1)).ok);
  // F2 (D6): el folio en revisión anterior a F2 no tiene huella; se aprueba
  // aportando una lectura válida de su QR.
  assert.ok((await commit(P, wAprobarConLectura(P, "100004", autorAprueba(OP2)), ID.op2)).ok);
  assert.equal((await leer(P, "inventario", "100004")).huella, huellaDe(qrDe("100004")));
});
await prueba("integridad intacta con cuenta: un operador no devuelve un folio ajeno", async () => {
  await sembrarEscenario();
  // ACTIVO es el dueño de 100002; anular H1 citando ese folio no procede.
  denegado(await commit(P, [wAnular(P, "H1", autorAnula(OP1)), wDevolver(P, "100002", "H1")], ID.op1), "devolución ajena");
  assert.equal((await leer(P, "inventario", "100002")).status, "asignado");
});

// ---------------------------------------------------------------------------------
console.log("\n== 5. Presupuesto de accesos con cuenta ==");
await prueba("carrito máximo: 20 vales + 20 asignaciones en un commit, con cuenta", async () => {
  const MAX = Number(fs.readFileSync("js/app.js", "utf8").match(/const MAX_VALES = (\d+);/)[1]);
  assert.equal(MAX, 20);
  for (let i = 0; i < MAX; i++) await sembrar(P, "inventario", String(130000 + i), folioDoc(String(130000 + i)));
  const writes = [];
  for (let i = 0; i < MAX; i++) writes.push(...wAlta(P, `MAX${i}`, String(130000 + i), "lote-max", autorAlta(OP1)));
  const r = await commit(P, writes, ID.op1);
  assert.ok(r.ok, `el máximo no puede fallar por accesos: ${JSON.stringify(r.body)}`);
  assert.equal((await leer(P, "inventario", "130019")).asignadoValeId, "MAX19");
});

// ---------------------------------------------------------------------------------
console.log("\n== 6. reglas/pausa.rules ==");
{
  await limpiar(P_PAUSA);
  await sembrar(P_PAUSA, "vales", "H1", { nombre: "Persona Uno", categoria: "Empleado", monto: 200, registradoPor: "Histórico", fechaVale: new Date("2026-11-01T12:00:00Z"), anulado: false });
  await sembrar(P_PAUSA, "inventario", "100000", folioDoc("100000"));
  const op = cabeceraDe({ ...OP1, proyecto: P_PAUSA });
  for (const [que, r] of [
    ["leer vale (operador)", await getDoc(P_PAUSA, "vales", "H1", op)],
    ["listar inventario (operador)", await listar(P_PAUSA, "inventario", op)],
    ["leer vale (sin cuenta)", await getDoc(P_PAUSA, "vales", "H1", {})],
    ["anular (operador)", await commit(P_PAUSA, [wAnular(P_PAUSA, "H1", autorAnula(OP1))], op)],
  ]) denegado(r, que);
  assert.equal((await leer(P_PAUSA, "vales", "H1")).anulado, false, "los datos no se tocan");
  n++;
  console.log("  ✓ pausa: operador y sin cuenta denegados; datos intactos");
}

// ---------------------------------------------------------------------------------
console.log("\n== 7. Estático ==");
{
  const sinComentarios = REGLAS.replace(/\/\/.*$/gm, "");
  const cuerpo = (nombre) => {
    const i = sinComentarios.indexOf(`function ${nombre}(`);
    assert.ok(i >= 0, `falta ${nombre}()`);
    return sinComentarios.slice(i, sinComentarios.indexOf("\n    }", i));
  };
  for (const f of ["operadores", "esOperador", "autoria"]) {
    // get( suelto (no el método .get() de un mapa) = lectura de un documento.
    assert.doesNotMatch(cuerpo(f), /(^|[^.\w])(get|getAfter|exists|existsAfter)\s*\(/, `${f}() no puede leer documentos`);
  }
  assert.doesNotMatch(sinComentarios, /if\s+true/, "ninguna regla abierta");
  for (const m of sinComentarios.matchAll(/allow\s+(read|create|update|write)[^:]*:\s*if\s+([^;]+);/g)) {
    if (m[2].trim() === "false") continue;
    assert.match(m[2], /^esOperador\(\) ?(&&|$)/, `allow ${m[1]} debe empezar por esOperador(): ${m[2]}`);
  }
  const mapa = operadoresDe(REGLAS);
  assert.equal(Object.keys(mapa).length, 2, "exactamente dos operadores");
  for (const [uid, desde] of Object.entries(mapa)) {
    assert.ok(Number.isInteger(desde) && desde >= 0, `sesionDesde entero para ${uid}`);
    assert.ok(/^UID-PENDIENTE-OPERADOR-[12]$/.test(uid) || /^[A-Za-z0-9]{20,128}$/.test(uid), `UID con formato válido: ${uid}`);
  }
  assert.deepEqual(operadoresDe(reglasDePrueba()), { [OP1.uid]: 0, [OP2.uid]: 0 }, "la sustitución de prueba sólo cambia el mapa");
  assert.equal(reglasDePrueba().replace(/function operadores\(\) \{[\s\S]*?\};/, ""), REGLAS.replace(/function operadores\(\) \{[\s\S]*?\};/, ""), "el resto del texto es idéntico");
  n++;
  console.log(`  ✓ esOperador()/autoria() sin lecturas, sin 'if true', todo allow empieza por esOperador(), mapa real: ${Object.keys(mapa).join(", ")}`);
}

console.log(`\n✅ ${n} comprobaciones de acceso OK (emulador; identidades ficticias)\n`);
