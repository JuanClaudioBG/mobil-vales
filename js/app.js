// ============================================================================
//  App de registro de vales de gasolina  —  lógica principal
// ============================================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  initializeFirestore,
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  serverTimestamp,
  writeBatch,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

import {
  firebaseConfig,
  CATEGORIAS,
  MONTOS,
  INVENTARIO_MONTOS,
  PERSONAS,
  DEPARTAMENTOS,
} from "./config.js";
// Todo el módulo, para leer EMULADORES sin exigirlo: config.js de producción no lo define.
import * as configuracion from "./config.js";
import {
  money,
  escapeHtml,
  todayInput,
  toValidDate,
  valeDate,
  withRetry,
  withTimeout,
  folioDe,
  coincideBusqueda,
  mensajeError,
} from "./utils.js";
import {
  EMPTY_FILTERS,
  monthRange,
  rangeMonthKey,
  filterDashboardVales,
  calculateDashboardMetrics,
  aggregateTopRequesters,
  requesterDetailRows,
  chartMonths,
  monthInPeriod,
  aggregateMonthlySeries,
  orderChartRequesters,
  assignRequesterColors,
  filterScopeLabel,
  topHiddenSummary,
  compareWithPrevious,
  stretchCutoff,
  comparableRange,
  operationPulse,
  weeklySpend,
  weeklyReading,
  isoDay,
} from "./dashboard-data.js";
import {
  initInventario,
  ensurePool,
  renderInventarioAdmin,
  montoRequiereInventario,
  inventarioIlegible,
  inventarioEnUso,
  stockDisponible,
  stockConsultado,
  reservarFolios,
  inventarioDocRef,
  camposAsignacion,
  camposDevolucion,
  asignacionDeFolio,
  qrImagenDeFolio,
  refrescarInventario,
  refrescarExistencias,
  marcarAsignadosLocal,
  formatFolio,
} from "./inventario.js";
import {
  iniciarAcceso,
  operadorActual,
  verificarPinLocal,
  accesoRechazado,
  accesoOcupado,
} from "./acceso.js";
import { ESPACIOS, espacioDeUrl, urlDeEspacio } from "./espacio.js";

// --- Inicialización de Firebase --------------------------------------------
const app = initializeApp(firebaseConfig);

/* initializeFirestore(…) en vez de getFirestore(app) por una sola opción:
   experimentalForceLongPolling.

   Por defecto el SDK habla con Firestore por un stream (WebChannel). En Safari
   de iPhone ese stream se abre y se queda A MEDIAS: no da error, simplemente no
   llegan datos, y la lectura agotaba el tiempo de espera.

   Antes se usaba experimentalAutoDetectLongPolling, que sólo decide al ABRIR el
   stream. Medido en WebKit (dic 2026): el stream abre bien y los mensajes
   pequeños (recuentos, «target añadido») llegan, pero se atasca con los
   documentos grandes —cada folio lleva su QR, ~18 KB—: WebKit deja de leer y
   la consulta de existencias falla a los 24 s. Por HTTP/1.1, 0 de 6; por
   HTTP/2, 2 de 5. Con long polling forzado (cada respuesta se cierra al llegar
   los datos), 9 de 9; Chromium funcionaba con ambos. Es el caso que Firebase
   documenta para esta opción («buffer traffic indefinitely»), a cambio de algo
   más de latencia: aceptable para lecturas puntuales como las de esta app.

   Tiene que ser lo PRIMERO que se hace con Firestore: llamarlo después de la
   primera lectura lanzaría una excepción. */
const emuladores = configuracion.EMULADORES; // sólo pruebas y vista previa local
const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
  // Vista previa en el iPhone por HTTPS: Firestore (emulador) detrás de la misma
  // pasarela https. connectFirestoreEmulator() de esta versión sólo habla http.
  ...(emuladores && emuladores.ssl ? { host: emuladores.firestore, ssl: true } : {}),
});

// --- Espacio activo (js/espacio.js) -----------------------------------------
// Nada se lee hasta elegirlo: con ?espacio= en la URL se activa al cargar; sin
// él, el selector aparece después del PIN (D9). Las rutas salen SIEMPRE de
// ESPACIOS: collection(db, ...ruta) / doc(db, ...ruta, id).
let ESP = null;
let rutaVales = null;
let valesRef = null;
function activarEspacio(id) {
  ESP = ESPACIOS[id];
  rutaVales = ESP.rutas.vales;
  valesRef = collection(db, ...rutaVales);
  document.documentElement.dataset.espacio = ESP.id;
  document.title = ESP.titulo;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", ESP.colorTema);
  const chip = document.querySelector("#btn-espacio");
  if (chip) {
    chip.querySelector(".chip-espacio-nombre").textContent = ESP.nombre;
    chip.hidden = false;
    chip.setAttribute("aria-label", `Inventario ${ESP.nombre}. Cambiar de inventario`);
  }
}
const espacioInicial = espacioDeUrl(window.location.href);
if (espacioInicial) activarEspacio(espacioInicial);

// --- Referencias al DOM -----------------------------------------------------
const $ = (sel) => document.querySelector(sel);

// Pantallas de cuenta y PIN: las gestiona js/acceso.js.
const valeForm = $("#vale-form");
const btnRegistrar = $("#btn-registrar");
const formError = $("#form-error");
// Aviso de guardado incierto (tiempo agotado con el commit aún en curso).
const avisoIncierto = $("#guardado-incierto");
const avisoInciertoMsg = $("#guardado-incierto-msg");
const btnComprobarGuardado = $("#btn-comprobar-guardado");
// Modales de F2 (alta de persona en Personal, vista previa de importación).
const benModal = $("#ben-modal");
const impModal = $("#imp-modal");
const tbody = $("#vales-body");
const emptyState = $("#empty-state");
const totalEl = $("#total-monto");
const countEl = $("#total-count");
const filtroCategoria = $("#filtro-categoria");
const filtroMes = $("#filtro-mes");
const filtroNombre = $("#filtro-nombre");
const filtroAnulados = $("#filtro-anulados");
const totalAnuladosEl = $("#total-anulados");
const appError = $("#app-error");
const loadingEl = $("#loading");
const refreshBtn = $("#btn-actualizar");
const dashRefreshBtn = $("#btn-dash-actualizar");
// Botones «↻ Actualizar» que recargan los vales desde Firestore (Historial y
// Dashboard). Se deshabilitan en bloque mientras dura la lectura.
const refreshButtons = [refreshBtn, dashRefreshBtn].filter(Boolean);
const updateBanner = $("#update-banner");
// Aviso de avance de la importación de PDF: mientras esté visible hay una
// importación en curso y no se debe recargar.
const invProgress = $("#inv-progress");

// Formulario: persona / categoría automática / fecha del vale
const personaSelect = $("#persona");
const personaCampo = $("#persona-campo");
// Personal: bloque «Beneficiario … Cambiar ›» y su hoja de elección.
const beneficiarioEl = $("#beneficiario");
const beneficiarioNombre = $("#beneficiario-nombre");
const beneficiarioCategoria = $("#beneficiario-categoria");
const btnBeneficiarioCambiar = $("#beneficiario-cambiar");
const benSheet = $("#ben-sheet");
const benSheetLista = $("#ben-sheet-lista");
const notasInput = $("#notas");
const catAuto = $("#cat-auto");
const fechaValeInput = $("#fecha-vale");
const fechaAnteriorToggle = $("#fecha-anterior-toggle");
const fechaValeWrap = $("#fecha-vale-wrap");
const fechaField = $("#fecha-field");
const fechaSwitchLabel = $("#fecha-switch-label");

// Confirmación / toast
const toastEl = $("#toast");
const confirmModal = $("#confirm-modal");
const cPersona = $("#c-persona");
const cPersonaEtiqueta = confirmModal.querySelector(".confirm-persona dt");
const cCategoria = $("#c-categoria");
const cVales = $("#c-vales");
const cFolios = $("#c-folios");
const cFoliosRow = $("#c-folios-row");
const cTotal = $("#c-total");
const cFecha = $("#c-fecha");
const cRegistrado = $("#c-registrado");
const cVehiculo = $("#c-vehiculo");
const cVehiculoRow = $("#c-vehiculo-row");
const vehiculoCampo = $("#vehiculo-campo");
const vehiculoSelect = $("#vehiculo");
const btnCancelar = $("#btn-cancelar");
const btnConfirmar = $("#btn-confirmar");

// Modal de confirmación con el PIN local (anular, aprobar, importar)
const adminPinModal = $("#admin-pin-modal");
const adminPinAction = $("#admin-pin-action");
const adminPinInput = $("#admin-pin-input");
const adminPinError = $("#admin-pin-error");
const adminPinOk = $("#admin-pin-ok");
const adminPinCancel = $("#admin-pin-cancel");

// Modal de QR del vale
const qrModal = $("#qr-modal");
const qrProgress = $("#qr-progress");
const qrBody = $("#qr-body");
const qrNombre = $("#qr-nombre");
const qrCategoria = $("#qr-categoria");
const qrMonto = $("#qr-monto");
const qrFecha = $("#qr-fecha");
const qrCanvas = $("#qr-canvas");
const qrCodeText = $("#qr-code");
const qrVence = $("#qr-vence");
const qrAnulado = $("#qr-anulado");
const qrHint = $("#qr-hint");
const qrShareActions = $("#qr-share-actions");
const qrDownload = $("#qr-download");
const qrShare = $("#qr-share");
const qrDone = $("#qr-done");
const qrPrev = $("#qr-prev");
const qrNext = $("#qr-next");


// Navegación por pestañas
const tabButtons = document.querySelectorAll(".tab");
const views = {
  registro: $("#view-registro"),
  dashboard: $("#view-dashboard"),
  admin: $("#view-admin"),
  inventario: $("#view-inventario"),
};

// Dashboard
const dashMes = $("#dash-mes");
const dashFrom = $("#dash-from");
const dashTo = $("#dash-to");
const dashPersona = $("#dash-persona");
const dashTipo = $("#dash-tipo");
const dashChips = $("#dash-chips");
const dashClear = $("#dash-clear");
const dashScope = $("#dash-scope");
const dashCount = $("#dash-count");
const dashTotal = $("#dash-total");
const dashTrend = $("#dash-trend");
const dashPulso = $("#dash-pulso");
const dashPulsoSub = $("#dash-pulso-sub");
const dashPulsoBody = $("#dash-pulso-body");
const dashEmp = $("#dash-emp");
const dashFam = $("#dash-fam");
const dashSoc = $("#dash-soc");
const dashSocCard = $("#dash-soc-card");
const dashTit = $("#dash-tit");
const dashTitCard = $("#dash-tit-card");
const dashTop = $("#dash-top");
const dashTopEmpty = $("#dash-top-empty");
const dashVerTodos = $("#dash-vertodos");
const dashDetailEl = $("#dash-detail");
const dashDetailBackdrop = $("#dash-detail-backdrop");
const dashDetailClose = $("#dash-detail-close");
const dashDetailName = $("#dash-detail-name");
const dashDetailScroll = $("#dash-detail-scroll");
const dashDetailMeta = $("#dash-detail-meta");
const dashDetailSummary = $("#dash-detail-summary");
const dashDetailTotal = $("#dash-detail-total");
const dashDetailCount = $("#dash-detail-count");
const dashDetailCountLabel = $("#dash-detail-count-label");
const dashDetailTools = $("#dash-detail-tools");
const dashDetailQ = $("#dash-detail-q");
const dashDetailQStatus = $("#dash-detail-q-status");
const dashDetailDays = $("#dash-detail-days");
const dashDetailWeeks = $("#dash-detail-weeks");
const dashDetailWeeksBars = $("#dash-detail-weeks-bars");
const dashDetailWeeksRead = $("#dash-detail-weeks-read");
const dashDetailEmpty = $("#dash-detail-empty");
const dashChartCanvas = $("#dash-chart");
const dashChartWrap = $("#dash-chart-wrap");
const dashChartHint = $("#dash-chart-hint");
const dashChartEmpty = $("#dash-chart-empty");
const dashLegend = $("#dash-legend");
const dashDesglose = $("#dash-desglose");
const dashDesgloseTitle = $("#dash-desglose-title");
const dashDesgloseList = $("#dash-desglose-list");
const dashDesgloseEmpty = $("#dash-desglose-empty");

// Admin
const adminBody = $("#admin-body");
const adminEmpty = $("#admin-empty");
const btnExcel = $("#btn-excel");
const adminValesBody = $("#admin-vales-body");
const adminValesEmpty = $("#admin-vales-empty");
const adminBuscar = $("#admin-buscar");

// Carrito de montos (multi-vale)
const denomsEl = $("#denoms");
const carritoResumen = $("#carrito-resumen");
const carritoLista = $("#carrito-lista");
const carritoTotalEl = $("#carrito-total");
const carritoCountEl = $("#carrito-count");
const btnLimpiar = $("#btn-limpiar");

let allVales = [];
// Número de la última llamada a loadVales(). Sólo esa puede asignar allVales,
// pintar y rehabilitar los botones (ver loadVales). Se declara AQUÍ y no junto
// a la función: unlock() llama a loadVales() al evaluar el módulo, antes de
// llegar a esas líneas, y un `let` declarado allí estaría en su zona muerta.
let solicitudVales = 0;
const carrito = new Map(); // monto -> cantidad

const MAX_VALES = 20; // tope de vales por registro
let pendingSave = null; // payload en espera de confirmación
let saving = false; // evita doble envío
// Consulta de inventario en curso tras pulsar «Registrar vales». Es el candado
// contra el doble toque: mientras valga true no se lanza otra consulta ni se
// abre una segunda confirmación.
let revisando = false;
// Incluye anulaciones y commits que siguen pendientes después del timeout.
// La autoactualización debe esperar su resolución real, sin reintentarlos.
let commitsEnCurso = 0;
/* Registro cuyo commit agotó el tiempo pero SIGUE en curso:
   { batchId, valeIds, items, base, savedVales, asignados }.
   Mientras exista, «Registrar» queda bloqueado: volver a registrar reservaría
   OTROS folios y, si el primer lote llega tarde, se consumirían de más. Sólo
   lo libera el desenlace real del commit o una lectura del servidor que
   confirme el vale. Vive en memoria; nunca se reintenta la escritura. */
let registroIncierto = null;

// Búsqueda rápida persona -> categoría (la llena poblarPersonas() según el
// espacio). nombresCatalogo: orden estable de colores del Dashboard.
let personaPorNombre = new Map();
let nombresCatalogo = PERSONAS.map((p) => p.nombre);

// --- Mostrar/ocultar un error visible en la interfaz -----------------------
function showAppError(msg) {
  if (loadingEl) loadingEl.hidden = true;
  appError.textContent = msg;
  appError.hidden = false;
  console.error("[vales] " + msg);
}
function clearAppError() {
  appError.hidden = true;
}

// --- Aviso de conexión lenta (mientras se reintenta) ----------------------
// Reutiliza la caja neutra de "Conectando con la base de datos…": es un aviso
// informativo, NO el error rojo. El error sólo aparece si el reintento falla.
const LOADING_TEXTO = loadingEl ? loadingEl.textContent : "";

function showSlowNotice() {
  if (!loadingEl) return;
  loadingEl.textContent = "Conexión lenta, reintentando…";
  loadingEl.classList.add("loading--slow");
  loadingEl.hidden = false;
}

function hideSlowNotice() {
  if (!loadingEl) return;
  loadingEl.classList.remove("loading--slow");
  loadingEl.textContent = LOADING_TEXTO;
}

// --- Detección de nuevas versiones y recarga automática --------------------
// Al detectar un despliegue nuevo la app se recarga sola, pero NUNCA encima de
// un registro a medias: primero comprueba que no haya nada que perder. Si lo
// hay, muestra un aviso informativo y espera, reintentando cada pocos segundos
// hasta que el usuario termina; entonces recarga sin preguntar.
const VERSION_POLL_MS = 60_000;
const SAFETY_POLL_MS = 2_000;
// Chrome (y otros) frenan los setInterval de las pestañas en segundo plano, y
// en pestañas muy longevas el sondeo puede espaciarse mucho más de 60 s. Si al
// volver a la pestaña han pasado más de 90 s desde la última comprobación
// correcta Y la pestaña llevaba visible todo ese rato, es que el temporizador
// se atascó: se avisa por consola para poder depurarlo.
const VERSION_STALE_MS = 90_000;
// visibilitychange y focus suelen dispararse juntos al cambiar de pestaña;
// dentro de esta ventana se funden en una sola comprobación.
const VERSION_COALESCE_MS = 2_000;
// Margen mínimo entre recargas automáticas. Si version.json se sirviera de
// forma inconsistente (p. ej. una CDN a medio propagar que alterna entre la
// versión vieja y la nueva), sin este tope la app podría entrar en un ciclo de
// recargas. Con el margen, lo peor que puede pasar es una recarga por minuto.
const MIN_RELOAD_GAP_MS = 60_000;
const RELOAD_STAMP_KEY = "vales_ultima_recarga_auto";

// La versión que traía version.json cuando se cargó la app. No se fija a mano:
// la primera lectura la establece, y a partir de ahí cualquier valor distinto
// significa que se publicó un despliegue nuevo mientras la pestaña seguía
// abierta. Basta con subir el string de version.json al desplegar.
let knownAppVersion = null;
let updatePendiente = false; // ya se detectó una versión nueva sin aplicar
let updateBannerVisible = false;
let safetyTimer = null;

// Vigilancia del sondeo (ver VERSION_STALE_MS).
let ultimaComprobacionOk = 0; // marca de la última lectura correcta
let ultimoIntento = 0; // marca del último intento (para fundir eventos)
let comprobando = false; // hay un fetch en vuelo
let visibleDesde = document.hidden ? 0 : Date.now(); // visible de forma continua

async function checkAppVersion() {
  // Un solo fetch a la vez: al volver a la pestaña pueden llegar varios
  // disparadores casi simultáneos.
  if (comprobando) return;
  comprobando = true;
  ultimoIntento = Date.now();
  try {
    // El parámetro único evita además que una CDN intermedia entregue una
    // copia anterior aunque el navegador respete `cache: "no-store"`.
    const versionUrl = new URL("./version.json", window.location.href);
    versionUrl.searchParams.set("_", String(Date.now()));
    const response = await fetch(versionUrl, { cache: "no-store" });
    if (!response.ok) return;

    const data = await response.json();
    const version = String(data.version || "").trim();
    if (!version) return;

    // Lectura correcta: reinicia el reloj de la vigilancia.
    ultimaComprobacionOk = Date.now();

    if (knownAppVersion === null) {
      knownAppVersion = version; // primera lectura: la versión de esta sesión
    } else if (version !== knownAppVersion) {
      onNuevaVersion();
    }
  } catch (err) {
    // Un fallo de red no afecta el uso normal; el siguiente sondeo reintenta.
    console.warn("[version] No se pudo comprobar la versión:", err);
  } finally {
    comprobando = false;
  }
}

// Avisa si el sondeo se quedó atascado con la pestaña a la vista. Sólo es
// sospechoso cuando la pestaña llevaba visible más de VERSION_STALE_MS: si
// estuvo en segundo plano, el hueco es normal y esperado.
function avisarSiSondeoEstancado(origen) {
  if (document.hidden || !ultimaComprobacionOk || !visibleDesde) return;
  const hueco = Date.now() - ultimaComprobacionOk;
  const visibleDesdeHace = Date.now() - visibleDesde;
  if (hueco <= VERSION_STALE_MS || visibleDesdeHace <= VERSION_STALE_MS) return;
  console.warn(
    `[version] Sondeo estancado: ${Math.round(hueco / 1000)} s sin comprobar ` +
      `con la pestaña visible (se esperaba cada ${VERSION_POLL_MS / 1000} s; ` +
      `origen "${origen}"). Probable limitación de temporizadores del navegador. ` +
      `Recomprobando ahora.`
  );
}

