// ============================================================================
//  F2 · Espacios: comprobaciones estáticas del aislamiento en el cliente
// ============================================================================
//  · Las rutas de datos sólo se escriben en js/espacio.js; el resto de la app
//    las recibe como segmentos (collection(db, ...ruta), doc(db, ...ruta, id)).
//  · Cada ruta del cliente tiene su bloque en firestore.rules, y viceversa.
//  · Spectro conserva vales/ e inventario/ (los documentos históricos) y su
//    tema rojo; Personal usa azul marino.
//  · El espacio sale de la URL; elegir al arrancar no recarga, cambiar desde
//    el encabezado recarga sólo si no hay trabajo pendiente (D9).
//  · El ID del catálogo de Personal cumple el patrón que exigen las reglas.
//
//  Uso: node tests/verify-espacios.mjs
// ============================================================================
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esp from "../js/espacio.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const leer = (p) => readFileSync(join(RAIZ, p), "utf8");

let fallos = 0;
function ok(nombre, cond, detalle = "") {
  console.log(`  ${cond ? "✓" : "✗"} ${nombre}${!cond && detalle ? ` — ${detalle}` : ""}`);
  if (!cond) fallos++;
}

const JS = readdirSync(join(RAIZ, "js")).filter((f) => f.endsWith(".js"));
const fuente = Object.fromEntries(JS.map((f) => [f, leer(`js/${f}`)]));
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const REGLAS = leer("firestore.rules");

