// Personal · beneficiario predeterminado: cliente real + SDK 10.12.0 real
// (Firestore y Auth) + emuladores. Sólo proyecto demo-ui-release; cuentas,
// UID, folios y QR son FICTICIOS. El titular sale de js/espacio.js.
//   PLAYWRIGHT_MODULE=/ruta/playwright SDK_CACHE=/ruta/sdk JSQR_JS=/ruta/jsQR.js \
//     node tests/verify-beneficiario-ui.cjs
// Requiere lo mismo que verify-personal-ui.cjs (repo en 8793, Firestore 8089,
// Authentication 9099).
//
// Comprueba: el titular elegido al entrar (sin escribir nada), dos operadores
// con el mismo beneficiario, un tercero, el alta (también simultánea), la
// vuelta al titular tras registrar y al «Limpiar», el formulario intacto ante
// un error, el bloqueo durante la confirmación, Historial y Excel, Spectro sin
// cambios y el diseño a 360, 390 y 430 px.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..'),cache=process.env.SDK_CACHE,jsqr=process.env.JSQR_JS;
assert.ok(cache&&jsqr,'Indica SDK_CACHE (firebase 10.12.0) y JSQR_JS (jsQR 1.4.0)');
const project='demo-ui-release',origin='http://127.0.0.1:8793',host='http://127.0.0.1:8089',authHost='http://127.0.0.1:9099';
const api=`${host}/v1/projects/${project}/databases/(default)/documents`;
const idt=`${authHost}/identitytoolkit.googleapis.com/v1`;
const enc=v=>v===null?{nullValue:null}:v instanceof Date?{timestampValue:v.toISOString()}:typeof v==='boolean'?{booleanValue:v}:typeof v==='number'?{integerValue:String(v)}:{stringValue:v};
async function seed(p,data){const r=await fetch(api+'/'+p,{method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,enc(v)]))})});assert.ok(r.ok,await r.text());}
async function list(p){const r=await fetch(api+'/'+p+'?pageSize=300',{headers:{Authorization:'Bearer owner'}});assert.ok(r.ok);return (await r.json()).documents||[];}
const field=(d,k)=>d.fields[k]?Object.values(d.fields[k])[0]:undefined;
async function crearCuenta(email,password){
 const r=await fetch(`${idt}/accounts:signUp?key=demo-key`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});
 const j=await r.json();assert.ok(r.ok,JSON.stringify(j));return j.localId;
}
const TITULAR=fs.readFileSync(path.join(root,'js/espacio.js'),'utf8').match(/predeterminado: Object\.freeze\(\{ nombre: "([^"]+)", categoria: "([^"]+)"/);
const [,TIT,TIT_CAT]=TITULAR;
const CLAVE='clave-ficticia-de-prueba-1';
const OP1={correo:'operador.uno@ejemplo.invalid',nombre:'Operador Uno Ficticio'};
const OP2={correo:'operador.dos@ejemplo.invalid',nombre:'Operador Dos Ficticio'};
const config=`export const firebaseConfig={projectId:'${project}',apiKey:'demo-key',appId:'demo-app',authDomain:'${project}.firebaseapp.com'};
export const EMULADORES={auth:'${authHost}',firestore:'127.0.0.1:8089'};
export const COLLECTION='vales',INVENTARIO_COLLECTION='inventario';
export const CATEGORIAS=['Empleado','Familia','Socio'],MONTOS=[200,300,500,1000],INVENTARIO_MONTOS=MONTOS;
export const INVENTARIO_STATUS=['disponible','revision_requerida','asignado','canjeado','vencido'];
export const DEPARTAMENTOS=['Pruebas'];export const PERSONAS=[{nombre:'Persona de Spectro Ficticia',categoria:'Empleado',depto:'Pruebas'}];`;
// Excel: el módulo real, salvo que generarLibroExcel guarda lo que recibe
// (pasado por el filasDetalle real) en vez de descargar ExcelJS.
const excelReal=fs.readFileSync(path.join(root,'js/excel-export.js'),'utf8');
const excelEnvoltorio=`export * from './excel-export.real.js';import {filasDetalle} from './excel-export.real.js';
export async function generarLibroExcel(vales,opts={}){window.__excel={filas:filasDetalle(vales).map(f=>({...f,fecha:null})),opts};return new Blob(['ficticio']);}`;
const qrcodeFalso=`window.QRCode=function(div,o){const c=document.createElement('canvas');c.width=c.height=64;div.appendChild(c);};window.QRCode.CorrectLevel={L:1,M:0,Q:3,H:2};`;
const vacio='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const day=n=>{let d=new Date();d.setDate(d.getDate()+n);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
const inv=(folio,monto)=>({folio,monto,status:'disponible',vencimiento:day(60),qrImageBase64:vacio,asignadoA:null,asignadoEn:null,batchId:null,importadoEn:new Date(),importadoPor:'Prueba'});
async function visible(page,sel,timeout=20000){return page.waitForSelector(`${sel}:not([hidden])`,{timeout});}
async function abrirSheet(page){await page.click('#beneficiario-cambiar');await visible(page,'#ben-sheet');
 await page.waitForFunction(()=>document.querySelector('.sheet-card').getAnimations().every(a=>a.playState==='finished'));}
async function elegir(page,nombre){await abrirSheet(page);await page.click(`#ben-sheet-lista [data-nombre="${nombre}"]`);await page.waitForSelector('#ben-sheet',{state:'hidden'});}
const valor=page=>page.locator('#persona').inputValue();
const foto=async()=>JSON.stringify(await Promise.all(['espacios/personal/beneficiarios','espacios/personal/vales','espacios/personal/inventario','vales','inventario','codigos','folios','control'].map(async c=>(await list(c)).map(d=>[d.name,d.fields,d.updateTime]))));

async function entrar(browser,op){
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 await context.addInitScript(qrcodeFalso);
 const page=await context.newPage();page.errores=[];page.on('pageerror',e=>page.errores.push(e.message));
 page.dialogos=[];page.on('dialog',d=>{page.dialogos.push(d.message());d.dismiss();});
 await context.route(u=>{const o=new URL(u).origin;return o!==host&&o!==authHost;},async route=>{
  const u=new URL(route.request().url());
  if(u.hostname==='www.gstatic.com')return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(cache,path.basename(u.pathname)))});
  if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.endsWith('/jsQR.js'))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(jsqr)});
  if(u.origin!==origin)return route.fulfill({contentType:'application/javascript',body:'/* externa desactivada */'});
  if(u.pathname==='/js/config.js')return route.fulfill({contentType:'application/javascript',body:config});
  if(u.pathname==='/js/excel-export.js')return route.fulfill({contentType:'application/javascript',body:excelEnvoltorio});
  if(u.pathname==='/js/excel-export.real.js')return route.fulfill({contentType:'application/javascript',body:excelReal});
  return route.continue();
 });
 await page.goto(origin+'/?espacio=personal');
 await visible(page,'#login-form');await page.fill('#login-email',op.correo);await page.fill('#login-password',CLAVE);await page.click('#login-entrar');
 await visible(page,'#nombre-form');await page.fill('#nombre-input',op.nombre);await page.click('#nombre-guardar');
 await visible(page,'#pin-nuevo-form');await page.fill('#pin-nuevo','0000');await page.fill('#pin-nuevo-2','0000');await page.locator('#pin-nuevo-form button[type="submit"]').click();
 await page.waitForSelector('#app-screen:not([hidden])');
 await page.waitForFunction(()=>document.querySelector('#stock-200')?.textContent?.includes('disponible'));
 return {context,page};
}
async function registrar(page,montos){
 for(const m of montos)await page.click(`[data-monto="${m}"]`);
 await page.click('#btn-registrar');await visible(page,'#confirm-modal');
}

