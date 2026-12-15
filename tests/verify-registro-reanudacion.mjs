// ============================================================================
//  Registro inicial: comprobación final con lectura actual, interrupciones y
//  reanudación (herramientas/registro) en el EMULADOR
// ============================================================================
//    FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 JSQR_JS=/ruta/jsQR.js \
//      PNGJS_MODULE=/ruta/pngjs QRCODE_MODULE=/ruta/qrcode node tests/verify-registro-reanudacion.mjs
//
//  Incidente del 15 dic 2026 (producción): los lotes se escribieron bien, pero
//  la comprobación final releyó con el readTime del arranque —la foto de ANTES
//  de escribir— y dio todo por fallido; control/registroGlobal no se escribió.
//  El emulador no admite readTime, así que aquí un proxy local lo interpreta
//  como Firestore (mismo readTime → misma foto) y la herramienta lo usa con
//  REGISTRO_FOTO_EMULADOR=1. Comprueba:
//   1. control negativo: una copia de la herramienta con la comprobación
//      apuntando a la foto del plan reproduce el incidente, y la herramienta
//      real lo reanuda sin escribir códigos ni folios;
//   2. la herramienta real relee el estado actual y termina bien, aunque la
//      foto del plan, después de escribir, siga vacía;
//   3. un lote cortado con resultado incierto (llega, se pierde la respuesta)
//      y uno perdido: control ausente mientras tanto y reanudación sin
//      duplicar ni reescribir;
//   4. repetir con todo registrado no reescribe nada.
//  En todos los casos el inventario no cambia. Datos 100 % ficticios.
// ============================================================================
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST || !/^(127\.0\.0\.1|localhost):\d+$/.test(HOST)) {
  console.error("✖ Hace falta FIRESTORE_EMULATOR_HOST local (127.0.0.1:PUERTO).");
  process.exit(1);
}
const requerir = createRequire(import.meta.url);
const PNGJS = process.env.PNGJS_MODULE || path.join(path.dirname(process.env.PLAYWRIGHT_MODULE || "x/playwright"), "pngjs");
const QRMOD = process.env.QRCODE_MODULE || path.join(path.dirname(process.env.PLAYWRIGHT_MODULE || "x/playwright"), "qrcode");
const QR = requerir(QRMOD);
const HERRAMIENTA = path.resolve("herramientas/registro/registrar.mjs");
const PROPIETARIO = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const N = 450; // lotes de 200, 200 y 50
const s = (v) => ({ stringValue: v });

let pass = 0;
const test = async (nombre, fn) => {
  await fn();
  pass++;
  console.log("  ok   " + nombre);
};

// --- Datos ficticios: N folios con QR reales (se generan una vez) --------------
const FOLIOS = [];
for (let i = 0; i < N; i++) {
  const folio = String(910000 + i);
  const png = (await QR.toDataURL(`FICTICIO-PRUEBA|${folio}|${i}`, { errorCorrectionLevel: "M", margin: 4, width: 180 })).split(",")[1];
  FOLIOS.push({ folio, png });
}

function proyecto(nombre) {
  const raiz = `projects/${nombre}/databases/(default)/documents`;
  const api = `http://${HOST}/v1/${raiz}`;
  const listar = async (col) => {
    const out = [];
    let t;
    do {
      const u = new URL(`${api}/${col}`);
      u.searchParams.set("pageSize", "300");
      if (t) u.searchParams.set("pageToken", t);
      const j = await (await fetch(u, { headers: PROPIETARIO })).json();
      out.push(...(j.documents || []));
      t = j.nextPageToken;
    } while (t);
    return out;
  };
  const tiempos = async (col) => new Map((await listar(col)).map((d) => [d.name, d.updateTime]));
  const control = async () => {
    const r = await fetch(`${api}/control/registroGlobal`, { headers: PROPIETARIO });
    return r.status === 404 ? null : (await r.json()).fields;
  };
  const sembrar = async () => {
    const borrar = await fetch(`http://${HOST}/emulator/v1/${raiz}`, { method: "DELETE" });
    assert.ok(borrar.ok, "vaciar el proyecto del emulador");
    const writes = FOLIOS.map(({ folio, png }) => ({
      update: { name: `${raiz}/inventario/${folio}`, fields: { folio: s(folio), status: s("disponible"), qrImageBase64: s(png) } },
    }));
    for (let i = 0; i < writes.length; i += 400) {
      const r = await fetch(`${api}:commit`, { method: "POST", headers: PROPIETARIO, body: JSON.stringify({ writes: writes.slice(i, i + 400) }) });
      assert.ok(r.ok, "sembrar el inventario");
    }
    return tiempos("inventario");
  };
  return { nombre, listar, tiempos, control, sembrar };
}

