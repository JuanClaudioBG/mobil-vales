// ============================================================================
//  PIN local (js/pin-local.js): derivación, intentos, esperas y cierre
// ============================================================================
//      node tests/verify-pin-local.mjs
//
//  Módulo real, WebCrypto real de Node, almacenamiento y reloj simulados.
//  PIN y UID ficticios.
// ============================================================================
import assert from "node:assert/strict";
import {
  crearPinLocal,
  esPinValido,
  PIN_DIGITOS,
  INACTIVIDAD_MS,
  SEGUNDO_PLANO_MS,
  MAX_FALLOS,
  ESPERAS_MS,
  ITERACIONES,
} from "../js/pin-local.js";

let pass = 0;
const test = async (nombre, fn) => {
  try {
    await fn();
    pass++;
    console.log("  ok   " + nombre);
  } catch (e) {
    console.log("  FAIL " + nombre + "\n       " + (e && e.stack ? e.stack : e));
    process.exitCode = 1;
  }
};

function almacen() {
  const datos = new Map();
  return {
    datos,
    getItem: (k) => (datos.has(k) ? datos.get(k) : null),
    setItem: (k, v) => void datos.set(k, String(v)),
    removeItem: (k) => void datos.delete(k),
  };
}
function reloj(inicio = 1_800_000_000_000) {
  let t = inicio;
  return { ahora: () => t, avanzar: (ms) => { t += ms; } };
}
const UID_A = "uid-ficticio-a";
const UID_B = "uid-ficticio-b";

console.log("\nPIN local\n");

await test("parámetros acordados: 4 dígitos, 5 min, 60 s, 10 intentos, PBKDF2 ≥ 300k", () => {
  assert.equal(PIN_DIGITOS, 4);
  assert.equal(INACTIVIDAD_MS, 5 * 60_000);
  assert.equal(SEGUNDO_PLANO_MS, 60_000);
  assert.equal(MAX_FALLOS, 10);
  assert.ok(ITERACIONES >= 300_000);
  assert.deepEqual(Object.keys(ESPERAS_MS).map(Number), [5, 6, 7, 8, 9]);
  const valores = Object.values(ESPERAS_MS);
  assert.ok(valores.every((v, i) => i === 0 || v > valores[i - 1]), "esperas crecientes");
});

await test("formato: exactamente 4 dígitos", () => {
  for (const ok of ["0000", "1234", "9876"]) assert.ok(esPinValido(ok), ok);
  for (const mal of ["123", "12345", "12a4", " 1234", "", null, 1234]) assert.ok(!esPinValido(mal), String(mal));
});

await test("se guarda la derivación, nunca el PIN; sal única por guardado", async () => {
  const a = almacen();
  const pin = crearPinLocal({ almacen: a });
  await pin.guardar(UID_A, "4821");
  const crudo = a.getItem(`vales_pin_v1:${UID_A}`);
  assert.ok(crudo && !crudo.includes("4821"), "el PIN no aparece en claro");
  const r = JSON.parse(crudo);
  assert.equal(Buffer.from(r.sal, "base64").length, 16);
  assert.equal(Buffer.from(r.hash, "base64").length, 32);
  assert.equal(r.iter, ITERACIONES);
  await pin.guardar(UID_B, "4821");
  const r2 = JSON.parse(a.getItem(`vales_pin_v1:${UID_B}`));
  assert.notEqual(r2.sal, r.sal);
  assert.notEqual(r2.hash, r.hash, "mismo PIN, distinta derivación");
});

await test("PIN correcto → ok; formato inválido nunca es correcto", async () => {
  const pin = crearPinLocal({ almacen: almacen() });
  await pin.guardar(UID_A, "4821");
  assert.deepEqual(await pin.verificar(UID_A, "4821"), { resultado: "ok" });
  assert.equal((await pin.verificar(UID_A, "48210")).resultado, "incorrecto");
});

await test("sin PIN en el dispositivo → sin-pin (no se inventa uno)", async () => {
  const pin = crearPinLocal({ almacen: almacen() });
  assert.equal(pin.tienePin(UID_A), false);
  assert.deepEqual(await pin.verificar(UID_A, "1234"), { resultado: "sin-pin" });
});

