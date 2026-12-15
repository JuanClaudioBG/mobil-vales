// ============================================================================
//  Registro inicial del registro global de códigos (F2)
// ============================================================================
//  Registra en codigos/{sha256} y folios/{canónico} los QR de los folios de
//  Spectro anteriores a F2, para que ninguno pueda entrar después en Personal
//  (ni repetirse en Spectro). Al terminar escribe control/registroGlobal; con
//  completo: true, Personal puede importar.
//
//    node herramientas/registro/registrar.mjs --emulador 127.0.0.1:8089 --proyecto demo-… --simular
//    node herramientas/registro/registrar.mjs --emulador … --proyecto demo-… --aplicar --plan <sha256>
//    node herramientas/registro/registrar.mjs --produccion --simular
//    CONFIRMO_REGISTRO=mobil-vales node herramientas/registro/registrar.mjs --produccion --aplicar --plan <sha256>
//      [--abrir-personal]  marca completo aunque haya folios excluidos o en conflicto
//
//  Dependencias locales (no van al repo): PNGJS_MODULE=<carpeta del paquete
//  pngjs> y JSQR_JS=<jsQR.js 1.4.0>, el MISMO archivo que la app carga de la
//  CDN (se comprueba su SHA-256).
//
//  Garantías:
//   · NUNCA modifica los documentos históricos: sólo CREA en codigos/ y
//     folios/ (con la condición «no existe») y escribe control/registroGlobal.
//     Cada escritura pasa por una lista cerrada de rutas.
//   · Sólo folios de Spectro con QR legible cuyo contenido incluye el folio
//     (la misma regla que la app y las reglas). Los que están en revisión se
//     registran al aprobarlos en la app; los ilegibles quedan excluidos.
//   · Simular primero: lee, decodifica y calcula el plan sin escribir nada.
//     Aplicar exige la huella del plan simulado (--plan); si los datos
//     cambiaron entretanto, no escribe.
//   · Se puede repetir: lo ya registrado igual se reconoce y se salta.
//   · control/registroGlobal sólo se escribe después de releer (estado actual,
//     no la foto del plan) cada código y folio del plan y encontrarlos bien.
//   · Por consola sólo salen recuentos y la huella del plan: ni folios, ni
//     contenidos de QR, ni huellas de códigos.
//   · Producción sólo con --produccion, el proyecto fijo y, para escribir,
//     CONFIRMO_REGISTRO=mobil-vales. Emulador sólo local y proyectos demo-.
// ============================================================================
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";

const PROYECTO_PRODUCCION = "mobil-vales";
const JSQR_SHA256 = "bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859"; // jsqr@1.4.0/dist/jsQR.js
const MAX_QR = 2048;
const ENTRADAS_POR_COMMIT = 200; // 2 escrituras por entrada: 400 < 500
const AUTOR = { creadoPor: "Registro inicial (herramienta)", creadoPorUid: "herramienta-registro-inicial" };

const fallar = (msg) => {
  console.error("✖ " + msg);
  process.exit(1);
};
const argumento = (n) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const sha256 = (x) => createHash("sha256").update(x).digest("hex");

// --- Argumentos y entorno ----------------------------------------------------
const PRODUCCION = process.argv.includes("--produccion");
const EMULADOR = argumento("--emulador");
const SIMULAR = process.argv.includes("--simular");
const APLICAR = process.argv.includes("--aplicar");
const PLAN = argumento("--plan");
const ABRIR_PERSONAL = process.argv.includes("--abrir-personal");
if (PRODUCCION === Boolean(EMULADOR)) fallar("Indica exactamente uno: --produccion o --emulador HOST:PUERTO.");
if (SIMULAR === APLICAR) fallar("Indica exactamente uno: --simular o --aplicar.");
if (APLICAR && !/^[0-9a-f]{64}$/.test(PLAN || "")) fallar("--aplicar exige --plan <huella del plan que dio --simular>.");
if (PRODUCCION && APLICAR && process.env.CONFIRMO_REGISTRO !== PROYECTO_PRODUCCION) {
  fallar(`Escribir en producción exige CONFIRMO_REGISTRO=${PROYECTO_PRODUCCION}.`);
}
const FOTO_EMULADOR = process.env.REGISTRO_FOTO_EMULADOR === "1"; // sólo pruebas: readTime en el emulador
if (FOTO_EMULADOR && PRODUCCION) fallar("REGISTRO_FOTO_EMULADOR sólo se admite con --emulador.");

