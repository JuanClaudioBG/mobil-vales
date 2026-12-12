#!/usr/bin/env node
// ============================================================================
//  Vista previa LOCAL de la app con cuentas y datos FICTICIOS
// ============================================================================
//  Levanta, sólo en 127.0.0.1:
//    · el emulador de Firestore (Java) con firestore.rules del repo, en el que
//      SÓLO se cambia el mapa de operadores() por los UID de dos cuentas de
//      prueba;
//    · el emulador de Authentication (firebase CLI) con esas dos cuentas
//      (@ejemplo.invalid y contraseñas de ejemplo);
//    · un servidor que sirve el repositorio con un js/config.js FICTICIO
//      (personas inventadas y EMULADORES apuntando a lo anterior).
//  y siembra un inventario y un historial inventados.
//
//  No usa el proyecto real: el proyecto es demo-vales-vista-previa, que los
//  emuladores aceptan sin credenciales y que no existe en Firebase. No lee ni
//  escribe producción. Nada de lo sembrado sale de la máquina. El SDK de
//  Firebase, Chart.js y la librería de QR se cargan de sus CDN públicas, igual
//  que la app publicada.
//
//  Uso (desde la raíz del repo):
//      node herramientas/vista-previa/vista-previa.mjs
//  y abrir http://127.0.0.1:8780 (mejor con la vista móvil del navegador).
//  Mientras corre acepta órdenes por teclado: «revocar uno», «revocar dos»,
//  «restaurar», «salir». Ctrl+C detiene todo.
//
//  Requisitos (los mismos que las pruebas): Java (Homebrew), el jar del
//  emulador de Firestore en ~/.cache/firebase/emulators y firebase CLI.
// ============================================================================
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import net from "node:net";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { reglasConOperadores, cargarReglas } from "../../tests/apoyo/identidad.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PROYECTO = "demo-vales-vista-previa";
const P = { web: 8780, firestore: 8180, auth: 9199, hub: 4410, logging: 4510 };
const HOST_FS = `127.0.0.1:${P.firestore}`;
const AUTH = `http://127.0.0.1:${P.auth}`;
const CUENTAS = [
  { clave: "uno", correo: "operador.uno@ejemplo.invalid", contrasena: "vista-previa-uno", nombre: null },
  { clave: "dos", correo: "operador.dos@ejemplo.invalid", contrasena: "vista-previa-dos", nombre: "Operador Dos (ejemplo)" },
];

const hijos = [];
let carpetaTemporal = null; // bitácoras y configuración de los emuladores
function terminar(codigo = 0) {
  for (const h of hijos) {
    try { h.kill("SIGTERM"); } catch (_) {}
  }
  setTimeout(() => {
    // Al salir bien se borra; si algo falló se conserva para revisar las bitácoras.
    if (carpetaTemporal && codigo === 0) {
      try { fs.rmSync(carpetaTemporal, { recursive: true, force: true }); } catch (_) {}
    }
    process.exit(codigo);
  }, 600);
}
process.on("SIGINT", () => terminar(0));
process.on("SIGTERM", () => terminar(0));

