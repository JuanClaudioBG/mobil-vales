// ============================================================================
//  Espacios: dos inventarios independientes en la misma app (F2)
// ============================================================================
//  · Spectro:  las colecciones de siempre (vales/, inventario/). Conserva su
//    diseño, sus documentos y su comportamiento.
//  · Personal: espacios/personal/{vales,inventario,beneficiarios}. Empieza
//    vacío, usa azul marino y su propio catálogo de personas.
//
//  Éste es el ÚNICO sitio donde se escriben las rutas de los datos de cada
//  espacio (tests/verify-espacios.mjs lo comprueba). El resto de la app recibe
//  la ruta como segmentos: collection(db, ...ruta), doc(db, ...ruta, id).
//
//  Sin imports de Firebase: módulo puro (lo cargan también las pruebas).
//
//  Espacio activo: el parámetro ?espacio= de la URL. Una carga nueva (abrir
//  la app desde el icono) no lo trae y muestra el selector después del PIN;
//  las recargas de la misma pestaña (versión nueva, cambio de espacio) sí lo
//  conservan, y el bloqueo con PIN no recarga: el espacio se mantiene.
// ============================================================================

export const ESPACIOS = Object.freeze({
  spectro: Object.freeze({
    id: "spectro",
    nombre: "Spectro",
    descripcion: "Vales de Spectro Networks",
    rutas: Object.freeze({
      vales: Object.freeze(["vales"]),
      inventario: Object.freeze(["inventario"]),
    }),
    // Personas: el directorio fijo de config.js (PERSONAS).
    catalogo: "fijo",
    // Sin beneficiario predeterminado: Registro pide elegir a la persona.
    predeterminado: null,
    // Código de texto del vale cuando lleva folio (vales.qrCode).
    prefijoCodigo: "COMBUSA-",
    compartir: "Tu vale de gasolina Spectro Networks",
    excel: Object.freeze({
      archivo: "vales-spectro",
      tema: null, // el de siempre (rojo Spectro)
    }),
    titulo: "Vales · Spectro",
    colorTema: "#0f1216",
  }),
  personal: Object.freeze({
    id: "personal",
    nombre: "Personal",
    descripcion: "Vales personales",
    rutas: Object.freeze({
      vales: Object.freeze(["espacios", "personal", "vales"]),
      inventario: Object.freeze(["espacios", "personal", "inventario"]),
      beneficiarios: Object.freeze(["espacios", "personal", "beneficiarios"]),
    }),
    // Personas: espacios/personal/beneficiarios (se agregan desde el celular).
    catalogo: "beneficiarios",
    // Beneficiario predeterminado: el titular del inventario. Registro lo
    // trae elegido y vuelve a él tras cada entrega. NO es un documento del
    // catálogo: no se escribe nada para usarlo, no se puede ocultar y no
    // depende de la cuenta que registra («Registrado por» es aparte). Su
    // categoría, «Titular», sólo existe en Personal y las reglas la reservan
    // a este mismo nombre (firestore.rules → isValidCategoria; lo vigila
    // tests/verify-espacios.mjs). El catálogo no la ofrece a nadie más.
    predeterminado: Object.freeze({ nombre: "Juan Claudio Belloc", categoria: "Titular" }),
    // El PDF de Personal aún no se conoce: no se presume el proveedor.
    prefijoCodigo: "FOLIO-",
    compartir: "Tu vale de gasolina",
    excel: Object.freeze({
      archivo: "vales-personal",
      tema: Object.freeze({
        titulo: "PERSONAL — DASHBOARD DE VALES",
        creador: "Vales — Personal",
        acento: "FF1F3F7A",
        borde: "FF1A3566",
        grafica: "#24478f",
      }),
    }),
    titulo: "Vales · Personal",
    colorTema: "#0b1220",
  }),
});

export const IDS_ESPACIO = Object.freeze(Object.keys(ESPACIOS));

/** Espacio pedido en la URL, o null si no hay (o no existe). */
export function espacioDeUrl(href) {
  try {
    const id = new URL(href).searchParams.get("espacio");
    return Object.prototype.hasOwnProperty.call(ESPACIOS, id) ? id : null;
  } catch (_) {
    return null;
  }
}

/** La misma URL con ?espacio=id (conserva el resto de parámetros). */
export function urlDeEspacio(href, id) {
  if (!ESPACIOS[id]) throw new Error(`Espacio desconocido: ${id}`);
  const url = new URL(href);
  url.searchParams.set("espacio", id);
  url.hash = "";
  return url.toString();
}

export function otroEspacio(id) {
  return IDS_ESPACIO.find((e) => e !== id) || null;
}

// Registro global (común a los dos espacios): un QR canjeable en UN solo folio
// de UN solo espacio. control/registroGlobal lo escribe sólo la herramienta de
// registro inicial; mientras no diga completo, Personal no importa.
export const REGISTRO = Object.freeze({
  codigos: Object.freeze(["codigos"]),
  folios: Object.freeze(["folios"]),
  control: Object.freeze(["control", "registroGlobal"]),
});
