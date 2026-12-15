// ============================================================================
//  Inventario de vales físicos de Combusa
// ============================================================================
//
//  Cada documento del inventario del espacio activo (inventario/ en Spectro,
//  espacios/personal/inventario/ en Personal; ver js/espacio.js) representa
//  UN vale de papel del PDF. El ID del documento ES el folio, así que
//  Firestore impide por construcción tener dos veces el mismo folio en un
//  espacio; el registro global (codigos/, folios/) evita el mismo QR en dos.
//
//  Ciclo de vida del status:
//    revision_requerida → disponible (tras aprobación manual)
//    disponible → asignado (al registrar un vale) → canjeado
//    vencido: la fecha de vencimiento ya pasó (se calcula, no se escribe)
//
// ============================================================================
import {
  collection,
  doc,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  limit,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

import {
  INVENTARIO_MONTOS,
  INVENTARIO_STATUS,
} from "./config.js";
import { REGISTRO } from "./espacio.js";
import { escapeHtml, money, todayInput, withRetry, coincideBusqueda, mensajeError } from "./utils.js";

const STATUS_LABELS = {
  disponible: "Disponible",
  revision_requerida: "⚠️ Requiere revisión",
  asignado: "Asignado",
  canjeado: "Canjeado",
  vencido: "Vencido",
};
const FILTER_STATUS_LABELS = {
  ...STATUS_LABELS,
  revision_requerida: "⚠️ Requieren revisión",
};

let db = null;
let inventarioRef = null;
let rutaInventario = ["inventario"];
let espacio = null; // ESPACIOS[id] del espacio activo
let deps = {};
// Personal no importa hasta que el registro global está completo (null: sin consultar).
let importacionPermitida = null;

// Existencias por denominación: monto -> nº de folios con status "disponible".
// Es un COUNT del servidor (~150 bytes por denominación), NO la lista de
// folios: entrar a la app ya no descarga ningún `qrImageBase64`. Antes se
// traía el pool entero (110 documentos ≈ 660KB de base64) sólo para contar
// existencias y elegir el siguiente folio, y eso es lo que ahogaba la conexión
// en datos móviles. Los folios concretos se piden uno a uno al asignar, con
// limit(), en reservarFolios().
let stock = new Map();
let inventarioTotal = 0;

// Tiempo máximo de las lecturas CHICAS del registro (los COUNT y la ventana de
// folios a reservar, unas decenas de KB como mucho). En datos móviles el
// primer intento a veces se queda colgado y el segundo entra sin problema:
// con el tope general de 30 s el botón se quedaba ~35 s en «Consultando
// inventario…» antes de reintentar. Con 10 s el peor caso baja a ~22 s
// (10 + pausa + 10) y lo normal no cambia. La tabla completa de Admin, que sí
// pesa, sigue con el tope general.
const LECTURA_REGISTRO_MS = 10_000;
let stockPromise = null;

// ¿Existe ALGÚN vale en el inventario? Distingue "nunca se ha importado nada"
// (la app sigue funcionando como antes) de "se agotó esta denominación".
let inventarioUsado = false;

// Último error al leer el inventario (p. ej. reglas sin desplegar, red caída).
// OJO: mientras valga algo, el registro de las denominaciones de
// INVENTARIO_MONTOS queda BLOQUEADO (ver inventarioIlegible()). Antes se
// seguía adelante con el QR de prueba generado por la app, lo que emitía vales
// de $200/$300/$500/$1000 sin folio real de Combusa.
let poolError = null;

// Lista completa (incluye asignados/canjeados) para la tabla de Admin. Se carga
// sólo al abrir la sección, porque arrastra el base64 de todos los QR.
let todos = [];
let todosCargados = false;
// "" = todo el inventario. Es la vista por defecto: las existencias reales son
// la suma de todas las cargas, y el registro asigna folios de cualquiera.
let loteSeleccionado = "";

// --- Referencias al DOM (la sección vive en la pestaña de Admin) ------------
const $ = (sel) => document.querySelector(sel);
let el = {};

export function initInventario(options) {
  db = options.db;
  deps = options;
  espacio = options.espacio || null;
  rutaInventario = [...(options.ruta || ["inventario"])];
  inventarioRef = collection(db, ...rutaInventario);

  el = {
    importBtn: $("#btn-importar-pdf"),
    fileInput: $("#pdf-input"),
    refreshBtn: $("#btn-inv-actualizar"),
    progress: $("#inv-progress"),
    resumen: $("#inv-resumen"),
    stock: $("#inv-stock"),
    total: $("#inv-total"),
    ultima: $("#inv-ultima"),
    filtroLote: $("#inv-filtro-lote"),
    alcance: $("#inv-alcance"),
    filtroStatus: $("#inv-filtro-status"),
    filtroMonto: $("#inv-filtro-monto"),
    buscar: $("#inv-buscar"),
    body: $("#inv-body"),
    empty: $("#inv-empty"),
    error: $("#inv-error"),
    count: $("#inv-count"),
    titulo: $("#inv-titulo"),
    bloqueado: $("#inv-import-bloqueado"),
    fotoInput: $("#qr-foto-input"),
  };
  // Spectro conserva su título; Personal no presume el proveedor de su PDF.
  if (espacio && espacio.id !== "spectro" && el.titulo) el.titulo.textContent = `Inventario de vales · ${espacio.nombre}`;

  // Filtros de la tabla.
  fillOptions(el.filtroStatus, [["", "Todos los estados"]].concat(
    INVENTARIO_STATUS.map((s) => [s, FILTER_STATUS_LABELS[s] || capitalize(s)])
  ));
  fillOptions(el.filtroMonto, [["", "Todos los montos"]].concat(
    INVENTARIO_MONTOS.map((m) => [String(m), money(m)])
  ));
  el.filtroStatus.value = "disponible";
  el.filtroLote.addEventListener("change", () => {
    loteSeleccionado = el.filtroLote.value;
    renderInventario();
  });
  el.filtroStatus.addEventListener("change", renderTabla);
  el.filtroMonto.addEventListener("change", renderTabla);
  el.buscar.addEventListener("input", renderTabla);
  el.body.addEventListener("click", onTableClick);

  el.importBtn.addEventListener("click", onImportClick);
  el.fileInput.addEventListener("change", onFileChosen);
  // Pasa por renderInventarioAdmin() —y no por cargarTodos() a secas— porque
  // es quien tiene el catch que pinta el error. Antes era `.then()` pelado: con
  // getDocs() la lectura nunca fallaba (se resolvía con la caché), pero ahora
  // que lee del servidor sí puede, y un fallo se habría perdido en una promesa
  // rechazada sin capturar, dejando la tabla callada.
  el.refreshBtn.addEventListener("click", () => renderInventarioAdmin(true));
  el.refreshBtn.addEventListener("click", () => {
    if (espacio && espacio.id !== "spectro" && importacionPermitida !== true) comprobarImportacion();
  });
  el.fotoInput.addEventListener("change", onFotoElegida);

  // Carga en segundo plano del pool de asignación: no bloquea la interfaz.
  ensurePool().catch((err) => console.error("[inventario] pool:", err));
  if (espacio && espacio.id !== "spectro") comprobarImportacion();
}

/* Personal: la importación queda cerrada hasta que el registro global de los
   códigos anteriores a F2 esté completo (también lo exigen las reglas). */
async function comprobarImportacion() {
  try {
    const { importacionAbierta } = await import("./importacion.js");
    importacionPermitida = await importacionAbierta(db, espacio.id);
  } catch (err) {
    console.warn("[inventario] registro global:", err && err.code ? err.code : err);
    importacionPermitida = null;
  }
  pintarImportacion();
}
function pintarImportacion() {
  if (!el.bloqueado) return;
  const cerrada = espacio && espacio.id !== "spectro" && importacionPermitida !== true;
  el.bloqueado.hidden = !cerrada;
  el.bloqueado.textContent = importacionPermitida === null
    ? "No se pudo comprobar si la importación de este inventario está habilitada. Pulsa «Actualizar» para volver a intentarlo."
    : "La importación de PDF de Personal se habilitará cuando termine el registro global de los códigos que ya existen (protección contra vales duplicados).";
  el.importBtn.disabled = cerrada;
}

function fillOptions(select, pairs) {
  select.innerHTML = "";
  for (const [value, label] of pairs) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    select.appendChild(opt);
  }
}
function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ===========================================================================
//  Carga de datos
// ===========================================================================
// Existencias (`COUNT` por denominación) + sonda de existencia.
//
// Son 5 consultas de agregación en paralelo, de ~150 bytes de respuesta cada
// una: no devuelven documentos, así que NO descargan ningún `qrImageBase64`.
// Esto es lo que sustituye a la descarga del pool completo al entrar a la app.
//
// IMPORTANTE: esta promesa NUNCA se rechaza, pero un fallo ya NO es inocuo:
// deja `poolError` puesto y eso BLOQUEA el registro de las denominaciones que
// salen del inventario (ver inventarioIlegible()). El registro con QR generado
// queda sólo para las denominaciones fuera de INVENTARIO_MONTOS.
export function ensurePool({ fresco = false } = {}) {
  // Si el intento anterior falló, se vuelve a probar (puede haber sido un fallo
  // puntual, una red móvil intermitente o unas reglas recién desplegadas).
  //
  // `fresco: true` vuelve a contar SIEMPRE. Lo pide el registro antes de
  // decidir si hay existencias: los conteos del arranque pueden tener horas, y
  // un PDF importado desde otro celular no se veía hasta recargar la página
  // (el registro se bloqueaba con un "sin inventario" que ya no era cierto).
  // Son 5 COUNT de ~150 bytes, sin descargar ningún folio.
  if (fresco || !stockPromise || poolError) stockPromise = cargarStock();
  return stockPromise;
}