// --- Requisitos -----------------------------------------------------------------
function buscarJava() {
  for (const j of ["/opt/homebrew/opt/openjdk/bin/java", "/usr/local/opt/openjdk/bin/java"]) if (fs.existsSync(j)) return j;
  return "java";
}
function buscarJar() {
  const dir = path.join(os.homedir(), ".cache/firebase/emulators");
  const jars = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^cloud-firestore-emulator-v[\d.]+\.jar$/.test(f)).sort() : [];
  if (!jars.length) throw new Error(`No se encontró el emulador de Firestore en ${dir}. Instálalo una vez con: firebase setup:emulators:firestore`);
  return path.join(dir, jars.at(-1));
}
function puertoLibre(puerto) {
  return new Promise((ok) => {
    const s = net.createServer().once("error", () => ok(false)).once("listening", () => s.close(() => ok(true)));
    s.listen(puerto, "127.0.0.1");
  });
}
async function esperarPuerto(puerto, nombre, ms = 60000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const abierto = await new Promise((ok) => {
      const s = net.connect(puerto, "127.0.0.1").once("connect", () => { s.end(); ok(true); }).once("error", () => ok(false));
    });
    if (abierto) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${nombre} no respondió en el puerto ${puerto}`);
}

// --- Emuladores -------------------------------------------------------------------
async function levantarEmuladores() {
  for (const [nombre, puerto] of Object.entries(P)) {
    if (!(await puertoLibre(puerto))) throw new Error(`El puerto ${puerto} (${nombre}) está ocupado. ¿Hay otra vista previa abierta?`);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vales-vista-previa-"));
  carpetaTemporal = tmp;
  const bitacora = (n) => fs.openSync(path.join(tmp, n), "w");
  // Firestore. Con idioma inglés: en es_MX el emulador falla al formatear
  // algunos rechazos de reglas (MissingResourceException → 500).
  const fsProc = spawn(buscarJava(), ["-Duser.language=en", "-Duser.country=US", "-jar", buscarJar(), "--host", "127.0.0.1", "--port", String(P.firestore)], {
    stdio: ["ignore", bitacora("firestore.log"), bitacora("firestore.err")],
  });
  hijos.push(fsProc);
  // Authentication (firebase CLI), con su propia configuración temporal.
  const cfg = path.join(tmp, "firebase.json");
  fs.writeFileSync(cfg, JSON.stringify({
    emulators: {
      auth: { host: "127.0.0.1", port: P.auth },
      hub: { host: "127.0.0.1", port: P.hub },
      logging: { host: "127.0.0.1", port: P.logging },
      ui: { enabled: false },
      singleProjectMode: true,
    },
  }));
  const authProc = spawn("firebase", ["emulators:start", "--only", "auth", "--config", cfg, "--project", PROYECTO], {
    cwd: tmp,
    stdio: ["ignore", bitacora("auth.log"), bitacora("auth.err")],
  });
  hijos.push(authProc);
  for (const h of [fsProc, authProc]) h.once("exit", (c) => { if (c) { console.error(`Un emulador terminó con código ${c}. Bitácoras en ${tmp}`); terminar(1); } });
  await esperarPuerto(P.firestore, "El emulador de Firestore");
  await esperarPuerto(P.auth, "El emulador de Authentication");
  return tmp;
}

// --- Cuentas y reglas -------------------------------------------------------------------
async function idt(ruta, cuerpo) {
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/${ruta}?key=demo-clave`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${ruta}: ${JSON.stringify(j)}`);
  return j;
}
async function crearCuentas() {
  await fetch(`${AUTH}/emulator/v1/projects/${PROYECTO}/accounts`, { method: "DELETE" });
  for (const c of CUENTAS) {
    const j = await idt("accounts:signUp", { email: c.correo, password: c.contrasena, returnSecureToken: true });
    c.uid = j.localId;
    if (c.nombre) await idt("accounts:update", { idToken: j.idToken, displayName: c.nombre });
  }
}
const textoReglas = () => fs.readFileSync(path.join(RAIZ, "firestore.rules"), "utf8");
async function aplicarReglas(revocadas = {}) {
  const mapa = Object.fromEntries(CUENTAS.map((c) => [c.uid, revocadas[c.clave] || 0]));
  await cargarReglas(HOST_FS, PROYECTO, reglasConOperadores(textoReglas(), mapa));
}

// --- Datos ficticios ----------------------------------------------------------------------
/* PNG mínimo (RGB) con un patrón que PARECE un QR pero no codifica nada. */
function pngFicticio(semilla) {
  const n = 25, escala = 6, margen = 4, lado = (n + 2 * margen) * escala;
  let s = semilla >>> 0 || 1;
  const azar = () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 16) & 1;
  const celdas = Array.from({ length: n }, () => Array.from({ length: n }, azar));
  const buscador = (x0, y0) => {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      const borde = x === 0 || y === 0 || x === 6 || y === 6, centro = x >= 2 && x <= 4 && y >= 2 && y <= 4;
      celdas[y0 + y][x0 + x] = borde || centro ? 1 : 0;
    }
  };
  buscador(0, 0); buscador(n - 7, 0); buscador(0, n - 7);
  const filas = Buffer.alloc((lado * 3 + 1) * lado);
  for (let y = 0; y < lado; y++) {
    filas[y * (lado * 3 + 1)] = 0;
    for (let x = 0; x < lado; x++) {
      const cx = Math.floor(x / escala) - margen, cy = Math.floor(y / escala) - margen;
      const negro = cx >= 0 && cy >= 0 && cx < n && cy < n && celdas[cy][cx];
      filas.fill(negro ? 0 : 255, y * (lado * 3 + 1) + 1 + x * 3, y * (lado * 3 + 1) + 4 + x * 3);
    }
  }
  const trozo = (tipo, datos) => {
    const largo = Buffer.alloc(4); largo.writeUInt32BE(datos.length);
    const td = Buffer.concat([Buffer.from(tipo), datos]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([largo, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(lado, 0); ihdr.writeUInt32BE(lado, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozo("IHDR", ihdr), trozo("IDAT", zlib.deflateSync(filas)), trozo("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

const PERSONAS = [
  { nombre: "Ana Ejemplo", categoria: "Socio", depto: "Socios" },
  { nombre: "Bruno Ejemplo", categoria: "Familia", depto: "Familia" },
  { nombre: "Carla Ejemplo", categoria: "Familia", depto: "Familia" },
  { nombre: "Diego Ejemplo", categoria: "Empleado", depto: "Ventas" },
  { nombre: "Elena Ejemplo", categoria: "Empleado", depto: "Administración" },
  { nombre: "Fernando Ejemplo", categoria: "Empleado", depto: "Logística", vehiculos: ["Camioneta A", "Camioneta B"] },
  { nombre: "Ventas (General)", categoria: "Empleado", depto: "Ventas" },
];
const DEPARTAMENTOS = ["Socios", "Familia", "Ventas", "Administración", "Logística"];

const valor = (v) => v === null ? { nullValue: null }
  : v instanceof Date ? { timestampValue: v.toISOString() }
  : typeof v === "boolean" ? { booleanValue: v }
  : typeof v === "number" ? { integerValue: String(v) }
  : { stringValue: String(v) };
async function sembrarLote(docs) {
  const base = `projects/${PROYECTO}/databases/(default)/documents`;
  for (let i = 0; i < docs.length; i += 300) {
    const writes = docs.slice(i, i + 300).map(([ruta, datos]) => ({
      update: { name: `${base}/${ruta}`, fields: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, valor(v)])) },
    }));
    const r = await fetch(`http://${HOST_FS}/v1/${base}:commit`, {
      method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify({ writes }),
    });
    if (!r.ok) throw new Error(`no se pudo sembrar: ${await r.text()}`);
  }
}
const dia = (d) => { const f = new Date(); f.setHours(12, 0, 0, 0); f.setDate(f.getDate() + d); return f; };
const isoDia = (d) => { const f = dia(d); return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, "0")}-${String(f.getDate()).padStart(2, "0")}`; };

async function sembrarDatos() {
  await fetch(`http://${HOST_FS}/emulator/v1/projects/${PROYECTO}/databases/(default)/documents`, { method: "DELETE" });
  const docs = [];
  let folio = 910000;
  const inv = (monto, extra = {}) => {
    const f = String(++folio);
    docs.push([`inventario/${f}`, {
      folio: f, monto, status: "disponible", vencimiento: isoDia(90), qrImageBase64: pngFicticio(folio),
      asignadoA: null, asignadoEn: null, batchId: null, importadoEn: dia(-20), importadoPor: "Importación de ejemplo", ...extra,
    }]);
    return f;
  };
  for (const [monto, cuantos] of [[200, 12], [300, 6], [500, 5], [1000, 3]]) for (let i = 0; i < cuantos; i++) inv(monto);
  inv(200, { vencimiento: isoDia(5) });
  inv(500, { vencimiento: isoDia(-2) });
  inv(300, { status: "revision_requerida", decodeError: true, decodedPayload: "TEXTO-QR-ILEGIBLE-DE-EJEMPLO" });
  // Historial: vales ya emitidos, con su folio asignado (como los deja la app).
  const historico = [
    ["Diego Ejemplo", 500, -2], ["Elena Ejemplo", 200, -3], ["Ana Ejemplo", 1000, -5], ["Bruno Ejemplo", 300, -6],
    ["Fernando Ejemplo", 500, -8, "Camioneta A"], ["Carla Ejemplo", 200, -12], ["Diego Ejemplo", 200, -33], ["Ana Ejemplo", 500, -40],
  ];
  historico.forEach(([nombre, monto, d, vehiculo], i) => {
    const persona = PERSONAS.find((p) => p.nombre === nombre);
    const id = `ejemplo-${i + 1}`, lote = `lote-ejemplo-${i + 1}`;
    const f = inv(monto, { status: "asignado", asignadoA: nombre, asignadoEn: dia(d), batchId: lote, asignadoValeId: id });
    docs.push([`vales/${id}`, {
      nombre, categoria: persona.categoria, monto, registradoPor: "Registro anterior de ejemplo", fechaVale: dia(d),
      createdAt: dia(d), anulado: false, esquema: 2, batchId: lote, qrCode: `COMBUSA-${f}`, folio: f, vencimiento: isoDia(90),
      ...(vehiculo ? { vehiculo } : {}),
    }]);
  });
  // Un vale anulado y uno muy antiguo (esquema anterior: 'fecha', sin folio).
  docs.push(["vales/ejemplo-anulado", {
    nombre: "Bruno Ejemplo", categoria: "Familia", monto: 200, registradoPor: "Registro anterior de ejemplo", fechaVale: dia(-4),
    createdAt: dia(-4), anulado: true, anuladoEn: dia(-4), esquema: 2, batchId: "lote-anulado", qrCode: "VALE-EJEMPLO-ANULADO",
  }]);
  docs.push(["vales/ejemplo-antiguo", {
    nombre: "Elena Ejemplo", categoria: "Empleado", monto: 4000, registradoPor: "Registro anterior de ejemplo", fecha: dia(-60), anulado: false,
  }]);
  await sembrarLote(docs);
  return { inventario: docs.filter(([r]) => r.startsWith("inventario/")).length, vales: docs.filter(([r]) => r.startsWith("vales/")).length };
}