await test("fallos 1–4 sin espera; 5–9 con esperas crecientes; 10.º cierra sesión y borra", async () => {
  const a = almacen();
  const r = reloj();
  const pin = crearPinLocal({ almacen: a, ahora: r.ahora });
  await pin.guardar(UID_A, "4821");
  for (let n = 1; n <= 4; n++) {
    assert.deepEqual(await pin.verificar(UID_A, "0000"), { resultado: "incorrecto", fallos: n, esperaMs: 0 });
  }
  for (let n = 5; n <= 9; n++) {
    const res = await pin.verificar(UID_A, "0000");
    assert.deepEqual(res, { resultado: "incorrecto", fallos: n, esperaMs: ESPERAS_MS[n] });
    // Durante la espera ni el correcto entra, y el intento NO cuenta.
    const durante = await pin.verificar(UID_A, "4821");
    assert.equal(durante.resultado, "espera");
    assert.equal(pin.fallos(UID_A), n);
    r.avanzar(ESPERAS_MS[n]);
    assert.equal(pin.esperaRestante(UID_A), 0);
  }
  assert.deepEqual(await pin.verificar(UID_A, "0000"), { resultado: "cerrar-sesion", fallos: 10 });
  assert.equal(pin.tienePin(UID_A), false, "el PIN se borra: hace falta la contraseña");
  assert.equal(a.datos.size, 0);
});

await test("un acierto reinicia el contador", async () => {
  const r = reloj();
  const pin = crearPinLocal({ almacen: almacen(), ahora: r.ahora });
  await pin.guardar(UID_A, "4821");
  for (let n = 0; n < 5; n++) await pin.verificar(UID_A, "1111");
  r.avanzar(ESPERAS_MS[5]);
  assert.equal((await pin.verificar(UID_A, "4821")).resultado, "ok");
  assert.equal(pin.fallos(UID_A), 0);
  assert.deepEqual(await pin.verificar(UID_A, "1111"), { resultado: "incorrecto", fallos: 1, esperaMs: 0 });
});

await test("el contador sobrevive a cerrar y reabrir la app (mismo almacenamiento)", async () => {
  const a = almacen();
  const r = reloj();
  await crearPinLocal({ almacen: a, ahora: r.ahora }).guardar(UID_A, "4821");
  for (let n = 0; n < 5; n++) await crearPinLocal({ almacen: a, ahora: r.ahora }).verificar(UID_A, "1111");
  const reabierta = crearPinLocal({ almacen: a, ahora: r.ahora });
  assert.equal(reabierta.fallos(UID_A), 5);
  assert.equal((await reabierta.verificar(UID_A, "4821")).resultado, "espera");
});

await test("cada cuenta tiene su PIN; borrar una no toca la otra", async () => {
  const pin = crearPinLocal({ almacen: almacen() });
  await pin.guardar(UID_A, "1357");
  await pin.guardar(UID_B, "2468");
  assert.equal((await pin.verificar(UID_A, "2468")).resultado, "incorrecto");
  assert.equal((await pin.verificar(UID_B, "2468")).resultado, "ok");
  pin.borrar(UID_A);
  assert.equal(pin.tienePin(UID_A), false);
  assert.equal(pin.tienePin(UID_B), true);
});

await test("almacenamiento bloqueado: sin PIN guardado y el guardado avisa", async () => {
  const bloqueado = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("SecurityError"); }, removeItem() { throw new Error("SecurityError"); } };
  const pin = crearPinLocal({ almacen: bloqueado });
  assert.equal(pin.tienePin(UID_A), false);
  assert.equal((await pin.verificar(UID_A, "1234")).resultado, "sin-pin");
  await assert.rejects(pin.guardar(UID_A, "1234"));
  pin.borrar(UID_A); // no lanza
});

await test("sin WebCrypto (http no seguro) no se guarda nada", async () => {
  const a = almacen();
  const pin = crearPinLocal({ almacen: a, cripto: { getRandomValues: (x) => x } });
  await assert.rejects(pin.guardar(UID_A, "1234"), /no permite proteger el PIN/);
  assert.equal(a.datos.size, 0);
});

await test("registro dañado = sin PIN (fuerza volver a entrar con contraseña)", async () => {
  const a = almacen();
  a.setItem(`vales_pin_v1:${UID_A}`, "{no es json");
  const pin = crearPinLocal({ almacen: a });
  assert.equal(pin.tienePin(UID_A), false);
});

/* WebCrypto real con la derivación DETENIDA hasta que la prueba la suelte:
   así se ve qué quedó guardado mientras «tarda» (lo que vería una recarga). */
function criptoPausable() {
  const real = globalThis.crypto;
  const pendientes = [];
  let usadas = 0;
  return {
    getRandomValues: (x) => real.getRandomValues(x),
    subtle: {
      importKey: (...a) => real.subtle.importKey(...a),
      deriveBits: (...a) => {
        usadas++;
        return new Promise((ok, mal) => pendientes.push(() => real.subtle.deriveBits(...a).then(ok, mal)));
      },
    },
    soltar: () => { while (pendientes.length) pendientes.shift()(); },
    usadas: () => usadas,
  };
}

