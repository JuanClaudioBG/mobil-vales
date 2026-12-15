// ============================================================================
//  Herramientas de respaldo (herramientas/respaldo) contra el EMULADOR
// ============================================================================
//  Desde la raíz del repo, con un emulador de Firestore local (macOS):
//
//      FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 node tests/verify-respaldo.mjs
//
//  Datos 100 % ficticios en proyectos demo-. La prueba crea su propia imagen
//  de disco cifrada (clave aleatoria que no sale del proceso), la monta en una
//  carpeta temporal y la desmonta y borra al terminar.
//
//  Comprueba:
//    1. respaldo → verificación → restauración en otro proyecto demo- →
//       relectura idéntica (con paginación: más de 300 documentos);
//    2. el origen no cambia (mismo updateTime en todos los documentos);
//    3. la salida por consola no lleva nombres ni QR; permisos 0600/0700;
//    4. rechazos: destino sin cifrar, sin --produccion/--emulador, emulador
//       remoto, proyecto que no es demo-, script con un verbo de escritura,
//       archivo alterado, restauración fuera del emulador;
//    5. avisos de coherencia (y --estricto los convierte en fallo);
//    6. F2: Personal (espacios/personal/*) y el registro global (codigos,
//       folios, control) entran en el respaldo y se restauran; la auditoría
//       recalcula las huellas y avisa si una no corresponde a su QR.
// ============================================================================
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OP1, cargarReglas, reglasDePrueba, tokenFicticio } from "./apoyo/identidad.mjs";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST || !/^(127\.0\.0\.1|localhost):\d+$/.test(HOST)) {
  console.error("✖ Hace falta FIRESTORE_EMULATOR_HOST local (127.0.0.1:PUERTO).");
  process.exit(1);
}
if (process.platform !== "darwin") {
  console.error("✖ Esta prueba usa hdiutil (macOS).");
  process.exit(1);
}
const LEER = path.resolve("herramientas/respaldo/leer.mjs");
const VERIFICAR = path.resolve("herramientas/respaldo/verificar.mjs");
assert.ok(fs.existsSync(LEER) && fs.existsSync(VERIFICAR), "ejecuta desde la raíz del repo");

const ORIGEN = "demo-respaldo-origen";
const COPIA = "demo-respaldo-copia";
const api = (p) => `http://${HOST}/v1/projects/${p}/databases/(default)/documents`;
const PROPIETARIO = { Authorization: "Bearer owner", "Content-Type": "application/json" };

let pass = 0;
const test = async (nombre, fn) => {
  await fn();
  pass++;
  console.log("  ok   " + nombre);
};
const correr = (script, args, env = {}) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout + r.stderr };
};

// --- Imagen cifrada temporal -----------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "verify-respaldo-"));
const dmg = path.join(tmp, "prueba.dmg");
const montaje = path.join(tmp, "montado");
const clave = randomBytes(24).toString("base64url");
execFileSync("hdiutil", ["create", "-size", "64m", "-fs", "APFS", "-encryption", "AES-256", "-volname", "PruebaRespaldo", "-stdinpass", dmg], { input: clave, stdio: ["pipe", "ignore", "inherit"] });
execFileSync("hdiutil", ["attach", "-stdinpass", "-nobrowse", "-mountpoint", montaje, dmg], { input: clave, stdio: ["pipe", "ignore", "inherit"] });
const sinCifrar = path.join(tmp, "sin-cifrar");
fs.mkdirSync(sinCifrar);
process.on("exit", () => {
  try { execFileSync("hdiutil", ["detach", montaje, "-force"], { stdio: "ignore" }); } catch { /* ya desmontada */ }
  fs.rmSync(tmp, { recursive: true, force: true });
});

