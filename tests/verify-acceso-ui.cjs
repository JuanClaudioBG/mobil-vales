// ============================================================================
//  Acceso en navegador: cuenta, nombre, PIN local, bloqueo y cierre de sesión
// ============================================================================
//  Navegador real (Chromium, móvil) + app servida del repositorio con el
//  js/acceso.js y el js/pin-local.js REALES (PBKDF2 de WebCrypto incluido).
//  Firebase Auth y Firestore son dobles (tests/apoyo/acceso-falso.cjs): ninguna
//  petición sale de la máquina. El recorrido con el SDK real y los emuladores
//  (reglas incluidas) está en tests/verify-ui-release.cjs.
//
//  PLAYWRIGHT_MODULE=/ruta/a/playwright node tests/verify-acceso-ui.cjs
//  Servir antes la raíz en http://127.0.0.1:8792 (o VALES_UI_URL).
//
//  Cuentas, correos (@ejemplo.invalid), contraseñas y PIN son ficticios.
// ============================================================================
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const acceso = require('./apoyo/acceso-falso.cjs');
const base = process.env.VALES_UI_URL || 'http://127.0.0.1:8792';
const { OPERADOR, PIN } = acceso;
const CLAVE = 'clave-ficticia-de-prueba';
const NUEVA = { uid: 'uidFicticioOperadorDos0000002', correo: 'operador.dos@ejemplo.invalid', nombre: 'Operador Dos Ficticio' };

const config = `
export const firebaseConfig = { projectId: 'demo-acceso-ui' };
export const COLLECTION = 'vales', INVENTARIO_COLLECTION = 'inventario';
export const CATEGORIAS = ['Empleado','Familia','Socio'];
export const MONTOS = [200,300,500,1000], INVENTARIO_MONTOS = MONTOS;
export const INVENTARIO_STATUS = ['disponible','revision_requerida','asignado','canjeado','vencido'];
export const DEPARTAMENTOS = ['Pruebas'];
export const PERSONAS = [{nombre:'Persona Ficticia',categoria:'Empleado',depto:'Pruebas'}];
`;
// Firestore falso: cuenta lecturas y, con window.__denegar, las rechaza como
// lo harían las reglas con una cuenta no autorizada o revocada.
const firebase = `
export const initializeApp = () => ({}), initializeFirestore = () => ({});
export const collection = (_, col) => ({col});
export const doc = (_, col, id) => ({col,id});
export const where = (f, op, v) => ({f,v}), limit = n => ({n});
export const query = (ref,...cons) => ({...ref,cons});
export const serverTimestamp = () => ({});
export class Timestamp { constructor(d) {this.d=d} toDate(){return this.d} static fromDate(d){return new Timestamp(d)} static now(){return new Timestamp(new Date())} }
// Más uno en revisión con su código ya registrado (F2: se aprueba con el PIN).
const inventory = [...Array.from({length:3},(_,i)=>({folio:String(117700+i),monto:200,status:'disponible',vencimiento:'2099-12-31'})),
  {folio:'117799',monto:200,status:'revision_requerida',motivoRevision:'folio-repetido',huella:'a'.repeat(64),vencimiento:'2099-12-31'}];
function rows(q){let a=q.col==='inventario'?inventory:[];for(const c of q.cons||[]){if(c.f)a=a.filter(d=>d[c.f]===c.v);if(c.n)a=a.slice(0,c.n)}return a}
const denegado = () => Object.assign(new Error('Missing or insufficient permissions.'), {code:'permission-denied'});
export async function getCountFromServer(q){window.__lecturas=(window.__lecturas||0)+1;if(window.__denegar)throw denegado();return {data:()=>({count:rows(q).length})}}
export async function getDocsFromServer(q){window.__lecturas=(window.__lecturas||0)+1;await new Promise(r=>setTimeout(r,20));if(window.__denegar)throw denegado();return {docs:rows(q).map(d=>({id:d.folio,data:()=>({...d})}))}}
export async function getDocFromServer(){throw new Error('Lectura individual inesperada')}
export function writeBatch(){throw new Error('Escrituras prohibidas en esta prueba')}
export function updateDoc(){throw new Error('Escrituras prohibidas en esta prueba')}
` + acceso.AUTH_FALSO;

