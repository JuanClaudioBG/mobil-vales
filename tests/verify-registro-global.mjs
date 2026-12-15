// ============================================================================
//  Registro inicial del registro global (herramientas/registro) en el EMULADOR
// ============================================================================
//    FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 JSQR_JS=/ruta/jsQR.js \
//      PNGJS_MODULE=/ruta/pngjs QRCODE_MODULE=/ruta/qrcode node tests/verify-registro-global.mjs
//
//  Datos 100 % ficticios en un proyecto demo-. Los QR son PNG reales (paquete
//  qrcode) que la herramienta decodifica con el mismo jsQR que la app.
//  Comprueba: simular no escribe; aplicar exige el plan; los documentos
//  históricos no cambian (mismo updateTime); excluidos y conflictos; repetir
//  es inocuo; control/registroGlobal; y, con las reglas cargadas, que Personal
//  ya no puede importar un QR de Spectro pero sí uno nuevo.
// ============================================================================
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { OP1, cargarReglas, reglasDePrueba, tokenFicticio } from "./apoyo/identidad.mjs";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST || !/^(127\.0\.0\.1|localhost):\d+$/.test(HOST)) {
  console.error("✖ Hace falta FIRESTORE_EMULATOR_HOST local (127.0.0.1:PUERTO).");
  process.exit(1);
}
const requerir = createRequire(import.meta.url);
const PNGJS = process.env.PNGJS_MODULE || path.join(path.dirname(process.env.PLAYWRIGHT_MODULE || "x/playwright"), "pngjs");
const QRMOD = process.env.QRCODE_MODULE || path.join(path.dirname(process.env.PLAYWRIGHT_MODULE || "x/playwright"), "qrcode");
const QR = requerir(QRMOD);
const HERRAMIENTA = path.resolve("herramientas/registro/registrar.mjs");
const PROYECTO = "demo-registro-global";
const API = `http://${HOST}/v1/projects/${PROYECTO}/databases/(default)/documents`;
const RAIZ = `projects/${PROYECTO}/databases/(default)/documents`;
const PROPIETARIO = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const ENV = { JSQR_JS: process.env.JSQR_JS, PNGJS_MODULE: PNGJS };

let pass = 0;
const test = async (nombre, fn) => {
  await fn();
  pass++;
  console.log("  ok   " + nombre);
};
const correr = (args, env = {}) => {
  const r = spawnSync(process.execPath, [HERRAMIENTA, ...args], { encoding: "utf8", env: { ...process.env, ...ENV, ...env } });
  return { code: r.status, out: r.stdout + r.stderr };
};
const EMU = ["--emulador", HOST, "--proyecto", PROYECTO];
const huella = (t) => createHash("sha256").update(t, "utf8").digest("hex");
const png = async (t) => (await QR.toDataURL(t, { errorCorrectionLevel: "M", margin: 4, width: 180 })).split(",")[1];
const VACIO = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const s = (v) => ({ stringValue: v });
const NULL = { nullValue: null };

async function listar(col) {
  const out = [];
  let pageToken;
  do {
    const u = new URL(`${API}/${col}`);
    u.searchParams.set("pageSize", "300");
    if (pageToken) u.searchParams.set("pageToken", pageToken);
    const j = await (await fetch(u, { headers: PROPIETARIO })).json();
    out.push(...(j.documents || []));
    pageToken = j.nextPageToken;
  } while (pageToken);
  return out;
}
const campo = (d, k) => (d.fields[k] ? Object.values(d.fields[k])[0] : undefined);
const idDe = (d) => d.name.split("/").pop();
async function leer(p) {
  const r = await fetch(`${API}/${p}`, { headers: PROPIETARIO });
  return r.status === 404 ? null : r.json();
}