// --- Datos ficticios -----------------------------------------------------------------
const NOMBRE_FICTICIO = "Persona Ficticia Ñandú";
const QR_FICTICIO = "UVJGSUNUSUNJTw" + "x".repeat(40);
const s = (v) => ({ stringValue: v });
const i = (v) => ({ integerValue: String(v) });
const b = (v) => ({ booleanValue: v });
const t = (v) => ({ timestampValue: v });
const NULL = { nullValue: null };
function docs() {
  const out = [];
  const vale = (id, extra) => out.push(["vales", id, {
    nombre: s(NOMBRE_FICTICIO), categoria: s("Empleado"), monto: i(200), registradoPor: s("Operador ficticio"),
    fechaVale: t("2026-11-10T18:00:00.123456Z"), createdAt: t("2026-11-10T18:00:01Z"), anulado: b(false), ...extra,
  }]);
  const inv = (folio, extra) => out.push(["inventario", folio, {
    folio: s(folio), monto: i(200), status: s("disponible"), vencimiento: s("2027-03-31"), qrImageBase64: s(QR_FICTICIO),
    asignadoA: NULL, asignadoEn: NULL, batchId: NULL, importadoEn: t("2026-10-01T12:00:00Z"), importadoPor: s("Operador ficticio"), ...extra,
  }]);
  // Coherente: vale activo de esquema 2 con su folio asignado.
  vale("V-ACTIVO", { esquema: i(2), folio: s("900001"), batchId: s("lote-1"), notas: s("Línea 1\nLínea 2 «comillas» 🚗") });
  inv("900001", { status: s("asignado"), asignadoA: s(NOMBRE_FICTICIO), asignadoEn: t("2026-11-10T18:00:01Z"), batchId: s("lote-1"), asignadoValeId: s("V-ACTIVO") });
  // Histórico con 'fecha' (sin fechaVale ni createdAt), anulado.
  out.push(["vales", "V-LEGACY", { nombre: s(NOMBRE_FICTICIO), categoria: s("Familia"), monto: i(4000), registradoPor: s("Operador ficticio"), fecha: t("2025-01-05T12:00:00Z"), anulado: b(true) }]);
  // Incoherente a propósito: inventario asignado a un vale ANULADO.
  vale("V-ANULADO", { esquema: i(2), folio: s("900002"), batchId: s("lote-2"), anulado: b(true), anuladoEn: t("2026-11-11T10:00:00Z") });
  inv("900002", { status: s("asignado"), asignadoA: s(NOMBRE_FICTICIO), asignadoEn: t("2026-11-10T18:00:01Z"), batchId: s("lote-2"), asignadoValeId: s("V-ANULADO") });
  inv("900003", { status: s("revision_requerida"), decodeError: b(true), decodedPayload: NULL, vencimiento: NULL });
  // Volumen para forzar varias páginas (pageSize 300).
  for (let n = 0; n < 650; n++) inv(String(910000 + n), { monto: i([200, 300, 500, 1000][n % 4]) });

  // F2: un folio de Spectro importado con su lectura, el registro inicial de
  // uno anterior (sin tocar el folio) y Personal con un vale activo.
  const firma = { creadoEn: t("2026-12-14T20:00:00Z"), creadoPor: s("Operador ficticio"), creadoPorUid: s("uidFicticio") };
  const lectura = (folio, extra = "") => {
    const qr = `FICTICIO|${folio}|PRUEBA${extra}`;
    return { qrContenido: s(qr), huella: s(createHash("sha256").update(qr, "utf8").digest("hex")), folioCanonico: s(folio) };
  };
  const registro = (esp, folio, l) => {
    out.push(["codigos", l.huella.stringValue, { espacio: s(esp), folio: s(folio), ...firma }]);
    out.push(["folios", folio, { espacio: s(esp), folio: s(folio), huella: l.huella, ...firma }]);
  };
  const l4 = lectura("900004");
  inv("900004", l4);
  registro("spectro", "900004", l4);
  const l1 = lectura("900001"); // registro inicial: el folio 900001 sigue sin huella
  registro("spectro", "900001", l1);
  const P = "espacios/personal/";
  const l8 = lectura("800001");
  out.push([P + "vales", "P-ACTIVO", {
    nombre: s(NOMBRE_FICTICIO), categoria: s("Socio"), monto: i(200), registradoPor: s("Operador ficticio"),
    fechaVale: t("2026-12-14T18:00:00Z"), createdAt: t("2026-12-14T18:00:01Z"), anulado: b(false), esquema: i(2), folio: s("800001"), batchId: s("lote-p"),
  }]);
  out.push([P + "inventario", "800001", {
    folio: s("800001"), monto: i(200), status: s("asignado"), vencimiento: s("2027-03-31"), qrImageBase64: s(QR_FICTICIO),
    asignadoA: s(NOMBRE_FICTICIO), asignadoEn: t("2026-12-14T18:00:01Z"), batchId: s("lote-p"), asignadoValeId: s("P-ACTIVO"),
    importadoEn: t("2026-12-14T17:00:00Z"), importadoPor: s("Operador ficticio"), ...l8,
  }]);
  registro("personal", "800001", l8);
  // Incoherente a propósito: la huella no es la de su contenido.
  out.push([P + "inventario", "800002", {
    folio: s("800002"), monto: i(500), status: s("disponible"), vencimiento: NULL, qrImageBase64: s(QR_FICTICIO),
    asignadoA: NULL, asignadoEn: NULL, batchId: NULL, importadoEn: t("2026-12-14T17:00:00Z"), importadoPor: s("Operador ficticio"),
    ...lectura("800002"), huella: lectura("800002", "-OTRO").huella,
  }]);
  out.push([P + "beneficiarios", "persona-ficticia-nandu", { nombre: s(NOMBRE_FICTICIO), categoria: s("Socio"), activo: b(true), ...firma }]);
  out.push(["control", "registroGlobal", { completo: b(true) }]);
  return out;
}
async function sembrar(proyecto) {
  await fetch(`http://${HOST}/emulator/v1/projects/${proyecto}/databases/(default)/documents`, { method: "DELETE" });
  const raiz = `projects/${proyecto}/databases/(default)/documents`;
  const escrituras = docs().map(([col, id, fields]) => ({ update: { name: `${raiz}/${col}/${id}`, fields } }));
  for (let k = 0; k < escrituras.length; k += 400) {
    const r = await fetch(`${api(proyecto)}:commit`, { method: "POST", headers: PROPIETARIO, body: JSON.stringify({ writes: escrituras.slice(k, k + 400) }) });
    assert.ok(r.ok, "siembra: " + (await r.text()));
  }
  return escrituras.length;
}
const COLECCIONES = ["vales", "inventario", "codigos", "folios", "control",
  "espacios/personal/vales", "espacios/personal/inventario", "espacios/personal/beneficiarios"];