const resultados = [];
let pass = 0;
async function caso(nombre, fn) {
  try { await fn(); console.log('  ok   ' + nombre); pass++; resultados.push(nombre); }
  catch (e) { console.log('  FAIL ' + nombre + '\n       ' + (e && e.stack || e)); process.exitCode = 1; }
}

/* Contexto nuevo (almacenamiento vacío). `semilla`: scripts de inicio. */
async function abrir(browser, { semilla = [], reloj = false, cuentas = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  if (cuentas) {
    await context.addInitScript(([op, nueva, clave]) => {
      window.__cuentasFalsas = {
        [op.correo]: { uid: op.uid, clave, nombre: op.nombre },
        [nueva.correo]: { uid: nueva.uid, clave, nombre: null },
      };
    }, [OPERADOR, NUEVA, CLAVE]);
  }
  for (const s of semilla) await context.addInitScript(s);
  const page = await context.newPage();
  if (reloj) await page.clock.install();
  const errores = []; page.on('pageerror', (e) => errores.push(e.message));
  const dialogos = []; page.on('dialog', (d) => { dialogos.push(d.message()); d.accept(); });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'www.gstatic.com') return route.fulfill({ contentType: 'application/javascript', body: firebase });
    if (url.origin !== new URL(base).origin) return route.fulfill({ contentType: 'application/javascript', body: '/* externo desactivado para prueba */' });
    if (url.pathname === '/js/config.js') return route.fulfill({ contentType: 'application/javascript', body: config });
    return route.continue();
  });
  return { context, page, errores, dialogos };
}
const visible = (page, sel) => page.waitForSelector(`${sel}:not([hidden])`, { timeout: 10000 });
const texto = (page, sel) => page.locator(sel).innerText();
const pinGuardado = (page, uid) => page.evaluate((u) => localStorage.getItem('vales_pin_v1:' + u), uid);
const bloqueado = (page) => page.evaluate(() => {
  const p = document.getElementById('pin-screen'), a = document.getElementById('app-screen');
  return !p.hidden && p.classList.contains('pin-screen--bloqueo') && a.hasAttribute('inert') && a.getAttribute('aria-hidden') === 'true';
});
async function ocultar(page, oculto) {
  await page.evaluate((o) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => o });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (o ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, oculto);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    console.log('\n== Alta del teléfono: contraseña → nombre → PIN ==');
    await caso('sin sesión: pide correo y contraseña y no lee nada', async () => {
      const { page, errores, context } = await abrir(browser);
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#login-form');
      assert.equal(await page.locator('#app-screen').isHidden(), true);
      assert.equal(await page.evaluate(() => window.__lecturas || 0), 0, 'sin cuenta no se lee Firestore');
      assert.equal(await page.locator('#login-email').getAttribute('autocomplete'), 'username');
      assert.equal(await page.locator('#login-password').getAttribute('autocomplete'), 'current-password');
      assert.deepEqual(await page.evaluate(() => window.__authOpciones.persistence.map((p) => p.tipo)), ['indexedDB', 'local'], 'sesión persistente: IndexedDB y, si falla, localStorage');
      assert.deepEqual(errores, []);
      await context.close();
    });

    await caso('contraseña equivocada: mensaje sin decir qué falló y la contraseña se borra', async () => {
      const { page, context } = await abrir(browser);
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#login-form');
      await page.fill('#login-email', NUEVA.correo);
      await page.fill('#login-password', 'otra-clave');
      await page.click('#login-entrar');
      await visible(page, '#login-error');
      assert.equal(await texto(page, '#login-error'), 'Correo o contraseña incorrectos.');
      assert.equal(await page.inputValue('#login-password'), '');
      await page.fill('#login-email', 'no.existe@ejemplo.invalid');
      await page.fill('#login-password', CLAVE);
      await page.click('#login-entrar');
      await page.waitForFunction(() => window.__intentosLogin === 2 && document.getElementById('login-error').textContent !== '');
      assert.equal(await texto(page, '#login-error'), 'Correo o contraseña incorrectos.', 'el mismo texto: no revela qué correos existen');
      await context.close();
    });

    await caso('«¿Olvidaste tu contraseña?»: pide el correo y no revela si existe', async () => {
      const { page, context } = await abrir(browser);
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#login-form');
      await page.click('#login-olvide');
      assert.match(await texto(page, '#login-error'), /Escribe tu correo/);
      await page.fill('#login-email', 'cualquiera@ejemplo.invalid');
      await page.click('#login-olvide');
      await visible(page, '#acceso-mensaje');
      assert.match(await texto(page, '#acceso-mensaje'), /Si ese correo tiene cuenta/);
      assert.deepEqual(await page.evaluate(() => window.__restablecimientos), ['cualquiera@ejemplo.invalid']);
      await context.close();
    });

    await caso('alta completa: nombre (una vez), PIN nuevo con validación y entra a la app', async () => {
      const { page, errores, context } = await abrir(browser);
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#login-form');
      await page.fill('#login-email', NUEVA.correo);
      await page.fill('#login-password', CLAVE);
      await page.click('#login-entrar');
      await visible(page, '#nombre-form');
      await page.fill('#nombre-input', 'A');
      await page.click('#nombre-guardar');
      assert.match(await texto(page, '#nombre-error'), /de 2 a 60/);
      await page.fill('#nombre-input', `  ${NUEVA.nombre}  `);
      await page.click('#nombre-guardar');
      await visible(page, '#pin-nuevo-form');
      assert.ok(await page.evaluate(() => window.__tokensRenovados >= 1), 'token renovado para que lleve el nombre');
      await page.fill('#pin-nuevo', '12');
      await page.fill('#pin-nuevo-2', '12');
      await page.locator('#pin-nuevo-form button[type="submit"]').click();
      assert.match(await texto(page, '#pin-nuevo-error'), /4 dígitos/);
      await page.fill('#pin-nuevo', '4321');
      await page.fill('#pin-nuevo-2', '4322');
      await page.locator('#pin-nuevo-form button[type="submit"]').click();
      assert.match(await texto(page, '#pin-nuevo-error'), /no coinciden/);
      assert.equal(await pinGuardado(page, NUEVA.uid), null, 'nada guardado con errores');
      await page.fill('#pin-nuevo-2', '4321');
      await page.locator('#pin-nuevo-form button[type="submit"]').click();
      await page.waitForSelector('#app-screen:not([hidden])');
      assert.equal(await page.locator('#pin-screen').isHidden(), true);
      assert.equal(await texto(page, '#registradoPor'), NUEVA.nombre, 'nombre normalizado de la cuenta');
      const r = JSON.parse(await pinGuardado(page, NUEVA.uid));
      assert.deepEqual(Object.keys(r).sort(), ['esperaHasta', 'fallos', 'hash', 'iter', 'sal', 'v']);
      assert.ok(!Object.values(r).some((v) => String(v) === '4321'), 'el PIN no se guarda en claro');
      await page.click('[data-view="admin"]');
      assert.equal(await page.locator('.sesion-card [data-operador-nombre]').innerText(), NUEVA.nombre);
      assert.equal(await texto(page, '#sesion-correo'), NUEVA.correo);
      assert.ok(await page.evaluate(() => window.__lecturas > 0), 'tras entrar ya lee');
      assert.deepEqual(errores, []);
      await context.close();
    });

    console.log('\n== Desbloqueo con el PIN del teléfono ==');
    await caso('recarga al momento (p. ej. versión nueva): entra sin pedir el PIN', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta()] });
      await page.goto(base+'/?espacio=spectro');
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.reload();
      await page.waitForSelector('#app-screen:not([hidden])');
      assert.equal(await page.locator('#pin-screen').isHidden(), true);
      await context.close();
    });

    await caso('sesión guardada en otra pestaña o tras cerrar la app: pide el PIN y saluda por nombre', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false })] });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      assert.equal(await texto(page, '#pin-saludo'), `Hola, ${OPERADOR.nombre}`);
      assert.equal(await page.evaluate(() => window.__lecturas || 0), 0, 'sin PIN no se lee nada');
      await page.fill('#pin-input', '9999');
      await page.waitForFunction(() => !document.getElementById('pin-error').hidden);
      assert.equal(await texto(page, '#pin-error'), 'PIN incorrecto.');
      assert.equal(await page.inputValue('#pin-input'), '');
      await page.fill('#pin-input', PIN); // 4 dígitos: entra sin tocar «Entrar»
      await page.waitForSelector('#app-screen:not([hidden])');
      assert.equal(JSON.parse(await pinGuardado(page, OPERADOR.uid)).fallos, 0, 'acertar reinicia la cuenta de errores');
      await context.close();
    });

    await caso('desde el 5.º error: espera obligatoria (30 s) y aviso de intentos restantes', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false, fallos: 4 })], reloj: true });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', '9999');
      await page.waitForFunction(() => document.getElementById('pin-input').disabled);
      assert.match(await texto(page, '#pin-error'), /^PIN incorrecto\. Espera 30 s .*Quedan 5 intentos antes de cerrar la sesión\.$/);
      assert.equal(await page.locator('#pin-entrar').isDisabled(), true);
      await page.clock.fastForward('00:20');
      assert.equal(await page.locator('#pin-input').isDisabled(), true, 'a los 20 s sigue esperando');
      await page.clock.fastForward('00:11');
      await page.waitForFunction(() => !document.getElementById('pin-input').disabled);
      await page.fill('#pin-input', '9998');
      await page.waitForFunction(() => /1 min/.test(document.getElementById('pin-error').textContent));
      assert.match(await texto(page, '#pin-error'), /Quedan 4 intentos/);
      await context.close();
    });

    await caso('la espera sobrevive a recargar la página', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false, fallos: 4 })] });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', '9999');
      await page.waitForFunction(() => document.getElementById('pin-input').disabled);
      await page.reload();
      await visible(page, '#pin-form');
      assert.equal(await page.locator('#pin-input').isDisabled(), true);
      assert.match(await texto(page, '#pin-error'), /Espera/);
      await context.close();
    });

    await caso('10.º error: borra el PIN, cierra la sesión y pide la contraseña', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false, fallos: 9 })] });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', '9999');
      await visible(page, '#login-form');
      assert.match(await texto(page, '#acceso-mensaje'), /Demasiados intentos con el PIN/);
      assert.equal(await pinGuardado(page, OPERADOR.uid), null);
      assert.equal(await page.evaluate(() => localStorage.getItem('__authFalsa')), null, 'sesión cerrada');
      await context.close();
    });

    await caso('sesión guardada SIN PIN en este teléfono: no crea uno sin contraseña', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false, conPin: false })] });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#login-form');
      assert.match(await texto(page, '#acceso-mensaje'), /Por seguridad, vuelve a entrar/);
      assert.equal(await page.evaluate(() => window.__lecturas || 0), 0);
      await context.close();
    });

    console.log('\n== Bloqueo encima de la app ==');
    await caso('🔒 bloquea al momento; el PIN devuelve la app tal como estaba', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta()] });
      await page.goto(base+'/?espacio=spectro');
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.selectOption('#persona', 'Persona Ficticia');
      await page.click('#btn-bloquear');
      await visible(page, '#pin-form');
      assert.ok(await bloqueado(page), 'capa de bloqueo con la app inerte debajo');
      const capa = await page.locator('#pin-screen').evaluate((n) => { const c = getComputedStyle(n); return { pos: c.position, z: Number(c.zIndex) }; });
      assert.equal(capa.pos, 'fixed');
      assert.ok(capa.z > 300, 'por encima de modales y del aviso de versión');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('vales_desbloqueo')), null, 'bloquear invalida la marca');
      await page.fill('#pin-input', PIN);
      await page.waitForSelector('#pin-screen', { state: 'hidden' });
      assert.equal(await page.locator('#app-screen').getAttribute('inert'), null);
      assert.equal(await page.inputValue('#persona'), 'Persona Ficticia', 'no se descartó lo capturado');
      await context.close();
    });

    await caso('5 minutos sin uso: se bloquea solo', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false })], reloj: true });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', PIN);
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.clock.fastForward('04:30');
      assert.equal(await bloqueado(page), false, 'a los 4:30 sigue abierta');
      await page.clock.fastForward('00:45');
      await page.waitForFunction(() => document.getElementById('pin-screen').classList.contains('pin-screen--bloqueo'));
      assert.ok(await bloqueado(page));
      await context.close();
    });

    await caso('la actividad reinicia la cuenta de inactividad', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false })], reloj: true });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', PIN);
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.clock.fastForward('04:00');
      await page.click('[data-view="dashboard"]');
      await page.clock.fastForward('04:00');
      assert.equal(await bloqueado(page), false, '8 min en total, pero con un toque a los 4');
      await context.close();
    });

    await caso('segundo plano: menos de 60 s no bloquea; 60 s o más, sí; mientras tanto tapa la app', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false })], reloj: true });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', PIN);
      await page.waitForSelector('#app-screen:not([hidden])');
      await ocultar(page, true);
      assert.equal(await page.evaluate(() => document.body.classList.contains('privacidad')), true, 'oculta para la vista de apps recientes');
      await page.clock.fastForward('00:30');
      await ocultar(page, false);
      assert.equal(await bloqueado(page), false);
      assert.equal(await page.evaluate(() => document.body.classList.contains('privacidad')), false);
      await ocultar(page, true);
      await page.clock.fastForward('01:05');
      await ocultar(page, false);
      assert.ok(await bloqueado(page), 'tras 65 s en segundo plano pide el PIN');
      await context.close();
    });

    console.log('\n== Recargas: no saltan el PIN ni los bloqueos, no reinician errores, no alargan la sesión ==');
    await caso('recargar no alarga la sesión: la inactividad cuenta desde el último uso real', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false })], reloj: true });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', PIN);
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.clock.fastForward('04:00');
      await page.reload();
      await page.waitForSelector('#app-screen:not([hidden])');
      assert.equal(await page.locator('#pin-screen').isHidden(), true, 'a los 4 min, recargar entra sin PIN');
      await page.clock.fastForward('01:15');
      await page.waitForFunction(() => document.getElementById('pin-screen').classList.contains('pin-screen--bloqueo'), null, { timeout: 5000 });
      assert.ok(await bloqueado(page), 'se bloquea a los 5 min del último uso, no a los 5 min de la recarga');
      await page.reload();
      await visible(page, '#pin-form');
      assert.equal(await page.locator('#app-screen').isHidden(), true, 'y recargar después tampoco lo salta');
      await context.close();
    });

    await caso('recargar con la app bloqueada (🔒) pide el PIN y no lee nada', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta()] });
      await page.goto(base+'/?espacio=spectro');
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.click('#btn-bloquear');
      await visible(page, '#pin-form');
      await page.reload();
      await visible(page, '#pin-form');
      assert.equal(await page.locator('#app-screen').isHidden(), true);
      assert.equal(await page.evaluate(() => window.__lecturas || 0), 0, 'sin PIN no se lee nada');
      await context.close();
    });

    await caso('recargar tras 60 s o más en segundo plano pide el PIN', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false })], reloj: true });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', PIN);
      await page.waitForSelector('#app-screen:not([hidden])');
      await ocultar(page, true);
      await page.clock.fastForward('01:05');
      await page.reload(); // como iOS al descartar la página y volver a cargarla
      await visible(page, '#pin-form');
      assert.equal(await page.locator('#app-screen').isHidden(), true);
      await context.close();
    });

    await caso('recargar no reinicia los errores del PIN', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false })] });
      const fallos = () => page.evaluate((u) => JSON.parse(localStorage.getItem('vales_pin_v1:' + u)).fallos, OPERADOR.uid);
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      for (const [i, p] of [[1, '1111'], [2, '2222']]) {
        await page.fill('#pin-input', p);
        await page.waitForFunction(() => document.getElementById('pin-input').value === '' && !document.getElementById('pin-error').hidden);
        assert.equal(await fallos(), i);
      }
      await page.reload();
      await visible(page, '#pin-form');
      assert.equal(await fallos(), 2, 'la recarga conserva los errores');
      await page.fill('#pin-input', '3333');
      await page.waitForFunction(() => document.getElementById('pin-input').value === '' && !document.getElementById('pin-error').hidden);
      assert.equal(await fallos(), 3, 'y el siguiente error suma');
      await context.close();
    });

    await caso('un 10.º error desde el bloqueo también cierra la sesión', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta()] });
      await page.goto(base+'/?espacio=spectro');
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.evaluate((uid) => {
        const k = 'vales_pin_v1:' + uid; const r = JSON.parse(localStorage.getItem(k)); r.fallos = 9; localStorage.setItem(k, JSON.stringify(r));
      }, OPERADOR.uid);
      await page.click('#btn-bloquear');
      await visible(page, '#pin-form');
      await page.fill('#pin-input', '9999');
      await visible(page, '#login-form');
      assert.match(await texto(page, '#acceso-mensaje'), /Demasiados intentos con el PIN/);
      assert.equal(await page.locator('#app-screen').isHidden(), true, 'tras recargar no queda nada a la vista');
      await context.close();
    });

    console.log('\n== Confirmación con el PIN (anular, aprobar, importar) ==');
    await caso('la confirmación usa el PIN local y cuenta los errores', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta()] });
      await page.goto(base+'/?espacio=spectro');
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.click('[data-view="inventario"]');
      await page.selectOption('#inv-filtro-status', '');
      await page.click('[data-approve-folio="117799"]');
      await visible(page, '#admin-pin-modal');
      assert.equal(await page.locator('#admin-pin-modal h2').innerText(), 'Confirma con tu PIN');
      assert.equal(await page.locator('#admin-pin-input').getAttribute('maxlength'), '4');
      await page.fill('#admin-pin-input', '7001'); // el PIN que estuvo publicado ya no sirve
      await page.click('#admin-pin-ok');
      await visible(page, '#admin-pin-error');
      assert.equal(await texto(page, '#admin-pin-error'), 'PIN incorrecto.');
      assert.equal(JSON.parse(await pinGuardado(page, OPERADOR.uid)).fallos, 1);
      await page.click('#admin-pin-cancel');
      await context.close();
    });

    console.log('\n== Cierre de sesión y acceso revocado ==');
    await caso('«Cerrar sesión» en Admin: confirma, borra el PIN y pide la contraseña', async () => {
      const { page, context, dialogos } = await abrir(browser, { semilla: [acceso.sesionAbierta()] });
      await page.goto(base+'/?espacio=spectro');
      await page.waitForSelector('#app-screen:not([hidden])');
      await page.click('[data-view="admin"]');
      await page.click('#btn-cerrar-sesion');
      await visible(page, '#login-form');
      assert.match(dialogos[0], /Cerrar la sesión en este teléfono/);
      assert.match(await texto(page, '#acceso-mensaje'), /Sesión cerrada en este teléfono/);
      assert.equal(await pinGuardado(page, OPERADOR.uid), null);
      await context.close();
    });

    await caso('«Olvidé mi PIN»: cierra la sesión para crear otro con la contraseña', async () => {
      const { page, context, dialogos } = await abrir(browser, { semilla: [acceso.sesionAbierta({ desbloqueada: false })] });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#pin-form');
      await page.click('#pin-olvide');
      await visible(page, '#login-form');
      assert.match(dialogos[0], /correo y contraseña/);
      assert.equal(await pinGuardado(page, OPERADOR.uid), null);
      // Vuelve a entrar con la contraseña: como no hay PIN, lo crea de nuevo.
      await page.fill('#login-email', OPERADOR.correo);
      await page.fill('#login-password', CLAVE);
      await page.click('#login-entrar');
      await visible(page, '#pin-nuevo-form');
      await context.close();
    });

    await caso('las reglas rechazan la lectura (cuenta no autorizada o revocada): sale sin borrar el PIN', async () => {
      const { page, context } = await abrir(browser, { semilla: [acceso.sesionAbierta(), 'window.__denegar = true;'] });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#login-form');
      assert.match(await texto(page, '#acceso-mensaje'), /ya no tiene acceso/);
      assert.equal(await page.locator('#vales-body tr').count(), 0);
      assert.ok(await pinGuardado(page, OPERADOR.uid), 'el PIN se conserva');
      await context.close();
    });

    await caso('navegador sin almacenamiento local: no entra y explica por qué', async () => {
      const bloquear = `Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('bloqueado', 'SecurityError'); } });`;
      const { page, context, errores } = await abrir(browser, { semilla: [bloquear], cuentas: false });
      await page.goto(base+'/?espacio=spectro');
      await visible(page, '#acceso-mensaje');
      assert.match(await texto(page, '#acceso-mensaje'), /no deja guardar datos/);
      for (const id of ['login-form', 'pin-form', 'pin-nuevo-form', 'app-screen']) {
        assert.equal(await page.locator('#' + id).isHidden(), true, `#${id} oculto`);
      }
      assert.deepEqual(errores, []);
      await context.close();
    });
  } finally {
    await browser.close();
  }
  console.log(process.exitCode ? '\n❌ Hay fallos' : `\n✅ ${pass} comprobaciones de acceso OK`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
