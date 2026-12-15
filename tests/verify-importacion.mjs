// ============================================================================
//  Importación de PDF (F2): lectura, huellas y clasificación  —  sin red
// ============================================================================
//      node tests/verify-importacion.mjs
//
//  js/importacion-plan.js decide qué entra y qué no; aquí se comprueba con
//  datos ficticios:
//    1. la huella es SHA-256 (hex, minúsculas) del contenido normalizado
//       (NFC, sin espacios a los lados), igual que la recalculan las reglas;
//    2. la lectura exige que el QR contenga el folio y quepa en 2048;
//    3. clasificación: disponible, folio repetido (D5, con ceros a la
//       izquierda y dentro del PDF), ilegible (D6), ya en este espacio, en el
//       otro espacio, en otro folio, repetido en el PDF e incompatible;
//    4. los documentos que se escriben tienen exactamente la forma que piden
//       las reglas (la prueba de emulador verify-reglas-espacios los manda);
//    5. lotes de 10 (D8) y el resumen para la vista previa.
// ============================================================================
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import fs from "node:fs";
import * as plan from "../js/importacion-plan.js";

let n = 0;
async function prueba(nombre, fn) {
  await fn();
  n++;
  console.log("  ✓", nombre);
}
const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const MONTOS = [200, 300, 500, 1000];
const IMG = "UE5HZmljdGljaWE=";
const vale = (folio, extra = {}) => ({
  folio, monto: 200, vencimiento: "2027-03-31", qrImageBase64: IMG,
  decodedPayload: `FICTICIO|${folio}|A`, decodeError: false, pagina: 1, ...extra,
});
const OPERADOR = { uid: "uidFicticioOperadorUno0000001", nombre: "Operador Uno Ficticio" };
const vacio = (espacio = "personal") => ({ espacio, enEsteEspacio: new Set(), codigos: new Map(), folios: new Map(), montos: MONTOS });

console.log("\n== 1. Huella del QR ==");
await prueba("SHA-256 en hex minúsculas, igual que node:crypto (y que las reglas)", async () => {
  for (const t of ["FICTICIO|117765|A", "https://ejemplo.invalid/v?f=117765&m=200", "ñandú·€·😀 117765"]) {
    assert.equal(await plan.huellaSha256(t, webcrypto.subtle), sha(t));
  }
});
await prueba("normaliza a NFC y quita espacios a los lados antes de calcularla", async () => {
  const compuesto = "Pérez 117765"; // e + acento combinable
  const l = await plan.lecturaDe(`  ${compuesto}\n`, "117765", webcrypto.subtle);
  assert.equal(l.qrContenido, "Pérez 117765".normalize("NFC"));
  assert.equal(l.qrContenido, l.qrContenido.trim());
  assert.equal(l.huella, sha("Pérez 117765".normalize("NFC")));
});

console.log("\n== 2. Lectura válida ==");
await prueba("el QR tiene que contener el folio y caber en 2048 caracteres", async () => {
  assert.equal(await plan.lecturaDe("FICTICIO|999|A", "117765", webcrypto.subtle), null);
  assert.equal(await plan.lecturaDe(null, "117765", webcrypto.subtle), null);
  assert.equal(await plan.lecturaDe("117765" + "x".repeat(2048), "117765", webcrypto.subtle), null);
  assert.ok(await plan.lecturaDe("117765" + "x".repeat(2042), "117765", webcrypto.subtle));
  // Con ceros a la izquierda, el folio tal cual está impreso.
  assert.equal(await plan.lecturaDe("FICTICIO|7765|A", "007765", webcrypto.subtle), null);
  assert.ok(await plan.lecturaDe("FICTICIO|007765|A", "007765", webcrypto.subtle));
});
await prueba("folio canónico: sin ceros a la izquierda ('000' → '0')", () => {
  assert.equal(plan.folioCanonico("007765"), "7765");
  assert.equal(plan.folioCanonico("117765"), "117765");
  assert.equal(plan.folioCanonico("000"), "0");
});

