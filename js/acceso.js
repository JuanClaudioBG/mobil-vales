// ============================================================================
//  Acceso: cuenta de Firebase (correo y contraseña) + PIN local del teléfono
// ============================================================================
//  QUIÉN puede leer y escribir lo deciden Firebase Authentication y las reglas
//  de Firestore (firestore.rules, operadores()). Este módulo:
//
//   1. Restaura la sesión guardada en el icono (IndexedDB; sin ventanas
//      emergentes ni redirecciones, así que funciona en GitHub Pages y en la
//      app de la pantalla de inicio del iPhone).
//   2. Si no hay sesión: correo y contraseña (alta inicial o recuperación).
//      Después, una sola vez por cuenta, el nombre con el que aparecerá en los
//      registros (displayName → token.name, que las reglas exigen).
//   3. PIN local de 4 dígitos (js/pin-local.js): se crea en cada teléfono tras
//      entrar con la contraseña y se pide al abrir la app, tras 5 min sin uso,
//      al volver de segundo plano después de 60 s y para confirmar anulaciones,
//      aprobaciones e importaciones. Esperas crecientes desde el 5.º error y
//      cierre de sesión al 10.º.
//   4. El bloqueo es una capa ENCIMA de la app: no recarga ni descarta nada.
//      Un guardado en curso sigue y el QR abierto sigue debajo.
//
//  No hay PIN, contraseñas ni correos en el código: el PIN sólo existe como
//  derivación PBKDF2 en el teléfono y las cuentas viven en Firebase.
// ============================================================================
import {
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  connectAuthEmulator,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { connectFirestoreEmulator } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import * as config from "./config.js";
import {
  crearPinLocal,
  esPinValido,
  PIN_DIGITOS,
  INACTIVIDAD_MS,
  SEGUNDO_PLANO_MS,
  MAX_FALLOS,
} from "./pin-local.js";

const MARCA = "vales_desbloqueo"; // sessionStorage: {uid, actividad, oculto}
const AVISO = "vales_aviso_acceso"; // sessionStorage: mensaje para después de recargar
const GUARDAR_ACTIVIDAD_MS = 15_000;
const VIGILANCIA_MS = 10_000;

let auth = null;
let pin = null;
let usuario = null;
let estado = "cargando"; // cargando | login | nombre | crear-pin | pin | dentro | bloqueado
let entrado = false; // alEntrar() ya se llamó en esta carga de la página
let recienAutenticado = false; // la contraseña se escribió en ESTA carga
let ocupado = false; // petición de acceso en vuelo (no recargar encima)
let opciones = { alEntrar() {}, hayTrabajoPendiente: () => false };
let ultimaActividad = Date.now();
let ultimaMarca = 0;
let ocultoDesde = 0;
let reintentoEspera = null;
let actividadHeredada = null; // última actividad REAL de la carga anterior (marca)

const $ = (id) => document.getElementById(id);
const PANELES = ["acceso-cargando", "login-form", "nombre-form", "pin-nuevo-form", "pin-form"];

// --- Almacenamiento de sesión (cada acceso protegido: modos privados lanzan) ---
function leerSesion(clave) {
  try {
    return sessionStorage.getItem(clave);
  } catch (_) {
    return null;
  }
}
function escribirSesion(clave, valor) {
  try {
    if (valor === null) sessionStorage.removeItem(clave);
    else sessionStorage.setItem(clave, valor);
  } catch (_) {
    /* sin almacenamiento: se pedirá el PIN en la próxima carga */
  }
}
function guardarMarca() {
  if (!usuario) return;
  ultimaMarca = Date.now();
  escribirSesion(MARCA, JSON.stringify({ uid: usuario.uid, actividad: ultimaActividad, oculto: ocultoDesde || 0 }));
}
function borrarMarca() {
  escribirSesion(MARCA, null);
}
/* ¿Esta pestaña se desbloqueó hace poco? Sólo así una recarga (p. ej. la
   automática por versión nueva) no vuelve a pedir el PIN. Devuelve la marca
   (con la hora de la última actividad real) o null. */
function marcaVigente(uid) {
  try {
    const m = JSON.parse(leerSesion(MARCA) || "null");
    const ahora = Date.now();
    const valida = Boolean(m) && m.uid === uid &&
      Number.isFinite(m.actividad) && m.actividad <= ahora &&
      ahora - m.actividad < INACTIVIDAD_MS &&
      (!m.oculto || ahora - m.oculto < SEGUNDO_PLANO_MS);
    return valida ? m : null;
  } catch (_) {
    return null;
  }
}

// --- Pantallas ----------------------------------------------------------------
function mostrar(panel, { mensaje = "", foco = null } = {}) {
  for (const id of PANELES) {
    const nodo = $(id);
    if (nodo) nodo.hidden = id !== panel;
  }
  const aviso = $("acceso-mensaje");
  aviso.textContent = mensaje;
  aviso.hidden = !mensaje;
  const pantalla = $("pin-screen");
  pantalla.hidden = false;
  if (entrado) {
    // Bloqueo encima de la app ya cargada: no se oculta ni se descarta nada.
    pantalla.classList.add("pin-screen--bloqueo");
    ponerInert(true);
  }
  if (foco) setTimeout(() => enfocar(foco), 40);
}
/* Foco diferido (deja que la pantalla se pinte), pero sin ROBARLO: si la
   persona ya está escribiendo en otro campo de esta pantalla, se respeta.
   Antes, un foco tardío podía mover lo tecleado al campo del correo. */
function enfocar(id) {
  const nodo = $(id);
  if (!nodo || nodo.closest("[hidden]")) return;
  const activo = document.activeElement;
  const escribiendo = activo && activo !== nodo && /^(INPUT|TEXTAREA)$/.test(activo.tagName) && $("pin-screen").contains(activo);
  if (!escribiendo) nodo.focus();
}
function ponerInert(si) {
  const appScreen = $("app-screen");
  if (!appScreen) return;
  if (si) appScreen.setAttribute("inert", "");
  else appScreen.removeAttribute("inert");
  appScreen.setAttribute("aria-hidden", si ? "true" : "false");
}
function quitarPantalla() {
  const pantalla = $("pin-screen");
  pantalla.hidden = true;
  pantalla.classList.remove("pin-screen--bloqueo");
  ponerInert(false);
  for (const id of ["pin-input", "pin-nuevo", "pin-nuevo-2", "login-password"]) {
    if ($(id)) $(id).value = "";
  }
}
function error(id, texto) {
  const nodo = $(id);
  nodo.textContent = texto || "";
  nodo.hidden = !texto;
}
function pintarOperador() {
  const nombre = (usuario && usuario.displayName) || "";
  for (const nodo of document.querySelectorAll("[data-operador-nombre]")) nodo.textContent = nombre || "—";
  const correo = $("sesion-correo");
  if (correo) correo.textContent = (usuario && usuario.email) || "";
}

function mostrarLogin(mensaje = "") {
  estado = "login";
  error("login-error", "");
  mostrar("login-form", { mensaje, foco: $("login-email").value ? "login-password" : "login-email" });
}
function mostrarNombre() {
  estado = "nombre";
  error("nombre-error", "");
  mostrar("nombre-form", { foco: "nombre-input" });
}
function mostrarCrearPin() {
  estado = "crear-pin";
  error("pin-nuevo-error", "");
  mostrar("pin-nuevo-form", { foco: "pin-nuevo" });
}
function mostrarPin(mensaje = "") {
  estado = entrado ? "bloqueado" : "pin";
  $("pin-saludo").textContent = usuario && usuario.displayName ? `Hola, ${usuario.displayName}` : "Hola";
  error("pin-error", "");
  mostrar("pin-form", { mensaje, foco: "pin-input" });
  aplicarEsperaPendiente();
}

// --- Flujo ------------------------------------------------------------------------
function siguientePaso() {
  if (!usuario) return mostrarLogin();
  if (!usuario.displayName) return mostrarNombre();
  if (!pin.tienePin(usuario.uid)) {
    // Sólo se crea un PIN justo después de escribir la contraseña.
    if (recienAutenticado) return mostrarCrearPin();
    return cerrarSesionPorSeguridad("Por seguridad, vuelve a entrar con tu correo y contraseña.", { borrarPin: false });
  }
  entrar();
}

function entrar() {
  estado = "dentro";
  // Recargar NO cuenta como uso: si se entra por la marca, la inactividad se
  // sigue contando desde la última actividad real de la carga anterior.
  ultimaActividad = actividadHeredada ?? Date.now();
  actividadHeredada = null;
  guardarMarca();
  quitarPantalla();
  pintarOperador();
  if (!entrado) {
    entrado = true;
    $("app-screen").hidden = false;
    iniciarVigilancia();
    opciones.alEntrar(operadorActual());
  }
}

/* Bloquea encima de la app (inactividad, segundo plano o botón 🔒). */
export function bloquearAhora() {
  if (!entrado || estado !== "dentro") return;
  borrarMarca();
  mostrarPin();
}

async function alCambiarUsuario(u) {
  if (!u) {
    usuario = null;
    if (entrado) {
      // La sesión se cerró con la app abierta (otra pestaña, revocación):
      // se recarga para no dejar datos en pantalla.
      window.location.reload();
      return;
    }
    const aviso = leerSesion(AVISO) || "";
    escribirSesion(AVISO, null);
    mostrarLogin(aviso);
    return;
  }
  usuario = u;
  if (entrado || estado === "nombre" || estado === "crear-pin") return; // renovación de token
  const marca = recienAutenticado ? null : marcaVigente(u.uid);
  if (recienAutenticado || marca) {
    actividadHeredada = marca ? marca.actividad : null;
    siguientePaso();
    return;
  }
  if (!pin.tienePin(u.uid)) {
    // Sesión guardada pero sin PIN en este teléfono (almacenamiento borrado a
    // medias, o alta sin terminar): no se crea un PIN sin la contraseña.
    cerrarSesionPorSeguridad("Por seguridad, vuelve a entrar con tu correo y contraseña.", { borrarPin: false });
    return;
  }
  mostrarPin();
}

async function cerrarSesionPorSeguridad(mensaje, { borrarPin = true } = {}) {
  if (usuario && borrarPin) pin.borrar(usuario.uid);
  borrarMarca();
  escribirSesion(AVISO, mensaje);
  recienAutenticado = false;
  try {
    await signOut(auth);
  } catch (_) {
    /* sin red: la sesión local se borra igual */
  }
  if (entrado) window.location.reload();
}

/** Cierre de sesión pedido por la persona (Admin → «Cerrar sesión»). */
export async function cerrarSesion() {
  const pendiente = opciones.hayTrabajoPendiente();
  const ok = window.confirm(
    (pendiente ? "Hay un registro a medias y se perderá. " : "") +
      "¿Cerrar la sesión en este teléfono? Para volver a entrar necesitarás tu correo y tu contraseña, y crear el PIN otra vez."
  );
  if (!ok) return;
  await cerrarSesionPorSeguridad("Sesión cerrada en este teléfono.");
}

/* Las reglas rechazaron una LECTURA: la cuenta no está autorizada o su sesión
   se revocó (sesionDesde). Se cierra la sesión SIN borrar el PIN: al volver a
   entrar con la contraseña la persona sigue con el suyo. */
export function accesoRechazado() {
  if (!entrado) return;
  cerrarSesionPorSeguridad(
    "Esta sesión ya no tiene acceso. Vuelve a entrar con tu correo y contraseña; " +
      "si el problema sigue, la cuenta no está autorizada.",
    { borrarPin: false }
  );
}

export function operadorActual() {
  if (!usuario || !usuario.displayName) return null;
  return { uid: usuario.uid, nombre: usuario.displayName };
}

/** ¿Hay una petición de acceso en vuelo o algo tecleado en sus formularios? */
export function accesoOcupado() {
  if (ocupado) return true;
  return ["login-email", "login-password", "nombre-input", "pin-nuevo", "pin-nuevo-2"].some(
    (id) => $(id) && !$(id).closest("[hidden]") && $(id).value
  ) && estado !== "dentro";
}

// --- PIN: verificación compartida por el desbloqueo y la confirmación ----------
function textoEspera(ms) {
  const s = Math.ceil(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.ceil(s / 60)} min`;
}
/**
 * Comprueba el PIN de la cuenta abierta. Devuelve { ok, mensaje }.
 * Al 10.º error cierra la sesión (recarga la página).
 */
export async function verificarPinLocal(valor) {
  if (!usuario) return { ok: false, mensaje: "No hay sesión abierta." };
  let r;
  try {
    r = await pin.verificar(usuario.uid, String(valor || "").trim());
  } catch (err) {
    // Sin poder anotar el intento no se comprueba nada (nunca se abre «a ciegas»).
    console.error("[acceso] no se pudo comprobar el PIN:", err && err.name);
    return { ok: false, mensaje: "No se pudo comprobar el PIN en este teléfono. Cierra la app y vuelve a abrirla." };
  }
  switch (r.resultado) {
    case "ok":
      ultimaActividad = Date.now();
      return { ok: true, mensaje: "" };
    case "espera":
      return { ok: false, mensaje: `Demasiados intentos. Espera ${textoEspera(r.esperaMs)} para volver a intentarlo.`, esperaMs: r.esperaMs };
    case "incorrecto": {
      const quedan = MAX_FALLOS - r.fallos;
      let m = "PIN incorrecto.";
      if (r.esperaMs) m += ` Espera ${textoEspera(r.esperaMs)} para volver a intentarlo.`;
      if (r.fallos >= 5) m += ` ${quedan === 1 ? "Queda 1 intento" : `Quedan ${quedan} intentos`} antes de cerrar la sesión.`;
      return { ok: false, mensaje: m, esperaMs: r.esperaMs };
    }
    case "cerrar-sesion":
    case "sin-pin":
    default:
      await cerrarSesionPorSeguridad("Demasiados intentos con el PIN. Vuelve a entrar con tu correo y contraseña.");
      return { ok: false, mensaje: "Sesión cerrada por seguridad." };
  }
}

/* Bloquea el campo mientras dure la espera. `mensaje`: el del error que la
   provocó (conserva «Quedan N intentos»); sin él, el aviso genérico. */
function aplicarEsperaPendiente(mensaje = "") {
  if (!usuario) return;
  const ms = pin.esperaRestante(usuario.uid);
  const boton = $("pin-entrar");
  const input = $("pin-input");
  clearTimeout(reintentoEspera);
  if (ms > 0) {
    boton.disabled = true;
    input.disabled = true;
    error("pin-error", mensaje || `Demasiados intentos. Espera ${textoEspera(ms)} para volver a intentarlo.`);
    reintentoEspera = setTimeout(() => {
      boton.disabled = false;
      input.disabled = false;
      error("pin-error", "");
      input.focus();
    }, ms + 50);
  } else {
    boton.disabled = false;
    input.disabled = false;
  }
}

// --- Inactividad y segundo plano ---------------------------------------------------
function registrarActividad() {
  if (estado !== "dentro") return;
  ultimaActividad = Date.now();
  if (ultimaActividad - ultimaMarca > GUARDAR_ACTIVIDAD_MS) guardarMarca();
}
function comprobarInactividad() {
  if (estado === "dentro" && Date.now() - ultimaActividad >= INACTIVIDAD_MS) bloquearAhora();
}
function alOcultar() {
  // Se conserva la PRIMERA hora en que se ocultó: un pagehide posterior (iOS
  // descarta la página tras un rato en segundo plano) no debe «rejuvenecerla»,
  // o al recargar parecería que estuvo fuera menos de 60 s.
  if (!ocultoDesde) ocultoDesde = Date.now();
  if (entrado) document.body.classList.add("privacidad");
  if (estado === "dentro") guardarMarca();
}
function alVolver() {
  const fuera = ocultoDesde ? Date.now() - ocultoDesde : 0;
  ocultoDesde = 0;
  if (estado === "dentro" && fuera >= SEGUNDO_PLANO_MS) bloquearAhora();
  else comprobarInactividad();
  if (estado === "dentro") guardarMarca();
  document.body.classList.remove("privacidad");
}
function iniciarVigilancia() {
  for (const tipo of ["pointerdown", "keydown", "input", "touchstart", "wheel"]) {
    document.addEventListener(tipo, registrarActividad, { capture: true, passive: true });
  }
  window.addEventListener("scroll", registrarActividad, { passive: true });
  setInterval(comprobarInactividad, VIGILANCIA_MS);
  document.addEventListener("visibilitychange", () => (document.hidden ? alOcultar() : alVolver()));
  window.addEventListener("pagehide", alOcultar);
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) alVolver();
  });
}

// --- Formularios -------------------------------------------------------------------
function mensajeAuth(err) {
  const c = (err && err.code) || "";
  if (["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email", "auth/invalid-login-credentials"].includes(c)) {
    return "Correo o contraseña incorrectos.";
  }
  if (c === "auth/too-many-requests") return "Demasiados intentos. Espera unos minutos o restablece tu contraseña.";
  if (c === "auth/user-disabled") return "Esta cuenta está desactivada.";
  if (c === "auth/network-request-failed") return "Sin conexión. Revisa tu internet e inténtalo de nuevo.";
  return `No se pudo completar (${c || "error desconocido"}). Inténtalo de nuevo.`;
}

function conectarFormularios() {
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (ocupado) return;
    const correo = $("login-email").value.trim();
    const clave = $("login-password").value;
    if (!correo || !clave) return error("login-error", "Escribe tu correo y tu contraseña.");
    ocupado = true;
    $("login-entrar").disabled = true;
    error("login-error", "");
    recienAutenticado = true;
    try {
      await signInWithEmailAndPassword(auth, correo, clave);
      $("login-password").value = "";
      // onAuthStateChanged continúa (nombre → PIN → app).
    } catch (err) {
      recienAutenticado = false;
      error("login-error", mensajeAuth(err));
      $("login-password").value = "";
      $("login-password").focus();
    } finally {
      ocupado = false;
      $("login-entrar").disabled = false;
    }
  });

  $("login-olvide").addEventListener("click", async () => {
    const correo = $("login-email").value.trim();
    if (!correo) {
      error("login-error", "Escribe tu correo arriba y vuelve a tocar «¿Olvidaste tu contraseña?».");
      $("login-email").focus();
      return;
    }
    ocupado = true;
    try {
      await sendPasswordResetEmail(auth, correo);
      error("login-error", "");
      const aviso = $("acceso-mensaje");
      aviso.textContent = "Si ese correo tiene cuenta, te llegará un enlace para crear una contraseña nueva. Revisa también el correo no deseado.";
      aviso.hidden = false;
    } catch (err) {
      error("login-error", err && err.code === "auth/invalid-email" ? "Revisa el correo." : mensajeAuth(err));
    } finally {
      ocupado = false;
    }
  });

  $("nombre-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (ocupado || !usuario) return;
    const nombre = $("nombre-input").value.trim().replace(/\s+/g, " ");
    if (nombre.length < 2 || nombre.length > 60) return error("nombre-error", "Escribe tu nombre (de 2 a 60 caracteres).");
    ocupado = true;
    $("nombre-guardar").disabled = true;
    try {
      await updateProfile(usuario, { displayName: nombre });
      // Token nuevo: las reglas leen el nombre de token.name.
      await usuario.getIdToken(true);
      $("nombre-input").value = "";
      siguientePaso();
    } catch (err) {
      error("nombre-error", mensajeAuth(err));
    } finally {
      ocupado = false;
      $("nombre-guardar").disabled = false;
    }
  });

  $("pin-nuevo-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (ocupado || !usuario) return;
    const a = $("pin-nuevo").value.trim();
    const b = $("pin-nuevo-2").value.trim();
    if (!esPinValido(a)) return error("pin-nuevo-error", `El PIN debe tener ${PIN_DIGITOS} dígitos.`);
    if (a !== b) {
      $("pin-nuevo-2").value = "";
      $("pin-nuevo-2").focus();
      return error("pin-nuevo-error", "Los dos PIN no coinciden.");
    }
    ocupado = true;
    try {
      await pin.guardar(usuario.uid, a);
      recienAutenticado = false;
      entrar();
    } catch (err) {
      error("pin-nuevo-error", (err && err.message) || "No se pudo guardar el PIN en este teléfono.");
    } finally {
      ocupado = false;
    }
  });

  const enviarPin = async () => {
    if (ocupado || !usuario) return;
    const valor = $("pin-input").value.trim();
    if (!valor) return;
    ocupado = true;
    $("pin-entrar").disabled = true;
    try {
      const r = await verificarPinLocal(valor);
      if (r.ok) {
        if (entrado) {
          estado = "dentro";
          guardarMarca();
          quitarPantalla();
        } else {
          siguientePaso();
        }
        return;
      }
      $("pin-input").value = "";
      error("pin-error", r.mensaje);
      if (r.esperaMs) aplicarEsperaPendiente(r.mensaje);
      else $("pin-input").focus();
    } finally {
      ocupado = false;
      if (!pin.esperaRestante(usuario ? usuario.uid : "")) $("pin-entrar").disabled = false;
    }
  };
  $("pin-form").addEventListener("submit", (e) => {
    e.preventDefault();
    enviarPin();
  });
  // Al completar los 4 dígitos entra sin tener que tocar «Entrar».
  $("pin-input").addEventListener("input", () => {
    if ($("pin-input").value.trim().length === PIN_DIGITOS) enviarPin();
  });

  $("pin-olvide").addEventListener("click", async () => {
    const pendiente = opciones.hayTrabajoPendiente();
    const ok = window.confirm(
      (pendiente ? "Hay un registro a medias y se perderá. " : "") +
        "Para crear un PIN nuevo tendrás que entrar con tu correo y contraseña. ¿Continuar?"
    );
    if (ok) await cerrarSesionPorSeguridad("Entra con tu correo y contraseña para crear un PIN nuevo.");
  });

  const bloquear = $("btn-bloquear");
  if (bloquear) bloquear.addEventListener("click", bloquearAhora);
  const salir = $("btn-cerrar-sesion");
  if (salir) salir.addEventListener("click", cerrarSesion);
}

/* localStorage utilizable. Con cookies bloqueadas o ciertos modos privados el
   simple acceso LANZA; sin él no hay dónde guardar el PIN, así que no se entra
   (nunca se entra sin PIN). */
function almacenLocal() {
  try {
    const almacen = window.localStorage;
    const prueba = "vales_prueba_almacen";
    almacen.setItem(prueba, "1");
    almacen.removeItem(prueba);
    return almacen;
  } catch (_) {
    return null;
  }
}

/**
 * Punto de entrada. `alEntrar(operador)` se llama UNA vez por carga, cuando hay
 * cuenta, nombre y PIN (o la contraseña recién escrita). Antes de eso la app
 * no debe leer nada de Firestore.
 */
export function iniciarAcceso({ app, db, alEntrar, hayTrabajoPendiente }) {
  opciones = { alEntrar, hayTrabajoPendiente: hayTrabajoPendiente || (() => false) };
  const faltan = ["pin-screen", "acceso-mensaje", ...PANELES, "login-email", "login-password", "pin-input"].filter((id) => !$(id));
  if (faltan.length) {
    // index.html antiguo en caché con este módulo nuevo: no se puede entrar.
    document.body.textContent = "Hay una versión nueva de la app. Ciérrala y vuelve a abrirla.";
    throw new Error(`[acceso] faltan elementos en index.html: ${faltan.join(", ")}`);
  }
  const almacen = almacenLocal();
  if (!almacen) {
    mostrar(null, {
      mensaje:
        "Este navegador no deja guardar datos (modo privado o cookies bloqueadas), " +
        "así que no puede proteger la app con tu PIN. Ábrela desde el icono de la " +
        "pantalla de inicio o desde Safari sin modo privado.",
    });
    return;
  }
  pin = crearPinLocal({ almacen });
  conectarFormularios();
  mostrar("acceso-cargando");

  // Sin popupRedirectResolver: nada de iframes ni ventanas emergentes.
  auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
  const emu = config.EMULADORES;
  if (emu) {
    // Sólo en pruebas y en la vista previa local (config.js de producción no lo define).
    connectAuthEmulator(auth, emu.auth, { disableWarnings: true });
    if (!emu.ssl) {
      // Con ssl, app.js ya dirigió Firestore a la pasarela https (vista previa en el iPhone).
      const [host, puerto] = emu.firestore.split(":");
      connectFirestoreEmulator(db, host, Number(puerto));
    }
  }
  onAuthStateChanged(auth, (u) => {
    alCambiarUsuario(u).catch((err) => console.error("[acceso]", err));
  });
}
