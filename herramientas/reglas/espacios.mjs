// ============================================================================
//  Bloque de reglas de Personal = copia del de Spectro con otras rutas
// ============================================================================
//      node herramientas/reglas/espacios.mjs --comprobar   (no escribe; falla si difieren)
//      node herramientas/reglas/espacios.mjs --escribir    (regenera el bloque de Personal)
//
//  firestore.rules lleva un bloque por espacio entre marcas:
//      // ===== ESPACIO spectro =====            …            // ===== FIN ESPACIO spectro =====
//      // ===== ESPACIO personal (GENERADO …) =====  …  // ===== FIN ESPACIO personal =====
//  El de Personal se obtiene del de Spectro cambiando SÓLO:
//    · las rutas  /vales/ → /espacios/personal/vales/  e  /inventario/ → /espacios/personal/inventario/
//    · el nombre del espacio  'spectro' → 'personal'
//  Así las dos copias tienen exactamente la misma lógica y cada una sólo
//  construye rutas de su propio espacio. No cuesta expresiones (variante B del
//  plan de F2: cada bloque es independiente).
// ============================================================================
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const INICIO = (esp) => esp === "spectro"
  ? "    // ===== ESPACIO spectro =====\n"
  : "    // ===== ESPACIO personal (GENERADO desde spectro: no editar a mano) =====\n";
export const FIN = (esp) => `    // ===== FIN ESPACIO ${esp} =====\n`;

export function bloque(texto, esp) {
  const a = texto.indexOf(INICIO(esp));
  const b = texto.indexOf(FIN(esp));
  if (a < 0 || b < 0 || b < a) throw new Error(`no se encontraron las marcas del espacio ${esp}`);
  if (texto.indexOf(INICIO(esp), a + 1) >= 0 || texto.indexOf(FIN(esp), b + 1) >= 0) {
    throw new Error(`las marcas del espacio ${esp} aparecen más de una vez`);
  }
  return { inicio: a + INICIO(esp).length, fin: b, cuerpo: texto.slice(a + INICIO(esp).length, b) };
}

/** Bloque de Personal a partir del de Spectro. */
export function gemelo(cuerpoSpectro) {
  const t = cuerpoSpectro
    .replaceAll("match /vales/{valeId}", "match /espacios/personal/vales/{valeId}")
    .replaceAll("match /inventario/{folio}", "match /espacios/personal/inventario/{folio}")
    .replaceAll("/documents/vales/$(", "/documents/espacios/personal/vales/$(")
    .replaceAll("/documents/inventario/$(", "/documents/espacios/personal/inventario/$(")
    .replaceAll("'spectro'", "'personal'");
  return t;
}

/** firestore.rules con el bloque de Personal regenerado. */
export function regenerar(texto) {
  const s = bloque(texto, "spectro");
  const p = bloque(texto, "personal");
  return texto.slice(0, p.inicio) + gemelo(s.cuerpo) + texto.slice(p.fin);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const archivo = process.argv.find((a) => a.endsWith(".rules")) || "firestore.rules";
  const texto = fs.readFileSync(archivo, "utf8");
  const nuevo = regenerar(texto);
  if (process.argv.includes("--escribir")) {
    if (nuevo !== texto) fs.writeFileSync(archivo, nuevo);
    console.log(nuevo === texto ? "Sin cambios: el bloque de Personal ya era el gemelo." : "Bloque de Personal regenerado.");
  } else {
    if (nuevo !== texto) {
      console.error("✖ El bloque de Personal no es el gemelo exacto del de Spectro. Ejecuta --escribir.");
      process.exit(1);
    }
    console.log("✅ El bloque de Personal es el gemelo exacto del de Spectro.");
  }
}