async function cargarStock() {
  try {
    // El COUNT total es la sonda de existencia: hay inventario aunque esté todo
    // asignado. No se puede deducir de los COUNT por denominación.
    const snaps = await withRetry(() =>
      Promise.all([
        getCountFromServer(inventarioRef),
        ...INVENTARIO_MONTOS.map((monto) =>
          getCountFromServer(
            query(
              inventarioRef,
              where("status", "==", "disponible"),
              where("monto", "==", Number(monto))
            )
          )
        ),
      ]),
      { ms: LECTURA_REGISTRO_MS }
    );
    const [totalSnap, ...porMonto] = snaps;
    inventarioTotal = totalSnap.data().count;
    stock = new Map(
      INVENTARIO_MONTOS.map((monto, i) => [Number(monto), porMonto[i].data().count])
    );
    inventarioUsado = inventarioTotal > 0;
    poolError = null;
  } catch (err) {
    console.error("[inventario] no se pudo leer el inventario:", err);
    stock = new Map();
    inventarioTotal = 0;
    inventarioUsado = false;
    poolError = err; // → el registro se BLOQUEA, no cae al QR de prueba
  }
  deps.onStockChange?.();
  return stock;
}

// Error de lectura del inventario, si lo hubo (para avisar en Admin).
export function inventarioError() {
  return poolError;
}

/* ¿El inventario está ilegible ahora mismo?
   Es la señal de SEGURIDAD del registro: si vale true no se puede saber qué
   folios hay, así que registrar una denominación de INVENTARIO_MONTOS tiene
   que bloquearse en vez de inventarse un QR de prueba. */
export function inventarioIlegible() {
  return Boolean(poolError);
}

function refreshStock() {
  stockPromise = cargarStock();
  return stockPromise;
}