console.log("\n== 3. Clasificación ==");
await prueba("cada vale termina en su lista, con su motivo", async () => {
  const otroQr = "FICTICIO|0600050|OTRO";
  const vouchers = [
    vale("700001"),                                         // disponible
    vale("700002", { monto: 500 }),                         // disponible
    vale("700001"),                                         // repetido en el PDF (folio)
    vale("700003", { decodedPayload: "FICTICIO|700001|A" }), // QR sin su folio → ilegible
    vale("700004", { decodeError: true, decodedPayload: null }), // ilegible
    vale("500001", { decodedPayload: "FICTICIO|500001|SPECTRO" }), // código en el otro espacio
    vale("0600050", { decodedPayload: otroQr }),            // folio repetido con otro QR (ceros)
    vale("700005"),                                         // ya en este espacio
    vale("700006", { decodedPayload: "FICTICIO|700006|AQUI" }), // código ya en otro folio de aquí
    vale("700007", { monto: 4000 }),                        // incompatible
    vale("7000071234567890123"),                            // folio de más de 16 dígitos
    vale("700008", { qrImageBase64: "" }),                  // sin imagen
    vale("700009", { vencimiento: "31/03/2027" }),          // fecha que no se entiende
    vale("0700002", { decodedPayload: "FICTICIO|0700002|B" }), // mismo canónico que 700002 → repetido
  ];
  const vales = await plan.prepararVales(vouchers, webcrypto.subtle);
  const ctx = vacio("personal");
  ctx.enEsteEspacio = new Set(["700005"]);
  ctx.codigos = new Map([
    [sha("FICTICIO|500001|SPECTRO"), { espacio: "spectro", folio: "500001" }],
    [sha("FICTICIO|700006|AQUI"), { espacio: "personal", folio: "700099" }],
  ]);
  ctx.folios = new Map([["600050", { espacio: "spectro", folio: "600050", huella: sha("FICTICIO|600050|ORIGINAL") }]]);
  const { importar, omitir } = plan.clasificar(vales, ctx);
  const tipos = Object.fromEntries(importar.map((i) => [i.v.folio, i.tipo]));
  assert.deepEqual(tipos, {
    700001: "disponible", 700002: "disponible", 700003: "ilegible", 700004: "ilegible",
    "0600050": "repetido", "0700002": "repetido",
  });
  const motivos = omitir.map((o) => `${o.v.folio}:${o.motivo}`);
  assert.deepEqual(motivos.sort(), [
    "500001:otro-espacio", "700001:repetido-pdf", "700005:ya-aqui", "700006:otro-folio",
    "7000071234567890123:incompatible", "700007:incompatible", "700008:incompatible", "700009:incompatible",
  ].sort());
  assert.equal(omitir.find((o) => o.v.folio === "500001").detalle, "spectro");
});
await prueba("el mismo QR dos veces en el PDF: sólo entra el primero", async () => {
  const vales = await plan.prepararVales([vale("700001"), vale("0700001", { decodedPayload: "FICTICIO|700001|A FICTICIO|0700001" })], webcrypto.subtle);
  vales[1].qrContenido = vales[0].qrContenido; // mismo contenido, otro folio impreso
  vales[1].huella = vales[0].huella;
  const { importar, omitir } = plan.clasificar(vales, vacio());
  assert.equal(importar.length, 1);
  assert.deepEqual(omitir.map((o) => o.motivo), ["repetido-pdf"]);
});
await prueba("un código ya registrado en ESTE espacio y folio cuenta como «ya aquí»", async () => {
  const vales = await plan.prepararVales([vale("700001")], webcrypto.subtle);
  const ctx = vacio("spectro");
  ctx.codigos = new Map([[vales[0].huella, { espacio: "spectro", folio: "700001" }]]);
  assert.deepEqual(plan.clasificar(vales, ctx).omitir.map((o) => o.motivo), ["ya-aqui"]);
});
await prueba("volver a importar el mismo PDF (recuperación): nada nuevo, todo «ya aquí»", async () => {
  const vales = await plan.prepararVales([vale("700001"), vale("700002"), vale("700003", { decodeError: true, decodedPayload: null })], webcrypto.subtle);
  const ctx = vacio();
  ctx.enEsteEspacio = new Set(["700001", "700002", "700003"]);
  const { importar, omitir } = plan.clasificar(vales, ctx);
  assert.equal(importar.length, 0);
  assert.ok(omitir.every((o) => o.motivo === "ya-aqui"));
  // A medias: sólo entra lo que faltó.
  ctx.enEsteEspacio = new Set(["700001"]);
  assert.deepEqual(plan.clasificar(vales, ctx).importar.map((i) => i.v.folio), ["700002", "700003"]);
});
await prueba("nunca se importa como disponible un código del otro espacio", async () => {
  const vales = await plan.prepararVales([vale("800001")], webcrypto.subtle);
  for (const [espacio, otro] of [["spectro", "personal"], ["personal", "spectro"]]) {
    const ctx = vacio(espacio);
    ctx.codigos = new Map([[vales[0].huella, { espacio: otro, folio: "800001" }]]);
    const r = plan.clasificar(vales, ctx);
    assert.equal(r.importar.length, 0);
    assert.equal(r.omitir[0].motivo, "otro-espacio");
  }
});

