// ============================================================================
//  Doble de Firebase Authentication para las pruebas de interfaz (Playwright)
// ============================================================================
//  Las pruebas de UI sirven UN módulo falso para todas las URL de gstatic
//  (firebase-app, firebase-firestore y, desde F1, firebase-auth). js/acceso.js
//  importa de ahí las funciones de Auth y connectFirestoreEmulator: este
//  archivo aporta esas exportaciones (AUTH_FALSO, que se concatena al módulo
//  falso de cada prueba) y los scripts que dejan el navegador como lo deja un
//  alta real:
//
//    · sesionAbierta(): cuenta ficticia con sesión guardada, PIN «0000» de este
//      «teléfono» (derivación PBKDF2 real, como la de js/pin-local.js) y, si
//      se pide, la marca de «desbloqueado hace un momento» en esta pestaña.
//
//  La sesión falsa vive en localStorage («__authFalsa») para sobrevivir a las
//  recargas igual que la persistencia de IndexedDB del SDK real. Las cuentas
//  con contraseña para el flujo de entrada van en window.__cuentasFalsas.
//
//  Todo es ficticio: UID, nombres, correos (@ejemplo.invalid) y PIN.
// ============================================================================
const crypto = require('node:crypto');

const OPERADOR = Object.freeze({
  uid: 'uidFicticioOperadorUno0000001',
  nombre: 'Operador de prueba',
  correo: 'operador.uno@ejemplo.invalid',
});
const PIN = '0000';
const ITERACIONES = 310000; // las mismas que js/pin-local.js
const SAL = Buffer.from('sal-ficticia-16b'); // 16 bytes fijos: sólo pruebas

/* Registro tal como lo guarda js/pin-local.js (v1). */
function registroPin(pin = PIN, { fallos = 0, esperaHasta = 0 } = {}) {
  const hash = crypto.pbkdf2Sync(pin, SAL, ITERACIONES, 32, 'sha256');
  return { v: 1, sal: SAL.toString('base64'), hash: hash.toString('base64'), iter: ITERACIONES, fallos, esperaHasta };
}
const REGISTRO_PIN = JSON.stringify(registroPin());

const AUTH_FALSO = `
// --- Firebase Auth falso (tests/apoyo/acceso-falso.cjs) ---
const __oyentesAuth = [];
function __leerUsuario() {
  try {
    const u = JSON.parse(localStorage.getItem('__authFalsa') || 'null');
    if (!u) return null;
    return Object.assign(u, {
      async getIdToken() { window.__tokensRenovados = (window.__tokensRenovados || 0) + 1; return 'token-ficticio'; },
    });
  } catch (_) { return null; }
}
let __usuarioAuth;
function __avisar() { for (const cb of __oyentesAuth) setTimeout(() => cb(__usuarioAuth), 0); }
export const indexedDBLocalPersistence = { tipo: 'indexedDB' }, browserLocalPersistence = { tipo: 'local' };
export function initializeAuth(_app, opciones) { window.__authOpciones = opciones; __usuarioAuth = __leerUsuario(); return { falso: true }; }
export function connectAuthEmulator() { window.__emuladorAuth = true; }
export function connectFirestoreEmulator() { window.__emuladorFirestore = true; }
export function onAuthStateChanged(_auth, cb) {
  __oyentesAuth.push(cb);
  setTimeout(() => cb(__usuarioAuth), window.__retrasoAuth || 0);
  return () => {};
}
export async function signInWithEmailAndPassword(_auth, correo, clave) {
  window.__intentosLogin = (window.__intentosLogin || 0) + 1;
  await new Promise((r) => setTimeout(r, 30));
  const c = (window.__cuentasFalsas || {})[correo];
  if (!c || c.clave !== clave) throw Object.assign(new Error('credenciales'), { code: 'auth/invalid-credential' });
  localStorage.setItem('__authFalsa', JSON.stringify({ uid: c.uid, email: correo, displayName: c.nombre || null }));
  __usuarioAuth = __leerUsuario();
  __avisar();
  return { user: __usuarioAuth };
}
export async function signOut() {
  window.__cierresSesion = (window.__cierresSesion || 0) + 1;
  try { sessionStorage.setItem('__cierresSesion', String(Number(sessionStorage.getItem('__cierresSesion') || 0) + 1)); } catch (_) {}
  localStorage.removeItem('__authFalsa');
  __usuarioAuth = null;
  __avisar();
}
export async function sendPasswordResetEmail(_auth, correo) { (window.__restablecimientos ||= []).push(correo); }
export async function updateProfile(u, datos) {
  Object.assign(u, datos);
  const guardado = JSON.parse(localStorage.getItem('__authFalsa'));
  localStorage.setItem('__authFalsa', JSON.stringify({ ...guardado, ...datos }));
}
`;

/**
 * Script de inicio (addInitScript) que deja la cuenta ficticia con sesión
 * guardada y su PIN en este navegador. Con `desbloqueada` añade la marca de
 * pestaña recién desbloqueada, así que la app entra sin pedir el PIN (como
 * tras una recarga automática por versión nueva). `conPin: false` simula un
 * teléfono con sesión guardada pero sin PIN; `fallos` siembra errores previos.
 */
function sesionAbierta({ operador = OPERADOR, desbloqueada = true, conPin = true, fallos = 0 } = {}) {
  const registro = fallos ? JSON.stringify(registroPin(PIN, { fallos })) : REGISTRO_PIN;
  // Sólo en la PRIMERA carga de la pestaña: tras un cierre de sesión y su
  // recarga, la sesión no debe «reaparecer».
  return `(() => {
    if (sessionStorage.getItem('__sembrado')) return;
    sessionStorage.setItem('__sembrado', '1');
    const op = ${JSON.stringify(operador)};
    localStorage.setItem('__authFalsa', JSON.stringify({ uid: op.uid, email: op.correo, displayName: op.nombre }));
    ${conPin ? `localStorage.setItem('vales_pin_v1:' + op.uid, ${JSON.stringify(registro)});` : ''}
    ${desbloqueada ? "sessionStorage.setItem('vales_desbloqueo', JSON.stringify({ uid: op.uid, actividad: Date.now(), oculto: 0 }));" : ''}
  })();`;
}

module.exports = { OPERADOR, PIN, AUTH_FALSO, registroPin, sesionAbierta };