/* Lista completa para la tabla de Admin. Se sigue cargando SÓLO al abrir la
   pestaña Inventario y sigue trayendo lo mismo que antes: esto no cambia lo
   que se ve en la tabla.

   Lo que cambia es el modo de leer. Con getDocs(), una conexión mala no daba
   error: el SDK se rendía a los ~10 s y resolvía con la caché local, que en
   esta app está vacía (no hay persistencia), así que la tabla aparecía VACÍA
   —"aún no hay vales importados"— en vez de avisar del problema. Leyendo del
   servidor y con un reintento, o se carga de verdad o salta al catch de
   renderInventarioAdmin(), que ya pinta el error. */
async function cargarTodos(force = false) {
  if (todosCargados && !force) return todos;
  const snap = await withRetry(() => getDocsFromServer(inventarioRef));
  todos = snap.docs.map((d) => ({ folio: d.id, ...d.data() }));
  todos.sort((a, b) => Number(a.folio) - Number(b.folio));
  todosCargados = true;
  return todos;
}

// ===========================================================================
//  Estado de un vale del inventario
// ===========================================================================
function esVencido(v) {
  return !!v.vencimiento && v.vencimiento < todayInput();
}

// Status que se MUESTRA: un vale disponible cuya fecha ya pasó es "vencido"
// aunque en la base siga como disponible.
function statusEfectivo(v) {
  if (v.status === "disponible" && esVencido(v)) return "vencido";
  return v.status || "disponible";
}

// ===========================================================================
//  API para la pestaña de Registro
// ===========================================================================
// ¿Esta denominación debe salir del inventario? Sólo si es una de las que
// entrega Combusa Y ya se importó algo. Así, mientras no se importe ningún PDF
// —o para denominaciones que Combusa no surte, como $4,000— el registro sigue
// funcionando exactamente como antes (QR generado por la app).
export function montoRequiereInventario(monto) {
  return inventarioUsado && INVENTARIO_MONTOS.includes(Number(monto));
}

export function inventarioEnUso() {
  return inventarioUsado;
}

/* Existencias de una denominación, según el último COUNT del servidor.
   Es un número, no una lista: contar ya no cuesta descargar folios.

   Es un TOPE SUPERIOR: el COUNT no puede excluir los folios vencidos (haría
   falta un filtro de rango y, con él, un índice compuesto). Quien decide de
   verdad es reservarFolios(), que sí descarta los vencidos. */
export function stockDisponible(monto) {
  return stock.get(Number(monto)) || 0;
}

// Para la interfaz: un conteo desconocido no equivale a cero existencias.
export function stockConsultado(monto) {
  return stock.has(Number(monto)) ? stock.get(Number(monto)) : null;
}

// ---------------------------------------------------------------------------
//  Reserva de folios
// ---------------------------------------------------------------------------
// Folios extra que se piden por denominación además de los necesarios. Cubren
// dos cosas: recuperar el orden FIFO numérico dentro de la ventana (Firestore
// ordena de forma implícita por ID de documento, que es LEXICOGRÁFICO) y poder
// saltarse algún folio vencido sin volver a consultar. Cada folio extra cuesta
// ~6KB de base64, así que el margen se mantiene pequeño.
const MARGEN_FOLIOS = 4;
// Segunda ventana, sólo si la primera venía entera de folios vencidos.
const MARGEN_AMPLIO = 40;

/* Reserva los folios para una lista de montos leyendo de Firestore SÓLO los
   documentos que se van a usar (más el margen de arriba), en vez del pool
   completo. Como el documento que se descarga ya trae su `qrImageBase64`, la
   misma consulta sirve para asignar el folio y para pintar su QR después: no
   hace falta una segunda lectura.

   No escribe nada: quien llama añade los updates al mismo writeBatch que crea
   los vales. La carrera con otro dispositivo que se lleve el folio entre la
   reserva y el commit la corta firestore.rules, porque invIsAssignment() exige
   que el folio siga en 'disponible'; el lote entero falla y no se guarda nada.

   Devuelve { picks, faltantes, error }:
     picks     alineado con `items`; null si esa denominación no sale del
               inventario (o si faltó folio).
     faltantes { monto: cuántos faltaron }.
     error     el inventario no se pudo leer. Quien llama DEBE bloquear el
               registro: no es "no hay inventario", es "no se sabe". */
export async function reservarFolios(items) {
  await ensurePool();
  if (poolError) return { picks: [], faltantes: {}, error: poolError };

  // Cuántos se piden de cada denominación que sale del inventario.
  const pedidos = new Map();
  for (const monto of items) {
    if (!montoRequiereInventario(monto)) continue;
    pedidos.set(Number(monto), (pedidos.get(Number(monto)) || 0) + 1);
  }

  const colas = new Map();
  const faltantes = {};
  try {
    // Todas las denominaciones A LA VEZ: antes se pedían una tras otra y cada
    // una sumaba un viaje completo al servidor (con $500 + $1,000 + $200 eran
    // tres esperas seguidas). Si cualquiera falla, Promise.all rechaza y el
    // registro se bloquea igual que antes.
    const ventanas = await Promise.all(
      [...pedidos].map(async ([monto, cantidad]) => [monto, cantidad, await candidatos(monto, cantidad)])
    );
    for (const [monto, cantidad, libres] of ventanas) {
      if (libres.length < cantidad) faltantes[monto] = cantidad - libres.length;
      colas.set(monto, libres);
    }
  } catch (err) {
    // Igual que arriba: sin lectura fiable no se asigna nada a ciegas.
    console.error("[inventario] no se pudieron reservar folios:", err);
    return { picks: [], faltantes: {}, error: err };
  }

  const picks = items.map((monto) => {
    if (!montoRequiereInventario(monto)) return null;
    const cola = colas.get(Number(monto));
    return cola && cola.length ? cola.shift() : null;
  });
  return { picks, faltantes, error: null };
}