// --- Proxy que interpreta readTime como Firestore ----------------------------------
// La primera lectura con un readTime fija la foto de ese instante (en esta
// prueba siempre ocurre antes de escribir); las siguientes con el MISMO
// readTime y la misma página la repiten. Sin readTime, lee el estado actual.
// Opcional: el commit número `cortar.en` falla, llegue («incierto») o no
// («perdido») al emulador.
async function proxy({ cortar } = {}) {
  const fotos = new Map();
  const registro = [];
  let commits = 0;
  const servidor = http.createServer(async (req, res) => {
    const cuerpo = await new Promise((ok) => {
      const b = [];
      req.on("data", (c) => b.push(c));
      req.on("end", () => ok(Buffer.concat(b)));
    });
    const u = new URL(req.url, "http://proxy");
    const readTime = u.searchParams.get("readTime");
    const esCommit = req.method === "POST" && u.pathname.endsWith(":commit");
    if (esCommit) commits++;
    registro.push({ metodo: req.method, ruta: decodeURIComponent(u.pathname), readTime, commit: esCommit ? commits : 0 });
    const responder = (estado, texto) => {
      res.writeHead(estado, { "Content-Type": "application/json" });
      res.end(texto);
    };
    if (req.method === "GET" && readTime && fotos.has(req.url)) return responder(...fotos.get(req.url));
    if (esCommit && cortar && commits === cortar.en && cortar.modo === "perdido") return responder(503, "{}");
    u.searchParams.delete("readTime");
    const r = await fetch(`http://${HOST}${u.pathname}${u.search}`, {
      method: req.method,
      headers: { Authorization: req.headers.authorization || "", "Content-Type": "application/json" },
      body: cuerpo.length ? cuerpo : undefined,
    });
    const texto = await r.text();
    if (req.method === "GET" && readTime) fotos.set(req.url, [r.status, texto]);
    if (esCommit && cortar && commits === cortar.en && cortar.modo === "incierto") return responder(503, "{}");
    responder(r.status, texto);
  });
  await new Promise((ok) => servidor.listen(0, "127.0.0.1", ok));
  return {
    host: `127.0.0.1:${servidor.address().port}`,
    registro,
    cerrar: () => new Promise((ok) => servidor.close(ok)),
  };
}

// --- La herramienta, en un proceso aparte (asíncrono: el proxy vive aquí) --------------
const correr = (herramienta, host, nombre, args) =>
  new Promise((ok) => {
    const p = spawn(process.execPath, [herramienta, "--emulador", host, "--proyecto", nombre, ...args], {
      env: { ...process.env, JSQR_JS: process.env.JSQR_JS, PNGJS_MODULE: PNGJS, REGISTRO_FOTO_EMULADOR: "1" },
    });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (out += c));
    p.on("close", (code) => ok({ code, out }));
  });
