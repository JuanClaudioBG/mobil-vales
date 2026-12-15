// ============================================================================
//  Respaldo de SOLO LECTURA de la Firestore de mobil-vales
// ============================================================================
//  Uso (ver docs/respaldo.md antes de ejecutarlo contra producción):
//
//    node herramientas/respaldo/leer.mjs --produccion --destino /Volumes/RespaldoVales
//    node herramientas/respaldo/leer.mjs --emulador 127.0.0.1:8089 \
//         --proyecto demo-respaldo --destino /ruta/montada/cifrada
//
//  Garantías (se comprueban al arrancar; si alguna falla, no se lee nada):
//   · Sólo LEE. El archivo se revisa a sí mismo y aborta si contiene un verbo
//     de escritura de la API REST, y cada petición pasa por una lista cerrada
//     de métodos y rutas de lectura.
//   · Producción sólo con --produccion explícito y el proyecto fijo
//     `mobil-vales`. El emulador sólo en 127.0.0.1/localhost y proyectos demo-.
//   · El destino tiene que estar DENTRO de una imagen de disco cifrada y
//     montada con permiso de escritura (macOS, `hdiutil info`). Nunca en el
//     repositorio.
//   · Por consola sólo salen recuentos, rutas y hashes: ni nombres, ni montos,
//     ni QR. El token de gcloud no se imprime ni se guarda.
//   · En producción todas las lecturas usan el MISMO `readTime` (una foto
//     coherente de todas las colecciones). La API la conserva 1 h.
//
//  Colecciones (F2): las de Spectro (vales, inventario), las de Personal
//  (espacios/personal/{vales,inventario,beneficiarios}) y el registro global
//  (codigos, folios, control). En producción además se descubren las que
//  existan y no estén en la lista (se incluyen con un aviso).
//
//  Salida: <destino>/respaldo-AAAAMMDD-HHMMSSZ/
//    <coleccion>.jsonl   (las anidadas con «__»: espacios__personal__vales.jsonl)
//                        un documento por línea: {id, createTime, updateTime,
//                        fields} con los valores TAL CUAL los da la API REST
//                        (tipos exactos: timestampValue, integerValue, null…)
//    manifest.json       readTime, recuentos, SHA-256 de cada archivo, reglas
//                        vigentes (producción) y hash de este script
//    SHA256SUMS          formato de `shasum -a 256 -c`
// ============================================================================
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ESTE_ARCHIVO = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(ESTE_ARCHIVO), "../..");
const PROYECTO_PRODUCCION = "mobil-vales";
const COLECCIONES_CONOCIDAS = [
  "vales", "inventario", "codigos", "folios", "control",
  "espacios/personal/vales", "espacios/personal/inventario", "espacios/personal/beneficiarios",
];
const archivoDe = (col) => `${col.replaceAll("/", "__")}.jsonl`;
const TAM_PAGINA = 300;

const fallar = (msg) => {
  console.error("✖ " + msg);
  process.exit(1);
};

// --- 1. Autocomprobación: ningún verbo de escritura en este archivo ---------
// Se arman por partes para que la lista no se detecte a sí misma.
const PROHIBIDOS = [
  ["PAT", "CH"], ["DEL", "ETE"], ["PU", "T"], [":com", "mit"], [":batch", "Write"],
  ["begin", "Transaction"], ["create", "Document"], ["Bearer", " owner"],
].map((p) => p.join(""));
{
  const propio = fs.readFileSync(ESTE_ARCHIVO, "utf8");
  const hallados = PROHIBIDOS.filter((w) => propio.includes(w));
  if (hallados.length) fallar(`Abortado: el script contiene verbos de escritura (${hallados.join(", ")}).`);
}

