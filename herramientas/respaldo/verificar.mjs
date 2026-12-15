// ============================================================================
//  Verificación de un respaldo y restauración de prueba en el EMULADOR
// ============================================================================
//  Uso (ver docs/respaldo.md):
//
//    node herramientas/respaldo/verificar.mjs --respaldo /Volumes/RespaldoVales/respaldo-…
//    node herramientas/respaldo/verificar.mjs --respaldo … \
//         --restaurar-en-emulador 127.0.0.1:8089 --proyecto demo-restauracion
//
//  1. Integridad: SHA-256 de cada archivo (manifest y SHA256SUMS), recuentos y
//     que cada línea sea un documento bien formado. Cualquier fallo → exit 1.
//  2. Coherencia de los datos, en Spectro y en Personal: vales activos con
//     folio ↔ inventario asignado a ese vale, folios repetidos, inventario sin
//     QR; y el registro global (F2): cada huella = SHA-256 de su qrContenido,
//     cada folio con huella tiene su código registrado y cada registro apunta
//     a un folio que existe con esa huella. Son AVISOS (puede haber
//     históricos); con --estricto también hacen fallar. En la terminal sólo
//     salen RECUENTOS por tipo: un folio puede servir para canjear un vale, así
//     que el detalle (folios e IDs) se escribe en avisos-coherencia.txt dentro
//     de la carpeta del respaldo, que vive en la imagen cifrada.
//  3. Restauración de prueba (opcional): escribe la copia en un emulador LOCAL
//     y en un proyecto demo-, la vuelve a leer y la compara campo por campo.
//     Este script no tiene forma de hablar con producción: no pide
//     credenciales y rechaza cualquier host que no sea local.
// ============================================================================
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const fallar = (msg) => {
  console.error("✖ " + msg);
  process.exit(1);
};
function argumento(nombre) {
  const i = process.argv.indexOf(nombre);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const CARPETA = argumento("--respaldo");
const EMULADOR = argumento("--restaurar-en-emulador");
const PROYECTO = argumento("--proyecto");
const ESTRICTO = process.argv.includes("--estricto");
if (!CARPETA) fallar("Falta --respaldo <carpeta del respaldo>.");
if (EMULADOR) {
  if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMULADOR)) fallar("Sólo se restaura en un emulador local (127.0.0.1:PUERTO).");
  if (!/^demo-[a-z0-9-]+$/.test(PROYECTO || "")) fallar("Con --restaurar-en-emulador, --proyecto debe ser un proyecto demo-.");
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const leerTexto = (nombre) => fs.readFileSync(path.join(CARPETA, nombre));

// --- 1. Integridad --------------------------------------------------------------
if (fs.existsSync(path.join(CARPETA, "INCOMPLETO.txt"))) fallar("El respaldo está marcado como INCOMPLETO.");
const sumas = new Map(
  leerTexto("SHA256SUMS").toString("utf8").trim().split("\n").map((l) => {
    const m = l.match(/^([0-9a-f]{64}) {2}(.+)$/);
    if (!m) fallar("SHA256SUMS con una línea mal formada.");
    return [m[2], m[1]];
  })
);
if (sumas.get("manifest.json") !== sha256(leerTexto("manifest.json"))) fallar("manifest.json no coincide con SHA256SUMS.");
const manifest = JSON.parse(leerTexto("manifest.json"));
if (manifest.formato !== 1) fallar(`Formato de manifest desconocido: ${manifest.formato}`);

