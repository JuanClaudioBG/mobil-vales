// Cliente real + SDK 10.12.0 real (Firestore Y Auth) + emuladores. Sólo proyecto demo-ui-release.
// PLAYWRIGHT_MODULE=/ruta/playwright SDK_CACHE=/ruta/cache node tests/verify-ui-release.cjs
// Requiere el repo servido en 8793, el emulador de Firestore en 8089 y el de
// Authentication en 9099. Cuentas, UID, contraseñas y PIN son FICTICIOS: las
// cuentas se crean en el emulador en cada vuelta y sus UID se ponen en una
// copia de firestore.rules cargada SÓLO en el proyecto demo-ui-release.
// Comandos que funcionaron (macOS, Java de Homebrew, jar del emulador en caché):
//   java -Duser.language=en -Duser.country=US -jar ~/.cache/firebase/emulators/cloud-firestore-emulator-v1.22.0.jar \
//     --host 127.0.0.1 --port 8089 --rules "$PWD/firestore.rules" &
//   (cd tests/fixtures && firebase emulators:start --only auth --config emulador-auth.json --project demo-ui-release) &
//   python3 -m http.server 8793 --bind 127.0.0.1 &
//   PLAYWRIGHT_MODULE=… SDK_CACHE=… node tests/verify-ui-release.cjs
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..'),cache=process.env.SDK_CACHE;
assert.ok(cache,'Indica SDK_CACHE con firebase-app.js, firebase-firestore.js y firebase-auth.js 10.12.0');
for(const f of ['firebase-app.js','firebase-firestore.js','firebase-auth.js'])assert.ok(fs.existsSync(path.join(cache,f)),`falta ${f} en SDK_CACHE`);
const project='demo-ui-release',origin='http://127.0.0.1:8793',host='http://127.0.0.1:8089',authHost='http://127.0.0.1:9099';
const api=`${host}/v1/projects/${project}/databases/(default)/documents`;
const idt=`${authHost}/identitytoolkit.googleapis.com/v1`;
const enc=v=>v===null?{nullValue:null}:v instanceof Date?{timestampValue:v.toISOString()}:typeof v==='boolean'?{booleanValue:v}:typeof v==='number'?{integerValue:String(v)}:{stringValue:v};
async function seed(p,data){const r=await fetch(api+'/'+p,{method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,enc(v)]))})});assert.ok(r.ok,await r.text());}
async function get(p){const r=await fetch(api+'/'+p,{headers:{Authorization:'Bearer owner'}});if(!r.ok)throw new Error(`GET ${p}: HTTP ${r.status} ${await r.text()}`);return r.json();}
const field=(d,k)=>Object.values(d.fields[k]||{})[0];
// Cuentas ficticias en el emulador de Auth (nunca en producción).
async function crearCuenta(email,password,nombre){
 const r=await fetch(`${idt}/accounts:signUp?key=demo-key`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});
 const j=await r.json();assert.ok(r.ok,JSON.stringify(j));
 if(nombre){const u=await fetch(`${idt}/accounts:update?key=demo-key`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:j.idToken,displayName:nombre})});assert.ok(u.ok,await u.text());}
 return j.localId;
}
const CLAVE='clave-ficticia-de-prueba-1';
const OP1={correo:'operador.uno@ejemplo.invalid',nombre:'Operador Uno Ficticio'};
const AJENA={correo:'cuenta.ajena@ejemplo.invalid',nombre:'Cuenta Ajena Ficticia'};
const config=`export const firebaseConfig={projectId:'${project}',apiKey:'demo-key',appId:'demo-app',authDomain:'${project}.firebaseapp.com'};
export const EMULADORES={auth:'${authHost}',firestore:'127.0.0.1:8089'};
export const COLLECTION='vales',INVENTARIO_COLLECTION='inventario';
export const CATEGORIAS=['Empleado','Familia','Socio'],MONTOS=[200,300,500,1000],INVENTARIO_MONTOS=MONTOS;
export const INVENTARIO_STATUS=['disponible','revision_requerida','asignado','canjeado','vencido'];
export const DEPARTAMENTOS=['Pruebas'];export const PERSONAS=[{nombre:'Mariana Ejemplo con Apellidos Largos de Prueba',categoria:'Empleado',depto:'Pruebas'}];`;
// Si no aparece, el error dice qué pantalla de acceso había y con qué aviso.
async function visible(page,sel){
 try{return await page.waitForSelector(`${sel}:not([hidden])`,{timeout:20000});}
 catch(e){const estado=await page.evaluate(()=>({paneles:['acceso-cargando','login-form','nombre-form','pin-nuevo-form','pin-form'].filter(id=>!document.getElementById(id).hidden),
  aviso:document.getElementById('acceso-mensaje').textContent,errores:[...document.querySelectorAll('#pin-screen .error:not([hidden])')].map(n=>n.textContent),app:!document.getElementById('app-screen').hidden})).catch(()=>null);
  const extra=await page.evaluate(()=>({url:location.href,entrarDeshabilitado:document.getElementById('login-entrar').disabled,correo:document.getElementById('login-email').value,clave:document.getElementById('login-password').value.length})).catch(()=>null);
  throw new Error(`no apareció ${sel}; estado: ${JSON.stringify(estado)} ${JSON.stringify(extra)}\n${(page.__bitacora||[]).join('\n')}`);}
}
async function entrarConCuenta(page,{correo}){
 await visible(page,'#login-form');
 await page.fill('#login-email',correo);await page.fill('#login-password',CLAVE);await page.click('#login-entrar');
}
async function crearPin(page,pin='0000'){
 await visible(page,'#pin-nuevo-form');await page.fill('#pin-nuevo',pin);await page.fill('#pin-nuevo-2',pin);
 await page.locator('#pin-nuevo-form button[type="submit"]').click();
}
(async()=>{
 const {reglasDePrueba,cargarReglas}=await import('./apoyo/identidad.mjs');
 const out=process.env.VALES_CAPTURAS?path.join(process.env.VALES_CAPTURAS,'ui-release'):path.join(root,'docs/capturas-ui-release');
 // Chromium reciente aplica «Local Network Access» y deniega el fetch al emulador
 // («blocked by CORS policy: Permission was denied»). Sólo en pruebas.
 const browser=await chromium.launch({headless:true,args:['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults']});const results=[];
 try{for(const width of [360,390]){
  await fetch(`${host}/emulator/v1/projects/${project}/databases/(default)/documents`,{method:'DELETE'});
  await fetch(`${authHost}/emulator/v1/projects/${project}/accounts`,{method:'DELETE'});
  const uid1=await crearCuenta(OP1.correo,CLAVE,null); // sin nombre: lo pone en el alta
  const uidAjena=await crearCuenta(AJENA.correo,CLAVE,AJENA.nombre);
  // firestore.rules del repo con SÓLO el mapa de operadores cambiado: la cuenta ajena no está.
  await cargarReglas(host.replace('http://',''),project,reglasDePrueba({[uid1]:0,uidFicticioOperadorDos0000002:0}));
  const context=await browser.newContext({viewport:{width,height:1000},isMobile:true,hasTouch:true});
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.dismiss());
  page.__bitacora=[];page.on('console',m=>page.__bitacora.push(`[consola ${m.type()}] ${m.text()}`));
  page.on('request',r=>{if(r.url().startsWith(authHost)||r.isNavigationRequest())page.__bitacora.push(`[petición] ${r.method()} ${r.url().slice(0,120)}`);});
  page.on('requestfailed',r=>page.__bitacora.push(`[falló] ${r.url().slice(0,120)} ${r.failure()&&r.failure().errorText}`));
  page.on('response',r=>{if(r.url().startsWith(authHost))page.__bitacora.push(`[respuesta] ${r.status()} ${r.url().slice(0,120)}`);});
  // Los emuladores quedan FUERA de la interceptación: Playwright rompe el
  // preflight CORS de las peticiones interceptadas y el SDK no llega a leer.
  await context.route(u=>{const o=new URL(u).origin;return o!==host&&o!==authHost;},async route=>{
   const u=new URL(route.request().url());
   if(u.hostname==='www.gstatic.com')return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(cache,path.basename(u.pathname)))});
   if(u.origin!==origin)return route.fulfill({contentType:'application/javascript',body:'/* externa desactivada */'});
   if(u.pathname==='/js/config.js')return route.fulfill({contentType:'application/javascript',body:config});
   return route.continue();
  });

  // Datos sembrados ANTES de abrir la app (con la cuenta del emulador, sin reglas).
  // Imagen ficticia verificable; no QR ni datos de producción.
  const qr=await (async()=>{const t=await context.newPage();const v=await t.evaluate(()=>{let c=document.createElement('canvas');c.width=c.height=64;let x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,64,64);x.fillStyle='black';x.fillRect(8,8,24,24);return c.toDataURL().split(',')[1]});await t.close();return v;})();
  // Inventario histórico: importadoPor sin UID (anterior a F1).
  const inv=(folio,monto,vencimiento)=>({folio,monto,status:'disponible',vencimiento,qrImageBase64:qr,asignadoA:null,asignadoEn:null,batchId:null,importadoEn:new Date(),importadoPor:'Prueba'});
  const day=n=>{let d=new Date();d.setDate(d.getDate()+n);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
  await seed('inventario/007765',inv('007765',200,day(10)));
  await seed('inventario/117700',inv('117700',500,day(-1)));
  await seed('inventario/117701',inv('117701',300,null));
  const legacy={nombre:'Histórico de prueba',categoria:'Familia',monto:4000,registradoPor:'Operador ficticio',fechaVale:new Date(),anulado:false};
  await seed('vales/legacy',legacy);
  await seed('vales/legacy-missing',{...legacy,nombre:'Histórico con folio ausente',monto:200,folio:'999999',batchId:'historico'});

  // --- Alta del teléfono: contraseña → nombre → PIN → app -------------------
  await page.goto(origin);
  if(width===360){fs.mkdirSync(out,{recursive:true});await visible(page,'#login-form');await page.screenshot({path:path.join(out,`login-${width}.png`)});}
  await entrarConCuenta(page,OP1);
  await visible(page,'#nombre-form');await page.fill('#nombre-input',OP1.nombre);await page.click('#nombre-guardar');
  await crearPin(page);
  // F2 (D9): carga nueva sin ?espacio → selector tras el PIN, con el saldo y
  // los vales disponibles de cada espacio (agregación real contra las reglas).
  await visible(page,'#selector-espacio');
  await page.waitForFunction(()=>[...document.querySelectorAll('.espacio-opcion [data-vales]')].every(n=>n.textContent!=='Consultando…'));
  assert.equal(await page.locator('[data-espacio="spectro"] [data-vales]').innerText(),'3 vales disponibles');
  assert.equal(await page.locator('[data-espacio="spectro"] [data-saldo]').innerText(),'$1,000');
  assert.equal(await page.locator('[data-espacio="personal"] [data-vales]').innerText(),'0 vales disponibles','Personal empieza vacío');
  assert.equal(await page.locator('#app-screen').isVisible(),false,'nada de la app detrás del selector');
  fs.mkdirSync(out,{recursive:true});await page.screenshot({path:path.join(out,`selector-${width}.png`)});
  await page.click('.espacio-opcion[data-espacio="spectro"]');
  await page.waitForSelector('#selector-espacio',{state:'hidden'});
  assert.match(page.url(),/[?&]espacio=spectro\b/,'el espacio queda en la URL para las recargas');
  assert.equal(await page.locator('#btn-espacio').innerText(),'Spectro\n⇄');
  await page.waitForSelector('#app-screen:not([hidden])');
  assert.equal(await page.locator('#registradoPor').innerText(),OP1.nombre,'«Registrado por» sale de la cuenta');
  assert.equal(await page.locator('#registradoPor').evaluate(n=>n.tagName),'STRONG','no es un campo editable');
  const pinGuardado=await page.evaluate(u=>localStorage.getItem('vales_pin_v1:'+u),uid1);
  {const r=JSON.parse(pinGuardado);// sólo la derivación PBKDF2: ningún campo es el PIN
   assert.deepEqual(Object.keys(r).sort(),['esperaHasta','fallos','hash','iter','sal','v']);
   assert.equal(Buffer.from(r.hash,'base64').length,32);assert.equal(Buffer.from(r.sal,'base64').length,16);assert.equal(r.iter,310000);
   assert.ok(!Object.values(r).some(v=>String(v)==='0000'),'el PIN no aparece en claro');}
  // Sin recargar tras el alta: el primer registro ya debe llevar el token con el nombre.
  await page.waitForFunction(()=>document.querySelector('#stock-200')?.textContent==='1 disponible');
  await page.selectOption('#persona','Mariana Ejemplo con Apellidos Largos de Prueba');await page.click('[data-monto="200"]');
  assert.equal(await page.locator('#btn-registrar').innerText(),'Registrar 1 vale · $200');
  fs.mkdirSync(out,{recursive:true});
  await page.screenshot({path:path.join(out,`registro-${width}.png`),fullPage:true});
  await page.click('#btn-registrar');await page.waitForSelector('#confirm-modal:not([hidden])');
  assert.equal(await page.locator('#c-folios').innerText(),'$200 · Folio 007,765');
  assert.equal(await page.locator('#c-registrado').innerText(),OP1.nombre);
  await page.screenshot({path:path.join(out,`confirmacion-${width}.png`)});
  await page.click('#btn-confirmar');await page.waitForSelector('#qr-modal:not([hidden])');await page.waitForSelector('#qr-canvas canvas');
  const all=await get('vales');const created=all.documents.find(d=>field(d,'folio')==='007765');assert.ok(created);
  assert.equal(field(created,'registradoPor'),OP1.nombre,'nombre de la cuenta');
  assert.equal(field(created,'registradoPorUid'),uid1,'UID de la cuenta');
  assert.equal(field(await get('inventario/007765'),'status'),'asignado');
  assert.equal(field(created,'esquema'),'2');
  const assigned=await get('inventario/007765');assert.equal(field(assigned,'asignadoValeId'),created.name.split('/').pop());assert.equal('devueltoPorVale' in assigned.fields,false);
  await page.keyboard.press('Escape');
  // Recarga (como la automática por versión nueva): recién desbloqueada, no pide el PIN.
  await page.reload();await page.waitForSelector('#app-screen:not([hidden])');await page.waitForSelector('#vales-body tr');
  assert.equal(await page.locator('#pin-screen').isHidden(),true,'tras recargar al momento no vuelve a pedir el PIN');
  await page.locator('#vales-body').evaluate(el=>el.closest('.card').scrollIntoView({block:'start'}));
  await page.screenshot({path:path.join(out,`historial-${width}.png`),fullPage:true});
  for(const q of ['007765','007,765']){await page.fill('#filtro-nombre',q);assert.equal(await page.locator('#vales-body tr').count(),1);}
  await page.locator('#vales-body .btn-ver').click();await page.waitForSelector('#qr-canvas canvas');
  assert.match(await page.locator('#qr-code').innerText(),/007,765/);
  assert.equal(await page.locator('#qr-canvas canvas').evaluate(c=>c.toDataURL().split(',')[1]),qr);
  await page.keyboard.press('Escape');
  // PIN equivocado al confirmar: no anula nada.
  {const antes=await get('vales/'+created.name.split('/').pop());
   await page.locator('#vales-body .btn-anular').click();await page.fill('#admin-pin-input','9999');await page.click('#admin-pin-ok');
   await page.waitForSelector('#admin-pin-error:not([hidden])');assert.match(await page.locator('#admin-pin-error').innerText(),/PIN incorrecto/);
   await page.click('#admin-pin-cancel');
   assert.deepEqual((await get('vales/'+created.name.split('/').pop())).fields,antes.fields);}
  async function annul(){await page.locator('#vales-body .btn-anular').click();await page.fill('#admin-pin-input','0000');await page.click('#admin-pin-ok');await page.waitForFunction(()=>document.querySelectorAll('#vales-body tr').length===0);}
  await annul();assert.equal(field(await get('inventario/007765'),'status'),'disponible');
  {const v=await get('vales/'+created.name.split('/').pop());assert.equal(field(v,'anulado'),true);
   assert.equal(field(v,'anuladoPor'),OP1.nombre);assert.equal(field(v,'anuladoPorUid'),uid1);}
  for(const [q,id] of [['Histórico de prueba','legacy']]){await page.fill('#filtro-nombre',q);await annul();
   const v=await get('vales/'+id);assert.equal(field(v,'anulado'),true);assert.equal(field(v,'anuladoPorUid'),uid1);
   assert.equal(field(v,'registradoPor'),'Operador ficticio','el histórico conserva quién lo registró');assert.equal('registradoPorUid' in v.fields,false);}
  // Histórico con folio que ya no existe: requiere revisión; vale e inventario idénticos.
  {await page.fill('#filtro-nombre','999999');const antesVale=await get('vales/legacy-missing');
   const aviso=new Promise(r=>page.once('dialog',d=>r(d.message())));
   await page.locator('#vales-body .btn-anular').click();await page.fill('#admin-pin-input','0000');await page.click('#admin-pin-ok');
   assert.match(await aviso,/Requiere revisión/);
   assert.deepEqual((await get('vales/legacy-missing')).fields,antesVale.fields);
   assert.equal((await fetch(api+'/inventario/999999',{headers:{Authorization:'Bearer owner'}})).status,404);await page.fill('#filtro-nombre','');}
  await page.click('[data-view="inventario"]');await page.selectOption('#inv-filtro-status','');await page.waitForSelector('#inv-body tr');
  assert.equal(await page.locator('#inv-body tr').count(),3);assert.equal(await page.locator('.inv-vence-pronto').count(),1);
  await page.screenshot({path:path.join(out,`inventario-${width}.png`),fullPage:true});

  // --- Revocación: sesionDesde = ahora → la sesión abierta pierde el acceso -----
  await cargarReglas(host.replace('http://',''),project,reglasDePrueba({[uid1]:Math.floor(Date.now()/1000),uidFicticioOperadorDos0000002:0}));
  await page.click('[data-view="registro"]');
  await page.locator('#btn-actualizar').click();
  await visible(page,'#login-form');
  assert.match(await page.locator('#acceso-mensaje').innerText(),/ya no tiene acceso/);
  assert.equal(await page.locator('#app-screen').isHidden(),true);
  assert.ok(await page.evaluate(u=>localStorage.getItem('vales_pin_v1:'+u),uid1),'la revocación no borra el PIN');
  // Volver a entrar con la contraseña (auth_time nuevo > sesionDesde): sigue con su PIN.
  await page.waitForTimeout(1100);
  await entrarConCuenta(page,OP1);
  await page.waitForSelector('#app-screen:not([hidden])');
  await page.waitForFunction(()=>document.querySelector('#stock-200')?.textContent==='1 disponible');

  // --- Bloqueo: 🔒 tapa la app; el PIN la devuelve tal cual ---------------------
  await page.selectOption('#persona','Mariana Ejemplo con Apellidos Largos de Prueba');
  await page.click('#btn-bloquear');await visible(page,'#pin-form');
  assert.equal(await page.locator('#app-screen').getAttribute('inert'),'');
  await page.fill('#pin-input','0000');
  await page.waitForSelector('#pin-screen',{state:'hidden'});
  assert.equal(await page.locator('#persona').inputValue(),'Mariana Ejemplo con Apellidos Largos de Prueba','el bloqueo no descarta lo capturado');
  assert.deepEqual(errors,[]);await context.close();

  // --- Cuenta que NO está en operadores(): no ve nada ----------------------------
  {const ctx=await browser.newContext({viewport:{width,height:1000},isMobile:true,hasTouch:true});
   const p=await ctx.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('dialog',d=>d.dismiss());
   await ctx.route(u=>{const o=new URL(u).origin;return o!==host&&o!==authHost;},async route=>{
    const u=new URL(route.request().url());
    if(u.hostname==='www.gstatic.com')return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(cache,path.basename(u.pathname)))});
    if(u.origin!==origin)return route.fulfill({contentType:'application/javascript',body:'/* externa desactivada */'});
    if(u.pathname==='/js/config.js')return route.fulfill({contentType:'application/javascript',body:config});
    return route.continue();
   });
   await p.goto(origin);await entrarConCuenta(p,AJENA);await crearPin(p,'1234');
   // El selector también lee: a una cuenta sin acceso la saca igual.
   await visible(p,'#login-form');
   assert.match(await p.locator('#acceso-mensaje').innerText(),/ya no tiene acceso|no está autorizada/);
   assert.equal(await p.locator('#vales-body tr').count(),0,'ningún vale llegó a pintarse');
   assert.deepEqual(errs,[]);await ctx.close();}
  assert.ok(uidAjena);
  results.push({width,alta:true,registradoPorCuenta:true,qr:true,pinErroneoNoAnula:true,anulacionDevolucion:true,historicoSinFolio:true,historicoFolioAusente:true,revocacion:true,bloqueo:true,cuentaAjenaRechazada:true});
 }console.log(JSON.stringify(results,null,2));}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