// Punto de entrada único de todos los disparadores.
function comprobarVersion(origen) {
  if (origen !== "interval") {
    // Funde visibilitychange + focus del mismo cambio de pestaña.
    if (Date.now() - ultimoIntento < VERSION_COALESCE_MS) return;
  }
  avisarSiSondeoEstancado(origen);
  checkAppVersion();
}

// ¿Se puede recargar ahora mismo sin que el usuario pierda nada?
function isSafeToReload() {
  // Registro a medio capturar: se perdería lo tecleado. El beneficiario
  // predeterminado de Personal no cuenta: está elegido sin que nadie lo toque.
  if (personaSelect.value && !esPredeterminado(personaSelect.value)) return false;
  if (carrito.size > 0) return false;
  if (notasInput.value.trim()) return false;
  // No interrumpir consultas de registro ni perder la respuesta de un commit.
  if (saving || revisando || commitsEnCurso > 0) return false;
  // Cualquier modal abierto (confirmación, QR del vale, confirmación con PIN):
  // el QR es la única copia que el usuario tiene del vale recién generado.
  if (!confirmModal.hidden || !qrModal.hidden || !adminPinModal.hidden) return false;
  // Alta de una persona (Personal) o vista previa de una importación.
  if ((benModal && !benModal.hidden) || (impModal && !impModal.hidden)) return false;
  if (benSheet && !benSheet.hidden) return false;
  // Importación de PDF en curso: el aviso de avance sigue visible.
  if (invProgress && !invProgress.hidden) return false;
  // Entrando con la cuenta: petición en vuelo o correo/contraseña tecleados.
  if (accesoOcupado()) return false;
  return true;
}

// Recarga sólo si es seguro. Devuelve true si la recarga se disparó.
function tryAutoReload() {
  if (!isSafeToReload()) return false;
  if (recargadaHacePoco()) return false; // ver MIN_RELOAD_GAP_MS
  aplicarUpdate();
  return true;
}

function recargadaHacePoco() {
  try {
    const previa = Number(sessionStorage.getItem(RELOAD_STAMP_KEY));
    return Number.isFinite(previa) && Date.now() - previa < MIN_RELOAD_GAP_MS;
  } catch (_) {
    return false; // sin sessionStorage (modo privado antiguo): no bloquea
  }
}

function aplicarUpdate() {
  if (safetyTimer) window.clearInterval(safetyTimer);
  try {
    sessionStorage.setItem(RELOAD_STAMP_KEY, String(Date.now()));
  } catch (_) {
    /* si no se puede escribir, la recarga sigue adelante */
  }
  window.location.reload();
}

function onNuevaVersion() {
  if (updatePendiente) return; // ya hay una actualización en espera
  updatePendiente = true;

  // Camino normal: nadie está capturando nada → se recarga en el acto.
  if (tryAutoReload()) return;

  // Hay trabajo a medias: se avisa y se espera a que termine.
  showUpdateBanner();
  safetyTimer = window.setInterval(tryAutoReload, SAFETY_POLL_MS);
}

function showUpdateBanner() {
  if (updateBannerVisible) return; // una vez visible, ahí se queda
  updateBannerVisible = true;

  updateBanner.hidden = false;
  syncUpdateBannerHeight();
  document.body.classList.add("has-update");
  // El siguiente frame: con el elemento ya visible, la clase .show sí anima el
  // translateY (si se añadiera en el mismo frame el navegador no interpola).
  requestAnimationFrame(() => updateBanner.classList.add("show"));
}

// El texto puede envolverse en pantallas estrechas, así que el hueco reservado
// bajo la barra se toma de su alto real en lugar de un valor fijo.
function syncUpdateBannerHeight() {
  if (!updateBannerVisible) return;
  document.documentElement.style.setProperty(
    "--update-banner-h",
    updateBanner.offsetHeight + "px"
  );
}
window.addEventListener("resize", syncUpdateBannerHeight);

function initVersionCheck() {
  checkAppVersion();

  // 1) Sondeo periódico. Es el que el navegador puede frenar.
  window.setInterval(() => comprobarVersion("interval"), VERSION_POLL_MS);

  // 2) Al volver a la pestaña: comprueba ya, sin esperar al temporizador.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      visibleDesde = 0; // el hueco a partir de aquí es esperado
      return;
    }
    visibleDesde = Date.now();
    comprobarVersion("visibilitychange");
  });

  // 3) Algunos navegadores disparan focus sin visibilitychange (cambio de
  //    ventana, salir de otra app), así que se cubre también.
  window.addEventListener("focus", () => {
    if (!visibleDesde && !document.hidden) visibleDesde = Date.now();
    comprobarVersion("focus");
  });
}

initVersionCheck();

// --- Acceso: cuenta + PIN local (js/acceso.js) ------------------------------
// Nada se lee de Firestore hasta que acceso.js confirma la cuenta, su nombre y
// el PIN de este teléfono; entonces llama a unlock() UNA vez por carga.
let inventarioIniciado = false;

function unlock() {
  // Sin espacio en la URL (carga nueva): primero el selector (D9). Elegir no
  // recarga: activa el espacio aquí mismo y lo deja en la URL para que las
  // recargas de esta pestaña lo conserven.
  if (!ESP) {
    abrirSelectorEspacio({ inicio: true });
    return;
  }
  arrancarEspacio();
}

function arrancarEspacio() {
  document.body.classList.remove("sin-espacio");
  poblarPersonas();
  loadVales(); // carga inicial (una sola vez); loadVales gestiona sus errores

  // El inventario se conecta al entrar (no antes: así no se descarga nada
  // desde la pantalla del PIN). El pool de folios disponibles se carga en
  // segundo plano y no bloquea la interfaz.
  if (!inventarioIniciado) {
    inventarioIniciado = true;
    initInventario({
      db,
      espacio: ESP,
      ruta: ESP.rutas.inventario,
      requestAdminPin,
      showToast,
      onStockChange: renderExistenciasRegistro,
      // Quién importa o aprueba: la cuenta con la que se entró.
      getOperador: operadorActual,
    });
  }
}

// --- Selector de espacio (js/selector.js, bajo demanda) ----------------------
// Al inicio de cada carga nueva y desde el encabezado. Cambiar de espacio con
// la app en marcha SÍ recarga (estado limpio), pero sólo si no hay nada a
// medias; la marca de desbloqueo de acceso.js evita volver a pedir el PIN.
async function abrirSelectorEspacio({ inicio = false } = {}) {
  if (inicio) document.body.classList.add("sin-espacio");
  try {
    const { mostrarSelector } = await import("./selector.js");
    mostrarSelector({
      db,
      actual: ESP ? ESP.id : null,
      inicio,
      alRechazar: accesoRechazado,
      elegir: (id) => {
        if (!ESP) {
          window.history.replaceState(null, "", urlDeEspacio(window.location.href, id));
          activarEspacio(id);
          arrancarEspacio();
          return { ok: true };
        }
        if (id === ESP.id) return { ok: true };
        if (!isSafeToReload()) {
          return { ok: false, mensaje: "Termina o cancela lo que tienes a medias (registro, importación o ventana abierta) antes de cambiar de inventario." };
        }
        window.location.replace(urlDeEspacio(window.location.href, id));
        return { ok: true, recargando: true };
      },
    });
  } catch (err) {
    console.error("[espacio] selector:", err);
    showAppError(mensajeError(err, "abrir el selector de inventario"));
  }
}
const btnEspacio = $("#btn-espacio");
if (btnEspacio) btnEspacio.addEventListener("click", () => abrirSelectorEspacio());

iniciarAcceso({
  app,
  db,
  alEntrar: unlock,
  hayTrabajoPendiente: () => !isSafeToReload(),
});

// --- Poblar selects desde la config ----------------------------------------
function fillSelect(select, values, includeAllOption = false) {
  if (includeAllOption) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Todas las categorías";
    select.appendChild(opt);
  }
  for (const v of values) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = v;
    select.appendChild(opt);
  }
}
fillSelect(filtroCategoria, CATEGORIAS, true);

// --- Selector de persona ----------------------------------------------------
// Spectro: el directorio fijo (PERSONAS, agrupado por departamento).
// Personal: su catálogo (espacios/personal/beneficiarios, js/catalogo.js),
// agrupado por categoría y con «＋ Agregar persona…» al final.
const AGREGAR_PERSONA = "__agregar__";
let catalogoPersonal = null; // módulo js/catalogo.js (sólo en Personal)

function llenarPersonas(grupos, conAgregar) {
  personaSelect.length = 1; // deja sólo «Elige…»
  for (const g of personaSelect.querySelectorAll("optgroup")) g.remove();
  for (const [titulo, gente] of grupos) {
    if (gente.length === 0) continue;
    const group = document.createElement("optgroup");
    group.label = titulo;
    for (const p of gente) {
      const opt = document.createElement("option");
      opt.value = p.nombre;
      opt.textContent = p.label || p.nombre;
      group.appendChild(opt);
    }
    personaSelect.appendChild(group);
  }
  if (conAgregar) personaSelect.add(new Option("＋ Agregar persona…", AGREGAR_PERSONA));
}

// --- Beneficiario predeterminado (sólo Personal; js/espacio.js) -------------
// Spectro no tiene: todo esto queda inactivo y su Registro sigue igual.
function predeterminado() {
  return (ESP && ESP.predeterminado) || null;
}
function esPredeterminado(nombre) {
  const pred = predeterminado();
  return Boolean(pred && nombre === pred.nombre);
}
// Grupo del <select> (oculto en Personal) con el predeterminado primero.
// Categorías del espacio: las tres de siempre y, en Personal, primero la del
// titular («Titular»; las reglas sólo la admiten para él y sólo en Personal).
function categoriasDelEspacio() {
  const pred = predeterminado();
  return pred && !CATEGORIAS.includes(pred.categoria) ? [pred.categoria, ...CATEGORIAS] : CATEGORIAS;
}
function grupoPredeterminado() {
  const pred = predeterminado();
  return pred ? [["Predeterminado", [pred]]] : [];
}
// Vuelve al predeterminado (registro nuevo, tras una entrega, «Limpiar»).
function seleccionarPredeterminado() {
  const pred = predeterminado();
  if (!pred) return;
  personaSelect.value = pred.nombre;
  updateCategoriaAuto();
}
// El beneficiario no cambia mientras hay una consulta, una confirmación o una
// escritura en curso (ni con un guardado anterior sin resolver).
function beneficiarioBloqueado() {
  return revisando || saving || commitsEnCurso > 0 || Boolean(registroIncierto) || !confirmModal.hidden;
}
function actualizarBloqueoBeneficiario() {
  if (btnBeneficiarioCambiar) btnBeneficiarioCambiar.disabled = beneficiarioBloqueado();
}

function poblarPersonas() {
  const pred = predeterminado();
  personaCampo.hidden = Boolean(pred);
  beneficiarioEl.hidden = !pred;
  // Filtro «Categoría» del Historial con las del espacio (Personal: Titular).
  filtroCategoria.replaceChildren();
  fillSelect(filtroCategoria, categoriasDelEspacio(), true);
  if (ESP.catalogo === "fijo") {
    personaPorNombre = new Map(PERSONAS.map((p) => [p.nombre, p]));
    llenarPersonas(DEPARTAMENTOS.map((d) => [d, PERSONAS.filter((p) => p.depto === d)]), false);
    return;
  }
  // El predeterminado está elegido desde el primer momento, sin esperar a
  // que llegue el catálogo (y sin escribir nada).
  if (pred) {
    personaPorNombre = new Map([[pred.nombre, pred]]);
    nombresCatalogo = [pred.nombre];
  }
  llenarPersonas(grupoPredeterminado(), true);
  seleccionarPredeterminado();
  cargarCatalogoPersonal();
}

async function cargarCatalogoPersonal(seleccionar = null) {
  try {
    catalogoPersonal ||= await import("./catalogo.js");
    const pred = predeterminado();
    const todos = await catalogoPersonal.cargarBeneficiarios(db, ESP.rutas.beneficiarios);
    // Un documento con el mismo ID o nombre que el predeterminado es él: no se
    // lista dos veces ni se puede ocultar.
    const idPred = pred ? catalogoPersonal.idDeNombre(pred.nombre) : null;
    const lista = pred ? todos.filter((b) => b.id !== idPred && b.nombre !== pred.nombre) : todos;
    nombresCatalogo = [...(pred ? [pred.nombre] : []), ...lista.map((b) => b.nombre)];
    const activos = lista.filter((b) => b.activo !== false);
    personaPorNombre = new Map([...(pred ? [[pred.nombre, pred]] : []), ...activos.map((b) => [b.nombre, b])]);
    const previo = seleccionar || personaSelect.value;
    llenarPersonas([...grupoPredeterminado(), ...CATEGORIAS.map((c) => [c, activos.filter((b) => b.categoria === c)])], true);
    if (previo && personaPorNombre.has(previo)) personaSelect.value = previo;
    else if (pred) personaSelect.value = pred.nombre;
    updateCategoriaAuto();
    if (benSheet && !benSheet.hidden) pintarSheetBeneficiario();
    catalogoPersonal.renderCatalogoAdmin({
      db, ruta: ESP.rutas.beneficiarios, getOperador: operadorActual, lista, showToast, predeterminado: pred,
      alCambiar: () => cargarCatalogoPersonal(),
    });
  } catch (err) {
    console.error("[catalogo] carga:", err);
    if (err && err.code === "permission-denied") {
      accesoRechazado();
      return;
    }
    showToast("⚠️ No se pudo cargar la lista de personas: " + mensajeError(err, "cargar la lista de personas"), { error: true });
  }
}

async function agregarPersona() {
  // Cancelar el alta deja la elección de antes (en Personal, el predeterminado
  // si se llegó desde «＋ Agregar persona…» del <select>).
  const pred = predeterminado();
  const previo = personaSelect.value !== AGREGAR_PERSONA ? personaSelect.value : pred ? pred.nombre : "";
  personaSelect.value = personaPorNombre.has(previo) ? previo : "";
  updateCategoriaAuto();
  try {
    catalogoPersonal ||= await import("./catalogo.js");
    const nueva = await catalogoPersonal.pedirBeneficiarioNuevo({
      db, ruta: ESP.rutas.beneficiarios, operador: operadorActual(), existentes: [...personaPorNombre.keys(), ...nombresCatalogo],
      predeterminado: pred ? pred.nombre : null,
    });
    if (nueva) {
      await cargarCatalogoPersonal(nueva.nombre);
      showToast(`✅ ${nueva.nombre} agregado (${nueva.categoria})`);
    }
  } catch (err) {
    console.error("[catalogo] alta:", err);
    showToast("⚠️ " + mensajeError(err, "agregar a la persona"), { error: true });
  }
}

// Al elegir persona, autocompleta la categoría (Familia / Empleado).
personaSelect.addEventListener("change", () => {
  if (personaSelect.value === AGREGAR_PERSONA) {
    agregarPersona();
    return;
  }
  updateCategoriaAuto();
});
function updateCategoriaAuto() {
  const p = personaPorNombre.get(personaSelect.value);
  // Personal enseña la elección en el bloque «Beneficiario», no aquí.
  $("#persona-resumen").hidden = !p || Boolean(predeterminado());
  pintarBeneficiario(p);
  if (p) {
    catAuto.textContent = p.categoria;
    catAuto.className = "cat-auto badge badge--" + catSlug(p.categoria);
  } else {
    catAuto.textContent = "—";
    catAuto.className = "cat-auto";
  }
  actualizarVehiculo(p);
}

// «Vehículo» sólo para quien tenga `vehiculos` en el catálogo (Quiroz). Cada
// cambio de persona lo vacía: empieza sin selección y hay que elegir.
function actualizarVehiculo(p) {
  const lista = p && Array.isArray(p.vehiculos) ? p.vehiculos : [];
  vehiculoSelect.length = 1; // deja sólo «Elige el vehículo…»
  for (const v of lista) vehiculoSelect.add(new Option(v, v));
  vehiculoSelect.value = "";
  // Obligatorio, pero con el aviso de la app (no el globo nativo del navegador).
  vehiculoSelect.setAttribute("aria-required", String(lista.length > 0));
  vehiculoCampo.hidden = lista.length === 0;
}

// Bloque «Beneficiario» de Personal: nombre y, si no es el predeterminado, su
// categoría (la del catálogo, que es la que se guarda en el vale).
function pintarBeneficiario(p) {
  if (!predeterminado()) return;
  const otro = Boolean(p) && !esPredeterminado(p.nombre);
  beneficiarioNombre.textContent = p ? p.nombre : "Elige a quién se entrega";
  beneficiarioCategoria.hidden = !otro;
  beneficiarioCategoria.textContent = otro ? p.categoria : "";
  beneficiarioCategoria.className = otro ? "badge badge--" + catSlug(p.categoria) : "badge";
  beneficiarioEl.classList.toggle("beneficiario--otro", otro);
  btnBeneficiarioCambiar.setAttribute("aria-label", `Cambiar beneficiario${p ? ` (ahora: ${p.nombre})` : ""}`);
}

// Hoja «Beneficiario»: el predeterminado primero, luego las personas visibles
// del catálogo, «＋ Agregar persona» y «Cancelar» (no cambia nada).
function pintarSheetBeneficiario() {
  const actual = personaSelect.value;
  const opciones = [...personaPorNombre.values()].map((p) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sheet-opcion";
    b.dataset.nombre = p.nombre;
    b.setAttribute("aria-pressed", String(p.nombre === actual));
    const nombre = document.createElement("span");
    nombre.className = "sheet-opcion-nombre";
    nombre.textContent = p.nombre;
    const etiqueta = document.createElement("span");
    if (esPredeterminado(p.nombre)) {
      etiqueta.className = "sheet-opcion-tag";
      etiqueta.textContent = "Predeterminado";
    } else {
      etiqueta.className = "badge badge--" + catSlug(p.categoria);
      etiqueta.textContent = p.categoria;
    }
    const marca = document.createElement("span");
    marca.className = "sheet-opcion-check";
    marca.setAttribute("aria-hidden", "true");
    marca.textContent = "✓";
    b.append(nombre, etiqueta, marca);
    li.append(b);
    return li;
  });
  benSheetLista.replaceChildren(...opciones);
}

function abrirSheetBeneficiario() {
  if (!predeterminado() || beneficiarioBloqueado()) return;
  pintarSheetBeneficiario();
  benSheet.hidden = false;
  document.body.classList.add("sheet-abierta");
  const elegido = benSheetLista.querySelector('[aria-pressed="true"]') || benSheetLista.querySelector("button");
  if (elegido) elegido.focus({ preventScroll: true });
}

function cerrarSheetBeneficiario() {
  if (benSheet.hidden) return;
  benSheet.hidden = true;
  document.body.classList.remove("sheet-abierta");
  if (!beneficiarioEl.hidden) btnBeneficiarioCambiar.focus({ preventScroll: true });
}