// --- config.js ficticio -------------------------------------------------------------------
/* El js/config.js REAL con firebaseConfig, DEPARTAMENTOS, PERSONAS y colores
   sustituidos, más EMULADORES. Así el resto (estados, montos…) no se desfasa. */
function configFicticio() {
  let c = fs.readFileSync(path.join(RAIZ, "js/config.js"), "utf8");
  const cambiar = (re, nuevo, que) => {
    if (!re.test(c)) throw new Error(`js/config.js cambió: no se encontró ${que}`);
    c = c.replace(re, nuevo);
  };
  cambiar(/export const firebaseConfig = \{[\s\S]*?\n\};/, `export const firebaseConfig = { apiKey: "demo-clave", authDomain: "${PROYECTO}.firebaseapp.com", projectId: "${PROYECTO}", appId: "demo-app" };`, "firebaseConfig");
  cambiar(/export const DEPARTAMENTOS = \[[\s\S]*?\n\];/, `export const DEPARTAMENTOS = ${JSON.stringify(DEPARTAMENTOS)};`, "DEPARTAMENTOS");
  cambiar(/export const PERSONAS = \[[\s\S]*?\n\];/, `export const PERSONAS = ${JSON.stringify(PERSONAS, null, 2)};`, "PERSONAS");
  cambiar(/export const PERSONA_COLORS = \{[\s\S]*?\n\};/, "export const PERSONA_COLORS = {};", "PERSONA_COLORS");
  return `// VISTA PREVIA LOCAL — datos ficticios; generado por herramientas/vista-previa.\n${c}\nexport const EMULADORES = { auth: "${AUTH}", firestore: "${HOST_FS}" };\n`;
}