console.log("\n1. Las rutas sólo viven en js/espacio.js");
{
  const literales = [];
  for (const [f, s] of Object.entries(fuente)) {
    const codigo = sinComentarios(s);
    for (const m of codigo.matchAll(/\b(collection|doc)\(\s*db\s*,\s*(["'`])/g)) literales.push(`${f}: ${m[0]}`);
  }
  ok("ningún collection(db, \"…\") ni doc(db, \"…\") con la ruta escrita a mano", literales.length === 0, literales.join(" | "));

  const conEspacios = Object.entries(fuente)
    .filter(([f]) => f !== "espacio.js")
    .filter(([, s]) => /["'`]espacios["'`]/.test(sinComentarios(s)))
    .map(([f]) => f);
  ok("el segmento \"espacios\" sólo aparece en js/espacio.js", conEspacios.length === 0, conEspacios.join(", "));

  const usaConstantes = Object.entries(fuente)
    .filter(([f]) => f !== "config.js")
    .filter(([, s]) => /\b(COLLECTION|INVENTARIO_COLLECTION)\b/.test(sinComentarios(s)))
    .map(([f]) => f);
  ok("nadie usa ya COLLECTION / INVENTARIO_COLLECTION (la ruta llega del espacio)", usaConstantes.length === 0, usaConstantes.join(", "));
}

console.log("\n2. Rutas del cliente ↔ bloques de las reglas");
{
  const { ESPACIOS, REGISTRO } = esp;
  ok("Spectro conserva vales/ e inventario/ (los documentos de siempre)",
    JSON.stringify(ESPACIOS.spectro.rutas) === JSON.stringify({ vales: ["vales"], inventario: ["inventario"] }));
  ok("Personal vive entero bajo espacios/personal/",
    Object.values(ESPACIOS.personal.rutas).every((r) => r.length === 3 && r[0] === "espacios" && r[1] === "personal"));
  const rutasPersonal = Object.values(ESPACIOS.personal.rutas).map((r) => r.join("/"));
  const rutasSpectro = Object.values(ESPACIOS.spectro.rutas).map((r) => r.join("/"));
  ok("ninguna ruta se comparte entre espacios", rutasPersonal.every((r) => !rutasSpectro.includes(r)));

  const match = (r) => new RegExp(`match /${r.replace(/\//g, "\\/")}/\\{\\w+\\} \\{`).test(REGLAS);
  const faltan = [...rutasSpectro, ...rutasPersonal, REGISTRO.codigos.join("/"), REGISTRO.folios.join("/")].filter((r) => !match(r));
  ok("cada colección del cliente tiene su match en firestore.rules", faltan.length === 0, faltan.join(", "));
  ok("control/ tiene su match (sólo lectura para operadores, nadie escribe)",
    REGISTRO.control[0] === "control" && /match \/control\/\{id\} \{\s*allow read: if esOperador\(\);\s*allow write: if false;/.test(REGLAS));

  const bloques = [...REGLAS.matchAll(/match \/([\w/]+)\/\{\w+\} \{/g)].map((m) => m[1]);
  const conocidas = new Set([...rutasSpectro, ...rutasPersonal, "codigos", "folios", "control"]);
  const extra = bloques.filter((b) => b !== "databases" && !conocidas.has(b));
  ok("las reglas no abren colecciones que el cliente no conoce", extra.length === 0, extra.join(", "));
  ok("todo lo demás queda denegado ({document=**} → false)", /match \/\{document=\*\*\} \{\s*allow read, write: if false;/.test(REGLAS));

  ok("los objetos de configuración están congelados",
    Object.isFrozen(ESPACIOS) && Object.isFrozen(ESPACIOS.personal.rutas.vales) && Object.isFrozen(REGISTRO.codigos));
}

console.log("\n3. El espacio sale de la URL");
{
  const { espacioDeUrl, urlDeEspacio, otroEspacio, IDS_ESPACIO } = esp;
  ok("?espacio=personal → personal", espacioDeUrl("https://x.io/app/?espacio=personal") === "personal");
  ok("sin parámetro → null (carga nueva: selector)", espacioDeUrl("https://x.io/app/") === null);
  ok("espacio desconocido o de prototipo → null",
    espacioDeUrl("https://x.io/?espacio=otro") === null && espacioDeUrl("https://x.io/?espacio=__proto__") === null &&
    espacioDeUrl("https://x.io/?espacio=toString") === null);
  ok("URL inválida → null", espacioDeUrl("no es url") === null);
  const u = urlDeEspacio("https://x.io/app/?v=3&espacio=spectro#historial", "personal");
  ok("urlDeEspacio cambia el parámetro, conserva los demás y quita el ancla",
    u === "https://x.io/app/?v=3&espacio=personal");
  let lanza = false;
  try { urlDeEspacio("https://x.io/", "otro"); } catch (_) { lanza = true; }
  ok("urlDeEspacio rechaza espacios desconocidos", lanza);
  ok("otroEspacio alterna entre los dos", otroEspacio("spectro") === "personal" && otroEspacio("personal") === "spectro");
  ok("exactamente dos espacios: spectro y personal", JSON.stringify(IDS_ESPACIO) === '["spectro","personal"]');

  const html = leer("index.html");
  const guion = html.match(/searchParams\.get\("espacio"\);\s*if \(([^)]*)\)/);
  const ids = guion ? [...guion[1].matchAll(/"(\w+)"/g)].map((m) => m[1]).sort() : [];
  ok("el guion del <head> conoce los mismos espacios (tema antes de pintar)",
    JSON.stringify(ids) === JSON.stringify([...IDS_ESPACIO].sort()), ids.join(","));
}

console.log("\n4. Tema: Spectro intacto, Personal azul marino");
{
  const css = leer("css/styles.css");
  const raiz = css.match(/:root \{([\s\S]*?)\n\}/)[1];
  const v = (bloque, n) => (bloque.match(new RegExp(`--${n}:\\s*([^;]+);`)) || [])[1];
  ok("Spectro conserva su rojo y su fondo",
    v(raiz, "accent") === "#ed1c24" && v(raiz, "accent-rgb") === "237, 28, 36" && v(raiz, "bg") === "#0f1216");
  const personal = (css.match(/html\[data-espacio="personal"\] \{([\s\S]*?)\n\}/) || [])[1] || "";
  ok("Personal: acento azul marino y fondo marino",
    v(personal, "accent") === "#24478f" && v(personal, "accent-rgb") === "36, 71, 143" && v(personal, "bg") === "#0b1220");
  ok("ningún rgba() con el rojo escrito a mano (los translúcidos siguen al tema)", !/rgba\(\s*237,\s*28,\s*36/.test(css));
  ok("colorTema de cada espacio = su --bg", esp.ESPACIOS.spectro.colorTema === v(raiz, "bg") && esp.ESPACIOS.personal.colorTema === v(personal, "bg"));
}

console.log("\n5. Selección y cambio de espacio en app.js (D9)");
{
  const app = sinComentarios(fuente["app.js"]);
  const cuerpo = (nombre, texto = app) => {
    const i = texto.indexOf(`function ${nombre}(`);
    if (i < 0) return "";
    // El cuerpo empieza tras la lista de parámetros (que puede llevar llaves).
    let p = 0, j = -1;
    for (let k = texto.indexOf("(", i); k < texto.length; k++) {
      if (texto[k] === "(") p++;
      else if (texto[k] === ")" && --p === 0) { j = texto.indexOf("{", k); break; }
    }
    const app_ = texto;
    let n = 0;
    for (let k = j; k < app_.length; k++) {
      if (app_[k] === "{") n++;
      else if (app_[k] === "}" && --n === 0) return app_.slice(j, k + 1);
    }
    return "";
  };
  const selector = cuerpo("abrirSelectorEspacio");
  ok("al arrancar, elegir no recarga: replaceState y activarEspacio",
    /replaceState\(null, "", urlDeEspacio\(/.test(selector) && /activarEspacio\(/.test(selector));
  const iReplace = selector.indexOf("location.replace(");
  const iSeguro = selector.indexOf("isSafeToReload()");
  ok("cambiar desde el encabezado recarga sólo si isSafeToReload()", iReplace > 0 && iSeguro > 0 && iSeguro < iReplace);
  const desbloqueo = cuerpo("unlock");
  ok("desbloquear sin espacio abre el selector; con espacio, sigue en él",
    /if \(!ESP\)/.test(desbloqueo) && /abrirSelectorEspacio\(\{\s*inicio: true\s*\}\)/.test(desbloqueo) && /arrancarEspacio\(/.test(desbloqueo));
  const bloqueo = cuerpo("bloquearAhora", sinComentarios(fuente["acceso.js"]));
  ok("bloquear con PIN no recarga (el espacio se conserva)", bloqueo !== "" && !/location\.(reload|replace|assign)|location\.href\s*=/.test(bloqueo));
  const seguro = cuerpo("isSafeToReload");
  ok("isSafeToReload contempla los formularios de F2 (persona nueva, importación)",
    /benModal/.test(seguro) && /impModal/.test(seguro));
  ok("el código del vale usa el prefijo del espacio y nunca inventa folios",
    /qrCode = `\$\{ESP\.prefijoCodigo\}\$\{pick\.folio\}`/.test(app) && !/SPECTRO-FUEL/.test(app) && !/makeQrCode/.test(app));
}

console.log("\n6. Catálogo de Personal: ID del documento = patrón de las reglas");
{
  const s = fuente["catalogo.js"];
  const i = s.indexOf("export function idDeNombre(");
  let n = 0, fin = -1;
  for (let k = s.indexOf("{", i); k < s.length; k++) {
    if (s[k] === "{") n++;
    else if (s[k] === "}" && --n === 0) { fin = k + 1; break; }
  }
  const idDeNombre = new Function(`${s.slice(i + "export ".length, fin)}; return idDeNombre;`)();
  const patron = REGLAS.match(/id\.matches\('([^']+)'\)/)[1];
  const re = new RegExp(`^(?:${patron})$`);
  const casos = ["Ana Pérez", "  José   Núñez ", "MARÍA-ÁNGELES", "Ñandú 2", "O'Connor", "Zoë", "a".repeat(80), "x--y--", "Ünïcödé ñ"];
  const malos = casos.map((c) => [c, idDeNombre(c)]).filter(([, id]) => !(re.test(id) && id.length <= 60));
  ok(`todos los IDs cumplen ${patron} y ≤60`, malos.length === 0, JSON.stringify(malos));
  ok("«Ana Pérez» y «ana perez» son la misma persona", idDeNombre("Ana Pérez") === idDeNombre("ana perez") && idDeNombre("ana perez") === "ana-perez");
  ok("un nombre sin letras ni números no da ID (la alta se rechaza)", idDeNombre("¡¿—?!") === "");
  const cats = REGLAS.match(/d\.categoria in \[([^\]]+)\]/)[1].replace(/'/g, "").split(/,\s*/);
  const config = leer("js/config.js");
  ok("las categorías de las reglas son Empleado, Familia y Socio (D2)", JSON.stringify(cats) === '["Empleado","Familia","Socio"]' &&
    cats.every((c) => config.includes(`"${c}"`)));
}

console.log("\n7. Titular de Personal: el mismo en el cliente y en las reglas");
{
  const { ESPACIOS } = esp;
  const pred = ESPACIOS.personal.predeterminado;
  const fn = REGLAS.match(/function isValidCategoria\(espacio\) \{[\s\S]*?\n    \}/);
  ok("las reglas tienen isValidCategoria(espacio)", Boolean(fn));
  const nombreReglas = fn && (fn[0].match(/data\.nombre == '([^']+)'/) || [])[1];
  ok("«Titular» sólo para el nombre del predeterminado de js/espacio.js", pred.categoria === "Titular" && nombreReglas === pred.nombre,
    `${nombreReglas} ≠ ${pred.nombre}`);
  ok("«Titular» sólo en Personal (espacio == 'personal')", Boolean(fn) && /espacio == 'personal' &&\s*request\.resource\.data\.categoria == 'Titular'/.test(fn[0]));
  ok("Spectro sin predeterminado", ESPACIOS.spectro.predeterminado === null);
  ok("CATEGORIAS de config.js no incluye «Titular» (no se ofrece al dar de alta)", !/CATEGORIAS = \[[^\]]*Titular/.test(leer("js/config.js")));
  ok("el alta de personas sólo ofrece Empleado, Familia y Socio",
    JSON.stringify([...leer("index.html").matchAll(/name="ben-categoria" value="([^"]+)"/g)].map((m) => m[1])) === '["Empleado","Familia","Socio"]');
}

console.log(fallos ? `\n❌ ${fallos} comprobación(es) fallaron.` : "\n✅ Espacios: rutas, reglas, tema y selección coherentes.");
process.exit(fallos ? 1 : 0);
