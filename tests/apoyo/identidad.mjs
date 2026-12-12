// ============================================================================
//  Identidades FICTICIAS para probar firestore.rules en el emulador
// ============================================================================
//  · Los UID de prueba nunca son los reales: las pruebas cargan en el emulador
//    el texto EXACTO de firestore.rules sustituyendo SÓLO el mapa de
//    operadores() por éste (ver reglasConOperadores).
//  · Los tokens son JWT SIN FIRMA ("alg": "none"). Sólo el emulador los
//    acepta; producción los rechazaría.
// ============================================================================
import fs from "node:fs";

export const OP1 = { uid: "uidFicticioOperadorUno0000001", nombre: "Operador Uno Ficticio" };
export const OP2 = { uid: "uidFicticioOperadorDos0000002", nombre: "Operador Dos Ficticio" };
export const AJENO = { uid: "uidFicticioCuentaAjena000003", nombre: "Cuenta Ajena Ficticia" };

const RE_OPERADORES = /(function operadores\(\) \{\s*return )\{[\s\S]*?\};/;
const RE_ENTRADA = /'([^']+)':\s*(\d+)/g;

/** Mapa uid → sesionDesde tal como está escrito en un texto de reglas. */
export function operadoresDe(texto) {
  const m = texto.match(RE_OPERADORES);
  if (!m) throw new Error("firestore.rules no tiene function operadores() con el formato esperado");
  const cuerpo = m[0].slice(m[1].length);
  return Object.fromEntries([...cuerpo.matchAll(RE_ENTRADA)].map(([, uid, desde]) => [uid, Number(desde)]));
}

/** El mismo texto de reglas con OTRO mapa de operadores (uid → sesionDesde). */
export function reglasConOperadores(texto, mapa) {
  if (!RE_OPERADORES.test(texto)) throw new Error("no se encontró function operadores()");
  const entradas = Object.entries(mapa).map(([uid, desde]) => `        '${uid}': ${desde}`);
  return texto.replace(RE_OPERADORES, `$1{\n${entradas.join(",\n")}\n      };`);
}

export function reglasDePrueba(mapa = { [OP1.uid]: 0, [OP2.uid]: 0 }, archivo = "firestore.rules") {
  return reglasConOperadores(fs.readFileSync(archivo, "utf8"), mapa);
}

/** Carga unas reglas en UN proyecto del emulador (otros proyectos no cambian). */
export async function cargarReglas(host, proyecto, texto) {
  const r = await fetch(`http://${host}/emulator/v1/projects/${proyecto}:securityRules`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: texto }] } }),
  });
  if (!r.ok) throw new Error(`el emulador rechazó las reglas: HTTP ${r.status} ${await r.text()}`);
}

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

/**
 * Token ficticio de Firebase Auth. `proveedor`: password | anonymous | custom…
 * `authTime` en segundos. `nombre: null` = cuenta sin displayName.
 */
export function tokenFicticio({ uid, nombre, proyecto, proveedor = "password", authTime } = {}) {
  const ahora = Math.floor(Date.now() / 1000);
  const payload = {
    iss: `https://securetoken.google.com/${proyecto}`,
    aud: proyecto,
    iat: ahora,
    exp: ahora + 3600,
    auth_time: authTime ?? ahora - 60,
    sub: uid,
    user_id: uid,
    firebase: { sign_in_provider: proveedor, identities: {} },
  };
  if (nombre) payload.name = nombre;
  if (proveedor === "password") payload.email = `${uid.toLowerCase()}@ejemplo.invalid`;
  return `${b64url({ alg: "none", typ: "JWT" })}.${b64url(payload)}.`;
}

export const cabeceraDe = (opciones) => ({ Authorization: `Bearer ${tokenFicticio(opciones)}` });