if (benSheet) {
  btnBeneficiarioCambiar.addEventListener("click", abrirSheetBeneficiario);
  benSheetLista.addEventListener("click", (e) => {
    const b = e.target.closest("[data-nombre]");
    if (!b) return;
    // Por si una escritura empezó con la hoja abierta: no se cambia nada.
    if (!beneficiarioBloqueado() && personaPorNombre.has(b.dataset.nombre)) {
      personaSelect.value = b.dataset.nombre;
      updateCategoriaAuto();
    }
    cerrarSheetBeneficiario();
  });
  $("#ben-sheet-cancelar").addEventListener("click", cerrarSheetBeneficiario);
  $("#ben-sheet-agregar").addEventListener("click", () => {
    if (beneficiarioBloqueado()) return cerrarSheetBeneficiario();
    benSheet.hidden = true;
    document.body.classList.remove("sheet-abierta");
    agregarPersona();
  });
  // Tocar fuera de la hoja o Escape: lo mismo que «Cancelar».
  benSheet.addEventListener("click", (e) => {
    if (e.target === benSheet) cerrarSheetBeneficiario();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !benSheet.hidden) cerrarSheetBeneficiario();
  });
}

// Fecha del vale por defecto = hoy (oculta salvo que se active el backdating).
fechaValeInput.value = todayInput();
fechaAnteriorToggle.addEventListener("change", updateFechaToggle);
function updateFechaToggle() {
  const on = fechaAnteriorToggle.checked;
  fechaValeWrap.hidden = !on;
  fechaField.classList.toggle("active", on);
  fechaSwitchLabel.textContent = on
    ? "📅 Fecha del vale:"
    : "📅 ¿Vale de fecha anterior?";
  if (on && !fechaValeInput.value) fechaValeInput.value = todayInput();
}

// Abrir el selector de fecha/mes al tocar cualquier parte del campo
// (no sólo el pequeño ícono del calendario). Mejora el acceso en móvil.
for (const el of [fechaValeInput, filtroMes, dashMes, dashFrom, dashTo]) {
  el.addEventListener("click", () => {
    if (typeof el.showPicker === "function") {
      try {
        el.showPicker();
      } catch (_) {
        /* algunos navegadores lo restringen; el toque nativo sigue funcionando */
      }
    }
  });
}

// --- Carrito de montos: botones de denominación (con + y −) -----------------
const denomButtons = [];
for (const monto of MONTOS) {
  const item = document.createElement("div");
  item.className = "denom-item";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "denom-btn";
  btn.dataset.monto = String(monto);
  btn.innerHTML =
    `<span class="denom-amount">$${monto.toLocaleString("es-MX")}</span>` +
    `<span class="denom-stock" id="stock-${monto}">Sin consultar</span>` +
    `<span class="denom-badge"></span>`;
  btn.setAttribute("aria-label", `Agregar vale de ${money(monto)}`);
  btn.setAttribute("aria-describedby", `stock-${monto}`);
  btn.addEventListener("click", () => addToCart(monto));

  const minus = document.createElement("button");
  minus.type = "button";
  minus.className = "denom-minus";
  minus.textContent = "−";
  minus.title = "Quitar uno";
  minus.hidden = true;
  minus.addEventListener("click", () => removeFromCart(monto));

  item.appendChild(btn);
  item.appendChild(minus);
  denomsEl.appendChild(item);
  denomButtons.push(btn);
}

// «Limpiar»: vacía los montos y, en Personal, vuelve al beneficiario
// predeterminado (en Spectro la persona elegida se queda, como siempre).
if (btnLimpiar) btnLimpiar.addEventListener("click", () => {
  clearCart();
  if (!beneficiarioBloqueado()) seleccionarPredeterminado();
});

/* ¿El servidor ya respondió y el COUNT total del inventario es 0?
   Sale de lo que inventario.js ya expone, sin consultas nuevas: se leyó bien
   (no ilegible), ya hay conteos (stockConsultado deja de dar null) y no hay
   ningún vale importado (inventarioEnUso() es «COUNT total > 0»). Antes de la
   primera respuesta, o si la lectura falló, NO se da por vacío. */
const MSG_INVENTARIO_VACIO =
  "No hay vales en inventario. Importa el PDF en la pestaña Inventario.";
function inventarioVacio() {
  return (
    !inventarioIlegible() &&
    !inventarioEnUso() &&
    INVENTARIO_MONTOS.some((m) => stockConsultado(m) !== null)
  );
}

// Aviso fijo de «inventario vacío», encima del error del formulario. Se crea
// aquí para no depender de index.html.
const avisoInventarioVacio = document.createElement("p");
avisoInventarioVacio.id = "aviso-inventario-vacio";
avisoInventarioVacio.className = "error full";
avisoInventarioVacio.textContent = MSG_INVENTARIO_VACIO;
avisoInventarioVacio.hidden = true;
formError.before(avisoInventarioVacio);

// Sólo presenta los COUNT que Inventario ya carga; no añade consultas.
function renderExistenciasRegistro() {
  for (const btn of denomButtons) {
    const cantidad = stockConsultado(btn.dataset.monto);
    btn.querySelector(".denom-stock").textContent = cantidad === null
      ? "Sin consultar"
      : cantidad === 0
        ? "Agotado"
        : `${cantidad} ${cantidad === 1 ? "disponible" : "disponibles"}`;
  }
  // Con el inventario vacío se avisa desde el principio y «Registrar» queda
  // bloqueado; al importar un PDF (o pulsar «Actualizar») se vuelve a contar y
  // esto se deshace solo.
  avisoInventarioVacio.hidden = !inventarioVacio();
  actualizarAccionRegistro();
}

function actualizarAccionRegistro() {
  actualizarBloqueoBeneficiario();
  if (revisando) return;
  if (registroIncierto) {
    btnRegistrar.disabled = true;
    btnRegistrar.innerHTML = '<span class="spinner"></span> Verificando guardado anterior…';
    return;
  }
  if (inventarioVacio()) {
    btnRegistrar.disabled = true;
    btnRegistrar.textContent = "Registrar vales";
    return;
  }
  btnRegistrar.disabled = false;
  const items = cartItems();
  btnRegistrar.textContent = items.length
    ? `Registrar ${items.length} ${items.length === 1 ? "vale" : "vales"} · ${money(items.reduce((total, monto) => total + monto, 0))}`
    : "Registrar vales";
}

function cartCount() {
  let n = 0;
  for (const c of carrito.values()) n += c;
  return n;
}

function addToCart(monto) {
  if (cartCount() >= MAX_VALES) {
    flashCartNote(`Máximo ${MAX_VALES} vales por registro.`);
    return;
  }
  carrito.set(monto, (carrito.get(monto) || 0) + 1);
  renderCart();
}

function removeFromCart(monto) {
  const c = carrito.get(monto) || 0;
  if (c <= 1) carrito.delete(monto);
  else carrito.set(monto, c - 1);
  renderCart();
}

function clearCart() {
  carrito.clear();
  renderCart();
}

let cartNoteTimer = null;
function flashCartNote(msg) {
  carritoCountEl.textContent = msg;
  carritoCountEl.classList.add("cart-note");
  clearTimeout(cartNoteTimer);
  cartNoteTimer = setTimeout(() => {
    carritoCountEl.classList.remove("cart-note");
    renderCart();
  }, 1800);
}

// Expande el carrito a una lista plana de montos: {200:2,300:1} -> [200,200,300]
function cartItems() {
  const items = [];
  for (const [monto, cantidad] of carrito) {
    for (let i = 0; i < cantidad; i++) items.push(monto);
  }
  return items;
}

function renderCart() {
  // Badges + botón menos en cada denominación
  for (const btn of denomButtons) {
    const monto = Number(btn.dataset.monto);
    const cantidad = carrito.get(monto) || 0;
    const badge = btn.querySelector(".denom-badge");
    badge.textContent = cantidad > 0 ? "×" + cantidad : "";
    btn.classList.toggle("selected", cantidad > 0);
    const minus = btn.parentElement.querySelector(".denom-minus");
    if (minus) minus.hidden = cantidad === 0;
  }

  // Resumen
  carritoLista.innerHTML = "";
  let total = 0;
  const count = cartCount();
  const montosOrdenados = [...carrito.keys()].sort((a, b) => a - b);
  for (const monto of montosOrdenados) {
    const cantidad = carrito.get(monto);
    total += monto * cantidad;
    const li = document.createElement("li");
    li.textContent = `$${monto.toLocaleString("es-MX")} ×${cantidad}`;
    carritoLista.appendChild(li);
  }

  carritoTotalEl.textContent = "$" + total.toLocaleString("es-MX");
  carritoCountEl.classList.remove("cart-note");
  carritoCountEl.textContent =
    count > 0 ? `(${count}/${MAX_VALES} ${count === 1 ? "vale" : "vales"})` : "";
  carritoResumen.hidden = carrito.size === 0;
  actualizarAccionRegistro();
}

// --- Cargar los vales una sola vez (lectura puntual) ------------------------
// Usamos una lectura puntual en lugar de onSnapshot: el canal de streaming en
// tiempo real puede quedarse "colgado" tras algunos firewalls/VPN/extensiones,
// mientras que una lectura puntual falla de forma explícita. El botón
// «Actualizar» permite recargar manualmente.
async function loadVales() {
  /* Varias cargas pueden cruzarse (entrar, «Actualizar», tras registrar, tras
     anular) y la red no garantiza el orden de las respuestas. Sólo la llamada
     MÁS RECIENTE puede asignar allVales, pintar, mostrar su error y rehabilitar
     los botones; una respuesta vieja que llega después se descarta en silencio
     para que no pise datos más nuevos con otros más viejos. */
  const solicitud = ++solicitudVales;
  const vigente = () => solicitud === solicitudVales;
  clearAppError();
  // Una carga anterior ya superada no retira su propio aviso de «Conexión
  // lenta»: esta empieza siempre con el texto neutro.
  hideSlowNotice();
  loadingEl.hidden = false;
  for (const btn of refreshButtons) btn.disabled = true;

  try {
    // Sin orderBy en la consulta: un orderBy("fecha") o ("fechaVale") EXCLUYE
    // los documentos que no tienen ese campo. Los vales antiguos usan 'fecha'
    // y los nuevos 'fechaVale', así que traemos todos y ordenamos en el cliente
    // por valeDate() (fechaVale → fecha → createdAt).
    // Un reintento automático antes de dar la cara: en datos móviles el primer
    // intento se queda colgado a menudo y el segundo entra sin problema. El
    // error rojo sólo se pinta si el reintento TAMBIÉN falla.
    //
    // getDocsFromServer y NO getDocs, por la misma razón que en el inventario:
    // getDocs() se RINDE a los 10 s y resuelve con la caché local en vez de
    // fallar. Y como la app no activa persistencia, esa caché está vacía en
    // cada carga nueva, así que en una red móvil lenta la pantalla se quedaba
    // con el historial VACÍO, sin aviso y sin error: parecía que no había
    // vales. Además nunca llegaba a fallar, de modo que ni el reintento ni el
    // mensaje de abajo se habrían activado jamás. Leyendo del servidor, una
    // conexión colgada falla de verdad y entonces sí hay reintento y aviso.
    // Los avisos del reintento también son sólo de la llamada vigente: una
    // carga superada que reintenta tarde no debe volver a mostrar «Conexión
    // lenta» encima de un historial que ya se cargó.
    const snapshot = await withRetry(() => getDocsFromServer(valesRef), {
      onRetry: () => { if (vigente()) showSlowNotice(); },
      onSettled: () => { if (vigente()) hideSlowNotice(); },
    });
    if (!vigente()) return; // respuesta vieja: otra carga más reciente manda
    allVales = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
    allVales.sort((a, b) => {
      const ta = valeDate(a) ? valeDate(a).getTime() : 0;
      const tb = valeDate(b) ? valeDate(b).getTime() : 0;
      return tb - ta; // más reciente primero
    });
    loadingEl.hidden = true;
    clearAppError();
    renderHistorial();
    renderDashboard();
    renderAdmin();
  } catch (err) {
    if (!vigente()) return; // fallo de una carga vieja: no tapa a la reciente
    loadingEl.hidden = true;
    console.error("Error al cargar los vales:", err);
    // Las reglas rechazan la LECTURA sólo si la cuenta no está autorizada o
    // su sesión se revocó: se cierra la sesión (sin borrar el PIN).
    if (err && err.code === "permission-denied") {
      accesoRechazado();
      return;
    }
    showAppError(mensajeError(err, "cargar el historial"));
  } finally {
    // Mientras la carga más reciente siga en curso, los botones no se sueltan.
    if (vigente()) {
      for (const btn of refreshButtons) btn.disabled = false;
    }
  }
}


// Botones de recarga manual (Historial y Dashboard). loadVales() vuelve a
// pintar historial, dashboard y admin, así que ambos respetan los filtros y el
// mes que estén seleccionados en ese momento.
for (const btn of refreshButtons) btn.addEventListener("click", loadVales);
// …y de paso vuelven a contar las existencias (en segundo plano, sin bloquear):
// «Actualizar» tiene que dejar al día todo lo que el registro va a usar.
for (const btn of refreshButtons) btn.addEventListener("click", () => refrescarExistencias());

// --- Enviar: validar → mostrar confirmación --------------------------------
valeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  // Doble toque: si ya hay una consulta en curso, una confirmación abierta o
  // un guardado en vuelo, este envío se ignora por completo.
  // Con un guardado anterior sin resolver tampoco: reservaría otros folios.
  if (revisando || saving || registroIncierto || !confirmModal.hidden) return;
  formError.hidden = true;

  const persona = personaPorNombre.get(personaSelect.value);
  // Si el toggle está apagado, la fecha es HOY; si está encendido, la del picker.
  const fechaValeStr = fechaAnteriorToggle.checked ? fechaValeInput.value : todayInput();

  // Quién registra sale de la cuenta abierta (no se teclea): las reglas
  // exigen que coincida con el nombre y el UID del token.
  const operador = operadorActual();
  const base = {
    nombre: persona ? persona.nombre : "",
    categoria: persona ? persona.categoria : "",
    registradoPor: operador ? operador.nombre : "",
    registradoPorUid: operador ? operador.uid : "",
    notas: notasInput.value.trim(),
    fechaValeStr,
  };
  // Vehículo de toda la entrega (todos los vales del carrito llevan el mismo).
  const vehiculos = persona && Array.isArray(persona.vehiculos) ? persona.vehiculos : [];
  if (vehiculos.length) base.vehiculo = vehiculoSelect.value;

  const problema = validarBase(base);
  if (problema) {
    formError.textContent = problema;
    formError.hidden = false;
    return;
  }
  if (vehiculos.length && !vehiculos.includes(base.vehiculo)) {
    formError.textContent = "Elige el vehículo de la entrega.";
    formError.hidden = false;
    vehiculoSelect.focus();
    return;
  }

  const items = cartItems();
  if (items.length === 0) {
    formError.textContent = "Agrega al menos un vale tocando una denominación.";
    formError.hidden = false;
    return;
  }
  if (items.length > MAX_VALES) {
    formError.textContent = `Máximo ${MAX_VALES} vales por registro.`;
    formError.hidden = false;
    return;
  }

  // Cada vale tiene que respaldarse con un folio real del inventario de
  // Combusa. Se comprueba y se RESERVA antes de confirmar, para no dejar el
  // registro a medias ni emitir nada sin folio.
  //
  // La consulta va a la red y en datos móviles tarda: desde el primer toque
  // el botón queda bloqueado y dice qué está pasando. El `finally` lo
  // restaura SIEMPRE, también si la consulta lanza.
  revisando = true;
  btnRegistrar.disabled = true;
  btnRegistrar.innerHTML = '<span class="spinner"></span> Consultando inventario…';
  actualizarBloqueoBeneficiario();
  let revision;
  try {
    revision = await revisarInventario(items);
  } catch (err) {
    console.error("Error al consultar el inventario:", err);
    revision = { problema: MSG_SIN_CONSULTA };
  } finally {
    revisando = false;
    actualizarAccionRegistro(); // rehabilita el botón (o lo deja bloqueado)
  }
  if (revision.problema) {
    formError.textContent = revision.problema;
    formError.hidden = false;
    return;
  }

  pendingSave = { base, items, picks: revision.picks };
  openConfirm(base, items, revision.picks);
});

/* Comprueba el inventario y RESERVA los folios del registro.
   Devuelve { problema } con el mensaje a mostrar, o { picks } con un folio por
   vale (null donde esa denominación no sale del inventario). */
async function revisarInventario(items) {
  // Conteos FRESCOS, no los del arranque: si otro celular importó un PDF (o
  // anuló un vale) desde que se abrió esta pestaña, aquí ya se ve.
  await ensurePool({ fresco: true });

  // Los registros históricos sin folio siguen siendo consultables. Toda alta
  // nueva debe vincularse a inventario; no se emiten nuevos QR de prueba.
  if (items.some((m) => !INVENTARIO_MONTOS.includes(Number(m)))) {
    return { problema: "Los nuevos registros requieren un folio de inventario por vale. Usa las denominaciones disponibles." };
  }

  // ------------------------------------------------------------------
  //  SEGURIDAD: inventario ilegible ⇒ NO se registra, no se improvisa.
  // ------------------------------------------------------------------
  //  Antes, si el inventario no se podía leer, montoRequiereInventario()
  //  devolvía false para todo y el registro seguía adelante con el QR de
  //  prueba SPECTRO-FUEL: se emitían vales de $200/$300/$500/$1000 sin folio
  //  real de Combusa, imposibles de distinguir en la gasolinera. Un timeout de
  //  red convertía además un "sin existencias" legítimo en un vale falso.
  //  Ahora se bloquea: más vale no registrar que registrar algo que no vale.
  //
  //  "No pudimos consultar" y "no hay" son mensajes DISTINTOS a propósito: el
  //  primero se arregla reintentando, el segundo importando un PDF.
  const sinConsulta =
    "No pudimos consultar las existencias. Revisa tu conexión e inténtalo de nuevo.";
  const comoReponer = " Importa el PDF de Combusa en la pestaña Inventario.";
  const deInventario = items.filter((m) => INVENTARIO_MONTOS.includes(Number(m)));
  if (inventarioIlegible() && deInventario.length > 0) {
    return { problema: sinConsulta };
  }
  // Inventario vacío (COUNT total 0, recién contado): no hay folio que
  // entregar, así que no se llega a abrir la confirmación.
  if (inventarioVacio()) {
    return { problema: MSG_INVENTARIO_VACIO };
  }

  // Cuántos se piden de cada denominación que sale del inventario.
  const pedidos = new Map();
  for (const monto of items) {
    if (!montoRequiereInventario(monto)) continue;
    pedidos.set(monto, (pedidos.get(monto) || 0) + 1);
  }

  // Aviso temprano con las existencias recién contadas (sin descargar folios).
  // Es un tope superior —no descuenta vencidos—, así que si pasa este filtro
  // todavía puede faltar algo; lo confirma la reserva de abajo.
  const avisos = [];
  for (const [monto, cantidad] of [...pedidos].sort((a, b) => a[0] - b[0])) {
    const libres = stockDisponible(monto);
    if (libres >= cantidad) continue;
    avisos.push(
      libres === 0
        ? `⚠️ No hay existencias de ${money(monto)}.`
        : libres === 1
          ? `⚠️ Sólo queda 1 vale de ${money(monto)} (pediste ${cantidad}).`
          : `⚠️ Sólo quedan ${libres} vales de ${money(monto)} (pediste ${cantidad}).`
    );
  }
  if (avisos.length > 0) {
    return { problema: avisos.join(" ") + comoReponer };
  }

  // Reserva de verdad: una ventana con limit() por denominación, en vez del
  // pool completo. Trae ya el qrImageBase64 de los folios elegidos.
  const { picks, faltantes, error } = await reservarFolios(items);
  if (error) {
    return { problema: sinConsulta };
  }
  if (Object.keys(faltantes).length > 0) {
    const detalle = Object.keys(faltantes)
      .sort((a, b) => a - b)
      .map((m) => money(m))
      .join(", ");
    return {
      problema:
        `⚠️ No hay existencias vigentes de ${detalle} (puede haber folios vencidos).` +
        comoReponer,
    };
  }
  return { picks };
}

