// ============================================================================
//  Importación de PDF (F2): lectura, huellas y clasificación  —  módulo puro
// ============================================================================
//  Sin Firebase ni DOM (lo prueban tests/verify-importacion.mjs en Node).
//  js/importacion.js consulta los registros y escribe; aquí sólo se decide.
//
//  Cada vale leído del PDF termina en UNA de estas listas:
//    importar  · disponible  QR leído y libre: entra con su código y su folio
//                            registrados (codigos/, folios/).
//              · repetido    mismo folio que otro vale con OTRO QR (D5):
//                            entra en revisión, con su código registrado.
//              · ilegible    QR que no se pudo leer o que no lleva su folio
//                            (D6): entra bloqueado, sin registrar nada.
//    omitir    · ya-aqui     ese folio (o ese código) ya está en ESTE espacio.
//              · otro-espacio  el código ya es del otro espacio: nunca se
//                            usan existencias del otro inventario.
//              · otro-folio  el código ya está en otro folio de este espacio.
//              · repetido-pdf  el mismo folio o el mismo QR dos veces en el PDF.
//              · incompatible  folio, monto, imagen o QR fuera del formato
//                            que aceptan las reglas: no se importa y se avisa.
//  La numeración de los folios NO se da por única: dos QR distintos con el
//  mismo folio (o el mismo folio con ceros a la izquierda) se detectan por el
//  folio canónico y van a revisión.
// ============================================================================

export const LOTE_IMPORTACION = 10; // D8: vales por commit (30 escrituras)
export const MAX_QR = 2048;
export const MAX_IMAGEN = 80000;
const RE_FOLIO = /^[0-9]{1,16}$/;
const RE_FECHA = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/** Contenido del QR tal como se guarda y se resume: NFC y sin espacios a los lados. */
export function normalizarQr(texto) {
  return typeof texto === "string" ? texto.normalize("NFC").trim() : null;
}

/** Folio sin ceros a la izquierda ("000" → "0"). */
export function folioCanonico(folio) {
  return String(folio).replace(/^0+(?=[0-9])/, "");
}