// --- Datos ficticios ------------------------------------------------------------
const qrDe = (folio, extra = "PRUEBA") => `FICTICIO|${folio}|${extra}`;
async function sembrar() {
  await fetch(`http://${HOST}/emulator/v1/projects/${PROYECTO}/databases/(default)/documents`, { method: "DELETE" });
  const w = [];
  const inv = async (folio, { status = "disponible", qr = qrDe(folio), imagen, extra = {} } = {}) => w.push({ update: { name: `${RAIZ}/inventario/${folio}`, fields: {
    folio: s(folio), monto: { integerValue: "200" }, status: s(status), vencimiento: s("2027-03-31"),
    qrImageBase64: s(imagen || (await png(qr))), asignadoA: NULL, asignadoEn: NULL, batchId: NULL,
    importadoEn: { timestampValue: "2026-11-01T12:00:00Z" }, importadoPor: s("Operador ficticio"), ...extra,
  } } });
  await inv("600001"); await inv("600002"); await inv("600003");
  await inv("0600010");                                                    // ceros a la izquierda
  await inv("600004", { status: "asignado", extra: { asignadoA: s("Persona Ficticia"), asignadoValeId: s("V1") } });
  await inv("600005", { status: "canjeado" });
  await inv("600006", { status: "revision_requerida", imagen: VACIO, extra: { decodeError: { booleanValue: true }, decodedPayload: NULL } });
  await inv("600007", { imagen: VACIO });                                  // ilegible: excluido
  await inv("600008", { qr: "FICTICIO|999999|OTRO" });                     // el QR no es de este folio: excluido
  // Importado con F2: ya trae su lectura y su registro.
  const q9 = qrDe("600009");
  await inv("600009", { qr: q9, extra: { qrContenido: s(q9), huella: s(huella(q9)), folioCanonico: s("600009"), importadoPorUid: s("x") } });
  w.push({ update: { name: `${RAIZ}/codigos/${huella(q9)}`, fields: { espacio: s("spectro"), folio: s("600009"), creadoPor: s("x"), creadoPorUid: s("x") } } });
  w.push({ update: { name: `${RAIZ}/folios/600009`, fields: { espacio: s("spectro"), folio: s("600009"), huella: s(huella(q9)), creadoPor: s("x"), creadoPorUid: s("x") } } });
  // El MISMO QR en dos folios de Spectro (contiene los dos números): conflicto.
  const dos = "FICTICIO|600011|600012";
  await inv("600011", { qr: dos }); await inv("600012", { qr: dos });
  // Mismo número de folio con otro QR («0600003» y «600003»): conflicto de número.
  await inv("0600003", { qr: qrDe("0600003", "OTRO") });
  // Un vale histórico (no se toca).
  w.push({ update: { name: `${RAIZ}/vales/V1`, fields: { nombre: s("Persona Ficticia"), monto: { integerValue: "200" }, anulado: { booleanValue: false }, folio: s("600004") } } });
  const r = await fetch(`${API}:commit`, { method: "POST", headers: PROPIETARIO, body: JSON.stringify({ writes: w }) });
  assert.ok(r.ok, await r.text());
}
async function sellos() {
  const out = {};
  for (const col of ["inventario", "vales"]) for (const d of await listar(col)) out[d.name] = d.updateTime;
  return out;
}

console.log(`\nRegistro inicial del registro global (emulador ${HOST})\n`);
await sembrar();
const antes = await sellos();
let plan;