const porColeccion = docs().reduce((m, [col]) => ({ ...m, [col]: (m[col] || 0) + 1 }), {});
async function sellos(proyecto) {
  const out = {};
  for (const col of COLECCIONES) {
    let pageToken;
    do {
      const u = new URL(`${api(proyecto)}/${col}`);
      u.searchParams.set("pageSize", "300");
      if (pageToken) u.searchParams.set("pageToken", pageToken);
      const j = await (await fetch(u, { headers: PROPIETARIO })).json();
      for (const d of j.documents || []) out[d.name] = d.updateTime;
      pageToken = j.nextPageToken;
    } while (pageToken);
  }
  return out;
}

console.log(`\nRespaldo: leer → verificar → restaurar (emulador ${HOST})\n`);
// firestore.rules del repo (F1: sólo leen los operadores), con un operador ficticio.
await cargarReglas(HOST, ORIGEN, reglasDePrueba());
const COMO_OPERADOR = { RESPALDO_TOKEN_EMULADOR: tokenFicticio({ ...OP1, proyecto: ORIGEN }) };
const total = await sembrar(ORIGEN);
const antes = await sellos(ORIGEN);
assert.equal(Object.keys(antes).length, total);

let carpeta;
await test("sin credencial de operador, las reglas niegan la lectura y el respaldo queda INCOMPLETO", async () => {
  const r = correr(LEER, ["--emulador", HOST, "--proyecto", ORIGEN, "--destino", montaje]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /INCOMPLETO \(HTTP 403 PERMISSION_DENIED\)/);
  const parcial = r.out.match(/Destino: (.+)/)[1].trim();
  assert.ok(fs.existsSync(path.join(parcial, "INCOMPLETO.txt")), "deja la marca de respaldo incompleto");
  fs.rmSync(parcial, { recursive: true, force: true });
});