// Mismo texto que usa revisarInventario() cuando no puede leer el inventario;
// aquí cubre el caso de que la propia consulta lance.
const MSG_SIN_CONSULTA =
  "No pudimos consultar las existencias. Revisa tu conexión e inténtalo de nuevo.";

function validarBase(d) {
  // «Titular» sólo vale para el titular de Personal (las reglas exigen lo mismo).
  const titular = esPredeterminado(d.nombre) && d.categoria === predeterminado().categoria;
  if (!d.nombre || !(CATEGORIAS.includes(d.categoria) || titular)) return "Selecciona una persona del directorio.";
  if (!d.registradoPor || !d.registradoPorUid || d.registradoPor.length > 100) {
    return "No se reconoce la cuenta con la que entraste. Cierra la app y vuelve a abrirla.";
  }
  if (!d.fechaValeStr) return "Elige la fecha del vale.";
  if (d.notas && d.notas.length > 500) return "Las notas no pueden superar 500 caracteres.";
  return null;
}

// --- Modal de confirmación --------------------------------------------------
// `picks` son los folios YA reservados (uno por vale, null si esa denominación
// no sale del inventario). Antes de este cambio el folio no se sabía hasta
// después de guardar; ahora se reserva antes de confirmar, así que se puede
// enseñar cuál es el vale de papel que se va a entregar.
function openConfirm(base, items, picks) {
  // Personal: «Beneficiario» (el titular sale con su categoría, «Titular»).
  cPersonaEtiqueta.textContent = predeterminado() ? "Beneficiario" : "Persona";
  cPersona.textContent = base.nombre;
  cCategoria.textContent = base.categoria;
  cVehiculoRow.hidden = !base.vehiculo;
  cVehiculo.textContent = base.vehiculo || "";
  const n = items.length;
  cVales.textContent = `${n} ${n === 1 ? "vale" : "vales"} · ${resumenVales(items)}`;
  mostrarFolios(picks, items);
  cTotal.textContent = money(sum(items));
  cFecha.textContent = parseDateInput(base.fechaValeStr).toLocaleDateString("es-MX", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  cRegistrado.textContent = base.registradoPor;
  confirmModal.hidden = false;
  actualizarBloqueoBeneficiario();
}

function closeConfirm() {
  confirmModal.hidden = true;
  actualizarBloqueoBeneficiario();
}

// Folios reservados, en la misma confirmación: UN RENGLÓN POR VALE con su
// monto ("$200 · Folio 117700"), para poder cotejar cada vale de papel con lo
// que se va a entregar. Antes eran dos filas sueltas ("$200 ×2, $500 ×1" y
// "117,700, 117,704, 117,702") y no se sabía qué folio era de qué monto.
// Ordenados por monto; dentro de cada monto se respeta el orden de la reserva.
// Los vales sin folio de inventario (denominación fuera de INVENTARIO_MONTOS)
// no generan renglón; si ninguno lo tiene, la fila entera se oculta.
function lineasFolios(items, picks) {
  return items
    .map((monto, i) => ({ monto: Number(monto), pick: picks && picks[i] }))
    .filter((x) => x.pick)
    .sort((a, b) => a.monto - b.monto)
    .map((x) => `${money(x.monto)} · Folio ${formatFolio(x.pick.folio)}`);
}

function mostrarFolios(picks, items) {
  const lineas = lineasFolios(items || [], picks || []);
  cFolios.replaceChildren(
    ...lineas.map((texto) => {
      const li = document.createElement("li");
      li.textContent = texto;
      return li;
    })
  );
  cFoliosRow.hidden = lineas.length === 0;
}

// Agrupa items en "$200 ×2, $500 ×1"
function resumenVales(items) {
  const counts = new Map();
  for (const m of items) counts.set(m, (counts.get(m) || 0) + 1);
  return [...counts.keys()]
    .sort((a, b) => a - b)
    .map((m) => `$${m.toLocaleString("es-MX")} ×${counts.get(m)}`)
    .join(", ");
}

btnCancelar.addEventListener("click", () => {
  closeConfirm();
  pendingSave = null;
});
confirmModal.addEventListener("click", (e) => {
  if (e.target === confirmModal) {
    closeConfirm();
    pendingSave = null;
  }
});
btnConfirmar.addEventListener("click", doSave);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !confirmModal.hidden && !saving) {
    closeConfirm();
    pendingSave = null;
  }
});

/* Confirma un writeBatch con tiempo de espera, pero SIN reintento.

   Sin reintento a propósito: si el primer intento llegó al servidor y sólo se
   perdió la respuesta, repetirlo duplicaría el vale. Las lecturas se pueden
   reintentar a ciegas; las escrituras no.

   Y agotar el tiempo NO cancela la escritura: la petición sigue su curso y
   puede llegar igualmente. Por eso devuelve `incierto` y el mensaje que se
   enseña pide COMPROBAR antes de repetir, en vez de invitar a reintentar. Un
   error normal del servidor (permisos, validación, carrera por un folio) sí es
   concluyente: el lote es atómico, no se guardó nada y repetir es seguro.

   Devuelve { ok } | { ok: false, err, incierto, pendiente }. Con `incierto`,
   `pendiente` es la promesa del commit REAL: quien llama puede esperar su
   desenlace (resuelve = se guardó; rechaza = no se guardó nada). Sin
   `incierto` vale null. */
async function commitConTiempo(batch) {
  let seguido = null;
  try {
    const pendiente = batch.commit();
    commitsEnCurso++;
    seguido = pendiente.then(
      () => { commitsEnCurso--; },
      (err) => { commitsEnCurso--; throw err; }
    );
    // El timeout no cancela `pendiente`: sólo la resolución/rechazo real
    // libera la recarga. No se reconcilia ni se repite la escritura.
    await withTimeout(seguido);
    return { ok: true };
  } catch (err) {
    const incierto = Boolean(err && err.esTimeout);
    return { ok: false, err, incierto, pendiente: incierto ? seguido : null };
  }
}

// --- Guardar de verdad (tras confirmar) -------------------------------------
async function doSave() {
  // Evita doble envío y cualquier lote nuevo con otro aún sin resolver.
  if (saving || !pendingSave || registroIncierto) return;
  saving = true;

  const { base, items, picks } = pendingSave;
  const fechaVale = Timestamp.fromDate(parseDateInput(base.fechaValeStr));
  // batchId único: permite detectar/depurar envíos duplicados.
  const batchId = uuid();

  btnConfirmar.disabled = true;
  btnCancelar.disabled = true;
  btnConfirmar.innerHTML = '<span class="spinner"></span> Guardando…';

  // Vales guardados en este lote, para mostrar sus QR tras el registro.
  const savedVales = [];

  // Los folios ya se reservaron en revisarInventario(), antes de abrir la
  // confirmación; aquí sólo se comprueba que la reserva siga completa. Si otro
  // dispositivo se llevó un folio entre la reserva y este commit, el lote falla
  // entero por firestore.rules (invIsAssignment() exige 'disponible'), así que
  // nunca se guarda un vale sin su folio.
  const faltantes = {};
  items.forEach((monto, i) => {
    if (!(picks && picks[i])) {
      faltantes[monto] = (faltantes[monto] || 0) + 1;
    }
  });
  if (Object.keys(faltantes).length > 0) {
    // El inventario cambió entre la confirmación y el guardado (otro registro
    // se llevó los folios). Mejor abortar que guardar vales sin respaldo.
    const detalle = Object.keys(faltantes)
      .sort((a, b) => a - b)
      .map((m) => money(m))
      .join(", ");
    saving = false;
    btnConfirmar.disabled = false;
    btnCancelar.disabled = false;
    btnConfirmar.textContent = "Confirmar";
    closeConfirm();
    formError.textContent = `⚠️ No hay existencias de ${detalle}. Pulsa «Actualizar» en la pestaña Inventario e inténtalo de nuevo.`;
    formError.hidden = false;
    return;
  }
  const asignados = []; // picks asignados: marcarAsignadosLocal() necesita el monto
  // IDs de los vales, generados en el cliente ANTES del commit: si se agota
  // el tiempo, permiten comprobar en el servidor si el lote llegó.
  const valeIds = [];
  let registro = null;

  try {
    const batch = writeBatch(db);
    items.forEach((monto, i) => {
      const ref = doc(valesRef); // ID automático
      valeIds.push(ref.id);
      const pick = picks[i];
      // Todo vale sale del inventario: el "código" del vale ES su folio. La
      // app ya no genera códigos propios (F2): sin folio no hay vale.
      if (!pick) throw new Error("Falta el folio de un vale: no se guardó nada. Vuelve a intentarlo.");
      const qrCode = `${ESP.prefijoCodigo}${pick.folio}`;
      const docData = {
        nombre: base.nombre,
        categoria: base.categoria,
        monto,
        registradoPor: base.registradoPor,
        registradoPorUid: base.registradoPorUid,
        fechaVale,
        createdAt: serverTimestamp(),
        anulado: false,
        esquema: 2,
        batchId,
        qrCode,
      };
      if (base.notas) docData.notas = base.notas; // opcional
      if (base.vehiculo) docData.vehiculo = base.vehiculo; // sólo si el receptor lo pide
      if (pick) {
        docData.folio = pick.folio;
        if (pick.vencimiento) docData.vencimiento = pick.vencimiento;
        // El vale del inventario pasa a "asignado" en el MISMO lote: o se
        // guarda todo, o no se guarda nada.
        batch.update(inventarioDocRef(pick.folio), camposAsignacion(base.nombre, batchId, ref.id));
        asignados.push(pick);
      }
      batch.set(ref, docData);
      savedVales.push({
        nombre: base.nombre,
        categoria: base.categoria,
        monto,
        fechaStr: base.fechaValeStr,
        qrCode,
        folio: pick ? pick.folio : null,
        vencimiento: pick ? pick.vencimiento : null,
        qrImageBase64: pick ? pick.qrImageBase64 : null,
      });
    });
    registro = { batchId, valeIds, items, base, savedVales, asignados };
    const commit = await commitConTiempo(batch);
    if (!commit.ok) throw commit;
    await completarRegistro(registro);
  } catch (fallo) {
    // `fallo` puede venir de commitConTiempo() (con la bandera `incierto`) o
    // ser una excepción cualquiera de la preparación del lote.
    if (fallo && fallo.incierto && fallo.pendiente && registro) {
      // Tiempo agotado: el lote puede llegar todavía. No se da por fallido
      // ni se deja registrar otro: se espera el desenlace real.
      pendingSave = null;
      closeConfirm();
      vigilarRegistroIncierto(registro, fallo.pendiente);
      return;
    }
    const err = fallo && fallo.err ? fallo.err : fallo;
    console.error("Error al guardar:", err);
    mostrarErrorGuardado(err);
    closeConfirm();
  } finally {
    saving = false;
    btnConfirmar.disabled = false;
    btnCancelar.disabled = false;
    btnConfirmar.textContent = "Confirmar";
    actualizarBloqueoBeneficiario();
  }
}

// Error CONCLUYENTE al guardar (el servidor dijo que no; no se guardó nada).
// Los tiempos agotados no pasan por aquí: tienen su propio aviso.
function mostrarErrorGuardado(err) {
  formError.textContent = mensajeError(err, "guardar el registro");
  formError.hidden = false;
}

/* Éxito de un lote: el commit se confirmó (a tiempo o tarde) o una lectura del
   servidor encontró el vale. Idempotente: el commit tardío y «Comprobar
   ahora» pueden llegar los dos, pero el formulario, el toast y los QR se
   procesan una sola vez. */
async function completarRegistro(reg) {
  if (reg.terminado) return;
  reg.terminado = true;
  if (registroIncierto === reg) {
    registroIncierto = null;
    avisoIncierto.hidden = true;
  }
  if (reg.asignados.length) marcarAsignadosLocal(reg.asignados);

  const n = reg.items.length;
  const total = sum(reg.items);
  pendingSave = null;
  closeConfirm();
  formError.hidden = true;
  valeForm.reset();
  clearCart(); // también restaura el texto de «Registrar»
  updateCategoriaAuto();
  seleccionarPredeterminado(); // Personal: la próxima entrega vuelve al titular
  fechaAnteriorToggle.checked = false;
  fechaValeInput.value = todayInput();
  updateFechaToggle(); // oculta el picker, quita el resaltado y restaura la etiqueta
  personaSelect.focus();
  showToast(`✅ ${n} ${n === 1 ? "vale registrado" : "vales registrados"} — ${money(total)} total`);
  // Tras el toast de éxito, muestra el QR de cada vale del lote. Va ANTES de
  // recargar el historial y sin esperarlo: con el modal abierto
  // isSafeToReload() da false, así que una versión nueva no recarga la página
  // encima del QR, y en una red lenta el QR no espera a la lectura.
  openQrModal(reg.savedVales);
  // loadVales() gestiona sus propios errores; el catch es sólo una red.
  loadVales().catch((e) => console.error("Error al recargar el historial tras guardar:", e));
}

/* Rechazo del commit después del timeout. Es concluyente: el lote es atómico,
   no se guardó nada y se puede volver a registrar. */
function falloRegistroIncierto(reg, err) {
  if (reg.terminado) return;
  reg.terminado = true;
  if (registroIncierto === reg) {
    registroIncierto = null;
    avisoIncierto.hidden = true;
  }
  console.error("Error al guardar (respuesta tras el tiempo de espera):", err);
  mostrarErrorGuardado(err);
  actualizarAccionRegistro();
}

const MSG_GUARDADO_TARDA =
  "⏳ El guardado está tardando más de lo normal y sigue en curso. Puede que " +
  "los vales SÍ se guarden: no los registres de nuevo. Te avisamos aquí en " +
  "cuanto termine.";
const MSG_GUARDADO_SIN_CONFIRMAR =
  "Todavía no aparece confirmado en el servidor y el guardado sigue en curso. " +
  "No lo registres de nuevo: espera el aviso o vuelve a comprobar en un momento.";
const MSG_GUARDADO_SIN_LECTURA =
  "No pudimos comprobar: revisa tu conexión. El guardado sigue en curso; no " +
  "lo registres de nuevo.";

function mostrarAvisoIncierto(msg) {
  avisoInciertoMsg.textContent = msg;
  avisoIncierto.hidden = false;
}

// Tiempo agotado con el commit aún en curso: bloquea el registro y espera el
// desenlace REAL de esa misma escritura. Nunca la repite.
function vigilarRegistroIncierto(reg, pendiente) {
  registroIncierto = reg;
  formError.hidden = true;
  mostrarAvisoIncierto(MSG_GUARDADO_TARDA);
  actualizarAccionRegistro();
  pendiente.then(
    () => completarRegistro(reg).catch((e) => console.error("Error tras guardar:", e)),
    (err) => falloRegistroIncierto(reg, err)
  );
}

/* «Comprobar ahora»: UNA lectura puntual del primer vale del lote en el
   servidor (con el reintento de lectura de siempre, sin onSnapshot).
   - Existe, es de este lote y sin escrituras locales pendientes → se guardó.
   - Si no, NO prueba que haya fallado: el commit sigue en curso y puede llegar
     después, así que el registro sigue bloqueado.
   Jamás reintenta la escritura. */
async function comprobarGuardadoAhora() {
  const reg = registroIncierto;
  if (!reg || reg.comprobando) return;
  reg.comprobando = true;
  btnComprobarGuardado.disabled = true;
  btnComprobarGuardado.innerHTML = '<span class="spinner"></span> Comprobando…';
  let resultado;
  try {
    const snap = await withRetry(() => getDocFromServer(doc(db, ...rutaVales, reg.valeIds[0])));
    // hasPendingWrites: el SDK mezcla la escritura local aún no confirmada;
    // eso no prueba que el servidor la tenga.
    const confirmado =
      snap.exists() &&
      !(snap.metadata && snap.metadata.hasPendingWrites) &&
      snap.data().batchId === reg.batchId;
    resultado = confirmado ? "guardado" : "sin-confirmar";
  } catch (err) {
    console.warn("[vales] no se pudo comprobar el guardado:", err);
    resultado = "sin-lectura";
  } finally {
    reg.comprobando = false;
    btnComprobarGuardado.disabled = false;
    btnComprobarGuardado.textContent = "Comprobar ahora";
  }
  // El commit pudo resolverse mientras se leía: su desenlace ya se mostró.
  if (reg.terminado) return;
  if (resultado === "guardado") {
    await completarRegistro(reg);
    return;
  }
  mostrarAvisoIncierto(
    resultado === "sin-lectura" ? MSG_GUARDADO_SIN_LECTURA : MSG_GUARDADO_SIN_CONFIRMAR
  );
}

btnComprobarGuardado.addEventListener("click", comprobarGuardadoAhora);

// --- Toast de éxito (auto-cierra en 3 s) ------------------------------------
// Son DOS temporizadores: el de los 3 s y el de los 300 ms que oculta el
// elemento al acabar el desvanecido. Al mostrar un toast nuevo se cancelan los
// dos del anterior; si no, el ocultado pendiente escondía el nuevo al instante.
let toastTimer = null;
let toastHideTimer = null;
function showToast(msg, options) {
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  toastEl.classList.toggle("toast--error", options?.error === true);
  toastEl.textContent = msg;
  toastEl.hidden = false;
  toastEl.classList.add("show");
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("show");
    toastHideTimer = setTimeout(() => (toastEl.hidden = true), 300);
  }, 3000);
}

// ===========================================================================
//  QR del vale — los históricos sin folio conservan su código SPECTRO-FUEL
//  (se vuelve a dibujar a partir de `qrCode`); los nuevos llevan su folio.
// ===========================================================================

// Cola de vales por mostrar en el modal de QR y el índice actual.
let qrQueue = [];
let qrIndex = 0;

// `indiceInicial` es opcional: el registro abre en el primer vale (0); «Ver»
// del historial abre en el vale que se tocó dentro de su orden. Un índice
// fuera de rango cae al primero.
function openQrModal(vales, indiceInicial = 0) {
  if (!Array.isArray(vales) || vales.length === 0) return;
  qrQueue = vales;
  qrIndex =
    Number.isInteger(indiceInicial) && indiceInicial > 0 && indiceInicial < vales.length
      ? indiceInicial
      : 0;
  qrModal.hidden = false;
  renderQrVale();
}

// Token de render: evita que un dibujado asíncrono que llega tarde pise el
// vale que se está mostrando (p. ej. si se pulsa "Siguiente" muy rápido).
let qrRenderToken = 0;