/** SHA-256 en hexadecimal (minúsculas) del texto en UTF-8. */
export async function huellaSha256(texto, subtle = globalThis.crypto.subtle) {
  const buf = await subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Lectura válida de un QR para un folio: { qrContenido, huella } o null. */
export async function lecturaDe(texto, folio, subtle) {
  const qr = normalizarQr(texto);
  if (!qr || qr.length > MAX_QR || !qr.includes(String(folio))) return null;
  return { qrContenido: qr, huella: await huellaSha256(qr, subtle) };
}

/** Por qué un vale del PDF no cumple el formato que aceptan las reglas (o null). */
export function incompatibilidad(v, montos) {
  if (!RE_FOLIO.test(String(v.folio || ""))) return "el folio no es un número de hasta 16 dígitos";
  if (!montos.includes(Number(v.monto))) return `la denominación ${v.monto} no está permitida`;
  if (typeof v.qrImageBase64 !== "string" || !v.qrImageBase64) return "no tiene imagen del QR";
  if (v.qrImageBase64.length > MAX_IMAGEN) return "la imagen del QR es demasiado grande";
  if (v.vencimiento != null && !RE_FECHA.test(String(v.vencimiento))) return "la fecha de vencimiento no se entiende";
  if (!v.decodeError && typeof v.decodedPayload === "string" && normalizarQr(v.decodedPayload).length > MAX_QR) {
    return "el contenido del QR es demasiado largo";
  }
  return null;
}

/** Añade a cada vale su lectura (qrContenido + huella) y su folio canónico. */
export async function prepararVales(vouchers, subtle) {
  const out = [];
  for (const v of vouchers) {
    const p = { ...v, folio: String(v.folio), canon: RE_FOLIO.test(String(v.folio)) ? folioCanonico(v.folio) : null };
    const lectura = v.decodeError ? null : await lecturaDe(v.decodedPayload, v.folio, subtle);
    if (lectura) Object.assign(p, lectura);
    else p.ilegible = true;
    out.push(p);
  }
  return out;
}

/**
 * vales: los de prepararVales(). ctx:
 *   espacio        'spectro' | 'personal'
 *   enEsteEspacio  Set de folios que ya existen en el inventario de ESTE espacio
 *   codigos        Map huella → { espacio, folio }      (registro global)
 *   folios         Map canónico → { espacio, folio, huella }
 *   montos         denominaciones aceptadas
 * Devuelve { importar: [{ v, tipo }], omitir: [{ v, motivo, detalle }] }.
 */
export function clasificar(vales, ctx) {
  const importar = [];
  const omitir = [];
  const codigos = new Map(ctx.codigos);
  const folios = new Map(ctx.folios);
  const foliosPdf = new Set();
  const huellasPdf = new Set();
  for (const v of vales) {
    const problema = incompatibilidad(v, ctx.montos);
    if (problema) {
      omitir.push({ v, motivo: "incompatible", detalle: problema });
      continue;
    }
    if (foliosPdf.has(v.folio) || (v.huella && huellasPdf.has(v.huella))) {
      omitir.push({ v, motivo: "repetido-pdf" });
      continue;
    }
    foliosPdf.add(v.folio);
    if (v.huella) huellasPdf.add(v.huella);
    if (ctx.enEsteEspacio.has(v.folio)) {
      omitir.push({ v, motivo: "ya-aqui" });
      continue;
    }
    if (v.ilegible) {
      importar.push({ v, tipo: "ilegible" });
      continue;
    }
    const c = codigos.get(v.huella);
    if (c) {
      if (c.espacio !== ctx.espacio) omitir.push({ v, motivo: "otro-espacio", detalle: c.espacio });
      else if (c.folio === v.folio) omitir.push({ v, motivo: "ya-aqui" });
      else omitir.push({ v, motivo: "otro-folio", detalle: c.folio });
      continue;
    }
    codigos.set(v.huella, { espacio: ctx.espacio, folio: v.folio });
    const f = folios.get(v.canon);
    if (f) {
      importar.push({ v, tipo: "repetido" });
      continue;
    }
    folios.set(v.canon, { espacio: ctx.espacio, folio: v.folio, huella: v.huella });
    importar.push({ v, tipo: "disponible" });
  }
  return { importar, omitir };
}

/** Documento del inventario para un vale a importar (sin importadoEn: lo pone el servidor). */
export function documentoInventario({ v, tipo }, operador) {
  const d = {
    folio: v.folio,
    monto: Number(v.monto),
    status: tipo === "disponible" ? "disponible" : "revision_requerida",
    vencimiento: v.vencimiento || null,
    qrImageBase64: v.qrImageBase64,
    asignadoA: null,
    asignadoEn: null,
    batchId: null,
    importadoPor: operador.nombre,
    importadoPorUid: operador.uid,
    folioCanonico: v.canon,
  };
  if (tipo === "ilegible") {
    d.motivoRevision = "qr-ilegible";
    d.decodeError = true;
    d.decodedPayload = typeof v.decodedPayload === "string" ? v.decodedPayload.slice(0, MAX_QR) : null;
  } else {
    d.qrContenido = v.qrContenido;
    d.huella = v.huella;
    if (tipo === "repetido") d.motivoRevision = "folio-repetido";
  }
  return d;
}

export function partirEnLotes(lista, n = LOTE_IMPORTACION) {
  const out = [];
  for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
  return out;
}

/** { monto → cuántos }, ordenado por monto. */
export function conteoPorMonto(vales) {
  const m = new Map();
  for (const v of vales) m.set(Number(v.monto), (m.get(Number(v.monto)) || 0) + 1);
  return [...m.entries()].sort((a, b) => a[0] - b[0]);
}

/** Primer y último vencimiento (ISO) de una lista; null si ninguno lo trae. */
export function rangoVencimientos(vales) {
  const fechas = vales.map((v) => v.vencimiento).filter(Boolean).sort();
  return fechas.length ? { desde: fechas[0], hasta: fechas[fechas.length - 1], sinFecha: vales.length - fechas.length } : null;
}

export const MOTIVOS_OMISION = {
  "ya-aqui": "Ya están en este inventario",
  "otro-espacio": "Su QR ya está en el otro inventario",
  "otro-folio": "Su QR ya está en otro folio de este inventario",
  "repetido-pdf": "Repetidos dentro del PDF",
  incompatible: "No tienen el formato esperado",
};