let PROYECTO;
let BASE;
if (PRODUCCION) {
  const { firebaseConfig } = await import(new URL("../../js/config.js", import.meta.url).href);
  if (firebaseConfig.projectId !== PROYECTO_PRODUCCION) fallar("js/config.js no apunta al proyecto esperado.");
  PROYECTO = PROYECTO_PRODUCCION;
  BASE = "https://firestore.googleapis.com";
} else {
  if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMULADOR)) fallar("--emulador debe ser local (127.0.0.1:PUERTO).");
  PROYECTO = argumento("--proyecto") || "";
  if (!/^demo-[a-z0-9-]+$/.test(PROYECTO)) fallar("Con --emulador, --proyecto debe ser un proyecto demo-.");
  BASE = `http://${EMULADOR}`;
}
const RAIZ = `projects/${PROYECTO}/databases/(default)/documents`;

const requerir = createRequire(import.meta.url);
if (!process.env.JSQR_JS || !process.env.PNGJS_MODULE) fallar("Faltan JSQR_JS (jsQR.js 1.4.0) y PNGJS_MODULE (paquete pngjs).");
if (sha256(fs.readFileSync(process.env.JSQR_JS)) !== JSQR_SHA256) fallar("JSQR_JS no es jsQR 1.4.0 (el que usa la app).");
const jsQR = requerir(process.env.JSQR_JS);
const { PNG } = requerir(process.env.PNGJS_MODULE);