// --- 2. Argumentos ------------------------------------------------------------
function argumento(nombre) {
  const i = process.argv.indexOf(nombre);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const PRODUCCION = process.argv.includes("--produccion");
const EMULADOR = argumento("--emulador");
const DESTINO = argumento("--destino");
if (PRODUCCION === Boolean(EMULADOR)) fallar("Indica exactamente uno: --produccion o --emulador HOST:PUERTO.");
if (!DESTINO) fallar("Falta --destino (carpeta dentro de la imagen cifrada montada).");

let PROYECTO;
let BASE;
let cabeceras = {};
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
const DOCS = `/v1/projects/${PROYECTO}/databases/(default)/documents`;

// --- 3. Destino: dentro de una imagen cifrada montada -------------------------
function montajesCifrados() {
  if (process.platform !== "darwin") fallar("La comprobación del cifrado del destino sólo existe en macOS.");
  const plist = execFileSync("hdiutil", ["info", "-plist"], { encoding: "utf8" });
  const json = execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: plist, encoding: "utf8" });
  const montajes = [];
  for (const img of JSON.parse(json).images || []) {
    if (img["image-encrypted"] !== true || img.writeable !== true) continue;
    for (const e of img["system-entities"] || []) {
      if (e["mount-point"]) montajes.push(fs.realpathSync(e["mount-point"]));
    }
  }
  return montajes;
}
const destinoReal = (() => {
  try {
    return fs.realpathSync(DESTINO);
  } catch {
    return fallar("--destino no existe (monta primero la imagen cifrada).");
  }
})();
const dentroDe = (hijo, padre) => hijo === padre || hijo.startsWith(padre + path.sep);
if (dentroDe(destinoReal, fs.realpathSync(REPO))) fallar("El destino no puede estar dentro del repositorio.");
if (!montajesCifrados().some((m) => dentroDe(destinoReal, m))) {
  fallar("El destino no está dentro de una imagen de disco CIFRADA y montada con escritura (hdiutil info).");
}

