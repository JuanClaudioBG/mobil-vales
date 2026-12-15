// ============================================================================
//  Importación de PDF (F2)  —  se carga bajo demanda desde js/inventario.js
// ============================================================================
//  1. Elegir el PDF (sin PIN todavía) y leerlo: folio, monto, vencimiento y
//     QR de cada vale (js/pdf-vales.js).
//  2. Huella SHA-256 de cada QR y clasificación contra el inventario de ESTE
//     espacio y el registro global (js/importacion-plan.js).
//  3. Vista previa con el inventario de destino destacado y el detalle de lo
//     que entra y de lo que no (y por qué).
//  4. PIN al confirmar (D7) y escritura en lotes de 10 vales (D8): cada vale
//     con su registro global en el MISMO commit, o nada.
//  Recuperación: si se corta a medias, volver a importar el mismo PDF. Lo ya
//  guardado se reconoce y se omite; lo que falta entra.
// ============================================================================
import {
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

import { INVENTARIO_MONTOS } from "./config.js";
import { ESPACIOS, REGISTRO, otroEspacio } from "./espacio.js";
import { extractVouchersFromPdf } from "./pdf-vales.js";
import {
  clasificar,
  conteoPorMonto,
  documentoInventario,
  partirEnLotes,
  prepararVales,
  rangoVencimientos,
  MOTIVOS_OMISION,
} from "./importacion-plan.js";
import { escapeHtml, money, withRetry } from "./utils.js";

const $ = (sel) => document.querySelector(sel);
const IN_MAX = 30; // valores por consulta `in` de Firestore

/** ¿Puede importar este espacio? Spectro siempre; Personal tras el registro global. */
export async function importacionAbierta(db, espacio) {
  if (espacio === "spectro") return true;
  const snap = await withRetry(() => getDocFromServer(doc(db, ...REGISTRO.control)));
  return snap.exists() && snap.data().completo === true;
}

async function leerPorIds(db, ruta, ids) {
  const out = new Map();
  for (const trozo of partirEnLotes([...new Set(ids)], IN_MAX)) {
    if (!trozo.length) continue;
    const snap = await withRetry(() => getDocsFromServer(query(collection(db, ...ruta), where(documentId(), "in", trozo))));
    for (const d of snap.docs) out.set(d.id, d.data());
  }
  return out;
}

/* Folios que ya existen en el inventario de este espacio. Con COUNT (sin
   descargar las imágenes de los QR): uno por cada 30 folios y, sólo donde
   aparece alguno, uno por folio. */
async function existentesEnEspacio(db, ruta, folios) {
  const ref = collection(db, ...ruta);
  const existen = new Set();
  for (const trozo of partirEnLotes([...new Set(folios)], IN_MAX)) {
    const n = (await withRetry(() => getCountFromServer(query(ref, where(documentId(), "in", trozo))))).data().count;
    if (!n) continue;
    for (const folio of trozo) {
      const c = (await withRetry(() => getCountFromServer(query(ref, where(documentId(), "==", folio))))).data().count;
      if (c) existen.add(folio);
    }
  }
  return existen;
}

/** Lee el PDF y clasifica sus vales. Devuelve { vales, problemas, importar, omitir }. */
export async function analizarPdf(file, { db, espacio, onProgress = () => {} }) {
  onProgress("Cargando el lector de PDF…");
  const { vouchers, problemas } = await extractVouchersFromPdf(file, (p) => {
    onProgress(`Analizando PDF… página ${p.page}/${p.pages} · ${p.found} vales encontrados`);
  });
  if (vouchers.length === 0) return { vales: [], problemas, importar: [], omitir: [] };
  onProgress("Comprobando folios y códigos ya registrados…");
  const vales = await prepararVales(vouchers);
  const validos = vales.filter((v) => v.canon);
  const [enEsteEspacio, codigosLeidos, foliosLeidos] = await Promise.all([
    existentesEnEspacio(db, ESPACIOS[espacio].rutas.inventario, validos.map((v) => v.folio)),
    leerPorIds(db, REGISTRO.codigos, vales.filter((v) => v.huella).map((v) => v.huella)),
    leerPorIds(db, REGISTRO.folios, validos.map((v) => v.canon)),
  ]);
  const { importar, omitir } = clasificar(vales, {
    espacio, enEsteEspacio, codigos: codigosLeidos, folios: foliosLeidos, montos: INVENTARIO_MONTOS,
  });
  return { vales, problemas, importar, omitir };
}

/** Escrituras de un lote: inventario + registros globales, todo en un commit. */
function escribirLote(db, espacio, lote, operador) {
  const ruta = ESPACIOS[espacio].rutas.inventario;
  const firma = { creadoEn: serverTimestamp(), creadoPor: operador.nombre, creadoPorUid: operador.uid };
  const batch = writeBatch(db);
  for (const item of lote) {
    const { v, tipo } = item;
    batch.set(doc(db, ...ruta, v.folio), { ...documentoInventario(item, operador), importadoEn: serverTimestamp() });
    if (tipo === "ilegible") continue;
    batch.set(doc(db, ...REGISTRO.codigos, v.huella), { espacio, folio: v.folio, ...firma });
    if (tipo === "disponible") {
      batch.set(doc(db, ...REGISTRO.folios, v.canon), { espacio, folio: v.folio, huella: v.huella, ...firma });
    }
  }
  return batch.commit();
}

/**
 * Escribe en lotes de 10. Devuelve { guardados, error }: si un lote falla
 * (otro teléfono registró un código a la vez, sin conexión…), se detiene ahí;
 * lo anterior queda guardado y el PDF se puede volver a importar.
 */
export async function escribirImportacion(db, espacio, importar, operador, onProgress = () => {}) {
  let guardados = 0;
  for (const lote of partirEnLotes(importar)) {
    try {
      await escribirLote(db, espacio, lote, operador);
    } catch (error) {
      return { guardados, error };
    }
    guardados += lote.length;
    onProgress(`Importando… ${guardados}/${importar.length} vales`);
  }
  return { guardados, error: null };
}

// --- Vista previa ---------------------------------------------------------------
function fechaCorta(iso) {
  return new Date(iso + "T12:00:00").toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
}
const porMonto = (vales) => conteoPorMonto(vales).map(([m, n]) => `${n}×${money(m)}`).join(", ");

export function htmlVistaPrevia({ archivo, espacio, vales, problemas, importar, omitir }) {
  const nombre = ESPACIOS[espacio].nombre;
  const otro = ESPACIOS[otroEspacio(espacio)].nombre;
  const de = (tipo) => importar.filter((i) => i.tipo === tipo).map((i) => i.v);
  const disponibles = de("disponible");
  const repetidos = de("repetido");
  const ilegibles = de("ilegible");
  const rango = rangoVencimientos(importar.map((i) => i.v));
  const partes = [];
  partes.push(`<p class="imp-archivo">${escapeHtml(archivo)} · ${vales.length} ${vales.length === 1 ? "vale leído" : "vales leídos"}</p>`);
  if (importar.length) {
    partes.push(`<h3>Entrarán ${importar.length} al inventario ${escapeHtml(nombre)}</h3><ul class="imp-lista">`);
    if (disponibles.length) partes.push(`<li><strong>${disponibles.length} ${disponibles.length === 1 ? "disponible" : "disponibles"}</strong> · ${porMonto(disponibles)} · ${money(disponibles.reduce((t, v) => t + Number(v.monto), 0))}</li>`);
    if (repetidos.length) partes.push(`<li><strong>${repetidos.length} en revisión</strong>: su folio ya existe con otro QR (habrá que revisarlos antes de usarlos)</li>`);
    if (ilegibles.length) partes.push(`<li><strong>${ilegibles.length} ${ilegibles.length === 1 ? "bloqueado" : "bloqueados"}</strong>: no se pudo leer su QR (se desbloquean con una lectura válida)</li>`);
    if (rango) partes.push(`<li>Vencimiento: ${rango.desde === rango.hasta ? fechaCorta(rango.desde) : `${fechaCorta(rango.desde)} – ${fechaCorta(rango.hasta)}`}${rango.sinFecha ? ` · ${rango.sinFecha} sin fecha` : ""}</li>`);
    partes.push("</ul>");
  } else {
    partes.push(`<h3>No hay vales nuevos para el inventario ${escapeHtml(nombre)}</h3>`);
  }
  if (omitir.length || problemas.length) {
    const grupos = new Map();
    for (const o of omitir) {
      if (!grupos.has(o.motivo)) grupos.set(o.motivo, []);
      grupos.get(o.motivo).push(o);
    }
    partes.push(`<h3>No se importarán ${omitir.length + problemas.length}</h3><ul class="imp-lista imp-lista--omitidos">`);
    for (const [motivo, lista] of grupos) {
      const titulo = motivo === "otro-espacio" ? `Su QR ya está en el inventario ${otro}` : MOTIVOS_OMISION[motivo];
      const folios = lista.map((o) => `${escapeHtml(o.v.folio)}${o.detalle && motivo === "incompatible" ? ` (${escapeHtml(o.detalle)})` : ""}`);
      partes.push(`<li><strong>${lista.length} · ${escapeHtml(titulo)}</strong><span class="imp-folios">${folios.join(", ")}</span></li>`);
    }
    if (problemas.length) {
      partes.push(`<li><strong>${problemas.length} · No se pudieron leer del PDF</strong><span class="imp-folios">${problemas.map(escapeHtml).join("<br>")}</span></li>`);
    }
    partes.push("</ul>");
  }
  return partes.join("");
}

/** Muestra la vista previa; resuelve true si se confirma. */
export function confirmarVistaPrevia(datos) {
  const modal = $("#imp-modal");
  const nombre = ESPACIOS[datos.espacio].nombre;
  $("#imp-destino").textContent = `Destino: inventario ${nombre.toUpperCase()}`;
  $("#imp-cuerpo").innerHTML = htmlVistaPrevia(datos);
  const ok = $("#imp-confirmar");
  const cancelar = $("#imp-cancelar");
  const n = datos.importar.length;
  ok.hidden = n === 0;
  ok.textContent = `Importar ${n} ${n === 1 ? "vale" : "vales"} a ${nombre.toUpperCase()}`;
  cancelar.textContent = n === 0 ? "Cerrar" : "Cancelar";
  modal.hidden = false;
  modal.querySelector(".imp-card").scrollTop = 0;
  return new Promise((resolve) => {
    const fin = (r) => {
      modal.hidden = true;
      ok.removeEventListener("click", si);
      cancelar.removeEventListener("click", no);
      resolve(r);
    };
    const si = () => fin(true);
    const no = () => fin(false);
    ok.addEventListener("click", si);
    cancelar.addEventListener("click", no);
  });
}