// --- Servidor web -------------------------------------------------------------------------
const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
function servir(config) {
  const servidor = http.createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
    const ruta = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (ruta === "/js/config.js") {
      res.writeHead(200, { "Content-Type": TIPOS[".js"], "Cache-Control": "no-store" });
      return res.end(config);
    }
    const archivo = path.resolve(RAIZ, "." + (ruta.endsWith("/") ? ruta + "index.html" : ruta));
    const relativo = path.relative(RAIZ, archivo);
    if (relativo.startsWith("..") || relativo.split(path.sep).some((p) => p.startsWith(".")) || !fs.existsSync(archivo) || !fs.statSync(archivo).isFile()) {
      res.writeHead(404); return res.end("No encontrado");
    }
    res.writeHead(200, { "Content-Type": TIPOS[path.extname(archivo)] || "application/octet-stream", "Cache-Control": "no-store" });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(archivo).pipe(res);
  });
  return new Promise((ok) => servidor.listen(P.web, "127.0.0.1", () => ok(servidor)));
}

// --- Órdenes por teclado ----------------------------------------------------------------
function escucharOrdenes() {
  const revocadas = {};
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", async (linea) => {
    const [orden, quien] = linea.trim().toLowerCase().split(/\s+/);
    try {
      if (orden === "revocar" && CUENTAS.some((c) => c.clave === quien)) {
        revocadas[quien] = Math.floor(Date.now() / 1000);
        await aplicarReglas(revocadas);
        console.log(`Sesiones de «${quien}» abiertas hasta ahora revocadas (sesionDesde = ${revocadas[quien]}). Al volver a entrar con la contraseña recupera el acceso.`);
      } else if (orden === "restaurar") {
        for (const k of Object.keys(revocadas)) delete revocadas[k];
        await aplicarReglas();
        console.log("Reglas restauradas (sesionDesde = 0 para ambas cuentas).");
      } else if (orden === "salir") {
        terminar(0);
      } else if (orden) {
        console.log("Órdenes: «revocar uno», «revocar dos», «restaurar», «salir».");
      }
    } catch (e) {
      console.error("No se pudo:", e.message);
    }
  });
}