await test(`respaldo de ${total} documentos ficticios en la imagen cifrada`, async () => {
  const r = correr(LEER, ["--emulador", HOST, "--proyecto", ORIGEN, "--destino", montaje], COMO_OPERADOR);
  assert.equal(r.code, 0, r.out);
  carpeta = r.out.match(/Destino: (.+)/)[1].trim();
  assert.ok(carpeta.startsWith(fs.realpathSync(montaje)));
  const manifest = JSON.parse(fs.readFileSync(path.join(carpeta, "manifest.json"), "utf8"));
  for (const col of COLECCIONES) assert.equal(manifest.colecciones[col].documentos, porColeccion[col], col);
  assert.equal(manifest.colecciones["espacios/personal/inventario"].archivo, "espacios__personal__inventario.jsonl");
  assert.equal(manifest.colecciones.inventario.documentos, 654);
  assert.equal(manifest.readTime, null, "el emulador no admite readTime y el manifest lo dice");
  assert.doesNotMatch(r.out, new RegExp(NOMBRE_FICTICIO), "la consola no muestra nombres");
  assert.doesNotMatch(r.out, /UVJGSUNUSUNJTw/, "ni QR");
});

await test("el origen no cambió (mismo updateTime en todos los documentos)", async () => {
  assert.deepEqual(await sellos(ORIGEN), antes);
});

await test("permisos: carpeta 0700 y archivos 0600", () => {
  assert.equal(fs.statSync(carpeta).mode & 0o777, 0o700);
  for (const f of fs.readdirSync(carpeta)) assert.equal(fs.statSync(path.join(carpeta, f)).mode & 0o777, 0o600, f);
});

