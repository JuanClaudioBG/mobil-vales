#!/usr/bin/env node
// ============================================================================
//  Vista previa en el iPhone por HTTPS (red local, datos ficticios)
// ============================================================================
//  Requisito: la vista previa corriendo en esta Mac
//      node herramientas/vista-previa/vista-previa.mjs
//
//  Uso:
//      node herramientas/vista-previa/iphone-https.mjs --iphone <IP del iPhone>
//      (opcional: --ip-mac <IP de la Mac>  --puerto 8443)
//
//  Por qué hace falta: el PIN usa WebCrypto, que Safari sólo da en https (o en
//  localhost). Esta pasarela sirve la vista previa por https en la red local.
//
//  Aislamiento:
//    · Los emuladores y el servidor de la vista previa siguen escuchando SÓLO en
//      127.0.0.1. Lo único expuesto es esta pasarela, en la IP privada de la Mac.
//    · Sólo acepta conexiones de las IP indicadas (el iPhone; con --mac también
//      la propia Mac). Cualquier otra conexión se corta antes del TLS.
//    · Sólo deja pasar la app (GET) y la lista cerrada de llamadas que hace el
//      SDK del cliente a Auth y a Firestore del proyecto demo-. Las rutas de
//      administración de los emuladores (/emulator/…), el resto de la API REST y
//      el token de administrador del emulador («Bearer owner») se rechazan.
//    · Content-Security-Policy: la página no puede conectarse a ningún servicio
//      de Google (ni a producción): sólo a esta pasarela y a las CDN de scripts.
//    · Certificado propio: una autoridad local creada aquí, limitada a la IP de
//      la Mac (nameConstraints), válida 30 días; su clave privada se BORRA en
//      cuanto firma el certificado del servidor, así que no puede firmar nada
//      más. Se instala en el iPhone y se quita al terminar.
//  No usa túneles ni servicios externos.
// ============================================================================
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";

const PROYECTO = "demo-vales-vista-previa"; // el de vista-previa.mjs
const LOCAL = { web: 8780, firestore: 8180, auth: 9199 };
const CARPETA = path.join(os.homedir(), ".vales-vista-previa-https");

function argumento(nombre) {
  const i = process.argv.indexOf(nombre);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const fallar = (m) => { console.error("✖ " + m); process.exit(1); };
const ipv4 = (ip) => /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip || "") && ip.split(".").every((n) => Number(n) <= 255);
const privada = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

// --- Parámetros ----------------------------------------------------------------------
const IPHONE = argumento("--iphone");
if (!ipv4(IPHONE) || !privada(IPHONE)) fallar("Indica la IP privada del iPhone: --iphone 192.168.x.x (Ajustes → Wi-Fi → ⓘ → Dirección IP).");
let IP_MAC = argumento("--ip-mac");
if (!IP_MAC) {
  for (const interfaz of ["en0", "en1"]) {
    try { IP_MAC = execFileSync("ipconfig", ["getifaddr", interfaz], { encoding: "utf8" }).trim(); } catch (_) {}
    if (IP_MAC) break;
  }
}
if (!ipv4(IP_MAC) || !privada(IP_MAC)) fallar(`La IP de la Mac (${IP_MAC || "?"}) no es privada. Esta pasarela sólo funciona en una red local.`);
const PUERTO = Number(argumento("--puerto") || 8443);
const TRAZA = process.env.VALES_PASARELA_TRAZA === "1";
const PERMITIDAS = new Set([IPHONE, ...(process.argv.includes("--mac") ? [IP_MAC] : [])]);