const huellaPlan = (out) => {
  const m = out.match(/Huella del plan: ([0-9a-f]{64})/);
  assert.ok(m, "la simulación da la huella del plan");
  return m[1];
};
async function simularYAplicar(herramienta, host, nombre) {
  const sim = await correr(herramienta, host, nombre, ["--simular"]);
  assert.equal(sim.code, 0, sim.out);
  return { sim, apl: await correr(herramienta, host, nombre, ["--aplicar", "--plan", huellaPlan(sim.out)]) };
}
// Reanudación por el camino documentado: simular de nuevo y aplicar.
async function reanudar(p, host, yaRegistrados) {
  const { sim, apl } = await simularYAplicar(HERRAMIENTA, host, p.nombre);
  assert.match(sim.out, new RegExp(`registrados ya por una vuelta anterior: ${yaRegistrados}\\n`));
  assert.match(sim.out, new RegExp(`por registrar ahora: ${N - yaRegistrados} códigos y ${N - yaRegistrados} números de folio`));
  assert.match(sim.out, /EXCLUIDOS sin lectura válida del QR guardado: 0/);
  assert.equal(apl.code, 0, apl.out);
}
async function completoSinDuplicados(p, inventarioAntes) {
  const codigos = await p.listar("codigos");
  const folios = await p.listar("folios");
  assert.equal(codigos.length, N, "un código por folio");
  assert.equal(folios.length, N, "un número de folio global por folio");
  assert.equal(new Set(codigos.map((d) => d.fields.folio.stringValue)).size, N, "ningún folio con dos códigos");
  const c = await p.control();
  assert.ok(c, "control/registroGlobal existe");
  assert.equal(c.completo.booleanValue, true);
  assert.equal(c.codigosRegistrados.integerValue, String(N));
  assert.equal(c.excluidos.integerValue, "0");
  assert.equal(c.conflictos.integerValue, "0");
  assert.deepEqual(await p.tiempos("inventario"), inventarioAntes, "el inventario no cambia (mismo updateTime)");
}

console.log(`\nRegistro inicial: lectura actual tras escribir, interrupciones y reanudación (emulador ${HOST})\n`);