// --- 4. Credenciales (nunca se imprimen) ----------------------------------------
// Emulador: desde F1 las reglas sólo dejan leer a los operadores, así que la
// prueba pasa el token FICTICIO de uno en RESPALDO_TOKEN_EMULADOR. Producción
// lee con la cuenta de gcloud (IAM), a la que no se aplican las reglas.
const TOKEN_EMULADOR = process.env.RESPALDO_TOKEN_EMULADOR;
if (TOKEN_EMULADOR && !EMULADOR) fallar("RESPALDO_TOKEN_EMULADOR sólo se admite con --emulador.");
if (TOKEN_EMULADOR) cabeceras = { Authorization: `Bearer ${TOKEN_EMULADOR}` };
if (PRODUCCION) {
  let token;
  try {
    token = execFileSync("gcloud", ["auth", "print-access-token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    fallar("No se pudo obtener el token de gcloud (gcloud auth login).");
  }
  cabeceras = { Authorization: `Bearer ${token}`, "x-goog-user-project": PROYECTO_PRODUCCION };
}

// --- 5. Sólo lecturas: lista cerrada de peticiones ----------------------------
// Colección = número impar de segmentos (lista); documento padre = par.
const SEG = "[A-Za-z0-9_-]+";
const PERMITIDAS = [
  { metodo: "GET", ruta: new RegExp(`^${escaparRe(DOCS)}/${SEG}(/${SEG}/${SEG})*$`) },
  { metodo: "POST", ruta: new RegExp(`^${escaparRe(DOCS)}(/${SEG}/${SEG})*:(runAggregationQuery|listCollectionIds)$`) },
  { metodo: "GET", ruta: /^\/v1\/projects\/[a-z0-9-]+\/releases\/cloud\.firestore$/, host: "firebaserules.googleapis.com" },
];
function escaparRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
async function leerApi(url, { metodo = "GET", cuerpo } = {}) {
  const u = new URL(url);
  const ok = PERMITIDAS.some((p) => p.metodo === metodo && p.ruta.test(decodeURIComponent(u.pathname)) &&
    (p.host ? u.host === p.host : u.origin === BASE));
  if (!ok) throw new Error(`petición fuera de la lista de lectura: ${metodo} ${u.pathname}`);
  const res = await fetch(u, {
    method: metodo,
    headers: { ...cabeceras, ...(cuerpo ? { "Content-Type": "application/json" } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const texto = await res.text();
  if (!res.ok) {
    let estado = "";
    try { estado = JSON.parse(texto).error.status; } catch { /* respuesta no JSON */ }
    throw new Error(`HTTP ${res.status} ${estado}`.trim());
  }
  return JSON.parse(texto);
}

// --- 6. Lectura ----------------------------------------------------------------
// Un instante ligeramente en el pasado: la API exige readTime <= ahora.
const READ_TIME = PRODUCCION ? new Date(Date.now() - 5000).toISOString() : null;

async function idsDeColecciones(padre) {
  const ids = [];
  let pageToken;
  do {
    const r = await leerApi(`${BASE}${DOCS}${padre ? "/" + padre : ""}:listCollectionIds`, {
      metodo: "POST",
      cuerpo: { pageSize: 100, readTime: READ_TIME, ...(pageToken ? { pageToken } : {}) },
    });
    ids.push(...(r.collectionIds || []));
    pageToken = r.nextPageToken;
  } while (pageToken);
  return ids;
}

async function colecciones() {
  if (!PRODUCCION) return [...COLECCIONES_CONOCIDAS]; // el emulador no expone listCollectionIds por REST
  const todas = new Set(COLECCIONES_CONOCIDAS);
  for (const id of await idsDeColecciones("")) {
    if (id !== "espacios") {
      todas.add(id);
      continue;
    }
    // espacios/{id} no existe como documento (sólo tiene subcolecciones):
    // showMissing los lista igualmente.
    const u = new URL(`${BASE}${DOCS}/espacios`);
    u.searchParams.set("showMissing", "true");
    u.searchParams.set("pageSize", "50");
    u.searchParams.set("readTime", READ_TIME);
    for (const d of (await leerApi(u.href)).documents || []) {
      const esp = d.name.split("/").pop();
      for (const sub of await idsDeColecciones(`espacios/${esp}`)) todas.add(`espacios/${esp}/${sub}`);
    }
  }
  return [...todas];
}

async function conteoServidor(coleccion) {
  if (!PRODUCCION) return null; // el emulador no expone runAggregationQuery por REST
  const partes = coleccion.split("/");
  const padre = partes.slice(0, -1).join("/");
  const r = await leerApi(`${BASE}${DOCS}${padre ? "/" + padre : ""}:runAggregationQuery`, {
    metodo: "POST",
    cuerpo: {
      structuredAggregationQuery: {
        structuredQuery: { from: [{ collectionId: partes.at(-1) }] },
        aggregations: [{ alias: "n", count: {} }],
      },
      readTime: READ_TIME,
    },
  });
  const fila = (Array.isArray(r) ? r : [r]).find((x) => x.result);
  return fila ? Number(fila.result.aggregateFields.n.integerValue) : null;
}

async function exportar(coleccion, archivo) {
  const fd = fs.openSync(archivo, "wx", 0o600);
  const hash = createHash("sha256");
  let documentos = 0;
  let bytes = 0;
  let pageToken;
  try {
    do {
      const u = new URL(`${BASE}${DOCS}/${coleccion}`);
      u.searchParams.set("pageSize", String(TAM_PAGINA));
      if (READ_TIME) u.searchParams.set("readTime", READ_TIME);
      if (pageToken) u.searchParams.set("pageToken", pageToken);
      const r = await leerApi(u.href);
      for (const d of r.documents || []) {
        const linea = JSON.stringify({
          id: d.name.split("/").pop(),
          createTime: d.createTime,
          updateTime: d.updateTime,
          fields: d.fields || {},
        }) + "\n";
        fs.writeSync(fd, linea);
        hash.update(linea);
        bytes += Buffer.byteLength(linea);
        documentos++;
      }
      pageToken = r.nextPageToken;
    } while (pageToken);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return { documentos, bytes, sha256: hash.digest("hex") };
}

async function reglasVigentes() {
  if (!PRODUCCION) return null;
  try {
    const r = await leerApi(`https://firebaserules.googleapis.com/v1/projects/${PROYECTO}/releases/cloud.firestore`);
    return { rulesetName: r.rulesetName, updateTime: r.updateTime };
  } catch (e) {
    console.warn(`  aviso: no se pudo leer la versión de las reglas (${e.message}); el respaldo sigue siendo válido.`);
    return null;
  }
}

const sello = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace("T", "-");
const carpeta = path.join(destinoReal, `respaldo-${sello}`);
fs.mkdirSync(carpeta, { mode: 0o700 });

console.log(`Origen: ${PRODUCCION ? "PRODUCCIÓN (sólo lectura)" : "EMULADOR " + EMULADOR} · proyecto ${PROYECTO}`);
console.log(`readTime: ${READ_TIME || "(el emulador no admite readTime: sin foto coherente)"}`);
console.log(`Destino: ${carpeta}`);

const manifest = {
  formato: 1,
  proyecto: PROYECTO,
  origen: PRODUCCION ? "produccion" : "emulador",
  readTime: READ_TIME,
  generadoEn: new Date().toISOString(),
  reglas: await reglasVigentes(),
  script: {
    sha256: createHash("sha256").update(fs.readFileSync(ESTE_ARCHIVO)).digest("hex"),
    commit: (() => {
      try {
        return execFileSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        return null;
      }
    })(),
    node: process.version,
  },
  colecciones: {},
};

const sumas = [];
let error = null;
try {
  for (const col of await colecciones()) {
    const archivo = archivoDe(col);
    const r = await exportar(col, path.join(carpeta, archivo));
    const conteo = await conteoServidor(col).catch((e) => {
      console.warn(`  aviso: COUNT de ${col} no disponible (${e.message}).`);
      return null;
    });
    if (conteo !== null && conteo !== r.documentos) {
      throw new Error(`${col}: se leyeron ${r.documentos} documentos pero el servidor cuenta ${conteo} en el mismo readTime`);
    }
    manifest.colecciones[col] = { archivo, documentos: r.documentos, conteoServidor: conteo, bytes: r.bytes, sha256: r.sha256 };
    sumas.push(`${r.sha256}  ${archivo}`);
    if (!COLECCIONES_CONOCIDAS.includes(col)) console.warn(`  aviso: colección inesperada «${col}» incluida en el respaldo.`);
    console.log(`  ${col.padEnd(32)} ${String(r.documentos).padStart(6)} documentos  sha256 ${r.sha256.slice(0, 16)}…`);
  }
} catch (e) {
  error = e;
}

if (error) {
  // Respaldo incompleto: se marca para que nadie lo tome por bueno.
  fs.writeFileSync(path.join(carpeta, "INCOMPLETO.txt"), `Respaldo interrumpido: ${error.message}\n`, { mode: 0o600 });
  fallar(`Respaldo INCOMPLETO (${error.message}). Se dejó INCOMPLETO.txt en la carpeta.`);
}

fs.writeFileSync(path.join(carpeta, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
const sumaManifest = createHash("sha256").update(fs.readFileSync(path.join(carpeta, "manifest.json"))).digest("hex");
sumas.push(`${sumaManifest}  manifest.json`);
fs.writeFileSync(path.join(carpeta, "SHA256SUMS"), sumas.join("\n") + "\n", { mode: 0o600 });
console.log(`✅ Respaldo escrito. Verifica ahora: node herramientas/respaldo/verificar.mjs --respaldo "${carpeta}"`);