console.log("\nRecargas y pestañas en paralelo\n");

await test("el intento se anota ANTES de derivar: recargar a mitad no lo borra", async () => {
  const a = almacen();
  await crearPinLocal({ almacen: a }).guardar(UID_A, "2468");
  const c = criptoPausable();
  const pin = crearPinLocal({ almacen: a, cripto: c });
  const enCurso = pin.verificar(UID_A, "1111");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(c.usadas(), 1, "la derivación empezó");
  assert.equal(pin.fallos(UID_A), 1, "mientras deriva, el intento ya cuenta (una recarga aquí no lo pierde)");
  c.soltar();
  assert.equal((await enCurso).resultado, "incorrecto");
  assert.equal(pin.fallos(UID_A), 1, "y no se cuenta dos veces");
});

await test("intentos en paralelo (otra pestaña) cuentan uno por uno", async () => {
  const a = almacen();
  await crearPinLocal({ almacen: a }).guardar(UID_A, "2468");
  const c = criptoPausable();
  const pin = crearPinLocal({ almacen: a, cripto: c });
  const intentos = ["1111", "2222", "3333", "4444"].map((p) => pin.verificar(UID_A, p));
  await new Promise((r) => setTimeout(r, 0));
  c.soltar();
  const res = await Promise.all(intentos);
  assert.deepEqual(res.map((x) => x.fallos), [1, 2, 3, 4]);
  assert.equal(pin.fallos(UID_A), 4);
});

await test("en paralelo, al llegar a la espera los demás intentos ni se comprueban", async () => {
  const a = almacen();
  await crearPinLocal({ almacen: a }).guardar(UID_A, "2468");
  const c = criptoPausable();
  const pin = crearPinLocal({ almacen: a, cripto: c });
  const intentos = ["1111", "2222", "3333", "4444", "5555", "2468", "6666"].map((p) => pin.verificar(UID_A, p));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(c.usadas(), 5, "sólo 5 derivaciones: desde el 5.º hay espera");
  c.soltar();
  const res = await Promise.all(intentos);
  assert.deepEqual(res.map((x) => x.resultado), ["incorrecto", "incorrecto", "incorrecto", "incorrecto", "incorrecto", "espera", "espera"]);
  assert.ok(pin.esperaRestante(UID_A) > 0, "la espera del 5.º error sigue");
});

await test("contador ya en 10 (recarga durante el 10.º): cierra la sesión sin derivar", async () => {
  const a = almacen();
  await crearPinLocal({ almacen: a }).guardar(UID_A, "2468");
  const k = `vales_pin_v1:${UID_A}`;
  a.setItem(k, JSON.stringify({ ...JSON.parse(a.getItem(k)), fallos: MAX_FALLOS, esperaHasta: 0 }));
  const c = criptoPausable();
  const pin = crearPinLocal({ almacen: a, cripto: c });
  const r = await pin.verificar(UID_A, "2468");
  assert.equal(r.resultado, "cerrar-sesion", "ni siquiera el PIN correcto vale ya");
  assert.equal(c.usadas(), 0);
  assert.equal(pin.tienePin(UID_A), false, "PIN borrado");
});

await test("acertar en el 5.º intento no deja espera ni errores", async () => {
  const a = almacen();
  const r = reloj();
  const pin = crearPinLocal({ almacen: a, ahora: r.ahora });
  await pin.guardar(UID_A, "2468");
  for (const p of ["1111", "2222", "3333", "4444"]) await pin.verificar(UID_A, p);
  assert.equal((await pin.verificar(UID_A, "2468")).resultado, "ok");
  assert.equal(pin.fallos(UID_A), 0);
  assert.equal(pin.esperaRestante(UID_A), 0);
});

await test("sin poder anotar el intento no se comprueba el PIN", async () => {
  const a = almacen();
  await crearPinLocal({ almacen: a }).guardar(UID_A, "2468");
  const soloLectura = { ...a, setItem: () => { throw new Error("QuotaExceededError"); } };
  const c = criptoPausable();
  const pin = crearPinLocal({ almacen: soloLectura, cripto: c });
  await assert.rejects(pin.verificar(UID_A, "2468"), /QuotaExceeded/);
  assert.equal(c.usadas(), 0, "no se derivó: sin registro no hay intento");
});

console.log(process.exitCode ? "\n✖ Hay fallos" : `\n✅ ${pass} comprobaciones del PIN local OK`);