const datos = {};
let errores = 0;
for (const [col, info] of Object.entries(manifest.colecciones)) {
  const buf = leerTexto(info.archivo);
  const h = sha256(buf);
  if (h !== info.sha256 || h !== sumas.get(info.archivo)) {
    console.error(`  ✖ ${info.archivo}: el SHA-256 no coincide (archivo alterado o dañado).`);
    errores++;
    continue;
  }
  const lineas = buf.toString("utf8").split("\n").filter(Boolean);
  if (lineas.length !== info.documentos) {
    console.error(`  ✖ ${col}: ${lineas.length} líneas, el manifest dice ${info.documentos}.`);
    errores++;
  }
  if (info.conteoServidor !== null && info.conteoServidor !== info.documentos) {
    console.error(`  ✖ ${col}: el servidor contaba ${info.conteoServidor} y se exportaron ${info.documentos}.`);
    errores++;
  }
  const docs = new Map();
  lineas.forEach((linea, i) => {
    let d;
    try {
      d = JSON.parse(linea);
    } catch {
      console.error(`  ✖ ${col}: la línea ${i + 1} no es JSON.`);
      errores++;
      return;
    }
    if (typeof d.id !== "string" || !d.id || typeof d.fields !== "object" || d.fields === null) {
      console.error(`  ✖ ${col}: la línea ${i + 1} no es un documento.`);
      errores++;
      return;
    }
    if (docs.has(d.id)) {
      console.error(`  ✖ ${col}: ID repetido (línea ${i + 1}).`); // el ID de inventario es el folio: no se muestra
      errores++;
    }
    docs.set(d.id, d);
  });
  datos[col] = docs;
  console.log(`  ✓ ${col.padEnd(32)} ${String(docs.size).padStart(6)} documentos, SHA-256 correcto`);
}
if (errores) fallar(`Integridad: ${errores} problema(s). Este respaldo NO es fiable.`);
console.log(`Integridad OK · origen ${manifest.origen} · readTime ${manifest.readTime || "(sin readTime)"}`);

// --- 2. Coherencia (avisos) ----------------------------------------------------------
const valor = (f) => {
  if (!f) return undefined;
  if ("stringValue" in f) return f.stringValue;
  if ("integerValue" in f) return Number(f.integerValue);
  if ("doubleValue" in f) return f.doubleValue;
  if ("booleanValue" in f) return f.booleanValue;
  if ("nullValue" in f) return null;
  if ("timestampValue" in f) return f.timestampValue;
  return f;
};
const campo = (d, k) => valor(d.fields[k]);
const avisos = []; // { tipo, detalle }: el tipo va a la terminal; el detalle, al archivo
const aviso = (tipo, detalle) => avisos.push({ tipo, detalle });
// Por espacio: Spectro conserva los textos de siempre; Personal los antecede.
const ESPACIOS_RESPALDO = [
  { id: "spectro", prefijo: "", vales: "vales", inventario: "inventario" },
  { id: "personal", prefijo: "Personal: ", vales: "espacios/personal/vales", inventario: "espacios/personal/inventario" },
];
for (const esp of ESPACIOS_RESPALDO) {
  const vales = datos[esp.vales] || new Map();
  const inventario = datos[esp.inventario] || new Map();
  const tipo = (t) => esp.prefijo + t;
  const foliosActivos = new Map();
  for (const [id, v] of vales) {
    if (campo(v, "anulado") === true) continue;
    const folio = campo(v, "folio");
    if (typeof folio !== "string") continue;
    if (foliosActivos.has(folio)) aviso(tipo("folio en dos vales activos"), `folio ${folio}: vales ${foliosActivos.get(folio)} y ${id}`);
    else foliosActivos.set(folio, id);
    if (campo(v, "esquema") !== 2) continue;
    const inv = inventario.get(folio);
    if (!inv) aviso(tipo("vale cuyo folio no está en el inventario"), `vale ${id}, folio ${folio}`);
    else if (campo(inv, "status") !== "asignado" || campo(inv, "asignadoValeId") !== id) {
      aviso(tipo("vale cuyo folio no figura asignado a él"), `vale ${id}, folio ${folio}`);
    }
  }
  for (const [folio, inv] of inventario) {
    const qr = campo(inv, "qrImageBase64");
    if (typeof qr !== "string" || !qr) aviso(tipo("folio de inventario sin imagen de QR"), `folio ${folio}`);
    const dueno = campo(inv, "asignadoValeId");
    if (campo(inv, "status") === "asignado" && typeof dueno === "string") {
      const v = vales.get(dueno);
      if (!v || campo(v, "anulado") === true || campo(v, "folio") !== folio) {
        aviso(tipo("folio asignado a un vale que no está activo con ese folio"), `folio ${folio}, vale ${dueno}`);
      }
    }
  }
}