async function renderQrVale() {
  const v = qrQueue[qrIndex];
  if (!v) return;
  const total = qrQueue.length;
  const token = ++qrRenderToken;

  qrBody.scrollTop = 0; // cada vale empieza arriba, con su contador a la vista
  qrProgress.hidden = total <= 1;
  qrProgress.textContent = `Vale ${qrIndex + 1} de ${total}`;

  qrNombre.textContent = v.nombre;
  qrCategoria.textContent = v.categoria;
  qrMonto.textContent = money(v.monto);
  // Los vales reabiertos derivan la fecha de lo guardado; si un vale muy
  // antiguo no tuviera ninguna fecha utilizable, se muestra un guion.
  const fechaTxt = v.fechaStr
    ? parseDateInput(v.fechaStr).toLocaleDateString("es-MX", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      })
    : "—";
  qrFecha.textContent = fechaTxt;
  // Con folio real se muestra el folio de Combusa (destacado: es EL dato que
  // pide la gasolinera); si no, el código generado por la app, más discreto.
  qrCodeText.textContent = v.folio ? `Folio: ${formatFolio(v.folio)}` : v.qrCode;
  qrCodeText.classList.toggle("qr-code--folio", !!v.folio);
  // El mismo texto «Vence: …» se usa en el modal y al compartir.
  const venceTxt = v.vencimiento
    ? "Vence: " +
      parseDateInput(v.vencimiento).toLocaleDateString("es-MX", {
        day: "2-digit",
        month: "long",
        year: "numeric",
      })
    : "";
  qrVence.hidden = !v.vencimiento;
  if (v.vencimiento) qrVence.textContent = venceTxt;

  // Vale ANULADO (sólo se llega aquí reabriéndolo desde el historial): el
  // modal queda en modo CONSULTA. Sin descargar ni compartir, porque el folio
  // pudo volver al inventario y estar ya reasignado a otra persona: esa imagen
  // no debe volver a circular como si el vale siguiera siendo válido.
  const anulado = !!v.anulado;
  qrAnulado.hidden = !anulado;
  qrShareActions.hidden = anulado;
  qrHint.hidden = anulado;

  // Oculta la confirmación "✅ Listo" al cambiar de vale.
  hideQrDone();

  // Identificador que se muestra al compartir: el folio real si lo hay.
  const idTxt = v.folio ? `Folio: ${formatFolio(v.folio)}` : `Código: ${v.qrCode}`;

  // Descargar: exporta el QR como PNG (fondo blanco, sin transparencia).
  qrDownload.onclick = () => {
    if (anulado) return; // vale anulado: sólo consulta
    const blob = qrToPngBlob();
    if (!blob) return;
    downloadBlob(blob, qrFileName(v));
    showQrDone();
  };

  // Compartir: Web Share API con el archivo PNG; si no está disponible, descarga.
  qrShare.onclick = async () => {
    if (anulado) return; // vale anulado: sólo consulta
    const blob = qrToPngBlob();
    if (!blob) return;
    const fileName = qrFileName(v);
    const file = new File([blob], fileName, { type: "image/png" });
    const shareData = {
      files: [file],
      title: `Vale de Gasolina ${money(v.monto)}`,
      text:
        `${ESP.compartir}\n` +
        `Asignado a: ${v.nombre}\n` +
        `Monto: ${money(v.monto)}\n` +
        `Fecha: ${fechaTxt}\n` +
        idTxt +
        (venceTxt ? `\n${venceTxt}` : ""),
    };
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share(shareData);
        showQrDone();
      } catch (err) {
        // El usuario canceló el diálogo (AbortError) o falló: no hacemos nada.
      }
    } else {
      // Sin Web Share API para archivos: respaldo → descargar.
      downloadBlob(blob, fileName);
      showQrDone();
    }
  };

  // "← Anterior" oculto en el primer vale; sin sentido si sólo hay uno.
  qrPrev.hidden = qrIndex === 0;
  // Último vale del lote → "Cerrar"; si quedan más → "Siguiente →".
  qrNext.textContent = qrIndex === total - 1 ? "Cerrar" : "Siguiente →";

  // El QR se pinta al final: así los botones ya responden al vale correcto
  // mientras se decodifica la imagen.
  qrCanvas.innerHTML = "";
  if (v.qrImageBase64) {
    // Vale REAL de Combusa: se pinta la imagen del QR que venía en el PDF.
    // Se dibuja en un <canvas> (no en un <img>) para que "Descargar" y
    // "Compartir" sigan funcionando de forma síncrona, igual que antes.
    await drawQrImage(v.qrImageBase64, token);
  } else if (v.folio) {
    // Vale de Combusa reabierto cuyo QR no se pudo recuperar del inventario.
    // NO se dibuja un QR generado a partir de "COMBUSA-{folio}": ese texto no
    // es el payload que lee la gasolinera, así que sería un QR falso. Se
    // muestra el motivo y el folio (que sigue siendo el original).
    qrCanvas.textContent = v.avisoQr || "No se pudo mostrar el QR de este vale.";
  } else if (window.QRCode) {
    // Sin inventario para esta denominación: QR generado por la app, a 1024px
    // internos (PNG de alta calidad); el CSS lo muestra a min(80vw, 280px).
    new window.QRCode(qrCanvas, {
      text: v.qrCode,
      width: 1024,
      height: 1024,
      colorDark: "#000000",
      colorLight: "#ffffff",
      correctLevel: window.QRCode.CorrectLevel.M,
    });
  } else {
    // Respaldo si la CDN no cargó: al menos mostramos el código en texto.
    qrCanvas.textContent = v.qrCode;
  }
}

// Pinta la imagen real del QR (base64 del PDF de Combusa) en un <canvas>, para
// que el resto del modal (descargar/compartir) funcione sin cambios.
async function drawQrImage(base64, token) {
  const img = new Image();
  img.src = "data:image/png;base64," + base64;
  try {
    // decode() espera a que la imagen esté lista para pintarse.
    if (img.decode) await img.decode();
    else await new Promise((ok, fail) => ((img.onload = ok), (img.onerror = fail)));
  } catch (err) {
    console.error("[vales] QR del inventario ilegible:", err);
    qrCanvas.textContent = "No se pudo mostrar el QR de este vale.";
    return;
  }
  if (token !== qrRenderToken) return; // ya se está mostrando otro vale

  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || 480;
  canvas.height = img.naturalHeight || 480;
  // El QR real se muestra reducido: con suavizado se conserva la rejilla de
  // módulos mejor que con 'pixelated'.
  canvas.className = "qr-real";
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  qrCanvas.innerHTML = "";
  qrCanvas.appendChild(canvas);
}

// Devuelve el <canvas> que contiene los píxeles del QR (generado o real).
function getQrCanvas() {
  return qrCanvas.querySelector("canvas");
}

// Compone el QR sobre fondo blanco (sin transparencia) y lo devuelve como
// Blob PNG. Es SÍNCRONO a propósito: así navigator.share() sigue dentro del
// gesto del usuario (algunos navegadores lo exigen).
function qrToPngBlob() {
  const src = getQrCanvas();
  if (!src) return null;
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(src, 0, 0);
  return dataUrlToBlob(out.toDataURL("image/png"));
}

function dataUrlToBlob(dataUrl) {
  const [head, b64] = dataUrl.split(",");
  const mime = (head.match(/:(.*?);/) || [])[1] || "image/png";
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

// Nombre de archivo: vale-{monto}-{nombre-normalizado}-{folio|qrCode}.png
function qrFileName(v) {
  const id = v.folio ? `folio-${v.folio}` : v.qrCode;
  return `vale-${v.monto}-${normalizeNombre(v.nombre)}-${id}.png`;
}

// Normaliza el nombre: minúsculas, sin acentos, espacios → guiones.
function normalizeNombre(nombre) {
  return String(nombre)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // quita acentos
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Confirmación "✅ Listo" durante 2 s (no cierra el modal).
let qrDoneTimer = null;
function showQrDone() {
  qrDone.classList.add("show");
  clearTimeout(qrDoneTimer);
  qrDoneTimer = setTimeout(hideQrDone, 2000);
}
function hideQrDone() {
  clearTimeout(qrDoneTimer);
  qrDone.classList.remove("show");
}

function closeQrModal() {
  qrModal.hidden = true;
  qrCanvas.innerHTML = "";
  qrQueue = [];
  qrIndex = 0;
}

qrNext.addEventListener("click", () => {
  if (qrIndex < qrQueue.length - 1) {
    qrIndex++;
    renderQrVale();
  } else {
    closeQrModal();
  }
});
qrPrev.addEventListener("click", () => {
  if (qrIndex > 0) {
    qrIndex--;
    renderQrVale(); // regenera QR y datos del vale anterior
  }
});
// × del visor: el mismo cierre que Escape o tocar fuera (sólo interfaz).
$("#qr-close").addEventListener("click", closeQrModal);
// Cerrar al tocar fuera de la tarjeta.
qrModal.addEventListener("click", (e) => {
  if (e.target === qrModal) closeQrModal();
});
// Cerrar con Escape.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !qrModal.hidden) closeQrModal();
});

// UUID v4 (con respaldo si crypto.randomUUID no existe).
function uuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// ===========================================================================
//  Reabrir un vale YA EMITIDO (historial / admin)
// ===========================================================================
//  Si el usuario cierra el modal sin descargar ni compartir, el vale NO se ha
//  perdido: sigue en Firestore con su código/folio. Esta sección lo vuelve a
//  mostrar a partir de lo que hay guardado, junto con los demás vales de su
//  misma orden (mismo `batchId`), para poder repasarlos como al registrarlos.
//
//  Es SÓLO LECTURA. No emite nada ni toca nada: no
//  reservarFolios(), writeBatch() ni a ninguna escritura de Firestore, así que el
//  código, el folio, el estado del inventario y las fechas del vale quedan
//  exactamente como estaban.
// ===========================================================================

// ¿Hay algo que volver a mostrar? Los vales anteriores al QR no guardaron ni
// `qrCode` ni `folio`: de esos no se puede reconstruir nada.
function sePuedeReabrir(v) {
  return Boolean(v && (v.qrCode || v.folio));
}

// "YYYY-MM-DD" de la fecha del vale: es el formato que espera el modal.
function fechaValeInputStr(v) {
  const d = valeDate(v);
  if (!d) return null;
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

// Rehace el modelo que usa el modal a partir del vale guardado. El QR de un
// vale con folio vive en `inventario/{folio}` (una lectura); el de un vale con
// código generado se vuelve a dibujar a partir del propio `qrCode`, que es
// determinista.
async function valeParaModal(v) {
  const modelo = {
    nombre: v.nombre,
    categoria: v.categoria,
    monto: v.monto,
    fechaStr: fechaValeInputStr(v),
    qrCode: v.qrCode || (v.folio ? `${ESP.prefijoCodigo}${v.folio}` : ""),
    folio: v.folio || null,
    vencimiento: v.vencimiento || null,
    qrImageBase64: null,
    anulado: !!v.anulado,
    avisoQr: null,
  };

  if (modelo.folio) {
    try {
      const res = await qrImagenDeFolio(modelo.folio);
      if (res.ok && res.imagen) {
        modelo.qrImageBase64 = res.imagen;
      } else {
        // El vale existe y sus datos son los originales; lo que falta es la
        // imagen del QR en el inventario. Esto ya es una respuesta DEL
        // SERVIDOR: el folio no está, o está sin imagen.
        modelo.avisoQr =
          "Este vale existe, pero su QR ya no está en el inventario. " +
          "Usa el folio que aparece abajo.";
      }
    } catch (err) {
      // No se pudo LEER. No es que el vale ni su QR hayan desaparecido, así
      // que el mensaje tiene que ser otro: antes se confundían los dos casos
      // y un bache de red hacía creer que el QR se había perdido.
      console.error("[vales] no se pudo leer el QR de un folio:", err); // sin el folio: puede servir para canjear
      modelo.avisoQr =
        "No se pudo leer el inventario (revisa la conexión e inténtalo de nuevo). " +
        "El folio de abajo es el original del vale.";
    }
  }

  return modelo;
}

// Orden de los vales dentro de una orden reabierta: por folio ascendente; los
// que no tienen folio van al final, en el orden en que ya estaban (sort() es
// estable). El folio se compara como texto con orden numérico, sin Number().
function compararPorFolio(a, b) {
  const fa = folioDe(a);
  const fb = folioDe(b);
  if (!fa || !fb) return fa ? -1 : fb ? 1 : 0;
  return fa.localeCompare(fb, "es", { numeric: true });
}

// Vales que se muestran al pulsar "Ver" en `v`: toda su orden. Sale de lo que
// ya está cargado en `allVales`, sin consultar nada. Los anulados de la orden
// se dejan fuera, salvo el propio `v` (un anulado se sigue pudiendo consultar).
// Un vale sin `batchId` (anterior a las órdenes) se abre solo, como siempre.
function valesDeLaOrden(v) {
  const lote = typeof v.batchId === "string" ? v.batchId : "";
  if (!lote) return { vales: [v], indice: 0 };
  const esElTocado = (o) => o === v || (v.id != null && o.id === v.id);
  const vales = allVales.filter((o) => o.batchId === lote && (!o.anulado || esElTocado(o)));
  // `v` va siempre, aunque el historial se haya recargado entretanto.
  if (!vales.some(esElTocado)) vales.push(v);
  vales.sort(compararPorFolio);
  return { vales, indice: vales.findIndex(esElTocado) };
}

// Botón "Ver" de una fila: reabre la orden de ese vale, sin crear ninguno nuevo.
function botonVerVale(v) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-ver";
  btn.textContent = "Ver";
  btn.title = v.anulado ? "Ver el vale anulado (sólo consulta)" : "Ver el vale";
  btn.addEventListener("click", () => abrirValeExistente(v, btn));
  return btn;
}

async function abrirValeExistente(v, btn) {
  if (btn.disabled) return; // evita reabrirlo dos veces mientras carga el QR
  btn.disabled = true;
  try {
    const { vales, indice } = valesDeLaOrden(v);
    // Si alguno no se puede preparar no se abre nada: mejor el aviso que una
    // orden a medias.
    const modelos = await Promise.all(vales.map(valeParaModal));
    openQrModal(modelos, indice);
  } catch (err) {
    console.error("[vales] no se pudo reabrir el vale:", err);
    alert(mensajeError(err, "abrir el vale"));
  } finally {
    btn.disabled = false;
  }
}

// Celda de acciones de una fila (historial y admin). "Ver" va SIEMPRE antes de
// "Anular": anular es la acción destructiva, no debe ser la única a mano.
function celdaAcciones(v, { conAnular }) {
  const td = document.createElement("td");
  const wrap = document.createElement("div");
  wrap.className = "acciones";

  if (sePuedeReabrir(v)) wrap.appendChild(botonVerVale(v));

  if (conAnular) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-anular";
    btn.title = "Anular";
    btn.textContent = "Anular";
    btn.addEventListener("click", () => anularUnaVez(v));
    wrap.appendChild(btn);
  }

  td.appendChild(wrap);
  return td;
}

// --- Confirmación con el PIN local (acciones sensibles) ---------------------
// Devuelve una promesa que resuelve true (PIN correcto) o false (cancelado).
let adminPinResolver = null;
function requestAdminPin(actionLabel) {
  // Si ya había un PIN pendiente, esa petición se da por CANCELADA antes de
  // abrir la nueva: su promesa resuelve false en vez de quedarse colgada para
  // siempre (el modal es uno solo y sólo puede responder a la última).
  const anterior = adminPinResolver;
  adminPinResolver = null;
  if (anterior) anterior(false);
  return new Promise((resolve) => {
    adminPinResolver = resolve;
    adminPinAction.textContent = actionLabel || "";
    adminPinInput.value = "";
    adminPinError.hidden = true;
    adminPinError.textContent = "";
    adminPinModal.hidden = false;
    setTimeout(() => adminPinInput.focus(), 40);
  });
}
function settleAdminPin(result) {
  adminPinModal.hidden = true;
  const resolve = adminPinResolver;
  adminPinResolver = null;
  if (resolve) resolve(result);
}
let comprobandoPin = false;
adminPinOk.addEventListener("click", async () => {
  if (comprobandoPin || !adminPinResolver) return;
  const valor = adminPinInput.value.trim();
  if (!valor) {
    adminPinInput.focus();
    return;
  }
  // El PIN es el de ESTE teléfono (js/pin-local.js): comprobarlo tarda unas
  // décimas. Mientras, no se acepta otro toque ni otro intento.
  comprobandoPin = true;
  adminPinOk.disabled = true;
  try {
    const r = await verificarPinLocal(valor);
    if (r.ok) {
      settleAdminPin(true);
      return;
    }
    // PIN incorrecto o en espera: la acción no procede hasta un PIN válido.
    adminPinError.textContent = r.mensaje;
    adminPinError.hidden = false;
    adminPinInput.value = "";
    adminPinInput.focus();
  } finally {
    comprobandoPin = false;
    adminPinOk.disabled = false;
  }
});
adminPinCancel.addEventListener("click", () => settleAdminPin(false));
adminPinModal.addEventListener("click", (e) => {
  if (e.target === adminPinModal) settleAdminPin(false);
});
adminPinInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    adminPinOk.click();
  } else if (e.key === "Escape") {
    settleAdminPin(false);
  }
});

// --- Anular un vale (borrado suave) — requiere confirmar con el PIN ----------
// Si el vale usaba un folio real de Combusa, ese folio VUELVE al inventario
// como "disponible": el vale de papel no se gastó, así que puede reasignarse.

/* Estado REAL del vale y de su folio, leído del servidor justo antes de
   anular. La fila de la tabla puede tener horas (no hay tiempo real): otro
   dispositivo pudo anular ya este vale y el folio pudo pasar a otra persona.

   Devuelve estado de anulación, folioAjeno o revisionNecesaria y el folio leído:
     yaAnulado   el vale ya no está activo (o ya no existe): no hay nada que
                 anular.
     devolver    el folio sigue asignado a ESTE ID de vale (además del lote): se
                 devuelve en el mismo lote.
     folioAjeno  el folio existe pero hoy está asignado a otro registro: la
                 anulación se BLOQUEA y no se modifica ningún documento.
     revisionNecesaria  estado sin dueño demostrable: se bloquea; no se
                 infiere propiedad ni se reparan datos.

   Vale HISTÓRICO con folio (sin `esquema`): se devuelve el folio sólo si el
   vínculo se demuestra con lo que guardaba la versión anterior, leído del
   servidor: el vale tiene batchId (texto no vacío), y su folio está
   'asignado', con ese mismo batchId, el mismo monto y SIN asignadoValeId. Es
   la misma condición que exige firestore.rules (devolucionHistorica). Si el
   folio tiene asignadoValeId de otro vale es folioAjeno; cualquier otra
   diferencia (sin batchId, lote o monto distinto, folio ausente o en otro
   estado) queda en revisionNecesaria.

   LANZA si no se puede leer: sin lectura fiable no se escribe nada.

   Esto es cortesía de interfaz (un mensaje claro y ni una escritura inútil).
   La protección de verdad está en firestore.rules, que rechaza la segunda
   anulación y la devolución de un folio que ya no es de este vale. */
async function comprobarAntesDeAnular(vale) {
  const snap = await withRetry(() => getDocFromServer(doc(db, ...rutaVales, vale.id)));
  if (!snap.exists() || snap.data().anulado === true) {
    return { yaAnulado: true, devolver: false, folioAjeno: false };
  }
  const actual = snap.data();
  const folio = folioDe(actual);
  if (!("folio" in actual) && actual.esquema === undefined) {
    return { yaAnulado: false, devolver: false, folioAjeno: false };
  }
  if (actual.esquema === undefined) {
    const lote = typeof actual.batchId === "string" ? actual.batchId : "";
    if (typeof actual.folio !== "string" || !folio || !lote) {
      return { yaAnulado: false, devolver: false, folioAjeno: false, revisionNecesaria: true };
    }
    const asignacion = await asignacionDeFolio(folio);
    const sinDueñoNuevo = !asignacion.asignadoValeId;
    const esSuya =
      asignacion.existe &&
      asignacion.status === "asignado" &&
      asignacion.batchId === lote &&
      Number(asignacion.monto) === Number(actual.monto) &&
      sinDueñoNuevo;
    const folioAjeno = asignacion.existe && asignacion.status === "asignado" && !sinDueñoNuevo;
    return {
      yaAnulado: false,
      devolver: esSuya,
      folioAjeno,
      revisionNecesaria: !esSuya && !folioAjeno,
      folio,
    };
  }
  if (actual.esquema !== 2 || !folio) {
    return { yaAnulado: false, devolver: false, folioAjeno: false, revisionNecesaria: true };
  }

  const asignacion = await asignacionDeFolio(folio);
  const esSuya =
    asignacion.existe &&
    asignacion.status === "asignado" &&
    asignacion.asignadoValeId === vale.id &&
    Boolean(actual.batchId) &&
    asignacion.batchId === actual.batchId;
  const folioAjeno = asignacion.existe && asignacion.status === "asignado" &&
    Boolean(asignacion.asignadoValeId) && asignacion.asignadoValeId !== vale.id;
  return {
    yaAnulado: false,
    devolver: esSuya,
    folioAjeno,
    revisionNecesaria: !esSuya && !folioAjeno,
    folio,
  };
}