await test("simular: recuentos correctos, nada escrito y nada sensible en la consola", async () => {
  const r = correr([...EMU, "--simular"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Folios de Spectro leídos: 13/);
  assert.match(r.out, /importados con F2 \(ya registrados por la app\): 1/);
  assert.match(r.out, /en revisión \(se registran al aprobarlos en la app\): 1/);
  assert.match(r.out, /por registrar ahora: 8 códigos y 7 números de folio/);
  assert.match(r.out, /EXCLUIDOS sin lectura válida del QR guardado: 2/);
  assert.match(r.out, /QR repetido en Spectro 1, folio ya registrado con otro QR 0, número de folio repetido 1/);
  assert.match(r.out, /quedará completo: false/);
  plan = r.out.match(/Huella del plan: ([0-9a-f]{64})/)[1];
  assert.doesNotMatch(r.out.replaceAll(plan, ""), /[0-9a-f]{64}/, "ninguna huella de código");
  assert.doesNotMatch(r.out, /600\d{3}|FICTICIO/, "ni folios ni contenidos");
  assert.equal((await listar("codigos")).length, 1, "simular no escribe");
  assert.deepEqual(await sellos(), antes);
});

await test("aplicar exige el plan simulado; con otro, no escribe nada", async () => {
  const r = correr([...EMU, "--aplicar", "--plan", "0".repeat(64)]);
  assert.equal(r.code, 1);
  assert.match(r.out, /El plan cambió/);
  assert.equal((await listar("codigos")).length, 1);
  assert.equal(correr([...EMU, "--aplicar"]).code, 1, "sin --plan no aplica");
});

await test("aplicar: crea códigos y folios, no toca ningún documento histórico", async () => {
  const r = correr([...EMU, "--aplicar", "--plan", plan]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /8 códigos nuevos\. control\/registroGlobal\.completo = false/);
  assert.deepEqual(await sellos(), antes, "inventario y vales con el mismo updateTime");
  const codigos = new Map((await listar("codigos")).map((d) => [idDe(d), d]));
  assert.equal(codigos.size, 9);
  for (const f of ["600001", "600002", "600003", "0600010", "600004", "600005", "0600003"]) {
    const c = codigos.get(huella(f === "0600003" ? qrDe(f, "OTRO") : qrDe(f)));
    assert.ok(c, f);
    assert.equal(campo(c, "espacio"), "spectro");
    assert.equal(campo(c, "folio"), f);
    assert.equal(campo(c, "creadoPorUid"), "herramienta-registro-inicial");
  }
  assert.equal(campo(codigos.get(huella("FICTICIO|600011|600012")), "folio"), "600011", "el primero se queda el QR repetido");
  assert.ok(!codigos.has(huella("FICTICIO|999999|OTRO")), "el QR que no es de su folio no se registra");
  const folios = new Map((await listar("folios")).map((d) => [idDe(d), d]));
  assert.equal(campo(folios.get("600003"), "folio"), "600003", "el número lo tiene el primero");
  assert.equal(campo(folios.get("600010"), "folio"), "0600010");
  assert.equal(folios.size, 8);
  const control = await leer("control/registroGlobal");
  assert.equal(campo(control, "completo"), false, "con excluidos o conflictos no se abre solo");
  assert.equal(campo(control, "excluidos"), "3");
  assert.equal(campo(control, "conflictos"), "2");
});

await test("repetir es inocuo; --abrir-personal marca completo", async () => {
  const r = correr([...EMU, "--simular"]);
  assert.match(r.out, /registrados ya por una vuelta anterior: 8/);
  assert.match(r.out, /por registrar ahora: 0 códigos y 0 números de folio/);
  const p = r.out.match(/Huella del plan: ([0-9a-f]{64})/)[1];
  const a = correr([...EMU, "--aplicar", "--plan", p, "--abrir-personal"]);
  assert.equal(a.code, 0, a.out);
  assert.equal(campo(await leer("control/registroGlobal"), "completo"), true);
  assert.equal((await listar("codigos")).length, 9);
  assert.deepEqual(await sellos(), antes);
});

await test("con las reglas: Personal ya no puede importar un QR de Spectro, pero sí uno nuevo", async () => {
  await cargarReglas(HOST, PROYECTO, reglasDePrueba());
  const token = tokenFicticio({ ...OP1, proyecto: PROYECTO });
  const AHORA = { setToServerValue: "REQUEST_TIME" };
  const importar = async (folio, qr) => {
    const h = huella(qr);
    const firma = { creadoPor: s(OP1.nombre), creadoPorUid: s(OP1.uid) };
    const writes = [
      { update: { name: `${RAIZ}/espacios/personal/inventario/${folio}`, fields: {
        folio: s(folio), monto: { integerValue: "200" }, status: s("disponible"), vencimiento: s("2027-03-31"), qrImageBase64: s(VACIO),
        asignadoA: NULL, asignadoEn: NULL, batchId: NULL, importadoPor: s(OP1.nombre), importadoPorUid: s(OP1.uid),
        qrContenido: s(qr), huella: s(h), folioCanonico: s(folio.replace(/^0+(?=\d)/, "")),
      } }, updateTransforms: [{ fieldPath: "importadoEn", ...AHORA }], currentDocument: { exists: false } },
      { update: { name: `${RAIZ}/codigos/${h}`, fields: { espacio: s("personal"), folio: s(folio), ...firma } }, updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }] },
      { update: { name: `${RAIZ}/folios/${folio.replace(/^0+(?=\d)/, "")}`, fields: { espacio: s("personal"), folio: s(folio), huella: s(h), ...firma } }, updateTransforms: [{ fieldPath: "creadoEn", ...AHORA }] },
    ];
    const r = await fetch(`${API}:commit`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ writes }) });
    return r.status;
  };
  assert.equal(await importar("600001", qrDe("600001")), 403, "un QR de Spectro registrado por la herramienta");
  assert.equal(await importar("700001", qrDe("700001")), 200, "uno nuevo sí entra (registro completo)");
});

await test("rechazos: sin modo, emulador remoto, proyecto no demo-, producción sin confirmar, jsQR distinto", async () => {
  for (const [args, env, re] of [
    [["--simular"], {}, /exactamente uno: --produccion o --emulador/],
    [["--emulador", "10.0.0.1:8089", "--proyecto", PROYECTO, "--simular"], {}, /debe ser local/],
    [["--emulador", HOST, "--proyecto", "mobil-vales", "--simular"], {}, /proyecto demo-/],
    [[...EMU], {}, /--simular o --aplicar/],
    [["--produccion", "--aplicar", "--plan", "0".repeat(64)], { CONFIRMO_REGISTRO: "" }, /CONFIRMO_REGISTRO=mobil-vales/],
    [[...EMU, "--simular"], { JSQR_JS: HERRAMIENTA }, /no es jsQR 1\.4\.0/],
  ]) {
    const r = correr(args, env);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.out, re, args.join(" "));
  }
});

console.log(`\n✅ ${pass} comprobaciones del registro inicial OK (emulador ${HOST}; datos ficticios)`);