// Folios asignables de una denominación, en orden FIFO y ya sin vencidos.
async function candidatos(monto, cantidad) {
  let libres = await ventanaDisponibles(monto, cantidad + MARGEN_FOLIOS);
  // Si la ventana entera venía vencida todavía puede haber folios útiles más
  // adelante: se amplía UNA vez, y sólo si el COUNT dice que hay más.
  if (
    libres.length < cantidad &&
    stockDisponible(monto) > cantidad + MARGEN_FOLIOS
  ) {
    libres = await ventanaDisponibles(monto, cantidad + MARGEN_AMPLIO);
  }
  return libres.slice(0, cantidad);
}

/* Ventana de folios `disponible` de una denominación, como máximo `tope`.

   Dos filtros de igualdad y un limit(), sin orderBy: así Firestore la sirve
   con los índices de campo único que crea solo (verificado contra el proyecto)
   y no hace falta desplegar ningún índice compuesto.

   getDocsFromServer y NO getDocs: esto es deliberado y es una regla de
   seguridad, no una optimización. getDocs() se conforma con la caché local
   cuando no alcanza el servidor, y como los COUNT del arranque no guardan
   documentos, sin red devolvía un resultado VACÍO en vez de fallar. Un vacío
   se lee como "no quedan folios", que es una mentira peligrosa: tapa un
   problema de conexión con un "sin existencias". getDocsFromServer() falla de
   forma explícita y entonces el registro se bloquea con el mensaje correcto.
   Un vale de papel no se puede asignar a partir de una caché. */
async function ventanaDisponibles(monto, tope) {
  const snap = await withRetry(() =>
    getDocsFromServer(
      query(
        inventarioRef,
        where("status", "==", "disponible"),
        where("monto", "==", Number(monto)),
        limit(tope)
      )
    ),
    { ms: LECTURA_REGISTRO_MS }
  );
  return snap.docs
    .map((d) => ({ folio: d.id, ...d.data() }))
    .filter((v) => !esVencido(v))
    .sort((a, b) => Number(a.folio) - Number(b.folio)) // FIFO por folio
    .map((v) => ({
      folio: v.folio,
      monto: Number(v.monto),
      vencimiento: v.vencimiento || null,
      qrImageBase64: v.qrImageBase64 || null,
    }));
}

// Referencia al documento de inventario de un folio (para el writeBatch).
export function inventarioDocRef(folio) {
  return doc(db, ...rutaInventario, String(folio));
}

// Campos que marcan un vale como asignado.
export function camposAsignacion(nombre, batchId, valeId) {
  return {
    status: "asignado",
    asignadoA: nombre,
    asignadoEn: serverTimestamp(),
    batchId: batchId || null,
    asignadoValeId: valeId,
  };
}

/* Tras guardar: descuenta las existencias en local y refresca en segundo
   plano. Recibe los `picks` que se acaban de asignar (no sólo los folios),
   porque ahora el stock se lleva por denominación y hace falta el monto. */
export function marcarAsignadosLocal(asignados) {
  for (const pick of asignados) {
    const monto = Number(pick.monto);
    stock.set(monto, Math.max(0, (stock.get(monto) || 0) - 1));
  }
  todosCargados = false;
  refreshStock().catch((err) => console.error("[inventario] refresh:", err));
}

// Campos que DEVUELVEN un vale al inventario (al anular el vale que lo usaba).
// Sólo toca las claves que las reglas permiten modificar; el folio, el monto,
// el vencimiento y la imagen del QR siguen intactos.
//
// `devueltoPorVale` (ID del vale que se anula) es OBLIGATORIO para las reglas:
// con él comprueban, en el mismo lote, que ese vale pasa de activo a anulado y
// que es el dueño de la asignación vigente (mismo folio y mismo batchId). Sin
// eso, un vale viejo podía devolver un folio que ya era de otro.
export function camposDevolucion(valeId) {
  return {
    status: "disponible",
    asignadoA: null,
    asignadoEn: null,
    batchId: null,
    asignadoValeId: null,
    devueltoPorVale: String(valeId),
  };
}

/* Asignación VIGENTE de un folio, leída del servidor, para decidir al anular
   si el folio se devuelve. Devuelve { existe, status, batchId, asignadoValeId, monto }.
   La ausencia del folio o de su dueño exacto requiere revisión: no demuestra
   que sea un registro de pruebas ni permite deducir propiedad por lote.

   LANZA si no se puede leer, y eso es deliberado. Antes se devolvía false ante
   cualquier error, de modo que un fallo de red se confundía con "este folio ya
   no existe": al anular, el vale se marcaba anulado y el folio se quedaba para
   siempre en 'asignado', apuntando a un vale anulado.

   getDocFromServer por la misma razón que en el resto: getDoc() se conforma
   con la caché local, y como la app no activa persistencia esa caché está
   vacía en cada carga, así que sin red habría devuelto "no existe" en vez de
   fallar. Un documento ausente SÍ se distingue de un fallo de lectura: el
   servidor responde con un snapshot cuyo exists() es false. */
export async function asignacionDeFolio(folio) {
  const snap = await withRetry(() => getDocFromServer(inventarioDocRef(folio)));
  if (!snap.exists()) {
    return { existe: false, status: null, batchId: null, asignadoValeId: null, monto: null };
  }
  const datos = snap.data();
  return {
    existe: true, status: datos.status || null, batchId: datos.batchId || null,
    asignadoValeId: datos.asignadoValeId || null,
    // El monto sirve para demostrar el vínculo de un vale HISTÓRICO (sin
    // asignadoValeId): las reglas exigen el mismo monto en vale e inventario.
    monto: datos.monto ?? null,
  };
}

// Caché en memoria del QR de los folios que se han vuelto a consultar desde el
// historial. El base64 es inmutable (las reglas no dejan reescribirlo), así que
// basta con leerlo una vez por sesión.
const qrImagenCache = new Map();