(async()=>{
 const {reglasDePrueba,cargarReglas}=await import('./apoyo/identidad.mjs');
 const out=process.env.VALES_CAPTURAS?path.join(process.env.VALES_CAPTURAS,'beneficiario'):path.join(root,'docs/capturas-beneficiario');
 fs.mkdirSync(out,{recursive:true});
 const browser=await chromium.launch({headless:true,args:['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults']});
 const hechos={};
 try{
  await fetch(`${host}/emulator/v1/projects/${project}/databases/(default)/documents`,{method:'DELETE'});
  await fetch(`${authHost}/emulator/v1/projects/${project}/accounts`,{method:'DELETE'});
  const uid1=await crearCuenta(OP1.correo,CLAVE),uid2=await crearCuenta(OP2.correo,CLAVE);
  await cargarReglas(host.replace('http://',''),project,reglasDePrueba({[uid1]:0,[uid2]:0}));
  for(const [f,m] of [['600001',200],['600002',200],['600003',200],['600004',200],['600005',500],['600006',500],['600007',500],['600008',500]])await seed(`espacios/personal/inventario/${f}`,inv(f,m));
  await seed('inventario/007765',inv('007765',200));
  await seed('vales/historico',{nombre:'Persona de Spectro Ficticia',categoria:'Empleado',monto:300,registradoPor:'Operador ficticio',fechaVale:new Date(),anulado:false});
  const spectroAntes=JSON.stringify([...(await list('inventario')),...(await list('vales'))].map(d=>[d.name,d.fields,d.updateTime]));
  const antes=await foto();

  // --- 1. Al entrar, el titular ya está elegido; abrir no escribe nada -------
  const {context:c1,page:p1}=await entrar(browser,OP1);
  await p1.waitForFunction(()=>document.querySelector('#persona').value!=='');
  assert.equal(await valor(p1),TIT);
  assert.equal(await p1.locator('#beneficiario').isVisible(),true);
  assert.equal(await p1.locator('#beneficiario-nombre').innerText(),TIT);
  assert.equal(await p1.locator('#beneficiario-categoria').isHidden(),true,'sin categoría que elegir');
  assert.equal(await p1.locator('#persona').isHidden(),true,'el <select> no está en el flujo');
  assert.equal(await p1.locator('#persona-resumen').isHidden(),true);
  assert.equal(await p1.locator('#beneficiario-cambiar').isEnabled(),true);
  assert.match(await p1.locator('#registradoPor').innerText(),/Operador Uno Ficticio/,'«Registrado por» es la cuenta, aparte');
  assert.equal(await foto(),antes,'abrir Personal no escribe nada');
  // Diseño: compacto, sin desbordes, «Cambiar» entero y tocable.
  const medidas={};
  for(const w of [360,390,430]){
   await p1.setViewportSize({width:w,height:844});
   const m=await p1.evaluate(()=>{const b=document.querySelector('#beneficiario').getBoundingClientRect(),c=document.querySelector('#beneficiario-cambiar').getBoundingClientRect(),d=document.querySelector('#denoms').getBoundingClientRect();
    return {ancho:document.documentElement.scrollWidth,vw:innerWidth,alto:b.height,cambiar:{izq:c.left,der:c.right,alto:c.height},bloque:{izq:b.left,der:b.right},montosDebajo:d.top>b.bottom};});
   await p1.screenshot({path:path.join(out,`registro-${w}.png`)});
   assert.ok(m.ancho<=m.vw,`${w}px: sin desplazamiento horizontal`);
   assert.ok(m.alto<=72,`${w}px: bloque compacto (${m.alto}px)`);
   assert.ok(m.cambiar.alto>=44&&m.cambiar.der<=m.bloque.der+0.5&&m.cambiar.izq>=m.bloque.izq,`${w}px: «Cambiar» dentro y ≥44 px`);
   assert.ok(m.montosDebajo);
   medidas[w]=Math.round(m.alto);
  }
  await p1.setViewportSize({width:390,height:844});
  hechos.titularAlEntrar={sinEscrituras:true,altoBloque:medidas};

  // --- 2. Operador 1 registra para el titular ---------------------------------
  await registrar(p1,[200]);
  assert.equal(await p1.locator('#confirm-modal .confirm-persona dt').innerText(),'Beneficiario');
  assert.equal(await p1.locator('#c-persona').innerText(),TIT);
  assert.equal(TIT_CAT,'Titular');
  assert.equal(await p1.locator('#c-categoria').innerText(),'Titular','la confirmación dice la categoría que se guarda');
  assert.equal(await p1.locator('#c-registrado').innerText(),OP1.nombre);
  assert.equal(await p1.locator('#beneficiario-cambiar').isDisabled(),true,'con la confirmación abierta no se cambia');
  for(const w of [360,390,430]){await p1.setViewportSize({width:w,height:844});await p1.screenshot({path:path.join(out,`confirmacion-${w}.png`)});}
  await p1.setViewportSize({width:390,height:844});
  await p1.click('#btn-confirmar');await visible(p1,'#qr-modal');
  await p1.keyboard.press('Escape');await p1.waitForSelector('#qr-modal',{state:'hidden'});
  assert.equal(await valor(p1),TIT);assert.equal(await p1.locator('#beneficiario-cambiar').isEnabled(),true);

  // --- 3. Operador 2, a la vez, con el mismo titular ---------------------------
  const {context:c2,page:p2}=await entrar(browser,OP2);
  await p2.waitForFunction(()=>document.querySelector('#persona').value!=='');
  assert.equal(await valor(p2),TIT,'el titular no depende de la cuenta');
  await registrar(p2,[500]);
  assert.equal(await p2.locator('#c-registrado').innerText(),OP2.nombre);
  await p2.click('#btn-confirmar');await visible(p2,'#qr-modal');await p2.keyboard.press('Escape');
  {const vs=await list('espacios/personal/vales');assert.equal(vs.length,2);
   const por=Object.fromEntries(vs.map(v=>[field(v,'registradoPorUid'),v]));
   for(const [uid,op,monto] of [[uid1,OP1,200],[uid2,OP2,500]]){const v=por[uid];
    assert.equal(field(v,'nombre'),TIT);assert.equal(field(v,'categoria'),TIT_CAT);assert.equal(field(v,'registradoPor'),op.nombre);assert.equal(Number(field(v,'monto')),monto);}}
  assert.equal((await list('espacios/personal/beneficiarios')).length,0,'el titular nunca se escribe como documento');
  hechos.dosOperadores=true;

  // --- 4. Alta: el titular no se duplica; alta simultánea de la misma persona --
  await abrirSheet(p1);await p1.click('#ben-sheet-agregar');await visible(p1,'#ben-modal');
  await p1.fill('#ben-nombre',TIT.toLowerCase());await p1.check('input[name="ben-categoria"][value="Socio"]');await p1.click('#ben-guardar');
  assert.match(await p1.locator('#ben-error').innerText(),/ya es el beneficiario predeterminado/);
  assert.deepEqual(await p1.locator('input[name="ben-categoria"]').evaluateAll(es=>es.map(e=>e.value)),['Empleado','Familia','Socio'],'«Titular» no se ofrece al agregar');
  await p1.click('#ben-cancelar');assert.equal(await valor(p1),TIT,'cancelar el alta conserva la elección');
  for(const [p,n,cat] of [[p1,'Ana Ficticia','Socio'],[p2,'ana ficticia','Familia']]){
   await abrirSheet(p);await p.click('#ben-sheet-agregar');await visible(p,'#ben-modal');
   await p.fill('#ben-nombre',n);await p.check(`input[name="ben-categoria"][value="${cat}"]`);
  }
  await Promise.all([p1.click('#ben-guardar'),p2.click('#ben-guardar')]);
  await Promise.all([p1,p2].map(p=>p.waitForFunction(()=>document.querySelector('#ben-modal').hidden||!document.querySelector('#ben-error').hidden)));
  {const bs=await list('espacios/personal/beneficiarios');assert.equal(bs.length,1,'una sola Ana');
   const ganador=field(bs[0],'creadoPorUid')===uid1?p1:p2,perdedor=ganador===p1?p2:p1;
   assert.equal(await perdedor.locator('#ben-error').isVisible(),true);
   await perdedor.click('#ben-cancelar');assert.equal(await valor(perdedor),TIT);
   assert.equal(await valor(ganador),field(bs[0],'nombre'),'quien la agregó la tiene elegida');
   hechos.altaSimultanea={documentos:1,creadaPor:ganador===p1?'operador 1':'operador 2'};
   var ANA=field(bs[0],'nombre'),ANA_CAT=field(bs[0],'categoria');}
  await elegir(p1,TIT);await elegir(p2,TIT);

  // --- 5. Hoja: titular primero, tercero, cancelar sin perder la elección ------
  // Si Ana la agregó el otro teléfono, este la ve al volver a abrir la app.
  await p1.reload();
  await p1.waitForSelector('#pin-form:not([hidden]), #app-screen:not([hidden])');
  if(await p1.locator('#pin-form').isVisible()){await p1.fill('#pin-input','0000');await p1.waitForSelector('#pin-screen',{state:'hidden'});}
  await p1.waitForFunction(()=>document.querySelector('#stock-200')?.textContent?.includes('disponible'));
  await p1.waitForFunction(t=>document.querySelector('#persona').value===t&&[...document.querySelectorAll('#persona option')].length>3,TIT);
  await abrirSheet(p1);
  const nombres=await p1.locator('#ben-sheet-lista [data-nombre]').evaluateAll(bs=>bs.map(b=>b.dataset.nombre));
  assert.deepEqual(nombres,[TIT,ANA],'el titular primero, luego las demás');
  assert.match(await p1.locator(`#ben-sheet-lista [data-nombre="${TIT}"]`).innerText(),/Predeterminado/);
  assert.equal(await p1.locator(`#ben-sheet-lista [data-nombre="${TIT}"]`).getAttribute('aria-pressed'),'true');
  for(const w of [360,390,430]){
   await p1.setViewportSize({width:w,height:844});
   const s=await p1.evaluate(()=>{const c=document.querySelector('.sheet-card').getBoundingClientRect();return {abajo:Math.round(c.bottom),arriba:c.top,izq:c.left,der:c.right,vw:innerWidth,vh:innerHeight,opc:[...document.querySelectorAll('.sheet-opcion,.sheet-acciones button')].map(b=>b.getBoundingClientRect().height)};});
   assert.equal(s.abajo,s.vh,`${w}px: la hoja sale de abajo`);assert.ok(s.arriba>0&&s.izq>=0&&s.der<=s.vw);
   assert.ok(s.opc.every(h=>h>=44),`${w}px: opciones tocables`);
   await p1.screenshot({path:path.join(out,`hoja-${w}.png`)});
  }
  await p1.setViewportSize({width:390,height:844});
  await p1.click('#ben-sheet-cancelar');await p1.waitForSelector('#ben-sheet',{state:'hidden'});
  assert.equal(await valor(p1),TIT,'Cancelar no cambia nada');
  await elegir(p1,ANA);
  assert.equal(await p1.locator('#beneficiario-nombre').innerText(),ANA);
  assert.equal(await p1.locator('#beneficiario-categoria').innerText(),ANA_CAT,'un tercero enseña su categoría');
  await p1.screenshot({path:path.join(out,'tercero-390.png')});
  await abrirSheet(p1);await p1.keyboard.press('Escape');await p1.waitForSelector('#ben-sheet',{state:'hidden'});
  assert.equal(await valor(p1),ANA,'Escape no cambia nada');
  await abrirSheet(p1);await p1.mouse.click(195,40);await p1.waitForSelector('#ben-sheet',{state:'hidden'});
  assert.equal(await valor(p1),ANA,'tocar fuera no cambia nada');
  await abrirSheet(p1);await p1.click('#ben-sheet-agregar');await visible(p1,'#ben-modal');await p1.click('#ben-cancelar');
  assert.equal(await valor(p1),ANA,'cancelar un alta no cambia nada');
  hechos.hoja=true;

  // --- 6. Error al guardar: beneficiario y montos intactos; luego, éxito -------
  await registrar(p1,[500]);
  assert.equal(await p1.locator('#c-persona').innerText(),ANA);
  assert.equal(await p1.locator('#confirm-modal .confirm-categoria').isHidden(),false);
  assert.equal(await p1.locator('#c-categoria').innerText(),ANA_CAT);
  const folioReservado=(await p1.locator('#c-folios').innerText()).replace(/\D/g,'').slice(-6);
  assert.match(folioReservado,/^6000\d\d$/);
  await seed(`espacios/personal/inventario/${folioReservado}`,{...inv(folioReservado,500),status:'asignado',asignadoA:'Otro teléfono',batchId:'otro',asignadoEn:new Date()});
  await p1.click('#btn-confirmar');
  await visible(p1,'#form-error');await p1.waitForSelector('#confirm-modal',{state:'hidden'});
  assert.equal(await valor(p1),ANA,'el beneficiario se conserva');
  assert.equal(await p1.locator('#beneficiario-nombre').innerText(),ANA);
  assert.match(await p1.locator('#btn-registrar').innerText(),/Registrar 1 vale · \$500/,'los montos se conservan');
  assert.equal(await p1.locator('#beneficiario-cambiar').isEnabled(),true);
  hechos.error={mensaje:(await p1.locator('#form-error').innerText()).slice(0,90)};
  await p1.click('#btn-registrar');await visible(p1,'#confirm-modal');
  await p1.click('#btn-confirmar');await visible(p1,'#qr-modal');await p1.keyboard.press('Escape');
  assert.equal(await valor(p1),TIT,'tras la entrega vuelve al titular');
  assert.equal(await p1.locator('#beneficiario-nombre').innerText(),TIT);
  {const v=(await list('espacios/personal/vales')).find(v=>field(v,'nombre')===ANA);
   assert.ok(v);assert.equal(field(v,'categoria'),ANA_CAT);assert.equal(field(v,'registradoPorUid'),uid1);}
  hechos.tercero=true;

  // --- 7. «Limpiar» vuelve al titular ------------------------------------------
  await elegir(p1,ANA);await p1.click('[data-monto="200"]');await p1.click('#btn-limpiar');
  assert.equal(await valor(p1),TIT);assert.match(await p1.locator('#btn-registrar').innerText(),/^Registrar vales$/);
  hechos.limpiar=true;

  // --- 8. Admin: el titular fijo y sin «Ocultar»; un documento suyo no duplica -
  await seed('espacios/personal/beneficiarios/'+TIT.normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-'),{nombre:TIT,categoria:'Socio',activo:true,creadoEn:new Date(),creadoPor:'Prueba',creadoPorUid:'x'});
  await p1.click('[data-view="admin"]');await visible(p1,'#ben-admin');
  const idAna=ANA.normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-');
  await p1.click(`[data-ben-id="${idAna}"]`);await p1.waitForFunction(id=>document.querySelector(`[data-ben-id="${id}"]`)?.textContent==='Mostrar',idAna);
  const filasAdmin=await p1.locator('#ben-lista li').allInnerTexts();
  assert.equal(filasAdmin.length,2,'el titular y Ana: el documento del titular no se lista aparte');
  assert.match(filasAdmin[0],new RegExp(`${TIT}[\\s\\S]*Predeterminado`));
  assert.equal(await p1.locator('#ben-lista li').first().locator('button').count(),0,'el titular no se puede ocultar');
  await p1.screenshot({path:path.join(out,'admin-390.png'),fullPage:true});
  await p1.click('[data-view="registro"]');await abrirSheet(p1);
  assert.deepEqual(await p1.locator('#ben-sheet-lista [data-nombre]').evaluateAll(bs=>bs.map(b=>b.dataset.nombre)),[TIT],'oculta no aparece; el titular, una vez');
  await p1.click('#ben-sheet-cancelar');
  await p1.click('[data-view="admin"]');await p1.click(`[data-ben-id="${idAna}"]`);await p1.waitForFunction(id=>document.querySelector(`[data-ben-id="${id}"]`)?.textContent==='Ocultar',idAna);
  hechos.admin=true;

  // --- 9. Historial y Excel ------------------------------------------------------
  await p1.click('[data-view="registro"]');await p1.click('#btn-actualizar');
  await p1.waitForFunction(()=>document.querySelectorAll('#vales-body tr').length===3);
  const filas=await p1.locator('#vales-body tr').evaluateAll(trs=>trs.map(tr=>tr.innerText.replace(/\s+/g,' ')));
  assert.equal(filas.filter(f=>f.includes(TIT)&&f.includes(OP1.nombre)).length,1);
  assert.equal(filas.filter(f=>f.includes(TIT)&&f.includes(OP2.nombre)).length,1);
  assert.equal(filas.filter(f=>f.includes(ANA)&&f.includes(OP1.nombre)).length,1);
  // Filtro «Categoría» del Historial: Titular primero y filtra bien.
  assert.deepEqual(await p1.locator('#filtro-categoria option').allInnerTexts(),['Todas las categorías','Titular','Empleado','Familia','Socio']);
  await p1.selectOption('#filtro-categoria','Titular');
  await p1.waitForFunction(()=>document.querySelectorAll('#vales-body tr').length===2);
  assert.ok((await p1.locator('#vales-body tr').allInnerTexts()).every(f=>f.includes(TIT)));
  await p1.selectOption('#filtro-categoria','');
  // Dashboard: tarjeta «Titular» y tipo «Titular» en el filtro.
  await p1.click('[data-view="dashboard"]');await visible(p1,'#dash-tit-card');
  await p1.waitForFunction(()=>document.querySelector('#dash-tit').textContent.startsWith('2 '));
  assert.match(await p1.locator('#dash-tit').innerText(),/^2 · \$700$/);
  assert.match(await p1.locator({Socio:'#dash-soc',Familia:'#dash-fam',Empleado:'#dash-emp'}[ANA_CAT]).innerText(),/^1 · \$500$/);
  assert.deepEqual(await p1.locator('#dash-tipo option').allInnerTexts(),['Todos','Titular',ANA_CAT].filter((v,i,a)=>a.indexOf(v)===i));
  for(const w of [360,390,430]){await p1.setViewportSize({width:w,height:844});await p1.screenshot({path:path.join(out,`dashboard-${w}.png`)});
   assert.ok(await p1.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${w}px: Dashboard sin desbordes`);}
  await p1.setViewportSize({width:390,height:844});
  await p1.click('[data-view="admin"]');await p1.click('#btn-excel');
  await p1.waitForFunction(()=>window.__excel);
  const excel=await p1.evaluate(()=>window.__excel);
  const resumen=excel.filas.map(f=>[f.nombre,f.categoria,f.monto,f.registradoPor,f.estado]).sort((a,b)=>String(a).localeCompare(String(b)));
  assert.deepEqual(resumen,[[ANA,ANA_CAT,500,OP1.nombre,'ACTIVO'],[TIT,TIT_CAT,200,OP1.nombre,'ACTIVO'],[TIT,TIT_CAT,500,OP2.nombre,'ACTIVO']].sort((a,b)=>String(a).localeCompare(String(b))));
  assert.equal(excel.opts.tema.titulo,'PERSONAL — DASHBOARD DE VALES');
  hechos.historialYExcel=true;

  // --- 10. Spectro: sin predeterminado y sin un solo cambio ----------------------
  await p1.click('[data-view="registro"]');
  assert.equal(await valor(p1),TIT);
  await p1.click('#btn-espacio');await visible(p1,'#selector-espacio');
  await Promise.all([p1.waitForURL(/espacio=spectro/),p1.click('.espacio-opcion[data-espacio="spectro"]')]);
  await p1.waitForSelector('#app-screen:not([hidden])');
  await p1.waitForFunction(()=>document.querySelector('#stock-200')?.textContent==='1 disponible');
  assert.equal(await p1.locator('#persona').isVisible(),true);
  assert.equal(await p1.locator('#beneficiario').isHidden(),true);
  assert.equal(await valor(p1),'','Spectro empieza sin persona');
  assert.deepEqual(await p1.locator('#persona option').allInnerTexts(),['Selecciona una persona…','Persona de Spectro Ficticia']);
  assert.deepEqual(await p1.locator('#filtro-categoria option').allInnerTexts(),['Todas las categorías','Empleado','Familia','Socio'],'Spectro: sus categorías de siempre');
  assert.equal(await p1.locator('#dash-tit-card').isHidden(),true,'Spectro: sin tarjeta Titular');
  await p1.selectOption('#persona','Persona de Spectro Ficticia');await p1.click('[data-monto="200"]');await p1.click('#btn-limpiar');
  assert.equal(await valor(p1),'Persona de Spectro Ficticia','en Spectro «Limpiar» deja a la persona, como siempre');
  assert.equal(await p1.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),'#ed1c24');
  await p1.screenshot({path:path.join(out,'spectro-390.png')});
  assert.equal(JSON.stringify([...(await list('inventario')),...(await list('vales'))].map(d=>[d.name,d.fields,d.updateTime])),spectroAntes,'Spectro: ni un campo cambió');
  hechos.spectro=true;

  for(const p of [p1,p2]){assert.deepEqual(p.errores,[]);assert.deepEqual(p.dialogos,[],'sin alert/confirm');}
  await c1.close();await c2.close();
  console.log(JSON.stringify(hechos,null,1));
  console.log('✅ Beneficiario predeterminado: titular al entrar, dos operadores, tercero, alta, error, Limpiar, Admin, Historial, Excel y Spectro.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