async function anularVale(vale) {
  const { id, nombre } = vale;
  let folio = folioDe(vale);

  const ok = await requestAdminPin(
    `Anular el vale de "${nombre}". Dejará de contar en reportes.` +
      (folio ? ` El folio ${formatFolio(folio)} volverá al inventario.` : "")
  );
  if (!ok) return;

  /* Antes de escribir se lee del servidor cómo están HOY el vale y su folio.

     Esta comprobación va FUERA del try del lote y a propósito: si no se puede
     leer, se sale sin escribir NADA. Antes un fallo de red se confundía con
     "ese folio ya no existe", el vale se marcaba anulado y el folio se quedaba
     en 'asignado' para siempre, apuntando a un vale anulado y sin forma de
     recuperarlo desde la aplicación. Mejor no anular y que el usuario repita. */
  let previo;
  try {
    previo = await comprobarAntesDeAnular(vale);
  } catch (err) {
    console.error("Error al comprobar el vale antes de anular:", err);
    alert(mensajeError(err, "anular el vale"));
    return; // el vale NO se anula
  }

  if (previo.yaAnulado) {
    // Pantalla desactualizada: otro dispositivo ya lo anuló. No se escribe
    // nada (el folio puede ser ya de otra persona) y se refresca la lista.
    alert("Este vale ya estaba anulado. Actualizamos la lista; no se hizo ningún cambio.");
    await loadVales();
    return;
  }
  if (previo.folio) folio = previo.folio;
  if (previo.revisionNecesaria) {
    alert(
      "No se anuló: no podemos comprobar el vínculo de este vale con su folio. " +
      "Requiere revisión del registro y del inventario antes de continuar. No se modificó ningún dato."
    );
    return;
  }
  if (previo.folioAjeno) {
    // El vale sigue activo pero su folio está asignado a OTRO registro. No se
    // anula ni se toca nada: es una inconsistencia que hay que revisar a mano
    // (las reglas rechazarían igualmente la anulación).
    alert(
      `No se anuló: el folio ${formatFolio(folio)} está asignado a otro registro. ` +
        "No se hizo ningún cambio. Revisa el folio en la pestaña Inventario."
    );
    return;
  }
  const devolver = previo.devolver;

  try {
    // Un solo lote: o se anula el vale Y se devuelve el folio, o no pasa nada.
    const batch = writeBatch(db);
    // Quién anula: la cuenta abierta (las reglas lo comprueban con el token).
    const operador = operadorActual();
    if (!operador) throw new Error("No se reconoce la cuenta con la que entraste.");
    batch.update(doc(db, ...rutaVales, id), {
      anulado: true,
      anuladoEn: serverTimestamp(),
      anuladoPor: operador.nombre,
      anuladoPorUid: operador.uid,
    });
    if (devolver) batch.update(inventarioDocRef(folio), camposDevolucion(id));

    const commit = await commitConTiempo(batch);
    if (!commit.ok) {
      console.error("Error al anular:", commit.err);
      const rechazado = commit.err && commit.err.code === "permission-denied";
      // Agotar el tiempo no cancela la escritura: puede haberse anulado igual.
      // Ese aviso se queda tal cual; los demás fallos son concluyentes (el
      // lote es atómico, no cambió nada) y se traducen con mensajeError(),
      // que no afirma un motivo que un rechazo no demuestra.
      alert(
        commit.incierto
          ? "Se agotó el tiempo al anular. Puede que SÍ se haya anulado: " +
            "pulsa «Actualizar» y compruébalo antes de volver a intentarlo."
          : mensajeError(commit.err, "anular el vale")
      );
      if (rechazado) await loadVales();
      return;
    }

    if (devolver) {
      await refrescarInventario();
      showToast(`✅ Vale anulado · folio ${formatFolio(folio)} devuelto al inventario`);
    } else {
      showToast("✅ Vale anulado");
    }
    await loadVales();
  } catch (err) {
    console.error("Error al anular:", err);
    alert(mensajeError(err, "anular el vale"));
  }
}

/* Candado del botón «Anular»: mientras anularVale() corre para un vale (desde
   que pide el PIN hasta que termina, bien o mal), otro toque sobre ESE vale se
   ignora. Sin él, un doble toque pedía el PIN dos veces y podía lanzar dos
   lotes. Sólo envuelve la llamada: anularVale() no cambia. Se libera siempre
   en finally, también si anularVale lanza. */
const anulacionesEnCurso = new Set();
async function anularUnaVez(vale) {
  if (anulacionesEnCurso.has(vale.id)) return;
  anulacionesEnCurso.add(vale.id);
  try {
    await anularVale(vale);
  } finally {
    anulacionesEnCurso.delete(vale.id);
  }
}

// ===========================================================================
//  Navegación por pestañas
// ===========================================================================
tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.view;
    tabButtons.forEach((b) => b.classList.toggle("active", b === btn));
    for (const [name, el] of Object.entries(views)) el.hidden = name !== target;
    // Re-render por si cambiaron datos.
    if (target === "dashboard") renderDashboard();
    if (target === "admin") renderAdmin();
    // El inventario completo (con el base64 de cada QR) se descarga sólo al
    // abrir su pestaña, no al entrar a la app.
    if (target === "inventario") renderInventarioAdmin();
  });
});

// ===========================================================================
//  Filtros del historial (mes + nombre + categoría, en conjunto = AND)
// ===========================================================================
filtroCategoria.addEventListener("change", renderHistorial);
filtroMes.addEventListener("change", renderHistorial);
filtroNombre.addEventListener("input", renderHistorial);
filtroAnulados.addEventListener("change", renderHistorial);

// Mes actual por defecto en los selectores de mes.
filtroMes.value = currentMonthKey();
dashMes.value = currentMonthKey();

/* Folio bajo el nombre, en Historial y Admin. Se muestra tal cual está
   guardado (es un identificador). Los vales anteriores al inventario no tienen
   folio: se dice expresamente en vez de dejar un hueco. */
function folioHtml(v) {
  const folio = folioDe(v);
  return folio
    ? `<span class="folio-sub">Folio ${escapeHtml(formatFolio(folio))}</span>`
    : '<span class="folio-sub folio-sub--none">Sin folio</span>';
}

/* Monto de una fila (Historial y Admin). Un monto que no es un número válido
   (falta, texto, NaN) se muestra como «—» en vez de «$NaN». Sólo es
   presentación: las sumas y el dashboard no pasan por aquí. */
function montoCelda(monto) {
  const n = typeof monto === "string" && monto.trim() !== "" ? Number(monto) : monto;
  return typeof n === "number" && Number.isFinite(n) ? "$" + n.toLocaleString("es-MX") : "—";
}

// Vehículo de la entrega bajo el nombre (sólo si el vale lo trae; los
// anteriores y los de otros receptores no muestran nada).
function vehiculoHtml(v) {
  return typeof v.vehiculo === "string" && v.vehiculo
    ? `<span class="hist-vehiculo">Vehículo: ${escapeHtml(v.vehiculo)}</span>`
    : "";
}

/* Etiqueta de un vale anulado en el Historial, con la fecha y quién lo anuló si
   quedaron guardados (los anulados antiguos pueden no tener anuladoEn ni anuladoPor). */
function anuladoHtml(v) {
  const d = toDate(v.anuladoEn);
  const fecha = d
    ? " · " + d.toLocaleDateString("es-MX", { day: "2-digit", month: "short", year: "numeric" })
    : "";
  const quien = typeof v.anuladoPor === "string" && v.anuladoPor.trim() ? ` · por ${v.anuladoPor.trim()}` : "";
  return `<span class="hist-anulado">Anulado${escapeHtml(fecha + quien)}</span>`;
}

function renderHistorial() {
  const cat = filtroCategoria.value;
  const mes = filtroMes.value; // "YYYY-MM" o ""
  const busqueda = filtroNombre.value; // nombre o folio
  // «Mostrar anulados» sólo AÑADE filas para consulta: los mismos filtros
  // aplican, y el total y el contador siguen siendo sólo de vales vigentes.
  const conAnulados = filtroAnulados.checked;

  const vales = (conAnulados ? allVales : activos(allVales)).filter((v) => {
    if (cat && v.categoria !== cat) return false;
    if (mes && monthKey(valeDate(v)) !== mes) return false;
    if (!coincideBusqueda(v, busqueda)) return false;
    return true;
  });

  tbody.innerHTML = "";
  let total = 0;
  let vigentes = 0;
  let anulados = 0;

  for (const v of vales) {
    const anulado = Boolean(v.anulado);
    if (anulado) {
      anulados++;
    } else {
      vigentes++;
      total += Number(v.monto) || 0;
    }
    const tr = document.createElement("tr");
    tr.className = "row-" + catSlug(v.categoria) + (anulado ? " row-hist-anulada" : "");
    tr.innerHTML = `
      <td class="hist-nombre">${escapeHtml(v.nombre)}${vehiculoHtml(v)}${folioHtml(v)}${anulado ? anuladoHtml(v) : ""}</td>
      <td class="hist-folio">${folioDe(v) ? `Folio ${escapeHtml(formatFolio(folioDe(v)))}` : "Sin folio"}</td>
      <td class="col-categoria"><span class="badge badge--${catSlug(v.categoria)}">${escapeHtml(
      v.categoria
    )}</span></td>
      <td class="num hist-monto">${montoCelda(v.monto)}</td>
      <td class="hist-fecha">${formatFechaVale(v)}</td>
      <td class="col-registrado">${escapeHtml(v.registradoPor || "")}</td>
      <td class="notas col-notas">${escapeHtml(v.notas || "")}</td>
    `;
    // Un anulado sólo se puede VER (modo consulta); nunca volver a anular.
    tr.appendChild(celdaAcciones(v, { conAnular: !anulado }));
    tbody.appendChild(tr);
  }

  emptyState.hidden = vales.length > 0;
  totalEl.textContent = "$" + total.toLocaleString("es-MX");
  countEl.textContent = String(vigentes);
  totalAnuladosEl.hidden = anulados === 0;
  totalAnuladosEl.textContent = `${anulados} ${anulados === 1 ? "anulado" : "anulados"}`;
}

// ===========================================================================
//  Dashboard  (sólo lectura: filtra y agrega `allVales` en memoria)
// ===========================================================================
//  Flujo: allVales → dashRecords() → filterDashboardVales(dashFilters) →
//  agregaciones puras (dashboard-data.js) → render de cada widget.
//  Estado de UI (no se persiste): filtros, detalle abierto y "Ver todos".
//  TODO: filtro Área — requiere un campo real `area` en los vales (hoy no existe;
//        no derivar de PERSONAS.depto).
//  TODO: filtro Unidad — pendiente de producto
const TOP_VISIBLE = 5;

let dashFilters = { ...EMPTY_FILTERS, ...monthRange(currentMonthKey()) };
let dashDetail = null; // nombre del solicitante abierto en el detalle
let dashExpanded = false; // Top: mostrar todos vs top 5
let dashChart = null; // instancia de Chart.js

// Gráfica en móvil (< 600px): apilada con los 5 solicitantes de más importe en
// la ventana y el resto en «Otros»; debajo, el desglose por solicitante. Al
// cruzar el umbral se vuelve a dibujar.
const dashMobileMQ = window.matchMedia("(max-width: 599.98px)");
dashMobileMQ.addEventListener("change", () => renderDashboard());
const DASH_HINT_DESKTOP = dashChartHint.textContent;
const DASH_HINT_MOBILE = "Toca un mes para ver su desglose; toca un color para ver el detalle.";
const DASH_MOBILE_SERIES = 5;
const DASH_OTROS_COLOR = "#5b6573";

function defaultDashFilters() {
  return { ...EMPTY_FILTERS, ...monthRange(currentMonthKey()) };
}

// Normaliza cada vale una sola vez por render (fecha ya resuelta).
function dashRecords() {
  return allVales.map((v) => ({
    id: v.id,
    nombre: v.nombre || "",
    categoria: v.categoria || "",
    monto: v.monto,
    date: valeDate(v),
    anulado: Boolean(v.anulado),
    // Sin qrCode: el código canjeable nunca se muestra en analítica.
    folio: v.folio != null && String(v.folio).trim() !== "" ? String(v.folio).trim() : "",
  }));
}

function setDashFilters(patch) {
  dashFilters = { ...dashFilters, ...patch };
  // Con un rango invertido se intercambian los extremos: siempre hay UN periodo válido.
  if (dashFilters.dateFrom && dashFilters.dateTo && dashFilters.dateFrom > dashFilters.dateTo) {
    [dashFilters.dateFrom, dashFilters.dateTo] = [dashFilters.dateTo, dashFilters.dateFrom];
  }
  dashExpanded = false;
  renderDashboard();
}

dashMes.addEventListener("change", () => {
  // El mes es un preset del rango canónico; vacío = volver al mes actual.
  setDashFilters(monthRange(dashMes.value || currentMonthKey()));
});
dashFrom.addEventListener("change", () => setDashFilters({ dateFrom: dashFrom.value }));
dashTo.addEventListener("change", () => setDashFilters({ dateTo: dashTo.value }));
dashPersona.addEventListener("change", () => setDashFilters({ persona: dashPersona.value }));
dashTipo.addEventListener("change", () => setDashFilters({ tipo: dashTipo.value }));
dashClear.addEventListener("click", () => {
  // Limpia filtros; el detalle abierto (si lo hay) se conserva y se recalcula.
  dashFilters = defaultDashFilters();
  dashExpanded = false;
  renderDashboard();
});
dashVerTodos.addEventListener("click", () => {
  dashExpanded = !dashExpanded;
  renderDashboard();
});
dashTop.addEventListener("click", (e) => {
  const row = e.target.closest(".lb-row[data-name]");
  if (!row) return;
  if (dashDetail === row.dataset.name) closeDashDetail();
  else openDashDetail(row.dataset.name);
});

// Detalle del solicitante: panel por encima del Dashboard. Abrirlo no mueve la
// página; al cerrarlo se vuelve a la misma posición y al control de origen.
// Los filtros (incluido el mes elegido en la gráfica) no se tocan.
let dashDetailOpenDays = new Set(); // días desplegados ("YYYY-MM-DD" | "sin-fecha")
let dashDetailRows = []; // vales activos del solicitante abierto (ya filtrados)
let dashDetailReturn = null; // { y, focus } para volver al cerrar

function openDashDetail(name) {
  if (!name) return closeDashDetail();
  if (!dashDetail) {
    dashDetailReturn = { y: window.scrollY, focus: document.activeElement };
  }
  if (dashDetail !== name) {
    dashDetailOpenDays = new Set();
    dashDetailQ.value = "";
    dashDetailScroll.scrollTop = 0;
  }
  dashDetail = name;
  renderDashboard();
  dashDetailClose.focus({ preventScroll: true });
}

function closeDashDetail() {
  if (!dashDetail) return;
  const name = dashDetail;
  const ret = dashDetailReturn;
  dashDetail = null;
  dashDetailReturn = null;
  renderDashboard();
  if (ret) window.scrollTo(0, ret.y);
  // Foco de vuelta al control de origen. El Top y el desglose se vuelven a
  // pintar: si el origen era una de sus filas, se busca la nueva por nombre.
  // Desde la gráfica (sin foco propio) no se mueve el foco.
  const origen = ret?.focus;
  let target = null;
  if (origen && origen !== document.body) {
    if (origen.isConnected) target = origen;
    else if (origen.dataset?.name) {
      const sel = `[data-name="${CSS.escape(name)}"]`;
      target = dashTop.querySelector(sel) || dashDesgloseList.querySelector(sel);
    }
  }
  target?.focus?.({ preventScroll: true });
  if (ret) window.scrollTo(0, ret.y);
}

dashDetailClose.addEventListener("click", closeDashDetail);
dashDetailBackdrop.addEventListener("click", closeDashDetail);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && dashDetail && !dashDetailEl.hidden) closeDashDetail();
});
dashDetailDays.addEventListener("click", (e) => {
  const head = e.target.closest(".dash-day-head[data-day]");
  if (!head || dashDetailQ.value.trim()) return; // con búsqueda, los días se muestran abiertos
  const day = head.dataset.day;
  if (dashDetailOpenDays.has(day)) dashDetailOpenDays.delete(day);
  else dashDetailOpenDays.add(day);
  renderDashDetailDays();
});
dashDetailQ.addEventListener("input", () => renderDashDetailDays());

function fillDashSelect(select, values, current) {
  const first = select.options[0];
  select.replaceChildren(first);
  for (const v of values) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = v;
    select.appendChild(opt);
  }
  // Un valor filtrado que ya no aparece en los datos se conserva visible.
  if (current && !values.includes(current)) {
    const opt = document.createElement("option");
    opt.value = current;
    opt.textContent = current;
    select.appendChild(opt);
  }
  select.value = current;
}

function shortDay(iso) {
  return parseDateInput(iso).toLocaleDateString("es-MX", { day: "2-digit", month: "short" });
}

function periodLabel({ dateFrom, dateTo }) {
  const mk = rangeMonthKey(dateFrom, dateTo);
  if (mk) {
    const [y, m] = mk.split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString("es-MX", { month: "long", year: "numeric" });
  }
  if (dateFrom && dateTo) return `${shortDay(dateFrom)} – ${shortDay(dateTo)} ${dateTo.slice(0, 4)}`;
  if (dateFrom) return `Desde ${shortDay(dateFrom)} ${dateFrom.slice(0, 4)}`;
  if (dateTo) return `Hasta ${shortDay(dateTo)} ${dateTo.slice(0, 4)}`;
  return "Todo el historial";
}

function renderDashboard() {
  const records = dashRecords();
  const f = dashFilters;

  // --- Controles: reflejan el estado único -------------------------------
  const personas = [...new Set(records.map((r) => r.nombre).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "es"));
  const tipos = [...new Set(records.map((r) => r.categoria).filter(Boolean))]
    .sort((a, b) => categoriasDelEspacio().indexOf(a) - categoriasDelEspacio().indexOf(b));
  fillDashSelect(dashPersona, personas, f.persona);
  fillDashSelect(dashTipo, tipos, f.tipo);
  dashFrom.value = f.dateFrom;
  dashTo.value = f.dateTo;
  const presetMonth = rangeMonthKey(f.dateFrom, f.dateTo);
  dashMes.value = presetMonth || "";
  renderDashChips(presetMonth);

  // --- Población filtrada (la MISMA para todos los widgets) --------------
  const filtered = filterDashboardVales(records, f);
  const metrics = calculateDashboardMetrics(filtered);
  // Aviso de alcance: con Persona o Tipo activos, las KPI de abajo NO son el
  // total del periodo. Sin esas dimensiones no se muestra nada.
  const scope = filterScopeLabel(f);
  dashScope.textContent = scope || "";
  dashScope.hidden = !scope;
  dashCount.textContent = String(metrics.count);
  dashTotal.textContent = money(metrics.total);
  renderDashTrend(records, metrics.total, presetMonth);
  renderDashPulso(records, presetMonth);
  const cat = (name) => metrics.byTipo.get(name) || { count: 0, total: 0 };
  dashEmp.textContent = `${cat("Empleado").count} · ${money(cat("Empleado").total)}`;
  dashFam.textContent = `${cat("Familia").count} · ${money(cat("Familia").total)}`;
  dashSoc.textContent = `${cat("Socio").count} · ${money(cat("Socio").total)}`;
  dashSocCard.hidden = cat("Socio").count === 0;
  // Personal: la tarjeta del titular, siempre (es su uso principal).
  const pred = predeterminado();
  dashTitCard.hidden = !pred;
  if (pred) dashTit.textContent = `${cat(pred.categoria).count} · ${money(cat(pred.categoria).total)}`;

  const ranking = aggregateTopRequesters(filtered);
  // Color fijo por solicitante (no depende de filtros): el mismo en Top, gráfica y leyenda.
  const colors = assignRequesterColors(
    ESP && ESP.catalogo === "fijo" ? PERSONAS.map((p) => p.nombre) : nombresCatalogo,
    records.map((r) => r.nombre || "Sin nombre")
  );
  renderDashTop(ranking, colors, dashPrevComparison(records, ranking, presetMonth));
  renderDashDetail(filtered, records);
  renderDashChart(records, ranking, colors);
}