/* Imagen del QR (base64) de un folio YA EMITIDO, para volver a mostrar un vale
   desde el historial. Es SÓLO LECTURA: no toca el status ni ningún otro campo
   del inventario, y nunca reasigna ni devuelve el folio.

   Devuelve:
     { ok: true, imagen }                imagen puede ser null si el documento
                                         no la trae
     { ok: false, motivo: "no-existe" }  el folio ya no está en el inventario

   Y LANZA si no se puede leer. Antes devolvía { ok:false, motivo:"error" }, y
   el aviso que salía ya era el correcto; lo que fallaba era LLEGAR hasta él:
   el SDK se rendía a los ~10 s y resolvía con la caché local, que en esta app
   está vacía, así que exists() daba false y el vale se anunciaba como "su QR
   ya no está en el inventario" cuando en realidad no se había podido leer.
   Leyendo del servidor, con reintento, y dejando que el fallo suba, los dos
   casos vuelven a ser distinguibles de verdad.

   Un fallo NO se cachea: el siguiente intento vuelve a preguntar. */
export async function qrImagenDeFolio(folio) {
  const key = String(folio);
  if (qrImagenCache.has(key)) return qrImagenCache.get(key);

  const snap = await withRetry(() => getDocFromServer(inventarioDocRef(key)));
  const resultado = snap.exists()
    ? { ok: true, imagen: snap.data().qrImageBase64 || null }
    : { ok: false, motivo: "no-existe" };

  qrImagenCache.set(key, resultado);
  return resultado;
}

// Recarga el inventario tras devolver un folio (pool + tabla de la pestaña).
export async function refrescarInventario() {
  todosCargados = false;
  await refreshStock();
}

// Vuelve a contar las existencias en segundo plano (botones «↻ Actualizar»).
// Nunca rechaza: un fallo queda en poolError y lo enseña quien registre.
export function refrescarExistencias() {
  return refreshStock();
}

// ===========================================================================
//  Importación del PDF  (js/importacion.js, bajo demanda)
// ===========================================================================
// El PIN se pide al CONFIRMAR, con la vista previa y el inventario de destino
// delante (D7), no antes de elegir el archivo.
let importando = false;

function onImportClick() {
  if (importando) return;
  el.fileInput.value = ""; // permite volver a elegir el mismo archivo
  el.fileInput.click();
}

/* Mensaje visible de un fallo al importar. Con err.code es un error de
   Firestore y se traduce con mensajeError(). Sin código es del propio PDF o
   del lector (p. ej. «No se pudo cargar jsQR desde la CDN…»): su texto ya
   explica qué pasó, así que se muestra tal cual. */
function mensajeImportacion(err) {
  if (err && !err.code && typeof err.message === "string" && err.message) {
    return err.message;
  }
  return mensajeError(err, "importar el PDF");
}

async function onFileChosen(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  importando = true;
  try {
    await importarPdf(file);
  } catch (err) {
    console.error("[inventario] importación:", err);
    setProgress("");
    showError(mensajeImportacion(err));
  } finally {
    importando = false;
    el.importBtn.disabled = false;
    pintarImportacion();
    el.fileInput.value = "";
  }
}

async function importarPdf(file) {
  hideError();
  el.resumen.hidden = true;
  el.importBtn.disabled = true;
  setProgress("Preparando la importación…");
  const imp = await import("./importacion.js");
  if (!(await imp.importacionAbierta(db, espacio.id))) {
    importacionPermitida = false;
    setProgress("");
    pintarImportacion();
    return;
  }

  // 1) Leer y clasificar (sin escribir nada todavía).
  const datos = await imp.analizarPdf(file, { db, espacio: espacio.id, onProgress: setProgress });
  setProgress("");
  if (datos.vales.length === 0) {
    showError(
      "No se encontró ningún vale en el PDF. ¿Tiene el formato de los PDF de vales de Combusa? " +
        (datos.problemas.length ? "Detalle: " + datos.problemas[0] : "")
    );
    return;
  }

  // 2) Vista previa con el destino destacado y, al confirmar, el PIN.
  const n = datos.importar.length;
  if (!(await imp.confirmarVistaPrevia({ archivo: file.name, espacio: espacio.id, ...datos })) || n === 0) return;
  const nombre = espacio.nombre.toUpperCase();
  if (!(await deps.requestAdminPin(`Importar ${n} ${n === 1 ? "vale" : "vales"} al inventario ${nombre}.`))) return;
  const operador = deps.getOperador && deps.getOperador();
  if (!operador) throw new Error("No se reconoce la cuenta con la que entraste. Cierra la app y vuelve a abrirla.");

  // 3) Lotes de 10 con su registro global.
  setProgress(`Importando… 0/${n} vales`);
  const { guardados, error } = await imp.escribirImportacion(db, espacio.id, datos.importar, operador, setProgress);
  setProgress("");

  // 4) Resumen.
  const hechos = datos.importar.slice(0, guardados);
  const cuenta = (tipo) => hechos.filter((i) => i.tipo === tipo).length;
  const disponibles = cuenta("disponible");
  const detalle = resumenPorMonto(hechos.filter((i) => i.tipo === "disponible").map((i) => i.v));
  const revision = guardados - disponibles;
  if (guardados) {
    mostrarResumen(
      `✅ ${guardados} vales importados a ${nombre}: ${disponibles} disponibles` +
        (revision ? `, ${revision} en revisión` : "") +
        (detalle ? `\n${detalle}` : "") +
        (datos.omitir.length ? `\nℹ️ ${datos.omitir.length} omitidos (detalle en la vista previa)` : "")
    );
    deps.showToast(`✅ ${guardados} importados a ${nombre}`);
  }
  await Promise.all([cargarTodos(true), refreshStock()]);
  loteSeleccionado = "";
  el.filtroStatus.value = "disponible";
  el.filtroMonto.value = "";
  renderInventario();
  if (error) {
    console.error("[inventario] lote de importación:", error && error.code ? error.code : error);
    const causa = error.code === "permission-denied"
      ? "Alguno de los códigos del siguiente lote se registró mientras tanto (por ejemplo, desde otro teléfono)."
      : mensajeError(error, "guardar el siguiente lote");
    showError(
      `La importación se detuvo: ${guardados} de ${n} vales quedaron guardados. ${causa} ` +
        "Vuelve a importar el mismo PDF para continuar: lo ya guardado se reconoce y se omite."
    );
  }
}

