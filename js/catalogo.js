// ============================================================================
//  Catálogo de personas de Personal (espacios/personal/beneficiarios)
// ============================================================================
//  Se carga bajo demanda, sólo en Personal. Spectro sigue con su directorio
//  fijo (config.js → PERSONAS).
//
//  · ID = nombre normalizado (minúsculas, sin acentos, con guiones): «Ana
//    Pérez» y «ana perez» son la misma persona y la segunda alta se rechaza.
//  · La categoría (Empleado, Familia o Socio) se elige al agregar y no cambia
//    (D2); las reglas lo impiden.
//  · Retirar a alguien = ocultarlo (activo: false). No se borra: sus vales
//    siguen mostrando su nombre y el Dashboard conserva su color.
//  · El beneficiario predeterminado (ESPACIOS.personal.predeterminado) NO es
//    un documento: no se puede dar de alta otra vez ni ocultar. Si existiera
//    un documento con su mismo ID, la app lo trata como él (sin duplicarlo).
// ============================================================================
import {
  collection,
  doc,
  getDocsFromServer,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

import { CATEGORIAS } from "./config.js";
import { escapeHtml, mensajeError, withRetry } from "./utils.js";

const $ = (sel) => document.querySelector(sel);

/** ID del documento a partir del nombre (mismo patrón que exigen las reglas). */
export function idDeNombre(nombre) {
  return String(nombre || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

/** Nombre tal como se guarda: sin espacios sobrantes. */
export function limpiarNombre(nombre) {
  return String(nombre || "").normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Problema de un alta, o null si es válida. */
export function problemaDeAlta(nombre, categoria, existentes = [], predeterminado = null) {
  const limpio = limpiarNombre(nombre);
  if (limpio.length < 2) return "Escribe el nombre (al menos 2 letras).";
  if (limpio.length > 60) return "El nombre es demasiado largo (máximo 60 caracteres).";
  const id = idDeNombre(limpio);
  if (!id) return "El nombre necesita al menos una letra o número.";
  if (predeterminado && idDeNombre(predeterminado) === id) return `«${limpiarNombre(predeterminado)}» ya es el beneficiario predeterminado: no hace falta agregarlo.`;
  if (!CATEGORIAS.includes(categoria)) return "Elige la categoría: Empleado, Familia o Socio.";
  if (existentes.some((e) => idDeNombre(e) === id)) return `Ya existe una persona llamada «${limpio}» (puede estar oculta: revísalo en Admin).`;
  return null;
}

export async function cargarBeneficiarios(db, ruta) {
  const snap = await withRetry(() => getDocsFromServer(collection(db, ...ruta)));
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((b) => typeof b.nombre === "string" && CATEGORIAS.includes(b.categoria))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/** Alta de una persona. Lanza si las reglas la rechazan (p. ej. ya existe). */
export async function crearBeneficiario(db, ruta, { nombre, categoria }, operador) {
  if (!operador) throw new Error("No se reconoce la cuenta con la que entraste.");
  const limpio = limpiarNombre(nombre);
  const id = idDeNombre(limpio);
  await setDoc(doc(db, ...ruta, id), {
    nombre: limpio,
    categoria,
    activo: true,
    creadoEn: serverTimestamp(),
    creadoPor: operador.nombre,
    creadoPorUid: operador.uid,
  });
  return { id, nombre: limpio, categoria, activo: true };
}

/**
 * Abre el formulario de alta y resuelve con la persona creada, o null si se
 * cancela. opciones: { db, ruta, operador, existentes, predeterminado }
 */
export function pedirBeneficiarioNuevo({ db, ruta, operador, existentes = [], predeterminado = null }) {
  const modal = $("#ben-modal");
  const form = $("#ben-form");
  const nombre = $("#ben-nombre");
  const error = $("#ben-error");
  const guardar = $("#ben-guardar");
  const cancelar = $("#ben-cancelar");
  form.reset();
  error.hidden = true;
  guardar.disabled = false;
  modal.hidden = false;
  setTimeout(() => nombre.focus(), 40);

  return new Promise((resolve) => {
    const terminar = (resultado) => {
      modal.hidden = true;
      form.removeEventListener("submit", alEnviar);
      cancelar.removeEventListener("click", alCancelar);
      resolve(resultado);
    };
    const alCancelar = () => terminar(null);
    async function alEnviar(e) {
      e.preventDefault();
      const marcada = form.querySelector('input[name="ben-categoria"]:checked');
      const categoria = marcada ? marcada.value : "";
      const problema = problemaDeAlta(nombre.value, categoria, existentes, predeterminado);
      if (problema) {
        error.textContent = problema;
        error.hidden = false;
        return;
      }
      guardar.disabled = true;
      error.hidden = true;
      try {
        terminar(await crearBeneficiario(db, ruta, { nombre: nombre.value, categoria }, operador));
      } catch (err) {
        console.error("[catalogo] alta:", err && err.code ? err.code : err);
        error.textContent = err && err.code === "permission-denied"
          ? "No se pudo agregar: ya existe alguien con ese nombre (puede estar oculto) o tu sesión ya no es válida."
          : mensajeError(err, "agregar a la persona");
        error.hidden = false;
        guardar.disabled = false;
      }
    }
    form.addEventListener("submit", alEnviar);
    cancelar.addEventListener("click", alCancelar);
  });
}

let adminEnlazado = false;
let adminActual = null;

/**
 * Tarjeta de Admin con el catálogo: alta, ocultar y volver a mostrar.
 * opciones: { db, ruta, getOperador, lista, alCambiar, showToast, predeterminado }
 * `lista` no incluye al predeterminado: él va primero, fijo y sin «Ocultar».
 */
export function renderCatalogoAdmin(opciones) {
  adminActual = opciones;
  const card = $("#ben-admin");
  const ul = $("#ben-lista");
  card.hidden = false;
  if (!adminEnlazado) {
    adminEnlazado = true;
    $("#ben-agregar").addEventListener("click", async () => {
      const o = adminActual;
      const nueva = await pedirBeneficiarioNuevo({
        db: o.db, ruta: o.ruta, operador: o.getOperador(), existentes: o.lista.map((b) => b.nombre),
        predeterminado: o.predeterminado ? o.predeterminado.nombre : null,
      });
      if (nueva) {
        o.showToast(`✅ ${nueva.nombre} agregado (${nueva.categoria})`);
        o.alCambiar();
      }
    });
    ul.addEventListener("click", async (e) => {
      const boton = e.target.closest("[data-ben-id]");
      if (!boton) return;
      const o = adminActual;
      const persona = o.lista.find((b) => b.id === boton.dataset.benId);
      if (!persona) return;
      const operador = o.getOperador();
      boton.disabled = true;
      try {
        if (!operador) throw new Error("No se reconoce la cuenta con la que entraste.");
        await updateDoc(doc(o.db, ...o.ruta, persona.id), {
          activo: persona.activo === false,
          actualizadoEn: serverTimestamp(),
          actualizadoPor: operador.nombre,
          actualizadoPorUid: operador.uid,
        });
        o.showToast(persona.activo === false ? `✅ ${persona.nombre} vuelve a aparecer en el registro` : `✅ ${persona.nombre} oculto del registro`);
        o.alCambiar();
      } catch (err) {
        boton.disabled = false;
        o.showToast("⚠️ " + mensajeError(err, "cambiar a la persona"), { error: true });
      }
    });
  }
  const pred = opciones.predeterminado;
  ul.innerHTML = (pred
    ? `<li class="ben-item ben-item--predeterminado">` +
      `<span class="ben-nombre">${escapeHtml(pred.nombre)}</span>` +
      '<span class="ben-estado ben-estado--predeterminado">Predeterminado</span>' +
      "</li>"
    : "") + opciones.lista
    .map((b) => {
      const oculto = b.activo === false;
      return `<li class="ben-item${oculto ? " ben-item--oculto" : ""}">` +
        `<span class="ben-nombre">${escapeHtml(b.nombre)}</span>` +
        `<span class="badge badge--${escapeHtml(b.categoria.toLowerCase())}">${escapeHtml(b.categoria)}</span>` +
        (oculto ? '<span class="ben-estado">Oculto</span>' : "") +
        `<button type="button" class="btn-secondary ben-accion" data-ben-id="${escapeHtml(b.id)}">${oculto ? "Mostrar" : "Ocultar"}</button>` +
        "</li>";
    })
    .join("");
  $("#ben-vacio").hidden = Boolean(pred) || opciones.lista.length > 0;
}