// Mes anterior comparable: con el mes en curso sin terminar, sólo sus mismos
// días (al día 10, el 1–10 del mes anterior); con un mes cerrado, completo.
function dashPrevMonth(presetMonth) {
  const prev = lastNMonths(presetMonth, 2)[0];
  const cutoff = stretchCutoff(presetMonth, new Date());
  return {
    key: prev.key,
    range: comparableRange(prev.key, cutoff),
    label: cutoff ? `1–${cutoff} ${prev.label}` : prev.label,
  };
}

// Comparación por solicitante vs el mes anterior con los mismos filtros
// Persona/Tipo. Sólo con preset de mes (igual que renderDashTrend): con un
// rango personalizado no hay "mes anterior" equivalente y devuelve null.
function dashPrevComparison(records, ranking, presetMonth) {
  if (!presetMonth) return null;
  const prev = dashPrevMonth(presetMonth);
  const prevRanking = aggregateTopRequesters(
    filterDashboardVales(records, { ...dashFilters, ...prev.range })
  );
  return { label: prev.label, byName: compareWithPrevious(ranking, prevRanking) };
}

// Marca "↑ $X" / "↓ $X" / "=" / "nuevo" junto al monto de un solicitante.
// Las flechas van ocultas al lector de pantalla, que oye la frase completa.
function dashDeltaHtml(c, prevLabel) {
  if (!c) return "";
  const amount = money(Math.abs(c.diff));
  const [cls, visible, spoken] =
    c.trend === "up" ? ["up", `↑ ${amount}`, `sube ${amount} vs ${prevLabel}`]
    : c.trend === "down" ? ["down", `↓ ${amount}`, `baja ${amount} vs ${prevLabel}`]
    : c.trend === "same" ? ["flat", "=", `igual que ${prevLabel}`]
    : ["flat", "nuevo", `nuevo: sin vales en ${prevLabel}`];
  return (
    `<span class="lb-delta stat-trend stat-trend--${cls}" title="${escapeHtml(spoken)}">` +
    `<span aria-hidden="true">${visible}</span><span class="sr-only">, ${escapeHtml(spoken)}</span></span>`
  );
}

function renderDashChips(presetMonth) {
  const f = dashFilters;
  const chips = [];
  const isDefault = presetMonth === currentMonthKey();
  chips.push({
    label: presetMonth ? `Periodo: ${periodLabel(f)}` : `Rango personalizado: ${periodLabel(f)}`,
    clear: isDefault ? null : () => ({ ...monthRange(currentMonthKey()) }),
  });
  if (f.persona) chips.push({ label: `Persona: ${f.persona}`, clear: () => ({ persona: "" }) });
  if (f.tipo) chips.push({ label: `Tipo: ${f.tipo}`, clear: () => ({ tipo: "" }) });

  dashChips.innerHTML = "";
  for (const chip of chips) {
    const el = document.createElement("span");
    el.className = "dash-chip";
    el.textContent = chip.label;
    if (chip.clear) {
      const x = document.createElement("button");
      x.type = "button";
      x.className = "dash-chip-x";
      x.setAttribute("aria-label", `Quitar ${chip.label}`);
      x.textContent = "✕";
      x.addEventListener("click", () => setDashFilters(chip.clear()));
      el.appendChild(x);
    }
    dashChips.appendChild(el);
  }
  dashClear.hidden = !f.persona && !f.tipo && isDefault;
}

// Comparación contra el mes anterior: sólo con preset de mes y si ese mes tuvo
// vales activos con las mismas dimensiones (evita porcentajes engañosos).
function renderDashTrend(records, total, presetMonth) {
  dashTrend.hidden = true;
  if (!presetMonth) return;
  const prev = dashPrevMonth(presetMonth);
  const prevMetrics = calculateDashboardMetrics(
    filterDashboardVales(records, { ...dashFilters, ...prev.range })
  );
  if (prevMetrics.count === 0) return;
  const anterior = prevMetrics.total;
  const cambio = anterior ? Math.round(((total - anterior) / anterior) * 100) : 0;
  const direccion = cambio > 0 ? "up" : cambio < 0 ? "down" : "flat";
  const flecha = cambio > 0 ? "↑" : cambio < 0 ? "↓" : "→";
  dashTrend.className = `stat-trend stat-trend--${direccion}`;
  dashTrend.textContent = `${flecha} ${Math.abs(cambio)}% vs ${prev.label}`;
  dashTrend.hidden = false;
}

// --- Pulso de operación --------------------------------------------------
const mesCorto = (key) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("es-MX", { month: "short" });
};
const mesLargo = (key) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("es-MX", { month: "long" });
};
function pulsoPct(p) {
  if (p === null) return '<span class="pulso-pct pulso-pct--na">—</span>';
  const signo = p > 0 ? "↑" : p < 0 ? "↓" : "=";
  const cls = p >= 30 ? "pulso-pct--alto" : p > 0 ? "pulso-pct--sube" : "pulso-pct--baja";
  return `<span class="pulso-pct ${cls}">${signo} ${Math.abs(p)}%</span>`;
}

function renderDashPulso(records, presetMonth) {
  if (!presetMonth) {
    dashPulsoSub.textContent = "Elige un mes en «Mes» para ver el pulso: compara meses, no rangos personalizados.";
    dashPulsoBody.innerHTML = "";
    dashPulso.classList.add("dash-pulso--off");
    return;
  }
  dashPulso.classList.remove("dash-pulso--off");
  const p = operationPulse(records, { persona: dashFilters.persona, tipo: dashFilters.tipo }, presetMonth, new Date());
  const tramo = (k) => (p.cutoff ? `1–${p.cutoff} ${mesCorto(k)}` : mesCorto(k));
  dashPulsoSub.textContent = p.cutoff
    ? `Del 1 al ${p.cutoff} de ${mesLargo(presetMonth)} contra los mismos días de los meses anteriores.`
    : `${mesLargo(presetMonth).replace(/^./, (c) => c.toUpperCase())} completo contra los meses anteriores.`;
  if (!p.refs.length) {
    dashPulsoBody.innerHTML = '<p class="empty">Todavía no hay meses anteriores con vales para comparar.</p>';
    return;
  }
  const ant = p.refs[0];
  const promLabel = p.refs.length === 1 ? tramo(ant.key)
    : `${mesCorto(p.refs.at(-1).key)}–${mesCorto(ant.key)}`;
  const g = p.gasto;
  const a = p.anulaciones;
  const fila = (name, detalle, marca) =>
    `<li><button type="button" class="pulso-row" data-name="${escapeHtml(name)}">` +
    `<span class="pulso-name">${escapeHtml(name)}</span>` +
    `<span class="pulso-det">${detalle}</span>${marca}</button></li>`;
  const lista = (items, vacio) => items.length
    ? `<ul class="pulso-list">${items.join("")}</ul>`
    : `<p class="pulso-ok">${vacio}</p>`;
  const MAX = 5;
  const recorta = (arr) => arr.slice(0, MAX).concat(
    arr.length > MAX ? [`<li class="pulso-mas muted">y ${arr.length - MAX} más</li>`] : []);
  const gastoAlto = recorta(p.gastoAlto.map((x) => fila(
    x.name,
    x.nuevo ? `${money(x.total)} · sin gasto en ${promLabel}` : `${money(x.total)} · su promedio ${money(x.promedio)}`,
    x.nuevo ? '<span class="pulso-pct pulso-pct--alto">nuevo</span>' : pulsoPct(x.pct)
  )));
  const masSeguido = recorta(p.masSeguido.map((x) => fila(
    x.name,
    `${x.cargas} días de carga · cada ${x.cada} días (antes cada ${x.cadaAntes})`,
    `<span class="pulso-pct pulso-pct--alto">${x.veces}×</span>`
  )));
  dashPulsoBody.innerHTML =
    (p.pocosDias ? '<p class="pulso-aviso">Van pocos días del mes: las señales pueden cambiar mucho.</p>' : "") +
    '<div class="pulso-kpis">' +
      `<div class="pulso-kpi"><span class="stat-label">Gasto vs ${escapeHtml(tramo(ant.key))}</span>` +
        `<strong>${pulsoPct(g.vsAnterior)}</strong><span class="muted">${money(g.total)} vs ${money(g.anterior)}</span></div>` +
      `<div class="pulso-kpi"><span class="stat-label">Gasto vs promedio ${escapeHtml(promLabel)}</span>` +
        `<strong>${pulsoPct(g.vsPromedio)}</strong><span class="muted">${money(g.total)} vs ${money(g.promedio)}</span></div>` +
      `<div class="pulso-kpi"><span class="stat-label">Anulaciones</span>` +
        `<strong class="pulso-num">${a.actual}</strong><span class="muted">de ${a.vales} ${a.vales === 1 ? "vale" : "vales"} · ${a.anterior} en ${escapeHtml(tramo(ant.key))}</span></div>` +
    "</div>" +
    '<div class="pulso-cols">' +
      `<div class="pulso-col"><h3>Gastan más que su promedio</h3>${lista(gastoAlto, "Nadie gasta bastante más que su promedio.")}</div>` +
      `<div class="pulso-col"><h3>Cargan más seguido</h3>${lista(masSeguido, "Nadie carga bastante más seguido que antes.")}</div>` +
    "</div>";
}
dashPulsoBody.addEventListener("click", (e) => {
  const row = e.target.closest(".pulso-row[data-name]");
  if (row) openDashDetail(row.dataset.name);
});

function renderDashTop(ranking, colors, comparison) {
  dashTopEmpty.hidden = ranking.length > 0;
  const top1 = ranking.length ? ranking[0].total : 0;
  const visibles = dashExpanded ? ranking : ranking.slice(0, TOP_VISIBLE);
  // El seleccionado siempre queda visible aunque esté fuera del top 5.
  if (dashDetail && !visibles.some((r) => r.name === dashDetail)) {
    const sel = ranking.find((r) => r.name === dashDetail);
    if (sel) visibles.push(sel);
  }

  /* El botón de "ver todos" dice lo que el Top NO está mostrando: cuántos
     solicitantes quedan fuera y por cuánto importe. Un "Ver todos" a secas
     deja creer que las filas visibles son el periodo completo, que es
     exactamente la confusión que este cambio quita.
     Se calcula contra las filas visibles REALES —el seleccionado puede estar
     entre ellas aunque caiga fuera del top 5—, así que lo oculto más lo
     visible siempre suma el total de solicitantes del periodo. */
  const oculto = dashExpanded ? null : topHiddenSummary(ranking, visibles);
  dashVerTodos.hidden = dashExpanded ? ranking.length <= TOP_VISIBLE : !oculto;
  dashVerTodos.textContent = dashExpanded
    ? "Ver menos"
    : oculto
      ? `+${oculto.hiddenCount} ${oculto.hiddenCount === 1 ? "solicitante" : "solicitantes"} · ${money(oculto.hiddenTotal)}`
      : "Ver todos";
  dashVerTodos.setAttribute(
    "aria-label",
    dashExpanded ? "Ver menos solicitantes" : "Ver todos los solicitantes del periodo"
  );

  dashTop.innerHTML = "";
  for (const r of visibles) {
    const rank = ranking.indexOf(r) + 1;
    const pct = top1 ? Math.max(2, Math.round((r.total / top1) * 100)) : 0;
    const color = colors.get(r.name);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "lb-row" + (r.name === dashDetail ? " lb-row--selected" : "") + (comparison ? " lb-row--delta" : "");
    row.dataset.name = r.name;
    row.setAttribute("aria-pressed", String(r.name === dashDetail));
    row.innerHTML =
      `<span class="lb-rank">${rank}</span>` +
      `<span class="lb-dot" style="background:${color}"></span>` +
      `<span class="lb-name">${escapeHtml(r.name)}</span>` +
      `<span class="lb-bar"><span class="lb-bar-fill" style="width:${pct}%;background:${color}"></span></span>` +
      `<span class="lb-amount">${money(r.total)} <span class="muted">(${r.count})</span></span>` +
      (comparison ? dashDeltaHtml(comparison.byName.get(r.name), comparison.label) : "");
    dashTop.appendChild(row);
  }
}

function renderDashDetail(filtered, records) {
  const open = Boolean(dashDetail);
  dashDetailEl.hidden = !open;
  dashDetailBackdrop.hidden = !open;
  document.documentElement.classList.toggle("dash-detail-open", open);
  if (!open) {
    dashDetailRows = [];
    return;
  }
  const rows = requesterDetailRows(filtered, dashDetail);
  dashDetailRows = rows;
  dashDetailName.textContent = dashDetail;
  const total = rows.reduce((s, r) => s + (Number(r.monto) || 0), 0);
  // Periodo · categoría · formato: los mismos datos que daba el resumen.
  const tipos = [...new Set(rows.map((r) => r.categoria).filter(Boolean))].join(" / ");
  // Formato derivado (con folio = físico Combusa; sin folio = digital).
  const fisicos = rows.filter((r) => r.folio).length;
  const digitales = rows.length - fisicos;
  const formato = !rows.length ? ""
    : !digitales ? "Físico"
    : !fisicos ? "Digital"
    : `${fisicos} ${fisicos === 1 ? "físico" : "físicos"} · ${digitales} ${digitales === 1 ? "digital" : "digitales"}`;
  // Espacios duros dentro de cada dato: al envolver, «2 digitales» no se parte.
  dashDetailMeta.textContent = [periodLabel(dashFilters), tipos, formato && `Formato: ${formato}`]
    .filter(Boolean).join(" · ").replace(/(\d) /g, "$1\u00a0");
  dashDetailTotal.textContent = money(total);
  dashDetailCount.textContent = String(rows.length);
  dashDetailCountLabel.textContent = rows.length === 1 ? "vale activo" : "vales activos";
  dashDetailSummary.setAttribute("aria-label",
    `${rows.length} ${rows.length === 1 ? "vale activo" : "vales activos"} · ${money(total)}`);
  dashDetailSummary.hidden = rows.length === 0;
  dashDetailTools.hidden = rows.length === 0;
  dashDetailEmpty.hidden = rows.length > 0;
  renderDashDetailWeeks(records);
  renderDashDetailDays();
}

// Fin de la ventana semanal: hoy, o el último día del periodo si ya pasó
// (al revisar noviembre se ven las 8 semanas que terminan en noviembre).
function dashWeeksEnd() {
  const hoy = new Date();
  if (!dashFilters.dateTo) return hoy;
  const fin = parseDateInput(dashFilters.dateTo);
  return fin < hoy ? fin : hoy;
}

const dashShortDate = (d) =>
  d.toLocaleDateString("es-MX", { day: "numeric", month: "short" }).replace(".", "");

// Montos compactos para la etiqueta de cada barra: $850 · $1.2k · $12k.
function compactMoney(n) {
  if (n < 1000) return "$" + Math.round(n);
  const k = n / 1000;
  return "$" + (k < 10 ? k.toFixed(1).replace(/\.0$/, "") : Math.round(k)) + "k";
}

// «Gasto por semana»: 8 barras de lunes a domingo con todos los vales activos
// del solicitante (sin el filtro de periodo). Las semanas que caen en el
// periodo elegido van en color; la semana en curso, rayada, porque aún no
// termina. Debajo, una lectura corta: promedio reciente vs anterior y aviso
// de pico si una sola semana concentra la mitad del gasto.
function renderDashDetailWeeks(records) {
  const weeks = weeklySpend(records, dashDetail, dashWeeksEnd());
  const max = Math.max(...weeks.map((w) => w.total));
  dashDetailWeeks.hidden = false;
  if (max <= 0) {
    dashDetailWeeksBars.innerHTML = "";
    dashDetailWeeksRead.textContent = "Sin vales en estas 8 semanas.";
    return;
  }
  const { dateFrom, dateTo } = dashFilters;
  dashDetailWeeksBars.innerHTML = weeks.map((w) => {
    const enPeriodo = (!dateTo || isoDay(w.start) <= dateTo) && (!dateFrom || isoDay(w.end) >= dateFrom);
    const pct = w.total > 0 ? Math.max(4, Math.round((w.total / max) * 100)) : 0;
    const etiqueta = `Semana del ${dashShortDate(w.start)} al ${dashShortDate(w.end)}` +
      `${w.enCurso ? " (en curso)" : ""}: ${money(w.total)}, ${w.count} ${w.count === 1 ? "vale" : "vales"}`;
    return `<li class="sem${enPeriodo ? " sem--periodo" : ""}${w.enCurso ? " sem--curso" : ""}" aria-label="${escapeHtml(etiqueta)}" title="${escapeHtml(etiqueta)}">` +
      `<span class="sem-monto" aria-hidden="true">${w.total > 0 ? compactMoney(w.total) : ""}</span>` +
      `<span class="sem-barra" aria-hidden="true"><span style="height:${pct}%"></span></span>` +
      `<span class="sem-fecha" aria-hidden="true">${w.enCurso ? "esta" : escapeHtml(dashShortDate(w.start))}</span>` +
      `</li>`;
  }).join("");
  const r = weeklyReading(weeks);
  const partes = [];
  if (r.recientes && r.previas) {
    const flecha = r.cambio == null ? "" : r.cambio >= 0 ? "↑" : "↓";
    const cambio = r.cambio == null ? (r.promReciente > 0 ? " (antes no cargaba)" : "")
      : ` (${flecha}\u00a0${Math.abs(Math.round(r.cambio * 100))}%)`;
    partes.push(`Promedio por semana: ${money(Math.round(r.promReciente))} en las últimas ${r.recientes}` +
      ` vs ${money(Math.round(r.promPrevio))} en las ${r.previas} anteriores${cambio}.`);
  }
  if (r.pico) {
    partes.push(`La semana del ${dashShortDate(r.pico.start)} concentra el ${Math.round(r.pico.share * 100)}% del gasto: parece un pico.`);
  }
  dashDetailWeeksRead.textContent = partes.join(" ");
}

