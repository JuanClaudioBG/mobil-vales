// ============================================================================
//  PIN local del dispositivo  —  bloqueo complementario, NO autorización
// ============================================================================
//  Quién puede leer o escribir lo deciden Firebase Authentication y las reglas
//  de Firestore. Este PIN sólo protege la sesión ya abierta en ESTE teléfono:
//  se pide al abrir la app, tras 5 minutos sin usarla, al volver de segundo
//  plano después de 60 s, y para anular un vale o aprobar un folio en revisión.
//
//  Nunca se guarda el PIN. Se guarda su derivación PBKDF2-SHA-256 (WebCrypto
//  nativo), con sal aleatoria de 16 bytes, en el almacenamiento local del
//  icono y asociado al UID de la cuenta. Cerrar sesión lo borra.
//
//  Con 4 dígitos hay 10,000 combinaciones: quien pudiera copiar el
//  almacenamiento del teléfono lo rompería fuera de línea. Por eso no es una
//  barrera de autorización; lo que frena los intentos EN el teléfono son las
//  esperas crecientes y el cierre de sesión al décimo error.
//
//  Módulo puro (sin DOM ni Firebase): se prueba en Node con
//  tests/verify-pin-local.mjs.
// ============================================================================

export const PIN_DIGITOS = 4;
export const INACTIVIDAD_MS = 5 * 60_000;
export const SEGUNDO_PLANO_MS = 60_000;
export const MAX_FALLOS = 10;
// Espera obligatoria DESPUÉS del fallo número n. Del 1 al 4 no hay espera; el
// 10.º cierra la sesión (hay que volver a entrar con la contraseña).
export const ESPERAS_MS = Object.freeze({ 5: 30_000, 6: 60_000, 7: 120_000, 8: 300_000, 9: 600_000 });
export const ITERACIONES = 310_000;

const VERSION = 1;
const clave = (uid) => `vales_pin_v${VERSION}:${uid}`;

export function esPinValido(pin) {
  return typeof pin === "string" && new RegExp(`^\\d{${PIN_DIGITOS}}$`).test(pin);
}

const aBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const deBase64 = (texto) => Uint8Array.from(atob(texto), (c) => c.charCodeAt(0));

/* Comparación sin salir antes de tiempo (no filtra cuántos bytes coinciden). */
function iguales(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * @param {object} o
 * @param {Storage} o.almacen    localStorage (o un doble en pruebas)
 * @param {Crypto}  [o.cripto]   WebCrypto (exige contexto seguro: https o localhost)
 * @param {() => number} [o.ahora]
 */
export function crearPinLocal({ almacen, cripto = globalThis.crypto, ahora = () => Date.now() }) {
  async function derivar(pin, sal, iteraciones) {
    if (!cripto || !cripto.subtle) {
      throw new Error("Este navegador no permite proteger el PIN (abre la app desde https o desde el icono).");
    }
    const base = await cripto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
    const bits = await cripto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: sal, iterations: iteraciones },
      base,
      256
    );
    return new Uint8Array(bits);
  }

  function leer(uid) {
    try {
      const crudo = almacen.getItem(clave(uid));
      if (!crudo) return null;
      const r = JSON.parse(crudo);
      return r && r.v === VERSION && typeof r.hash === "string" && typeof r.sal === "string" ? r : null;
    } catch (_) {
      return null; // almacenamiento bloqueado o dañado: como si no hubiera PIN
    }
  }
  function escribir(uid, registro) {
    almacen.setItem(clave(uid), JSON.stringify(registro)); // puede lanzar: lo atiende quien llama
  }
  function borrar(uid) {
    try {
      almacen.removeItem(clave(uid));
    } catch (_) {
      /* sin almacenamiento no hay nada que borrar */
    }
  }

  return {
    tienePin(uid) {
      return Boolean(uid) && leer(uid) !== null;
    },

    async guardar(uid, pin) {
      if (!uid) throw new Error("Falta la cuenta.");
      if (!esPinValido(pin)) throw new Error(`El PIN debe tener ${PIN_DIGITOS} dígitos.`);
      const sal = cripto.getRandomValues(new Uint8Array(16));
      const hash = await derivar(pin, sal, ITERACIONES);
      escribir(uid, { v: VERSION, sal: aBase64(sal), hash: aBase64(hash), iter: ITERACIONES, fallos: 0, esperaHasta: 0 });
    },

    /** Espera pendiente (ms) antes de poder intentar otra vez; 0 si no hay. */
    esperaRestante(uid) {
      const r = leer(uid);
      return r ? Math.max(0, (r.esperaHasta || 0) - ahora()) : 0;
    },

    fallos(uid) {
      const r = leer(uid);
      return r ? r.fallos || 0 : 0;
    },

    /**
     * Resultado:
     *   { resultado: "ok" }
     *   { resultado: "incorrecto", fallos, esperaMs }  (esperaMs 0 si no hay espera)
     *   { resultado: "espera", esperaMs }               (no se comprobó ni cuenta)
     *   { resultado: "cerrar-sesion", fallos }          (10.º error: PIN borrado)
     *   { resultado: "sin-pin" }                        (no hay PIN en este dispositivo)
     */
    async verificar(uid, pin) {
      const r = leer(uid);
      if (!r) return { resultado: "sin-pin" };
      const espera = (r.esperaHasta || 0) - ahora();
      if (espera > 0) return { resultado: "espera", esperaMs: espera };
      const previos = r.fallos || 0;
      if (previos >= MAX_FALLOS) {
        // Una recarga a mitad del 10.º intento dejó el contador lleno.
        borrar(uid);
        return { resultado: "cerrar-sesion", fallos: previos };
      }

      // El intento se ANOTA ANTES de derivar (la derivación tarda): ni recargar
      // a mitad ni probar en paralelo desde otra pestaña lo deja sin contar.
      // Si el PIN resulta correcto, se borra la cuenta de errores.
      const fallos = previos + 1;
      const esperaMs = ESPERAS_MS[fallos] || 0;
      escribir(uid, { ...r, fallos, esperaHasta: esperaMs ? ahora() + esperaMs : 0 });

      const hash = await derivar(String(pin ?? ""), deBase64(r.sal), r.iter || ITERACIONES);
      if (esPinValido(String(pin ?? "")) && iguales(hash, deBase64(r.hash))) {
        const actual = leer(uid) || r;
        escribir(uid, { ...actual, fallos: 0, esperaHasta: 0 });
        return { resultado: "ok" };
      }

      if (fallos >= MAX_FALLOS) {
        borrar(uid);
        return { resultado: "cerrar-sesion", fallos };
      }
      return { resultado: "incorrecto", fallos, esperaMs };
    },

    borrar,
  };
}