await test("control negativo: comprobar contra la foto del plan reproduce el incidente; la reanudación lo cierra", async () => {
  // Copia de la herramienta con la comprobación final apuntando a la foto del plan.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "registro-incidente-"));
  try {
    const original = fs.readFileSync(HERRAMIENTA, "utf8");
    const conFallo = original.replaceAll('{ actual: true }', '{ actual: false }');
    assert.equal(original.split('{ actual: true }').length - 1, 2, "la comprobación final relee codigos y folios con lectura actual");
    const copia = path.join(dir, "registrar-con-incidente.mjs");
    fs.writeFileSync(copia, conFallo);

    const p = proyecto("demo-registro-incidente");
    const inventario = await p.sembrar();
    const px = await proxy();
    try {
      const { apl } = await simularYAplicar(copia, px.host, p.nombre);
      assert.equal(apl.code, 1, "con la foto del plan la comprobación falla");
      assert.match(apl.out, new RegExp(`registrados ${N}/${N}`), "todos los lotes se escribieron");
      assert.match(apl.out, new RegExp(`${N} entrada\\(s\\) no quedaron como se esperaba\\. control/registroGlobal NO se escribió`));
      assert.equal(await p.control(), null, "Personal sigue cerrado");
      assert.equal((await p.listar("codigos")).length, N, "los códigos sí están");
      const codigos = await p.tiempos("codigos");
      const folios = await p.tiempos("folios");
      await reanudar(p, px.host, N);
      assert.deepEqual(await p.tiempos("codigos"), codigos, "la reanudación no reescribe códigos");
      assert.deepEqual(await p.tiempos("folios"), folios, "la reanudación no reescribe folios");
      await completoSinDuplicados(p, inventario);
    } finally {
      await px.cerrar();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test("corrección: la comprobación final relee el estado actual, aunque la foto del plan siga vacía", async () => {
  const p = proyecto("demo-registro-lectura-actual");
  const inventario = await p.sembrar();
  const pxSim = await proxy();
  const sim = await correr(HERRAMIENTA, pxSim.host, p.nombre, ["--simular"]);
  await pxSim.cerrar();
  assert.equal(sim.code, 0, sim.out);
  const px = await proxy(); // sólo la vuelta de aplicar pasa por éste
  try {
    const apl = await correr(HERRAMIENTA, px.host, p.nombre, ["--aplicar", "--plan", huellaPlan(sim.out)]);
    assert.equal(apl.code, 0, apl.out);
    assert.match(apl.out, /control\/registroGlobal\.completo = true/);
    // El plan lee con la foto; desde el primer lote, la comprobación lee sin ella.
    const aplicar = px.registro;
    const primerCommit = aplicar.findIndex((r) => r.commit);
    assert.ok(primerCommit > 0, "hubo lecturas del plan y después lotes");
    const fotos = new Set(aplicar.slice(0, primerCommit).map((r) => r.readTime));
    assert.equal(fotos.size, 1, "todas las lecturas del plan usan el mismo readTime");
    assert.ok([...fotos][0], "el plan usa readTime");
    const listas = (rs, col) => rs.filter((r) => r.metodo === "GET" && r.ruta.endsWith(`/${col}`));
    for (const col of ["inventario", "codigos", "folios"]) {
      assert.ok(listas(aplicar.slice(0, primerCommit), col).every((r) => r.readTime), `el plan lee ${col} con la foto`);
    }
    for (const col of ["codigos", "folios"]) {
      const despues = listas(aplicar.slice(primerCommit), col);
      assert.ok(despues.length > 0, `la comprobación final relee ${col}`);
      assert.ok(despues.every((r) => r.readTime === null), `la comprobación final lee ${col} sin readTime`);
    }
    // La trampa sigue ahí: la foto del plan, consultada después de escribir, no ve nada.
    const fotoPlan = aplicar[0].readTime;
    const u = new URL(`http://${px.host}/v1/projects/${p.nombre}/databases/(default)/documents/codigos`);
    u.searchParams.set("pageSize", "300");
    u.searchParams.set("readTime", fotoPlan);
    assert.equal(((await (await fetch(u, { headers: PROPIETARIO })).json()).documents || []).length, 0, "la foto del plan no ve los códigos");
    await completoSinDuplicados(p, inventario);
  } finally {
    await px.cerrar();
  }
});

for (const modo of ["incierto", "perdido"]) {
  await test(`lote 2 ${modo}: control ausente mientras tanto; reanudar no duplica ni reescribe`, async () => {
    const p = proyecto(`demo-registro-corte-${modo}`);
    const inventario = await p.sembrar();
    const px = await proxy({ cortar: { en: 2, modo } });
    try {
      const { apl } = await simularYAplicar(HERRAMIENTA, px.host, p.nombre);
      assert.equal(apl.code, 1, "la vuelta cortada termina con error");
      assert.match(apl.out, /Se detuvo en el lote 2 .*; 200 códigos quedaron registrados/);
    } finally {
      await px.cerrar();
    }
    const escritos = modo === "incierto" ? 400 : 200;
    assert.equal(await p.control(), null, "Personal sigue cerrado tras el corte");
    assert.equal((await p.listar("codigos")).length, escritos);
    assert.equal((await p.listar("folios")).length, escritos);
    const codigos = await p.tiempos("codigos");
    const folios = await p.tiempos("folios");
    const px2 = await proxy();
    try {
      await reanudar(p, px2.host, escritos);
    } finally {
      await px2.cerrar();
    }
    const codigosDespues = await p.tiempos("codigos");
    const foliosDespues = await p.tiempos("folios");
    for (const [n, t] of codigos) assert.equal(codigosDespues.get(n), t, "un código de la vuelta cortada no se reescribe");
    for (const [n, t] of folios) assert.equal(foliosDespues.get(n), t, "un folio de la vuelta cortada no se reescribe");
    await completoSinDuplicados(p, inventario);
  });
}

await test("repetir con todo registrado no escribe códigos ni folios", async () => {
  const p = proyecto("demo-registro-lectura-actual"); // ya completo por la prueba 2
  const codigos = await p.tiempos("codigos");
  const folios = await p.tiempos("folios");
  const inventario = await p.tiempos("inventario");
  const px = await proxy();
  try {
    await reanudar(p, px.host, N);
  } finally {
    await px.cerrar();
  }
  assert.deepEqual(await p.tiempos("codigos"), codigos);
  assert.deepEqual(await p.tiempos("folios"), folios);
  await completoSinDuplicados(p, inventario);
});

await test("REGISTRO_FOTO_EMULADOR se rechaza con --produccion antes de leer nada", async () => {
  // Falla en la comprobación de argumentos: no carga la configuración ni pide credenciales.
  const r = await new Promise((ok) => {
    const p = spawn(process.execPath, [HERRAMIENTA, "--produccion", "--simular"], {
      env: { ...process.env, JSQR_JS: "", PNGJS_MODULE: "", REGISTRO_FOTO_EMULADOR: "1", PATH: "" },
    });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (out += c));
    p.on("close", (code) => ok({ code, out }));
  });
  assert.equal(r.code, 1);
  assert.match(r.out, /REGISTRO_FOTO_EMULADOR sólo se admite con --emulador/);
});

console.log(`\n✅ ${pass} comprobaciones de lectura actual y reanudación OK (emulador ${HOST}; datos ficticios)`);