// Registro global (F2). Las huellas se recalculan aquí: SHA-256 del texto del
// QR en UTF-8, igual que la app y las reglas.
const codigos = datos.codigos || new Map();
const foliosGlobales = datos.folios || new Map();
const inventarioDe = Object.fromEntries(ESPACIOS_RESPALDO.map((e) => [e.id, datos[e.inventario] || new Map()]));
const sinHuella = Object.fromEntries(ESPACIOS_RESPALDO.map((e) => [e.id, 0]));
let delRegistroInicial = 0;
for (const esp of ESPACIOS_RESPALDO) {
  for (const [folio, inv] of inventarioDe[esp.id]) {
    const h = campo(inv, "huella");
    const qr = campo(inv, "qrContenido");
    if (h === undefined && qr === undefined) {
      sinHuella[esp.id]++;
      continue;
    }
    if (typeof h !== "string" || typeof qr !== "string" || sha256(Buffer.from(qr, "utf8")) !== h) {
      aviso("huella que no corresponde al contenido del QR", `${esp.id} folio ${folio}`);
      continue;
    }
    const c = codigos.get(h);
    if (!c || campo(c, "espacio") !== esp.id || campo(c, "folio") !== folio) {
      aviso("folio con huella sin su registro global", `${esp.id} folio ${folio}`);
    }
  }
}
for (const [h, c] of codigos) {
  const esp = campo(c, "espacio");
  const folio = campo(c, "folio");
  const inv = inventarioDe[esp] && inventarioDe[esp].get(folio);
  if (!/^[0-9a-f]{64}$/.test(h)) aviso("registro de código con un ID que no es SHA-256", `código ${h}`);
  else if (!inv) aviso("código registrado cuyo folio no existe", `${esp} folio ${folio}`);
  else if (campo(inv, "huella") === undefined) delRegistroInicial++; // anterior a F2: el registro no toca el folio
  else if (campo(inv, "huella") !== h) aviso("código registrado con otra huella que su folio", `${esp} folio ${folio}`);
}
for (const [canon, f] of foliosGlobales) {
  const esp = campo(f, "espacio");
  const folio = campo(f, "folio");
  const h = campo(f, "huella");
  const c = codigos.get(h);
  if (typeof folio !== "string" || folio.replace(/^0+(?=[0-9])/, "") !== canon) aviso("registro de folio con otro número", `folio ${canon}`);
  else if (!(inventarioDe[esp] && inventarioDe[esp].has(folio))) aviso("registro de folio cuyo vale no existe", `${esp} folio ${folio}`);
  else if (!c || campo(c, "espacio") !== esp || campo(c, "folio") !== folio) aviso("registro de folio sin su código", `${esp} folio ${folio}`);
}
if (datos.codigos || datos.folios || datos.control) {
  const control = datos.control && datos.control.get("registroGlobal");
  const porEspacio = (e) => [...codigos.values()].filter((c) => campo(c, "espacio") === e).length;
  console.log(
    `Registro global: ${codigos.size} códigos (Spectro ${porEspacio("spectro")}, Personal ${porEspacio("personal")}; ` +
      `${delRegistroInicial} del registro inicial), ${foliosGlobales.size} folios; ` +
      `registro inicial completo: ${control ? campo(control, "completo") === true : false}; ` +
      `folios sin huella propia: Spectro ${sinHuella.spectro}, Personal ${sinHuella.personal}`
  );
}
if (avisos.length) {
  const porTipo = new Map();
  for (const a of avisos) porTipo.set(a.tipo, (porTipo.get(a.tipo) || 0) + 1);
  console.log(`Coherencia: ${avisos.length} aviso(s) por tipo (sin folios ni IDs en pantalla):`);
  for (const [tipo, cuantos] of porTipo) console.log(`  · ${cuantos} × ${tipo}`);
  const archivo = path.join(CARPETA, "avisos-coherencia.txt");
  try {
    fs.writeFileSync(archivo, avisos.map((a) => `${a.tipo}: ${a.detalle}`).join("\n") + "\n", { mode: 0o600 });
    console.log(`  Detalle (con folios) junto al respaldo, dentro de la imagen cifrada: ${archivo}`);
  } catch (_) {
    console.log("  No se pudo escribir el detalle junto al respaldo (carpeta de sólo lectura).");
  }
  if (ESTRICTO) fallar("Modo --estricto: hay avisos de coherencia.");
} else {
  console.log("Coherencia: sin avisos (vales activos ↔ inventario, folios únicos, QR presentes, registro global).");
}