// --- Certificados ------------------------------------------------------------------------
function openssl(args, opciones = {}) {
  return execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"], ...opciones });
}
function certificadosVigentes() {
  const crt = path.join(CARPETA, "servidor.crt");
  if (!fs.existsSync(crt) || !fs.existsSync(path.join(CARPETA, "servidor.key")) || !fs.existsSync(path.join(CARPETA, "autoridad-vista-previa.cer"))) return false;
  try {
    const x = new crypto.X509Certificate(fs.readFileSync(crt));
    const quedan = new Date(x.validTo) - Date.now();
    return x.subjectAltName === `IP Address:${IP_MAC}` && quedan > 24 * 3600_000;
  } catch (_) {
    return false;
  }
}
function crearCertificados() {
  fs.rmSync(CARPETA, { recursive: true, force: true });
  fs.mkdirSync(CARPETA, { mode: 0o700 });
  const f = (n) => path.join(CARPETA, n);
  const sufijo = crypto.randomBytes(3).toString("hex");
  fs.writeFileSync(f("ca.cnf"), `[req]
distinguished_name = dn
prompt = no
[dn]
CN = Vista previa vales (solo ${IP_MAC}) ${sufijo}
O = Vista previa local
[ext]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
nameConstraints = critical, permitted;IP:${IP_MAC}/255.255.255.255
`);
  fs.writeFileSync(f("servidor.cnf"), `[ext]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = IP:${IP_MAC}
authorityKeyIdentifier = keyid
`);
  openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", f("ca.key")]);
  openssl(["req", "-x509", "-new", "-key", f("ca.key"), "-sha256", "-days", "30", "-config", f("ca.cnf"), "-extensions", "ext", "-out", f("autoridad-vista-previa.cer")]);
  openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", f("servidor.key")]);
  openssl(["req", "-new", "-key", f("servidor.key"), "-subj", `/CN=${IP_MAC}`, "-out", f("servidor.csr")]);
  openssl(["x509", "-req", "-in", f("servidor.csr"), "-CA", f("autoridad-vista-previa.cer"), "-CAkey", f("ca.key"), "-CAcreateserial", "-days", "30", "-sha256", "-extfile", f("servidor.cnf"), "-extensions", "ext", "-out", f("servidor.crt")]);
  // La autoridad ya no puede firmar nada más.
  for (const n of ["ca.key", "servidor.csr", "autoridad-vista-previa.srl", "ca.cnf", "servidor.cnf"]) fs.rmSync(f(n), { force: true });
  for (const n of fs.readdirSync(CARPETA)) fs.chmodSync(f(n), 0o600);
}
if (!certificadosVigentes()) crearCertificados();
const CA = path.join(CARPETA, "autoridad-vista-previa.cer");
const huella = new crypto.X509Certificate(fs.readFileSync(CA)).fingerprint256;

// --- Lista cerrada de rutas ---------------------------------------------------------------
const RUTAS = [
  // Authentication (SDK del cliente)
  { metodos: ["POST"], re: /^\/identitytoolkit\.googleapis\.com\/v1\/accounts:(signInWithPassword|lookup|update|sendOobCode)$/, destino: LOCAL.auth },
  { metodos: ["GET"], re: /^\/identitytoolkit\.googleapis\.com\/v2\/recaptchaConfig$/, destino: LOCAL.auth },
  { metodos: ["POST"], re: /^\/securetoken\.googleapis\.com\/v1\/token$/, destino: LOCAL.auth },
  // Firestore (SDK del cliente), sólo el proyecto ficticio
  { metodos: ["POST"], re: new RegExp(`^/v1/projects/${PROYECTO}/databases/\\(default\\)/documents:(commit|batchGet|runQuery|runAggregationQuery|beginTransaction|rollback)$`), destino: LOCAL.firestore },
  { metodos: ["GET", "POST"], re: /^\/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel$/, destino: LOCAL.firestore },
];
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://www.gstatic.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
  "worker-src 'self' blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
  "connect-src 'self' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const rechazos = new Map();
function rechazar(res, codigo, motivo, ruta) {
  const clave = `${codigo} ${motivo}`;
  if (!rechazos.has(clave)) console.log(`  · rechazado (${codigo}, ${motivo}): ${ruta.slice(0, 90)}`);
  rechazos.set(clave, (rechazos.get(clave) || 0) + 1);
  res.writeHead(codigo, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(codigo === 404 ? "No encontrado" : "No permitido");
}

// Cabeceras propias de cada salto (HTTP/2 no admite las de conexión de HTTP/1.1).
const DE_CONEXION = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "http2-settings", "te", "host", "x-forwarded-for"]);
const limpias = (h) => Object.fromEntries(Object.entries(h).filter(([k]) => !k.startsWith(":") && !DE_CONEXION.has(k.toLowerCase())));