// "45×$200, 20×$300, 30×$500, 10×$1,000"
function resumenPorMonto(vales) {
  const counts = new Map();
  for (const v of vales) {
    const m = Number(v.monto);
    counts.set(m, (counts.get(m) || 0) + 1);
  }
  return [...counts.keys()]
    .sort((a, b) => a - b)
    .map((m) => `${counts.get(m)}×${money(m)}`)
    .join(", ");
}

function setProgress(msg) {
  el.progress.textContent = msg;
  el.progress.hidden = !msg;
}
function mostrarResumen(msg) {
  el.resumen.textContent = msg;
  el.resumen.hidden = false;
}
function showError(msg) {
  el.error.textContent = msg;
  el.error.hidden = false;
}
function hideError() {
  el.error.hidden = true;
}

// ===========================================================================
//  Interfaz: tarjetas de stock + tabla
// ===========================================================================
export async function renderInventarioAdmin(force = false) {
  try {
    hideError();
    // «↻ Actualizar» (force) refresca la tabla Y los conteos que usa el
    // registro. Antes sólo recargaba la tabla: las tarjetas se veían al día,
    // pero el registro seguía decidiendo con los conteos del arranque.
    await Promise.all([cargarTodos(force), force ? refreshStock() : null]);
    renderInventario();
    if (force && poolError) {
      showError(
        "No pudimos consultar las existencias. La tabla sí se actualizó; " +
          "vuelve a pulsar «Actualizar» antes de registrar."
      );
    }
  } catch (err) {
    console.error("[inventario] carga:", err);
    showError(mensajeError(err, "cargar el inventario"));
  }
}

// Las cargas antiguas no tienen un ID de lote: se agrupan por día de
// importación en Monterrey, independientemente del vencimiento del vale.
function claveLote(v) {
  const d = v.importadoEn && v.importadoEn.toDate ? v.importadoEn.toDate() : null;
  if (!d || !Number.isFinite(d.getTime())) return "sin-fecha";
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Monterrey", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const valor = (tipo) => partes.find((p) => p.type === tipo).value;
  return `${valor("year")}-${valor("month")}-${valor("day")}`;
}

function etiquetaLote(clave) {
  if (clave === "sin-fecha") return "Importaciones sin fecha";
  return "Importación del " + new Date(clave + "T12:00:00-06:00").toLocaleDateString("es-MX", {
    timeZone: "America/Monterrey", day: "numeric", month: "long", year: "numeric",
  });
}

function valesDelLote() {
  return loteSeleccionado === "" ? todos : todos.filter((v) => claveLote(v) === loteSeleccionado);
}

function renderLotes() {
  const claves = [...new Set(todos.map(claveLote))].sort((a, b) => {
    if (a === "sin-fecha") return 1;
    if (b === "sin-fecha") return -1;
    return b.localeCompare(a);
  });
  if (loteSeleccionado !== "" && !claves.includes(loteSeleccionado)) {
    loteSeleccionado = "";
  }
  fillOptions(el.filtroLote, [["", "Todo el inventario"], ...claves.map((clave, i) => [
    clave, etiquetaLote(clave) + (i === 0 && clave !== "sin-fecha" ? " · Más reciente" : ""),
  ])]);
  el.filtroLote.value = loteSeleccionado;
  el.alcance.textContent = loteSeleccionado === ""
    ? "Mostrando todas las importaciones. El resumen cuenta los disponibles de todo el inventario."
    : etiquetaLote(loteSeleccionado) + ". El resumen cuenta los disponibles de esta carga. Los PDF importados el mismo día se agrupan juntos.";
}

function renderInventario() {
  renderLotes();
  renderStock();
  renderTabla();
}