// --- Credenciales (nunca se imprimen) ----------------------------------------
let cabeceras;
if (PRODUCCION) {
  let token;
  try {
    token = execFileSync("gcloud", ["auth", "print-access-token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    fallar("No se pudo obtener el token de gcloud (gcloud auth login).");
  }
  cabeceras = { Authorization: `Bearer ${token}`, "x-goog-user-project": PROYECTO_PRODUCCION };
} else {
  cabeceras = { Authorization: "Bearer owner" }; // sólo existe en el emulador: hace de administrador
}

async function api(ruta, { metodo = "GET", cuerpo } = {}) {
  const r = await fetch(`${BASE}/v1/${ruta}`, {
    method: metodo,
    headers: { ...cabeceras, ...(cuerpo ? { "Content-Type": "application/json" } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const texto = await r.text();
  if (!r.ok) {
    let estado = "";
    try { estado = JSON.parse(texto).error.status; } catch { /* no JSON */ }
    const e = new Error(`HTTP ${r.status} ${estado}`.trim());
    e.estado = estado;
    throw e;
  }
  return JSON.parse(texto);
}

// Foto coherente en producción: el PLAN se calcula con todas las lecturas en
// el mismo readTime (un instante anterior al arranque). La comprobación
// posterior a los lotes, en cambio, lee el estado ACTUAL: con ese readTime
// vería la foto de antes de escribir y daría todo por fallido (incidente del
// 15 dic 2026, que el emulador no reproduce porque no admite readTime).
// REGISTRO_FOTO_EMULADOR=1 (sólo con --emulador, ver arriba) lo activa también
// en el emulador para la prueba de regresión, con un proxy que lo interpreta.
const READ_TIME = PRODUCCION || FOTO_EMULADOR ? new Date(Date.now() - 5000).toISOString() : null;
async function listar(coleccion, { actual = false } = {}) {
  const docs = [];
  let pageToken;
  do {
    const q = new URLSearchParams({ pageSize: "300" });
    if (READ_TIME && !actual) q.set("readTime", READ_TIME);
    if (pageToken) q.set("pageToken", pageToken);
    const r = await api(`${RAIZ}/${coleccion}?${q}`);
    docs.push(...(r.documents || []));
    pageToken = r.nextPageToken;
  } while (pageToken);
  return docs;
}
const valor = (f) => (f ? Object.values(f)[0] : undefined);
const campo = (d, k) => valor(d.fields && d.fields[k]);
const idDe = (d) => d.name.split("/").pop();

// --- Lectura del QR guardado ---------------------------------------------------
function leerQr(base64) {
  try {
    const png = PNG.sync.read(Buffer.from(base64, "base64"));
    const r = jsQR(new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length), png.width, png.height, {
      inversionAttempts: "attemptBoth",
    });
    return r && typeof r.data === "string" && r.data ? r.data : null;
  } catch {
    return null;
  }
}
const normalizar = (t) => t.normalize("NFC").trim();
const canonico = (folio) => folio.replace(/^0+(?=[0-9])/, "");

// --- Plan ---------------------------------------------------------------------
async function calcularPlan() {
  const [inventario, codigos, folios] = await Promise.all([listar("inventario"), listar("codigos"), listar("folios")]);
  const codigoPorHuella = new Map(codigos.map((d) => [idDe(d), d]));
  const folioPorCanon = new Map(folios.map((d) => [idDe(d), d]));
  const c = {
    folios: inventario.length, conLecturaF2: 0, enRevision: 0, sinLectura: 0, yaRegistrados: 0,
    codigoEnOtroFolio: 0, qrRepetidoEnSpectro: 0, folioRegistradoConOtroQr: 0, numeroDeFolioRepetido: 0,
  };
  const entradas = [];
  const huellasPlan = new Set();
  const canonPlan = new Set();
  // Orden estable: por folio canónico y luego por ID (los ceros a la izquierda, después).
  const ordenados = [...inventario].sort((a, b) => {
    const x = canonico(idDe(a)), y = canonico(idDe(b));
    return x.length - y.length || (x < y ? -1 : x > y ? 1 : idDe(a).length - idDe(b).length);
  });
  for (const d of ordenados) {
    const folio = idDe(d);
    if (campo(d, "huella") !== undefined) { c.conLecturaF2++; continue; } // importado con F2: ya registrado
    if (campo(d, "status") === "revision_requerida") { c.enRevision++; continue; } // se registra al aprobarlo
    const bruto = typeof campo(d, "qrImageBase64") === "string" ? leerQr(campo(d, "qrImageBase64")) : null;
    const qr = bruto === null ? null : normalizar(bruto);
    if (!qr || qr.length > MAX_QR || !qr.includes(folio) || !/^[0-9]{1,16}$/.test(folio)) { c.sinLectura++; continue; }
    const huella = sha256(Buffer.from(qr, "utf8"));
    const canon = canonico(folio);
    const existente = codigoPorHuella.get(huella);
    if (existente) {
      if (campo(existente, "espacio") === "spectro" && campo(existente, "folio") === folio) c.yaRegistrados++;
      else c.codigoEnOtroFolio++;
      continue;
    }
    if (huellasPlan.has(huella)) { c.qrRepetidoEnSpectro++; continue; } // el primero ya lo protege
    huellasPlan.add(huella);
    let conFolio = true;
    const f = folioPorCanon.get(canon);
    if (f) {
      conFolio = false;
      if (!(campo(f, "espacio") === "spectro" && campo(f, "folio") === folio && campo(f, "huella") === huella)) c.folioRegistradoConOtroQr++;
    } else if (canonPlan.has(canon)) {
      conFolio = false;
      c.numeroDeFolioRepetido++;
    }
    if (conFolio) canonPlan.add(canon);
    entradas.push({ folio, huella, canon, conFolio });
  }
  const huellaPlan = sha256(entradas.map((e) => `${e.huella}|${e.folio}|${e.conFolio ? 1 : 0}`).join("\n"));
  return { c, entradas, huellaPlan };
}

// --- Escrituras: lista cerrada ---------------------------------------------------
const RUTAS_PERMITIDAS = [
  new RegExp(`^${RAIZ.replace(/[()]/g, "\\$&")}/codigos/[0-9a-f]{64}$`),
  new RegExp(`^${RAIZ.replace(/[()]/g, "\\$&")}/folios/(0|[1-9][0-9]{0,15})$`),
  new RegExp(`^${RAIZ.replace(/[()]/g, "\\$&")}/control/registroGlobal$`),
];
async function commit(writes) {
  for (const w of writes) {
    const nombre = w.update && w.update.name;
    if (!nombre || !RUTAS_PERMITIDAS.some((re) => re.test(nombre)) || w.delete || w.transform) {
      throw new Error("escritura fuera de codigos/, folios/ y control/registroGlobal: abortado");
    }
  }
  return api(`${RAIZ}:commit`, { metodo: "POST", cuerpo: { writes } });
}
const str = (v) => ({ stringValue: v });
const ahora = (campo) => [{ fieldPath: campo, setToServerValue: "REQUEST_TIME" }];
const escrituras = (e) => [
  {
    update: { name: `${RAIZ}/codigos/${e.huella}`, fields: { espacio: str("spectro"), folio: str(e.folio), creadoPor: str(AUTOR.creadoPor), creadoPorUid: str(AUTOR.creadoPorUid) } },
    updateTransforms: ahora("creadoEn"),
    currentDocument: { exists: false },
  },
  ...(e.conFolio ? [{
    update: { name: `${RAIZ}/folios/${e.canon}`, fields: { espacio: str("spectro"), folio: str(e.folio), huella: str(e.huella), creadoPor: str(AUTOR.creadoPor), creadoPorUid: str(AUTOR.creadoPorUid) } },
    updateTransforms: ahora("creadoEn"),
    currentDocument: { exists: false },
  }] : []),
];

// --- Principal -------------------------------------------------------------------
console.log(`Origen: ${PRODUCCION ? "PRODUCCIÓN" : "EMULADOR " + EMULADOR} · proyecto ${PROYECTO} · ${SIMULAR ? "SIMULACIÓN (no escribe)" : "APLICAR"}`);
const { c, entradas, huellaPlan } = await calcularPlan();
const excluidos = c.sinLectura + c.codigoEnOtroFolio + c.qrRepetidoEnSpectro;
const conflictos = c.codigoEnOtroFolio + c.qrRepetidoEnSpectro + c.folioRegistradoConOtroQr + c.numeroDeFolioRepetido;
const nuevosFolios = entradas.filter((e) => e.conFolio).length;
console.log(`Folios de Spectro leídos: ${c.folios}`);
console.log(`  · importados con F2 (ya registrados por la app): ${c.conLecturaF2}`);
console.log(`  · en revisión (se registran al aprobarlos en la app): ${c.enRevision}`);
console.log(`  · registrados ya por una vuelta anterior: ${c.yaRegistrados}`);
console.log(`  · por registrar ahora: ${entradas.length} códigos y ${nuevosFolios} números de folio`);
console.log(`  · EXCLUIDOS sin lectura válida del QR guardado: ${c.sinLectura}`);
console.log(`  · conflictos: código ya registrado en otro folio ${c.codigoEnOtroFolio}, QR repetido en Spectro ${c.qrRepetidoEnSpectro}, ` +
  `folio ya registrado con otro QR ${c.folioRegistradoConOtroQr}, número de folio repetido ${c.numeroDeFolioRepetido}`);
console.log(`Huella del plan: ${huellaPlan}`);
const abrir = excluidos === 0 && conflictos === 0 ? true : ABRIR_PERSONAL;
console.log(`Al aplicar, control/registroGlobal quedará completo: ${abrir}` +
  (excluidos || conflictos ? (ABRIR_PERSONAL ? " (--abrir-personal)" : " (hay excluidos o conflictos: revisar o usar --abrir-personal)") : ""));
if (SIMULAR) {
  console.log(`Para aplicar: … --aplicar --plan ${huellaPlan}`);
  process.exit(0);
}

if (PLAN !== huellaPlan) fallar("El plan cambió desde la simulación (la huella no coincide). No se escribió nada: vuelve a simular.");
let creados = 0;
for (let i = 0; i < entradas.length; i += ENTRADAS_POR_COMMIT) {
  const lote = entradas.slice(i, i + ENTRADAS_POR_COMMIT);
  try {
    await commit(lote.flatMap(escrituras));
  } catch (e) {
    fallar(`Se detuvo en el lote ${i / ENTRADAS_POR_COMMIT + 1} (${e.message}); ${creados} códigos quedaron registrados. ` +
      "Vuelve a simular y aplicar: lo ya registrado se reconoce y se salta.");
  }
  creados += lote.length;
  console.log(`  registrados ${creados}/${entradas.length}`);
}
// Comprobación: cada entrada del plan existe con lo esperado, leída DESPUÉS de
// escribir (estado actual, sin el readTime del plan).
{
  const codigos = new Map((await listar("codigos", { actual: true })).map((d) => [idDe(d), d]));
  const folios = new Map((await listar("folios", { actual: true })).map((d) => [idDe(d), d]));
  const mal = entradas.filter((e) => {
    const cd = codigos.get(e.huella);
    if (!cd || campo(cd, "espacio") !== "spectro" || campo(cd, "folio") !== e.folio) return true;
    if (!e.conFolio) return false;
    const f = folios.get(e.canon);
    return !f || campo(f, "folio") !== e.folio || campo(f, "huella") !== e.huella;
  }).length;
  if (mal) fallar(`${mal} entrada(s) no quedaron como se esperaba. control/registroGlobal NO se escribió.`);
}
await commit([{
  update: {
    name: `${RAIZ}/control/registroGlobal`,
    fields: {
      completo: { booleanValue: abrir },
      plan: str(huellaPlan),
      codigosRegistrados: { integerValue: String(c.yaRegistrados + entradas.length) },
      enRevision: { integerValue: String(c.enRevision) },
      excluidos: { integerValue: String(excluidos) },
      conflictos: { integerValue: String(conflictos) },
      herramienta: str(sha256(fs.readFileSync(new URL(import.meta.url)))),
    },
  },
  updateTransforms: ahora("actualizadoEn"),
}]);
console.log(`✅ Registro inicial aplicado: ${creados} códigos nuevos. control/registroGlobal.completo = ${abrir}.`);