function reenviar(req, res, puerto, ruta) {
  const cabeceras = { ...limpias(req.headers), host: `127.0.0.1:${puerto}` };
  const p = http.request({ host: "127.0.0.1", port: puerto, method: req.method, path: req.url, headers: cabeceras }, (r) => {
    const salida = { ...limpias(r.headers), "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (puerto === LOCAL.web) salida["content-security-policy"] = CSP;
    res.writeHead(r.statusCode, salida);
    if (TRAZA && /Listen\/channel/.test(ruta)) {
      // Diagnóstico (VALES_PASARELA_TRAZA=1): tamaño y momento de cada trozo del canal.
      const t0 = Date.now();
      const id = `h${req.httpVersion} ` + (new URL(req.url, "https://x").searchParams.get("TYPE") || req.method) + " " + Math.random().toString(36).slice(2, 6);
      r.on("data", (trozo) => console.log(`  [traza] ${id} +${Date.now() - t0} ms ${trozo.length} B pendientes=${res.writableLength} ${JSON.stringify(trozo.toString("utf8").slice(0, 60))}`));
      const vigia = setInterval(() => { if (r.isPaused() || res.writableLength) console.log(`  [traza] ${id} +${Date.now() - t0} ms EN PAUSA=${r.isPaused()} pendientes=${res.writableLength} B (el navegador no lee)`); }, 2000);
      r.on("close", () => clearInterval(vigia));
      r.on("end", () => console.log(`  [traza] ${id} fin +${Date.now() - t0} ms`));
    }
    r.pipe(res); // el canal de Firestore es un flujo largo: sin búfer
  });
  p.on("error", () => { if (!res.headersSent) rechazar(res, 502, "la vista previa no responde", ruta); else res.end(); });
  req.pipe(p);
}

async function configHttps() {
  const r = await fetch(`http://127.0.0.1:${LOCAL.web}/js/config.js`);
  if (!r.ok) throw new Error(`la vista previa respondió ${r.status} a config.js`);
  const c = await r.text();
  if (!c.includes(PROYECTO) || !/export const EMULADORES = \{[^}]*\};/.test(c)) throw new Error("config.js de la vista previa no es el esperado");
  return c.replace(/export const EMULADORES = \{[^}]*\};/, "export const EMULADORES = { auth: location.origin, firestore: location.host, ssl: true };");
}

// El icono de prueba en la pantalla de inicio se llama «Vales prueba» (y la pestaña
// «PRUEBA · …») para no confundirlo con el de producción, que se llama «Vales».
async function indexPrueba() {
  const r = await fetch(`http://127.0.0.1:${LOCAL.web}/index.html`);
  if (!r.ok) throw new Error(`la vista previa respondió ${r.status} a index.html`);
  const html = await r.text();
  const nombre = /<meta name="apple-mobile-web-app-title" content="[^"]*" \/>/;
  const titulo = /<title>([^<]*)<\/title>/;
  if (!nombre.test(html) || !titulo.test(html)) throw new Error("index.html de la vista previa no es el esperado");
  return html
    .replace(nombre, '<meta name="apple-mobile-web-app-title" content="Vales prueba" />')
    .replace(titulo, "<title>PRUEBA · $1</title>");
}