// --- Principal ------------------------------------------------------------------------------
try {
  console.log("Levantando emuladores locales (proyecto ficticio " + PROYECTO + ")…");
  const tmp = await levantarEmuladores();
  await crearCuentas();
  await aplicarReglas();
  const sembrado = await sembrarDatos();
  await servir(configFicticio());
  console.log(`
Vista previa lista:  http://127.0.0.1:${P.web}
  (abrir con la vista móvil del navegador; todo es local y ficticio)

Cuentas de ejemplo (sólo existen en este emulador):
  1) ${CUENTAS[0].correo}  ·  contraseña: ${CUENTAS[0].contrasena}  ·  sin nombre: verás el paso «¿Con qué nombre…?»
  2) ${CUENTAS[1].correo}  ·  contraseña: ${CUENTAS[1].contrasena}  ·  ya tiene nombre
  El PIN de 4 dígitos lo eliges al entrar. Para simular el segundo teléfono,
  usa otra ventana privada o otro navegador.

Datos sembrados: ${sembrado.inventario} folios de inventario y ${sembrado.vales} vales (todo inventado).
Órdenes: «revocar uno» / «revocar dos» (simula revocar la sesión), «restaurar», «salir».
Bitácoras de los emuladores: ${tmp}
`);
  escucharOrdenes();
} catch (e) {
  console.error("\nNo se pudo iniciar la vista previa:", e.message);
  terminar(1);
}