// --- 3. Restauración de prueba en el emulador -----------------------------------------
if (EMULADOR) {
  const BASE = `http://${EMULADOR}`;
  const RAIZ = `projects/${PROYECTO}/databases/(default)/documents`;
  const PROPIETARIO = { Authorization: "Bearer owner" }; // sólo existe en el emulador
  const vaciar = await fetch(`${BASE}/emulator/v1/${RAIZ}`, { method: "DELETE" });
  if (!vaciar.ok) fallar(`No se pudo vaciar el proyecto ${PROYECTO} del emulador (HTTP ${vaciar.status}).`);

  const escrituras = [];
  for (const [col, docs] of Object.entries(datos)) {
    for (const d of docs.values()) escrituras.push({ update: { name: `${RAIZ}/${col}/${d.id}`, fields: d.fields } });
  }
  for (let i = 0; i < escrituras.length; i += 400) {
    const r = await fetch(`${BASE}/v1/${RAIZ}:commit`, {
      method: "POST",
      headers: { ...PROPIETARIO, "Content-Type": "application/json" },
      body: JSON.stringify({ writes: escrituras.slice(i, i + 400) }),
    });
    if (!r.ok) fallar(`Restauración: el emulador rechazó el bloque ${i / 400 + 1} (HTTP ${r.status}).`);
  }

  // Igualdad estricta de valores; sólo se normaliza la precisión de los
  // timestamps (la API puede devolver 0, 3, 6 o 9 decimales).
  const normalizar = (x) => {
    if (Array.isArray(x)) return x.map(normalizar);
    if (x && typeof x === "object") {
      if (typeof x.timestampValue === "string") {
        const [s, frac = ""] = x.timestampValue.replace(/Z$/, "").split(".");
        return { timestampValue: `${s}.${frac.padEnd(9, "0")}Z` };
      }
      return Object.fromEntries(Object.keys(x).sort().map((k) => [k, normalizar(x[k])]));
    }
    return x;
  };
  let distintos = 0;
  for (const [col, docs] of Object.entries(datos)) {
    const leidos = new Map();
    let pageToken;
    do {
      const u = new URL(`${BASE}/v1/${RAIZ}/${col}`);
      u.searchParams.set("pageSize", "300");
      if (pageToken) u.searchParams.set("pageToken", pageToken);
      const r = await fetch(u, { headers: PROPIETARIO });
      if (!r.ok) fallar(`Restauración: no se pudo releer ${col} (HTTP ${r.status}).`);
      const j = await r.json();
      for (const d of j.documents || []) leidos.set(d.name.split("/").pop(), d.fields || {});
      pageToken = j.nextPageToken;
    } while (pageToken);
    if (leidos.size !== docs.size) {
      console.error(`  ✖ ${col}: restaurados ${leidos.size} de ${docs.size}.`);
      distintos++;
    }
    let difieren = 0;
    for (const [id, d] of docs) {
      if (JSON.stringify(normalizar(d.fields)) !== JSON.stringify(normalizar(leidos.get(id) || null))) difieren++;
    }
    if (difieren) {
      console.error(`  ✖ ${col}: ${difieren} documento(s) difieren tras restaurar.`); // sin IDs: en inventario son folios
      distintos += difieren;
    }
    console.log(`  ✓ ${col.padEnd(32)} restaurado y releído: ${leidos.size} documentos`);
  }
  if (distintos) fallar(`Restauración: ${distintos} diferencia(s).`);
  console.log(`Restauración OK en ${EMULADOR} (${PROYECTO}): cada documento es idéntico al respaldo.`);
  console.log("Nota: createTime/updateTime no se restauran (los fija el servidor); quedan en el .jsonl.");
}
console.log("✅ Respaldo verificado.");
