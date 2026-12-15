// ============================================================================
//  Selector de inventario (Spectro / Personal)  —  se carga bajo demanda
// ============================================================================
//  Aparece después del PIN en cada carga nueva y desde el chip del
//  encabezado. Muestra, por espacio, el saldo y los vales disponibles (D3):
//  una consulta de agregación por espacio (count + sum), sin descargar
//  ningún folio. Si la consulta falla, el espacio se puede elegir igual.
// ============================================================================
import {
  collection,
  count,
  getAggregateFromServer,
  query,
  sum,
  where,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

import { ESPACIOS } from "./espacio.js";
import { money, withRetry } from "./utils.js";

const $ = (sel) => document.querySelector(sel);
let enlazado = false;
let opcionesActuales = null;

/** Saldo y vales disponibles de un espacio: { vales, saldo }. */
export async function disponiblesDe(db, espacio) {
  const q = query(collection(db, ...ESPACIOS[espacio].rutas.inventario), where("status", "==", "disponible"));
  const snap = await withRetry(() => getAggregateFromServer(q, { vales: count(), saldo: sum("monto") }));
  const d = snap.data();
  return { vales: Number(d.vales) || 0, saldo: Number(d.saldo) || 0 };
}

function pintarCifras(boton, cifras) {
  const saldo = boton.querySelector("[data-saldo]");
  const vales = boton.querySelector("[data-vales]");
  if (cifras === null) {
    saldo.textContent = "—";
    vales.textContent = "Consultando…";
  } else if (cifras instanceof Error) {
    saldo.textContent = "—";
    vales.textContent = "No se pudo consultar";
  } else {
    saldo.textContent = money(cifras.saldo);
    vales.textContent = `${cifras.vales} ${cifras.vales === 1 ? "vale disponible" : "vales disponibles"}`;
  }
}

function cerrar() {
  $("#selector-espacio").hidden = true;
  document.body.classList.remove("selector-abierto");
}

function enlazar() {
  if (enlazado) return;
  enlazado = true;
  for (const boton of document.querySelectorAll(".espacio-opcion")) {
    boton.addEventListener("click", () => {
      const o = opcionesActuales;
      if (!o) return;
      const error = $("#selector-error");
      error.hidden = true;
      const r = o.elegir(boton.dataset.espacio);
      if (!r || !r.ok) {
        error.textContent = (r && r.mensaje) || "No se pudo cambiar de inventario.";
        error.hidden = false;
        return;
      }
      if (r.recargando) {
        for (const b of document.querySelectorAll(".espacio-opcion")) b.disabled = true;
        return;
      }
      cerrar();
    });
  }
  $("#selector-cancelar").addEventListener("click", cerrar);
}

/**
 * opciones: { db, actual, inicio, elegir(id) -> { ok, mensaje?, recargando? }, alRechazar }
 */
export function mostrarSelector(opciones) {
  opcionesActuales = opciones;
  enlazar();
  const panel = $("#selector-espacio");
  $("#selector-error").hidden = true;
  $("#selector-cancelar").hidden = opciones.inicio || !opciones.actual;
  for (const boton of document.querySelectorAll(".espacio-opcion")) {
    const id = boton.dataset.espacio;
    boton.disabled = false;
    boton.classList.toggle("es-actual", id === opciones.actual);
    boton.querySelector(".espacio-opcion-actual").hidden = id !== opciones.actual;
    pintarCifras(boton, null);
    disponiblesDe(opciones.db, id).then(
      (cifras) => pintarCifras(boton, cifras),
      (err) => {
        console.warn(`[espacio] disponibles de ${id}:`, err && err.code ? err.code : err);
        // Las reglas sólo rechazan la lectura si la cuenta ya no tiene acceso.
        if (err && err.code === "permission-denied" && opciones.alRechazar) {
          opciones.alRechazar();
          return;
        }
        pintarCifras(boton, err instanceof Error ? err : new Error("sin datos"));
      }
    );
  }
  panel.hidden = false;
  document.body.classList.add("selector-abierto");
  const primero = panel.querySelector(".espacio-opcion:not(.es-actual)") || panel.querySelector(".espacio-opcion");
  if (primero && !opciones.inicio) primero.focus();
}