console.log("\n== 4. Documentos que se escriben ==");
await prueba("disponible / repetido / ilegible: exactamente los campos que aceptan las reglas", async () => {
  const [a, b, c] = await plan.prepararVales([
    vale("700001"), vale("0600050", { decodedPayload: "FICTICIO|0600050|OTRO" }),
    vale("700004", { decodeError: true, decodedPayload: "x".repeat(3000) }),
  ], webcrypto.subtle);
  const comunes = ["folio", "monto", "status", "vencimiento", "qrImageBase64", "asignadoA", "asignadoEn", "batchId", "importadoPor", "importadoPorUid", "folioCanonico"];
  const d1 = plan.documentoInventario({ v: a, tipo: "disponible" }, OPERADOR);
  assert.deepEqual(Object.keys(d1).sort(), [...comunes, "qrContenido", "huella"].sort());
  assert.equal(d1.status, "disponible");
  assert.equal(d1.huella, sha(d1.qrContenido));
  const d2 = plan.documentoInventario({ v: b, tipo: "repetido" }, OPERADOR);
  assert.deepEqual(Object.keys(d2).sort(), [...comunes, "qrContenido", "huella", "motivoRevision"].sort());
  assert.equal(d2.status, "revision_requerida");
  assert.equal(d2.motivoRevision, "folio-repetido");
  assert.equal(d2.folioCanonico, "600050");
  const d3 = plan.documentoInventario({ v: c, tipo: "ilegible" }, OPERADOR);
  assert.deepEqual(Object.keys(d3).sort(), [...comunes, "motivoRevision", "decodeError", "decodedPayload"].sort());
  assert.equal(d3.motivoRevision, "qr-ilegible");
  assert.equal(d3.decodedPayload.length, 2048, "evidencia recortada al tope de las reglas");
  for (const d of [d1, d2, d3]) {
    assert.equal(d.importadoPorUid, OPERADOR.uid);
    assert.equal(d.asignadoA, null);
    assert.ok(!("importadoEn" in d), "importadoEn lo pone el servidor");
  }
});

console.log("\n== 5. Lotes y resumen ==");
await prueba("lotes de 10 (D8); el carrito de 20 vales no cambia", () => {
  assert.equal(plan.LOTE_IMPORTACION, 10);
  assert.deepEqual(plan.partirEnLotes(Array.from({ length: 25 }, (_, i) => i)).map((l) => l.length), [10, 10, 5]);
  assert.deepEqual(plan.partirEnLotes([]), []);
  assert.match(fs.readFileSync("js/app.js", "utf8"), /const MAX_VALES = 20;/);
});
await prueba("resumen por denominación y rango de vencimientos", () => {
  const vs = [vale("1", { monto: 500 }), vale("2"), vale("3"), vale("4", { vencimiento: null }), vale("5", { vencimiento: "2027-01-15" })];
  assert.deepEqual(plan.conteoPorMonto(vs), [[200, 4], [500, 1]]);
  assert.deepEqual(plan.rangoVencimientos(vs), { desde: "2027-01-15", hasta: "2027-03-31", sinFecha: 1 });
  assert.equal(plan.rangoVencimientos([vale("1", { vencimiento: null })]), null);
});
await prueba("la importación ya no pide el PIN antes de elegir el archivo (D7)", () => {
  const inv = fs.readFileSync("js/inventario.js", "utf8");
  const clic = inv.slice(inv.indexOf("function onImportClick("), inv.indexOf("function mensajeImportacion("));
  assert.ok(!/requestAdminPin/.test(clic), "el PIN va al confirmar, con la vista previa delante");
  const importar = inv.slice(inv.indexOf("async function importarPdf("), inv.indexOf("function resumenPorMonto("));
  assert.ok(importar.indexOf("confirmarVistaPrevia") < importar.indexOf("requestAdminPin"), "primero la vista previa, luego el PIN");
  assert.ok(importar.indexOf("requestAdminPin") < importar.indexOf("escribirImportacion"), "y sólo después se escribe");
});

console.log(`\n✅ ${n} comprobaciones de la importación OK (sin red; datos ficticios)`);