function renderStock() {
  el.stock.innerHTML = "";
  let total = 0;

  for (const monto of INVENTARIO_MONTOS) {
    const libres = valesDelLote().filter(
      (v) => Number(v.monto) === monto && statusEfectivo(v) === "disponible"
    ).length;
    total += libres * monto;

    const card = document.createElement("div");
    card.className = "stat-card inv-card";
    card.innerHTML =
      `<span class="stat-label">${money(monto)}</span>` +
      `<strong>${libres}</strong>` +
      `<span class="inv-card-sub">${libres === 1 ? "disponible" : "disponibles"}</span>`;
    el.stock.appendChild(card);
  }

  el.total.textContent = money(total);

  // Última importación = importadoEn más reciente.
  let ultima = null;
  for (const v of valesDelLote()) {
    const d = v.importadoEn && v.importadoEn.toDate ? v.importadoEn.toDate() : null;
    if (d && (!ultima || d > ultima)) ultima = d;
  }
  el.ultima.textContent = ultima
    ? "Última importación: " +
      ultima.toLocaleString("es-MX", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "";
}

// Aviso de presentación: mismo día local y comparación ISO que esVencido.
function vencePronto(v) {
  if (statusEfectivo(v) !== "disponible" || !v.vencimiento) return false;
  const limite = new Date(todayInput() + "T12:00:00");
  limite.setDate(limite.getDate() + 15);
  const fin = `${limite.getFullYear()}-${String(limite.getMonth() + 1).padStart(2, "0")}-${String(limite.getDate()).padStart(2, "0")}`;
  return v.vencimiento >= todayInput() && v.vencimiento <= fin;
}

function renderTabla() {
  const fStatus = el.filtroStatus.value;
  const fMonto = el.filtroMonto.value;

  const lote = valesDelLote();
  const filas = lote.filter((v) => {
    if (!coincideBusqueda({ folio: v.folio }, el.buscar.value)) return false;
    if (fStatus && statusEfectivo(v) !== fStatus) return false;
    if (fMonto && Number(v.monto) !== Number(fMonto)) return false;
    return true;
  });

  el.body.innerHTML = "";
  for (const v of filas) {
    const status = statusEfectivo(v);
    const tr = document.createElement("tr");
    tr.className = "inv-row inv-row--" + status;
    const asignadoEn =
      v.asignadoEn && v.asignadoEn.toDate
        ? v.asignadoEn.toDate().toLocaleDateString("es-MX", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          })
        : "—";
    const conLectura = typeof v.huella === "string" && v.huella;
    const payload =
      status !== "revision_requerida"
        ? "—"
        : v.motivoRevision === "folio-repetido"
          ? "Folio repetido: ya existe con otro QR"
          : v.decodedPayload || "No se pudo decodificar";
    const accion =
      status === "revision_requerida"
        ? `<button type="button" class="btn-secondary inv-approve" data-approve-folio="${escapeHtml(
            String(v.folio)
          )}">${conLectura ? "Aprobar" : "Leer QR y aprobar"}</button>`
        : "—";
    // Quién importó y quién aprobó, sólo si quedó guardado (los folios
    // anteriores a las cuentas no lo tienen).
    const autoria = [["Importado por", v.importadoPor], ["Aprobado por", v.aprobadoPor]]
      .filter(([, quien]) => typeof quien === "string" && quien.trim())
      .map(([titulo, quien]) => `<span class="inv-autoria">${titulo}: ${escapeHtml(quien.trim())}</span>`)
      .join("");
    tr.innerHTML =
      `<td class="inv-folio">${escapeHtml(formatFolio(v.folio))}</td>` +
      `<td class="num">${money(v.monto)}</td>` +
      `<td><span class="badge badge--${status}">${escapeHtml(
        STATUS_LABELS[status] || capitalize(status)
      )}</span><span class="inv-vencimiento">${v.vencimiento ? `Vence: ${escapeHtml(v.vencimiento)}` : "Sin fecha de vencimiento"}</span>${vencePronto(v) ? '<span class="inv-vence-pronto">Vence en los próximos 15 días</span>' : ""}${autoria}</td>` +
      `<td class="${payload === "—" ? "inv-aux-empty" : ""}"><code class="inv-decoded-payload">${escapeHtml(payload)}</code></td>` +
      `<td class="${String(v.asignadoA || "").trim() ? "" : "inv-aux-empty"}">${escapeHtml(v.asignadoA || "—")}</td>` +
      `<td class="${asignadoEn === "—" ? "inv-aux-empty" : ""}">${asignadoEn}</td>` +
      `<td class="${accion === "—" ? "inv-aux-empty" : ""}">${accion}</td>`;
    el.body.appendChild(tr);
  }

  el.empty.hidden = filas.length > 0;
  el.empty.textContent = todos.length
    ? "Ningún vale coincide con los filtros."
    : "Aún no hay vales importados. Usa «📥 Importar PDF».";
  el.count.textContent = `${filas.length} de ${lote.length} vales de ${loteSeleccionado === "" ? "todo el inventario" : "esta carga"}`;
}

// ===========================================================================
//  Revisión y aprobación (D5, D6)
// ===========================================================================
//  · Con su código registrado (folio repetido con otro QR): se aprueba tal
//    cual, dejando constancia de quién lo aprobó.
//  · Sin lectura válida (QR ilegible, o folio en revisión anterior a F2): NO
//    se aprueba a ciegas. Primero se intenta leer la imagen guardada; si no
//    se puede, se pide una foto o captura del QR impreso. La lectura tiene que
//    contener el folio y su código no puede estar en otro folio ni en el otro
//    inventario (lo comprueban las reglas al registrarlo en codigos/).
let fotoPendiente = null;

async function onTableClick(event) {
  const button = event.target.closest("[data-approve-folio]");
  if (!button || !el.body.contains(button)) return;

  const folio = String(button.dataset.approveFolio || "");
  const voucher = todos.find((v) => String(v.folio) === folio);
  if (!voucher || statusEfectivo(voucher) !== "revision_requerida") return;
  hideError();
  if (typeof voucher.huella === "string" && voucher.huella) {
    await aprobarTalCual(voucher, button);
    return;
  }
  button.disabled = true;
  try {
    const { decodeQrBase64 } = await import("./pdf-vales.js");
    const { lecturaDe } = await import("./importacion-plan.js");
    let texto = null;
    try {
      texto = voucher.qrImageBase64 ? await decodeQrBase64(voucher.qrImageBase64) : null;
    } catch (_) {
      texto = null;
    }
    const lectura = texto ? await lecturaDe(texto, voucher.folio) : null;
    if (lectura) {
      await aprobarConLectura(voucher, lectura, null);
      return;
    }
    // La imagen guardada no sirve: una foto o captura del QR impreso.
    fotoPendiente = voucher;
    deps.showToast(`📷 Toma una foto del QR del folio ${formatFolio(folio)} (o elige una captura)`);
    el.fotoInput.value = "";
    el.fotoInput.click();
  } catch (err) {
    console.error("[inventario] lectura para aprobar:", err && err.code ? err.code : err);
    showError(mensajeImportacion(err));
  } finally {
    button.disabled = false;
  }
}

async function onFotoElegida(e) {
  const file = e.target.files && e.target.files[0];
  const voucher = fotoPendiente;
  fotoPendiente = null;
  el.fotoInput.value = "";
  if (!file || !voucher) return;
  hideError();
  try {
    const { decodeQrDeArchivo, decodeQrBase64 } = await import("./pdf-vales.js");
    const { lecturaDe, normalizarQr } = await import("./importacion-plan.js");
    const texto = await decodeQrDeArchivo(file);
    if (!texto) {
      showError(`No se encontró ningún QR legible en la imagen. El folio ${formatFolio(voucher.folio)} sigue bloqueado: prueba con otra foto, de cerca y con buena luz.`);
      return;
    }
    const lectura = await lecturaDe(texto, voucher.folio);
    if (!lectura) {
      showError(`El QR de la imagen no corresponde al folio ${formatFolio(voucher.folio)} (no lo contiene). El folio sigue bloqueado.`);
      return;
    }
    // Imagen nueva generada a partir del contenido leído, y comprobada: lo que
    // se comparta será exactamente ese QR.
    const imagen = imagenQrDe(lectura.qrContenido);
    if (!imagen || normalizarQr(await decodeQrBase64(imagen)) !== lectura.qrContenido) {
      throw new Error("No se pudo preparar la imagen del QR. Revisa la conexión e inténtalo de nuevo.");
    }
    await aprobarConLectura(voucher, lectura, imagen);
  } catch (err) {
    console.error("[inventario] foto del QR:", err && err.code ? err.code : err);
    showError(mensajeImportacion(err));
  }
}