// Clave local del día de un vale ("YYYY-MM-DD"); sin fecha → "sin-fecha".
function dashDayKey(d) {
  if (!d) return "sin-fecha";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Días del detalle (más reciente primero, «Sin fecha» al final). Cada día va
// contraído con su cantidad y subtotal; al buscar un folio se muestran sólo
// los días con coincidencias, abiertos, para que se vea la fecha del vale.
function renderDashDetailDays() {
  const rows = dashDetailRows;
  const qDigits = dashDetailQ.value.replace(/\D/g, "");
  const buscando = dashDetailQ.value.trim() !== "";
  const groups = new Map();
  for (const r of rows) {
    const key = dashDayKey(r.date);
    if (!groups.has(key)) groups.set(key, { key, date: r.date, rows: [], subtotal: 0 });
    const g = groups.get(key);
    g.rows.push(r);
    g.subtotal += Number(r.monto) || 0;
  }
  // requesterDetailRows ya ordena por fecha descendente (sin fecha al final).
  let matches = 0;
  const html = [];
  for (const g of groups.values()) {
    const visibles = buscando
      ? g.rows.filter((r) => qDigits && r.folio && r.folio.replace(/\D/g, "").includes(qDigits))
      : g.rows;
    if (buscando && !visibles.length) continue;
    matches += buscando ? visibles.length : 0;
    const open = buscando || dashDetailOpenDays.has(g.key);
    const fecha = g.date
      ? g.date.toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
      : "Sin fecha";
    const n = g.rows.length;
    const panelId = `dash-day-${g.key}`;
    html.push(
      `<section class="dash-day${open ? " dash-day--open" : ""}">` +
      `<button type="button" class="dash-day-head" data-day="${g.key}" aria-expanded="${open}" aria-controls="${panelId}"${buscando ? ' aria-disabled="true"' : ""}>` +
      `<span class="dash-day-chev" aria-hidden="true"></span>` +
      `<span class="dash-day-date">${escapeHtml(fecha)}</span>` +
      `<span class="dash-day-count">${n} ${n === 1 ? "vale" : "vales"}</span>` +
      `<span class="dash-day-sub">${money(g.subtotal)}</span>` +
      `</button>` +
      `<ul class="dash-day-list" id="${panelId}"${open ? "" : " hidden"}>` +
      visibles.map((r) =>
        `<li class="dash-day-vale"><span class="dash-code">${r.folio ? `Folio ${escapeHtml(formatFolio(r.folio))}` : '<span class="muted">Digital · sin folio</span>'}</span>` +
        `<span class="dash-day-monto">${money(r.monto)}</span></li>`
      ).join("") +
      `</ul></section>`
    );
  }
  dashDetailDays.innerHTML = html.join("");
  dashDetailDays.hidden = rows.length === 0;
  dashDetailQStatus.textContent = !buscando ? ""
    : !qDigits ? "Escribe los dígitos del folio."
    : matches === 0 ? "Ningún folio coincide en este detalle."
    : `${matches} ${matches === 1 ? "coincidencia" : "coincidencias"}`;
}

function renderDashChart(records, periodRanking, colors) {
  const f = dashFilters;
  const mobile = dashMobileMQ.matches;
  // Mismas dimensiones (persona/tipo); el periodo sólo define la ventana de meses.
  const dimensionFiltered = filterDashboardVales(records, f, { ignorePeriod: true });
  const months = chartMonths(f.dateFrom, f.dateTo);
  const series = aggregateMonthlySeries(dimensionFiltered, months);
  // TODOS los solicitantes con importe en la ventana, sin agrupar en "Otros".
  const inWindow = new Set(series.flatMap((m) => [...m.bySegment.keys()]));
  const windowRanking = aggregateTopRequesters(
    filterDashboardVales(dimensionFiltered, { dateFrom: monthRange(months[0]).dateFrom, dateTo: monthRange(months.at(-1)).dateTo })
  );
  const segNames = orderChartRequesters(periodRanking, windowRanking).filter((n) => inWindow.has(n));
  const hasData = series.some((m) => m.total > 0);

  dashChart?.destroy();
  dashChart = null;
  dashChartEmpty.hidden = hasData;
  dashChartWrap.hidden = !hasData;
  dashChartHint.hidden = !hasData;
  dashChartHint.textContent = mobile ? DASH_HINT_MOBILE : DASH_HINT_DESKTOP;
  dashLegend.innerHTML = "";
  renderDashDesglose(mobile && hasData, periodRanking, colors);
  if (!hasData) return;
  if (typeof window.Chart !== "function") {
    dashChartWrap.hidden = true;
    dashChartHint.hidden = true;
    dashChartEmpty.textContent = "No se pudo cargar la librería de gráficas.";
    dashChartEmpty.hidden = false;
    return;
  }
  dashChartEmpty.textContent = "Sin resultados con estos filtros";

  const labels = months.map((m) => {
    const [y, mm] = m.split("-").map(Number);
    return new Date(y, mm - 1, 1).toLocaleDateString("es-MX", { month: "short", year: "2-digit" });
  });
  // Móvil: el mes seleccionado se marca sólo con su etiqueta del eje (negrita y
  // color de texto principal).
  const selected = months.map((m) => monthInPeriod(m, f.dateFrom, f.dateTo));
  const segment = (label, data, color, extra = {}) => ({
    label,
    data,
    backgroundColor: color,
    // Separador del color de la tarjeta entre segmentos apilados.
    borderColor: "#1a1f27",
    borderWidth: { top: 1.5 },
    borderSkipped: false,
    maxBarThickness: mobile ? 64 : 84,
    categoryPercentage: mobile ? 0.9 : 0.78,
    barPercentage: mobile ? 0.88 : 0.9,
    stack: "total",
    ...extra,
  });
  let datasets;
  if (mobile) {
    // Los 5 de más importe en la ventana visible (mismos filtros Persona/Tipo);
    // el resto se suma en «Otros», arriba de la pila. Así cada mes suma su total.
    const top = windowRanking.slice(0, DASH_MOBILE_SERIES).map((r) => r.name).filter((n) => inWindow.has(n));
    const otros = series.map((m) => m.total - top.reduce((s, n) => s + (m.bySegment.get(n) || 0), 0));
    datasets = top.map((name) => segment(name, series.map((m) => m.bySegment.get(name) || 0), colors.get(name)));
    if (otros.some((v) => v > 0)) datasets.push(segment("Otros", otros, DASH_OTROS_COLOR, { isOtros: true }));
  } else {
    datasets = segNames.map((name) => segment(name, series.map((m) => m.bySegment.get(name) || 0), colors.get(name)));
  }

  const muted = "#97a1b0";
  const text = "#e7ecf3";
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  dashChartCanvas.setAttribute(
    "aria-label",
    mobile
      ? "Total activo por mes, segmentado por los 5 solicitantes principales y Otros"
      : "Total activo por mes, segmentado por solicitante"
  );
  dashChart = new window.Chart(dashChartCanvas, {
    type: "bar",
    data: { labels, datasets },
    plugins: [{
      // Total encima de cada columna.
      id: "monthTotals",
      afterDatasetsDraw(chart) {
        const ctx = chart.ctx;
        ctx.save();
        // Columnas angostas (móvil): importe compacto y letra menor para que no se encimen.
        const slot = chart.chartArea.width / series.length;
        ctx.font = `700 ${slot < 64 ? 10.5 : 12}px system-ui, sans-serif`;
        const label = (n) => (slot < 64 ? "$" + (n >= 1000 ? Math.round(n / 100) / 10 + "k" : n) : money(n));
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        series.forEach((m, i) => {
          if (!m.total) return;
          let top = Infinity, x = 0;
          chart.data.datasets.forEach((_, d) => {
            const meta = chart.getDatasetMeta(d);
            if (meta.hidden || !chart.data.datasets[d].data[i]) return;
            const bar = meta.data[i];
            x = bar.x;
            top = Math.min(top, bar.y);
          });
          if (top === Infinity) return;
          ctx.fillStyle = text;
          ctx.fillText(label(m.total), x, top - 6);
        });
        ctx.restore();
      },
    }],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: reduced ? false : { duration: 300 },
      layout: { padding: { top: 26 } },
      interaction: { mode: "point", intersect: true }, // sólo el segmento bajo el puntero
      plugins: {
        legend: { display: false },
        tooltip: mobile ? { enabled: false } : {
          backgroundColor: "#10151e", titleColor: text, bodyColor: text,
          borderColor: "#46546a", borderWidth: 1, padding: 10,
          filter: (item) => item.parsed.y > 0,
          callbacks: {
            title: (items) => (items.length ? `${labels[items[0].dataIndex]} · total ${money(series[items[0].dataIndex].total)}` : ""),
            label: (ctx) => `${ctx.dataset.label}: ${money(ctx.parsed.y)}`,
          },
        },
      },
      scales: {
        x: {
          stacked: true, grid: { display: false }, border: { display: false },
          ticks: mobile
            ? {
                color: (c) => (selected[c.index] ? text : muted),
                font: (c) => ({ weight: selected[c.index] ? 700 : 400 }),
              }
            : { color: muted },
        },
        y: {
          stacked: true, beginAtZero: true, grace: "8%",
          border: { display: false }, grid: { color: "rgba(151,161,176,0.12)" },
          ticks: { color: muted, maxTicksLimit: 5, callback: (v) => money(v) },
        },
      },
      onHover: (e, els) => {
        e.native.target.style.cursor = els.length || chartMonthAt(e) != null ? "pointer" : "default";
      },
      onClick: (e, els) => {
        // Segmento → mes + detalle del solicitante. «Otros», columna vacía o
        // etiqueta → sólo el mes.
        const seg = els[0];
        const i = seg ? seg.index : chartMonthAt(e);
        if (i == null) return;
        const ds = seg ? datasets[seg.datasetIndex] : null;
        const name = ds && !ds.isOtros ? ds.label : null;
        dashFilters = { ...dashFilters, ...monthRange(months[i]) };
        dashExpanded = false;
        // Diferido: el render destruye esta gráfica y no debe hacerlo dentro de su propio evento.
        setTimeout(() => (name ? openDashDetail(name) : renderDashboard()));
      },
    },
  });

  // Leyenda propia (HTML): mismo orden y colores que los segmentos. En
  // escritorio, todos los solicitantes; en móvil, las ≤6 series (con «Otros»).
  for (const ds of datasets) {
    const item = document.createElement("span");
    item.className = "legend-item";
    item.innerHTML =
      `<span class="legend-dot" style="background:${ds.backgroundColor}"></span>` +
      escapeHtml(ds.label);
    dashLegend.appendChild(item);
  }
}

// Desglose del periodo (sólo móvil): cada solicitante con su importe, de mayor a
// menor, con los mismos filtros Persona/Tipo. Cada fila abre su detalle.
function renderDashDesglose(show, ranking, colors) {
  dashDesglose.hidden = !show;
  dashDesgloseList.innerHTML = "";
  if (!show) return;
  dashDesgloseTitle.textContent = `Desglose de ${periodLabel(dashFilters)}`;
  dashDesgloseEmpty.hidden = ranking.length > 0;
  const top1 = ranking.length ? ranking[0].total : 0;
  for (const r of ranking) {
    const pct = top1 ? Math.max(2, Math.round((r.total / top1) * 100)) : 0;
    const color = colors.get(r.name);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "desg-row" + (r.name === dashDetail ? " desg-row--selected" : "");
    row.dataset.name = r.name;
    row.setAttribute("aria-pressed", String(r.name === dashDetail));
    row.innerHTML =
      `<span class="lb-dot" style="background:${color}"></span>` +
      `<span class="desg-name">${escapeHtml(r.name)}</span>` +
      `<span class="desg-amount">${money(r.total)}</span>` +
      `<span class="lb-bar desg-bar"><span class="lb-bar-fill" style="width:${pct}%;background:${color}"></span></span>`;
    dashDesgloseList.appendChild(row);
  }
}
dashDesgloseList.addEventListener("click", (e) => {
  const row = e.target.closest(".desg-row[data-name]");
  if (row) openDashDetail(row.dataset.name);
});

// Índice del mes bajo el puntero (clic en la columna vacía o en la etiqueta).
function chartMonthAt(e) {
  const x = dashChart?.scales?.x;
  if (!x || e.x < x.left || e.x > x.right) return null;
  const i = x.getValueForPixel(e.x);
  return Number.isInteger(i) && i >= 0 && i < x.ticks.length ? i : null;
}

// ===========================================================================
//  Admin (histórico por persona + exportar Excel)
// ===========================================================================
btnExcel.addEventListener("click", exportExcel);
adminBuscar.addEventListener("input", renderAdmin);

function adminRows() {
  // Resumen histórico por persona, sin contar vales anulados.
  const porPersona = groupSum(activos(allVales), (v) => v.nombre);
  return [...porPersona.entries()]
    .map(([nombre, agg]) => ({ nombre, count: agg.count, total: agg.total }))
    .sort((a, b) => b.total - a.total);
}

function renderAdmin() {
  // --- Resumen por persona (sin anulados) ---
  const rows = adminRows();
  adminBody.innerHTML = "";
  adminEmpty.hidden = rows.length > 0;
  for (const r of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML =
      `<td data-label="Nombre">${escapeHtml(r.nombre)}</td>` +
      `<td class="num" data-label="Vales">${r.count}</td>` +
      `<td class="num" data-label="Total">${money(r.total)}</td>`;
    adminBody.appendChild(tr);
  }

  // --- Todos los vales (incluye anulados, con tachado) ---
  const busqueda = adminBuscar.value; // nombre o folio
  const visibles = allVales.filter((v) => coincideBusqueda(v, busqueda));
  adminValesBody.innerHTML = "";
  adminValesEmpty.hidden = visibles.length > 0;
  adminValesEmpty.textContent = allVales.length
    ? "Ningún vale coincide con la búsqueda."
    : "Aún no hay vales.";
  for (const v of visibles) {
    const anulado = !!v.anulado;
    const tr = document.createElement("tr");
    tr.className = anulado ? "row-anulada" : "row-" + catSlug(v.categoria);
    tr.innerHTML = `
      <td>${escapeHtml(v.nombre)}${vehiculoHtml(v)}${folioHtml(v)}</td>
      <td class="col-categoria"><span class="badge badge--${catSlug(v.categoria)}">${escapeHtml(
      v.categoria
    )}</span></td>
      <td class="num">${montoCelda(v.monto)}</td>
      <td>${formatFechaVale(v)}</td>
      <td class="col-registrado">${escapeHtml(v.registradoPor || "")}</td>
      <td class="col-estado">${anulado ? '<span class="estado-anulado">Anulado</span>' : '<span class="estado-activo">Activo</span>'}</td>
    `;
    // Los vales anulados también se pueden VER (auditoría), pero el modal
    // queda en modo consulta; anular ya no aplica.
    tr.appendChild(celdaAcciones(v, { conAnular: !anulado }));
    adminValesBody.appendChild(tr);
  }
}

/* ===========================================================================
   Exportación a Excel (.xlsx)
   ===========================================================================
   La implementación (hojas, estilos, carga diferida de ExcelJS) vive en
   js/excel-export.js. Aquí sólo se normalizan los vales y se maneja el botón. */

/* Vales tal y como los consume el módulo de Excel. La fecha se resuelve aquí,
   con el MISMO valeDate() que alimenta al Dashboard: así el módulo de Excel
   recibe fechas ya normalizadas, queda libre de Firebase y se puede probar
   desde Node.
   A propósito NO se copian qrCode ni batchId: el QR es una credencial
   operativa del vale y no tiene ningún uso analítico en el reporte. */
function valesParaExcel() {
  return allVales.map((v) => ({
    nombre: v.nombre,
    categoria: v.categoria,
    monto: Number(v.monto) || 0,
    fecha: valeDate(v),
    registradoPor: v.registradoPor || "",
    folio: v.folio || null,
    vehiculo: typeof v.vehiculo === "string" ? v.vehiculo : "",
    anulado: !!v.anulado,
    anuladoPor: v.anulado && typeof v.anuladoPor === "string" ? v.anuladoPor : "",
    notas: v.notas || "",
  }));
}

/* Mensaje del fallo al exportar, con el mismo criterio que la importación del
   PDF: un error SIN código es de la app o del generador (p. ej. no se pudo
   descargar ExcelJS) y su texto ya está pensado para leerse; uno con código es
   de Firestore/red y se traduce con mensajeError(). */
function mensajeExcel(err) {
  if (err && !err.code && typeof err.message === "string" && err.message) {
    return err.message;
  }
  return mensajeError(err, "exportar el Excel");
}

async function exportExcel() {
  const etiqueta = btnExcel.textContent;
  btnExcel.disabled = true;
  btnExcel.textContent = "Generando…";
  try {
    // El módulo de Excel se importa AQUÍ, no arriba: son ~44 KB (más ExcelJS,
    // que él mismo descarga bajo demanda) que no tienen por qué pesar en cada
    // arranque de la app en el celular. El navegador lo cachea tras el primer
    // clic, y si la descarga falla el catch de abajo ya avisa.
    const { generarLibroExcel } = await import("./excel-export.js");
    const blob = await generarLibroExcel(valesParaExcel(), ESP.excel.tema ? { tema: ESP.excel.tema } : {});
    downloadBlob(blob, `${ESP.excel.archivo}-${todayInput()}.xlsx`);
    showToast("✅ Excel generado");
  } catch (err) {
    console.error("Error al exportar a Excel:", err);
    showToast("⚠️ No se pudo generar el Excel: " + mensajeExcel(err), { error: true });
  } finally {
    btnExcel.disabled = false;
    btnExcel.textContent = etiqueta;
  }
}

// ===========================================================================
//  Utilidades
// ===========================================================================
/* Conversión de un campo de fecha, endurecida en js/utils.js: una cadena
   ilegible devuelve null (no un Date inválido), que es lo que deja continuar
   la cadena de respaldo de valeDate().
   Se declara como `function` y no como `const`: currentMonthKey() —y con él
   monthKey() y este toDate()— se llama al EVALUAR el módulo (el valor inicial
   de los selectores de mes y de dashFilters), muchas líneas por encima de
   aquí, y un `const` estaría todavía en su zona muerta. */
function toDate(fecha) {
  return toValidDate(fecha);
}

// Sólo los vales NO anulados.
function activos(vales) {
  return vales.filter((v) => !v.anulado);
}

// Fecha del vale para reportes/filtros: fechaVale → fecha → createdAt.
// La regla canónica vive en js/utils.js y la comparten Dashboard y Excel.

// Muestra la fecha del vale + (en gris) la hora de registro del sistema.
function formatFechaVale(v) {
  const d = valeDate(v);
  if (!d) return "—";
  const f = d.toLocaleDateString("es-MX", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const created = toDate(v.createdAt) || toDate(v.fecha);
  const reg = created
    ? `<span class="reg-time">reg. ${created.toLocaleString("es-MX", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })}</span>`
    : "";
  return `${f}${reg ? "<br>" + reg : ""}`;
}

// Convierte "YYYY-MM-DD" a Date en medianoche local.
function parseDateInput(str) {
  const [y, m, d] = str.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// Clave "YYYY-MM" de una fecha (usando hora local).
function monthKey(fecha) {
  const d = toDate(fecha);
  if (!d) return null;
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}
function currentMonthKey() {
  return monthKey(new Date());
}

// Genera los últimos N meses terminando en `endKey` ("YYYY-MM"): [{key,label}].
function lastNMonths(endKey, n) {
  const [y, m] = endKey.split("-").map(Number);
  const out = [];
  const base = new Date(y, m - 1, 1);
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
    out.push({
      key: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"),
      label: d.toLocaleDateString("es-MX", { month: "short" }),
    });
  }
  return out;
}

function sum(arr) {
  return arr.reduce((a, b) => a + (Number(b) || 0), 0);
}
// Agrupa por clave -> {count, total}
function groupSum(vales, keyFn) {
  const map = new Map();
  for (const v of vales) {
    const k = keyFn(v);
    if (k == null) continue;
    const agg = map.get(k) || { count: 0, total: 0 };
    agg.count += 1;
    agg.total += Number(v.monto) || 0;
    map.set(k, agg);
  }
  return map;
}

// Sufijo de clase CSS por categoría (badge--*, row-*).
function catSlug(categoria) {
  if (categoria === "Titular") return "titular"; // sólo Personal
  if (categoria === "Familia") return "familia";
  if (categoria === "Socio") return "socio";
  return "empleado";
}