// HTTP/2 como Firestore en producción (con HTTP/1.1 de respaldo). Por HTTP/1.1, el
// canal de Firestore se atasca en WebKit con respuestas grandes (ver docs/HANDOFF.md).
const servidor = http2.createSecureServer({
  key: fs.readFileSync(path.join(CARPETA, "servidor.key")),
  cert: fs.readFileSync(path.join(CARPETA, "servidor.crt")),
  minVersion: "TLSv1.2",
  allowHTTP1: true,
}, async (req, res) => {
  let ruta;
  try {
    ruta = decodeURIComponent(new URL(req.url, "https://x").pathname);
  } catch (_) {
    return rechazar(res, 400, "ruta inválida", String(req.url));
  }
  if (/^bearer\s+owner\b/i.test(req.headers.authorization || "")) return rechazar(res, 403, "token de administrador del emulador", ruta);
  const api = RUTAS.find((r) => r.re.test(ruta));
  if (api) {
    if (!api.metodos.includes(req.method)) return rechazar(res, 405, "método", ruta);
    return reenviar(req, res, api.destino, ruta);
  }
  if (/^\/(emulator|identitytoolkit|securetoken|v1|v1beta1|google\.)/.test(ruta)) return rechazar(res, 404, "fuera de la lista", ruta);
  if (req.method !== "GET" && req.method !== "HEAD") return rechazar(res, 405, "método", ruta);
  if (ruta === "/js/config.js") {
    try {
      const cuerpo = await configHttps();
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": CSP });
      return res.end(cuerpo);
    } catch (e) {
      return rechazar(res, 502, e.message, ruta);
    }
  }
  if (ruta === "/" || ruta === "/index.html") {
    try {
      const cuerpo = await indexPrueba();
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff" });
      return res.end(req.method === "HEAD" ? undefined : cuerpo);
    } catch (e) {
      return rechazar(res, 502, e.message, ruta);
    }
  }
  return reenviar(req, res, LOCAL.web, ruta);
});
servidor.setTimeout(0); // el canal de Firestore se queda abierto
servidor.on("connection", (socket) => {
  const ip = (socket.remoteAddress || "").replace(/^::ffff:/, "");
  if (!PERMITIDAS.has(ip)) {
    console.log(`  · conexión cortada desde ${ip} (no está en la lista)`);
    socket.destroy();
  }
});

// --- Arranque -------------------------------------------------------------------------------
for (const [nombre, puerto] of Object.entries(LOCAL)) {
  const vivo = await new Promise((ok) => {
    const s = http.get({ host: "127.0.0.1", port: puerto, path: "/", timeout: 2000 }, (r) => { r.resume(); ok(true); });
    s.on("error", () => ok(false));
    s.on("timeout", () => { s.destroy(); ok(false); });
  });
  if (!vivo) fallar(`La vista previa no está corriendo (${nombre}, 127.0.0.1:${puerto}). Arráncala primero: node herramientas/vista-previa/vista-previa.mjs`);
}
await configHttps().catch((e) => fallar(e.message));
await indexPrueba().catch((e) => fallar(e.message));
servidor.listen(PUERTO, IP_MAC, () => {
  console.log(`
Pasarela HTTPS lista:  https://${IP_MAC}:${PUERTO}
  Sólo acepta conexiones de: ${[...PERMITIDAS].join(", ")}
  Datos y cuentas: los de la vista previa (ficticios). Producción: inalcanzable (CSP).

En el iPhone (una sola vez):
  1. Manda a tu iPhone por AirDrop este archivo:
       ${CA}
     (huella SHA-256: ${huella})
  2. Ajustes → «Perfil descargado» → Instalar.
  3. Ajustes → General → Información → Ajustes de confianza de certificados →
     activa «Vista previa vales». Sólo vale para la IP ${IP_MAC} y caduca en 30 días.
  4. En Safari abre https://${IP_MAC}:${PUERTO} — para probar el icono: Compartir →
     «Agregar a pantalla de inicio» (se llama «Vales prueba»).
  Al terminar: Ajustes → General → VPN y gestión de dispositivos → quitar el perfil,
  y borra el icono «Vales prueba» (no el de producción, «Vales»).

Ctrl+C detiene la pasarela (la vista previa sigue).`);
});
const parar = () => { servidor.close(); process.exit(0); };
process.on("SIGINT", parar);
process.on("SIGTERM", parar);