// PNG (base64) de un QR con este contenido, con qrcode.js (window.QRCode).
function imagenQrDe(texto) {
  if (typeof window.QRCode !== "function") return null;
  const div = document.createElement("div");
  new window.QRCode(div, { text: texto, width: 360, height: 360, correctLevel: window.QRCode.CorrectLevel.M });
  const canvas = div.querySelector("canvas");
  return canvas ? canvas.toDataURL("image/png").split(",")[1] : null;
}

async function aprobarTalCual(voucher, button) {
  const folio = String(voucher.folio);
  const aviso = voucher.motivoRevision === "folio-repetido"
    ? " Su número de folio ya existe con OTRO QR: apruébalo sólo si comprobaste que este vale es válido."
    : "";
  const ok = await deps.requestAdminPin(`Aprobar el folio ${formatFolio(folio)}.${aviso}`);
  if (!ok) return;
  button.disabled = true;
  try {
    // Los metadatos de decodificación se conservan como evidencia; aprobar
    // sólo habilita el vale para entrar al pool de asignación.
    // Queda constancia de quién aprobó (las reglas lo comprueban con el token).
    const operador = deps.getOperador && deps.getOperador();
    if (!operador) throw new Error("No se reconoce la cuenta con la que entraste.");
    await updateDoc(inventarioDocRef(folio), {
      status: "disponible",
      aprobadoPor: operador.nombre,
      aprobadoPorUid: operador.uid,
    });
    await trasAprobar(folio);
  } catch (err) {
    console.error("[inventario] aprobación:", err);
    button.disabled = false;
    showError(mensajeError(err, `aprobar el folio ${formatFolio(folio)}`));
  }
}

async function aprobarConLectura(voucher, lectura, imagen) {
  const folio = String(voucher.folio);
  const muestra = lectura.qrContenido.length > 60 ? lectura.qrContenido.slice(0, 57) + "…" : lectura.qrContenido;
  const ok = await deps.requestAdminPin(
    `Aprobar el folio ${formatFolio(folio)} con esta lectura de su QR: «${muestra}»` +
      (imagen ? " La imagen guardada se sustituye por el QR leído." : "")
  );
  if (!ok) return;
  const operador = deps.getOperador && deps.getOperador();
  try {
    if (!operador) throw new Error("No se reconoce la cuenta con la que entraste.");
    const canon = folio.replace(/^0+(?=[0-9])/, "");
    // Si nadie tiene aún este número de folio, el vale aprobado se queda con
    // él (D5: otro QR con el mismo folio entrará después en revisión).
    const folioGlobal = await withRetry(() => getDocFromServer(doc(db, ...REGISTRO.folios, canon)));
    const batch = writeBatch(db);
    batch.update(inventarioDocRef(folio), {
      status: "disponible",
      aprobadoPor: operador.nombre,
      aprobadoPorUid: operador.uid,
      qrContenido: lectura.qrContenido,
      huella: lectura.huella,
      folioCanonico: canon,
      ...(imagen ? { qrImageBase64: imagen } : {}),
    });
    batch.set(doc(db, ...REGISTRO.codigos, lectura.huella), {
      espacio: espacio ? espacio.id : "spectro",
      folio,
      creadoEn: serverTimestamp(),
      creadoPor: operador.nombre,
      creadoPorUid: operador.uid,
    });
    if (!folioGlobal.exists()) {
      batch.set(doc(db, ...REGISTRO.folios, canon), {
        espacio: espacio ? espacio.id : "spectro",
        folio,
        huella: lectura.huella,
        creadoEn: serverTimestamp(),
        creadoPor: operador.nombre,
        creadoPorUid: operador.uid,
      });
    }
    await batch.commit();
    await trasAprobar(folio);
  } catch (err) {
    console.error("[inventario] aprobación con lectura:", err && err.code ? err.code : err);
    showError(
      err && err.code === "permission-denied"
        ? `No se aprobó el folio ${formatFolio(folio)}: ese QR ya está registrado en otro folio o en el otro inventario.`
        : mensajeError(err, `aprobar el folio ${formatFolio(folio)}`)
    );
  }
}

async function trasAprobar(folio) {
  todosCargados = false;
  qrImagenCache.delete(String(folio));
  await Promise.all([cargarTodos(true), refreshStock()]);
  renderInventario();
  deps.showToast(`✅ Folio ${formatFolio(folio)} aprobado`);
}

/* El folio es un IDENTIFICADOR, no una cantidad: se muestra tal cual está
   guardado. Antes pasaba por Number().toLocaleString() ("117765" → "117,765"),
   que además de la coma se comía los ceros iniciales ("007765" → "7,765") y
   hacía que lo que se ve no fuera lo que se busca. */
export function formatFolio(folio) {
  // Con coma de miles, como lo imprime Combusa ("117765" → "117,765"), pero
  // agrupando el TEXTO: sin pasar por Number() no se pierden ceros iniciales
  // ("007765" → "007,765"). La búsqueda acepta el folio con o sin coma.
  const texto = String(folio ?? "").trim();
  return /^\d+$/.test(texto) ? texto.replace(/\B(?=(\d{3})+$)/g, ",") : texto;
}