await test("SHA256SUMS válido con la herramienta del sistema (shasum -c)", () => {
  const r = spawnSync("shasum", ["-a", "256", "-c", "SHA256SUMS"], { cwd: carpeta, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

await test("verificar + restaurar en otro proyecto demo-: idéntico campo por campo", () => {
  const r = correr(VERIFICAR, ["--respaldo", carpeta, "--restaurar-en-emulador", HOST, "--proyecto", COPIA]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Integridad OK/);
  assert.match(r.out, /Restauración OK/);
  assert.match(r.out, /\binventario\s+restaurado y releído: 654 documentos/);
  assert.match(r.out, /espacios\/personal\/inventario\s+restaurado y releído: 2 documentos/);
  assert.match(r.out, /codigos\s+restaurado y releído: 3 documentos/);
  assert.match(r.out, /control\s+restaurado y releído: 1 documentos/);
  assert.doesNotMatch(r.out, new RegExp(NOMBRE_FICTICIO));
  assert.doesNotMatch(r.out, /\b9\d{5}\b/, "ningún folio en la salida de verificar");
});

await test("avisos de coherencia: inventario asignado a un vale anulado", () => {
  const r = correr(VERIFICAR, ["--respaldo", carpeta]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 × folio asignado a un vale que no está activo con ese folio/);
  assert.match(r.out, /1 × huella que no corresponde al contenido del QR/, "auditoría de huellas (F2)");
  assert.doesNotMatch(r.out, /Personal: /, "Personal es coherente");
  assert.match(r.out, /Registro global: 3 códigos \(Spectro 2, Personal 1; 1 del registro inicial\), 3 folios; registro inicial completo: true/);
  assert.doesNotMatch(r.out, /[0-9a-f]{64}/, "ni huellas en la terminal");
  assert.doesNotMatch(r.out, /900002|V-ANULADO/, "ni folios ni IDs en la terminal");
  const detalle = fs.readFileSync(path.join(carpeta, "avisos-coherencia.txt"), "utf8");
  assert.match(detalle, /folio 900002, vale V-ANULADO/, "el detalle queda junto al respaldo (imagen cifrada)");
  assert.match(detalle, /huella que no corresponde al contenido del QR: personal folio 800002/);
  assert.equal(fs.statSync(path.join(carpeta, "avisos-coherencia.txt")).mode & 0o077, 0, "sólo legible por el dueño");
  const e = correr(VERIFICAR, ["--respaldo", carpeta, "--estricto"]);
  assert.equal(e.code, 1, "--estricto convierte los avisos en fallo");
});

await test("un byte alterado en el respaldo se detecta", () => {
  const copia = path.join(montaje, "alterado");
  fs.cpSync(carpeta, copia, { recursive: true });
  const f = path.join(copia, "vales.jsonl");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("Empleado", "Empleadx"));
  const r = correr(VERIFICAR, ["--respaldo", copia]);
  assert.equal(r.code, 1);
  assert.match(r.out, /vales\.jsonl: el SHA-256 no coincide/);
});

await test("rechazos de leer.mjs: sin cifrar, sin modo, remoto, proyecto no demo-", () => {
  const casos = [
    [["--emulador", HOST, "--proyecto", ORIGEN, "--destino", sinCifrar], /imagen de disco CIFRADA/],
    [["--emulador", HOST, "--proyecto", ORIGEN, "--destino", path.resolve(".")], /dentro del repositorio|CIFRADA/],
    [["--destino", montaje], /exactamente uno/],
    [["--produccion", "--emulador", HOST, "--destino", montaje], /exactamente uno/],
    [["--emulador", "10.0.0.1:8089", "--proyecto", ORIGEN, "--destino", montaje], /debe ser local/],
    [["--emulador", HOST, "--proyecto", "mobil-vales", "--destino", montaje], /proyecto demo-/],
  ];
  // El token de prueba no se acepta contra producción (ni se llega a gcloud).
  const r = correr(LEER, ["--produccion", "--destino", montaje], { RESPALDO_TOKEN_EMULADOR: "x" });
  assert.equal(r.code, 1);
  assert.match(r.out, /sólo se admite con --emulador/);
  for (const [args, re] of casos) {
    const r = correr(LEER, args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.out, re, args.join(" "));
  }
});

await test("autocomprobación: un leer.mjs con un verbo de escritura aborta antes de leer", () => {
  const copia = path.join(tmp, "leer-alterado.mjs");
  fs.writeFileSync(copia, fs.readFileSync(LEER, "utf8") + "\n// method: \"PAT" + "CH\"\n");
  const r = correr(copia, ["--emulador", HOST, "--proyecto", ORIGEN, "--destino", montaje]);
  assert.equal(r.code, 1);
  assert.match(r.out, /Abortado: el script contiene verbos de escritura/);
});

await test("verificar.mjs no restaura fuera de un emulador local ni en proyectos no demo-", () => {
  for (const [args, re] of [
    [["--respaldo", carpeta, "--restaurar-en-emulador", "firestore.googleapis.com:443", "--proyecto", COPIA], /emulador local/],
    [["--respaldo", carpeta, "--restaurar-en-emulador", HOST, "--proyecto", "mobil-vales"], /proyecto demo-/],
  ]) {
    const r = correr(VERIFICAR, args);
    assert.equal(r.code, 1);
    assert.match(r.out, re);
  }
});

console.log(`\n✅ ${pass} comprobaciones del respaldo OK (emulador ${HOST}; imagen cifrada temporal)`);
