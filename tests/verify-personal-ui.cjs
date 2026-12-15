// F2 · Personal de punta a punta: cliente real + SDK 10.12.0 real (Firestore Y
// Auth) + emuladores. Sólo proyecto demo-ui-release; cuentas, UID, folios y QR
// son FICTICIOS («FICTICIO|folio|PRUEBA»).
//   PLAYWRIGHT_MODULE=/ruta/playwright SDK_CACHE=/ruta/sdk JSQR_JS=/ruta/jsQR.js \
//     [QRCODE_MODULE=/ruta/qrcode] node tests/verify-personal-ui.cjs
// Requiere lo mismo que verify-ui-release.cjs (repo en 8793, Firestore 8089,
// Authentication 9099). jsQR 1.4.0 (el de la CDN) se sirve desde JSQR_JS y los
// PNG de los QR se generan con el paquete qrcode de npm. El lector de PDF se
// sustituye por una lista de vales: lo que se prueba es la clasificación, la
// vista previa, el PIN, los lotes, la recuperación y el aislamiento.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const QR=require(process.env.QRCODE_MODULE||path.join(path.dirname(process.env.PLAYWRIGHT_MODULE||'x/playwright'),'qrcode'));
const root=path.resolve(__dirname,'..'),cache=process.env.SDK_CACHE,jsqr=process.env.JSQR_JS;
assert.ok(cache&&jsqr,'Indica SDK_CACHE (firebase 10.12.0) y JSQR_JS (jsQR 1.4.0)');
const project='demo-ui-release',origin='http://127.0.0.1:8793',host='http://127.0.0.1:8089',authHost='http://127.0.0.1:9099';
const api=`${host}/v1/projects/${project}/databases/(default)/documents`;
const idt=`${authHost}/identitytoolkit.googleapis.com/v1`;
const enc=v=>v===null?{nullValue:null}:v instanceof Date?{timestampValue:v.toISOString()}:typeof v==='boolean'?{booleanValue:v}:typeof v==='number'?{integerValue:String(v)}:{stringValue:v};
async function seed(p,data){const r=await fetch(api+'/'+p,{method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,enc(v)]))})});assert.ok(r.ok,await r.text());}
async function get(p){const r=await fetch(api+'/'+p,{headers:{Authorization:'Bearer owner'}});if(!r.ok)throw new Error(`GET ${p}: HTTP ${r.status}`);return r.json();}
async function list(p){const r=await fetch(api+'/'+p+'?pageSize=300',{headers:{Authorization:'Bearer owner'}});assert.ok(r.ok);return (await r.json()).documents||[];}
const field=(d,k)=>d.fields[k]?Object.values(d.fields[k])[0]:undefined;
const idDe=d=>d.name.split('/').pop();
const huella=t=>crypto.createHash('sha256').update(t,'utf8').digest('hex');
async function crearCuenta(email,password){
 const r=await fetch(`${idt}/accounts:signUp?key=demo-key`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});
 const j=await r.json();assert.ok(r.ok,JSON.stringify(j));return j.localId;
}
const CLAVE='clave-ficticia-de-prueba-1';
const OP1={correo:'operador.uno@ejemplo.invalid',nombre:'Operador Uno Ficticio'};
const config=`export const firebaseConfig={projectId:'${project}',apiKey:'demo-key',appId:'demo-app',authDomain:'${project}.firebaseapp.com'};
export const EMULADORES={auth:'${authHost}',firestore:'127.0.0.1:8089'};
export const COLLECTION='vales',INVENTARIO_COLLECTION='inventario';
export const CATEGORIAS=['Empleado','Familia','Socio'],MONTOS=[200,300,500,1000],INVENTARIO_MONTOS=MONTOS;
export const INVENTARIO_STATUS=['disponible','revision_requerida','asignado','canjeado','vencido'];
export const DEPARTAMENTOS=['Pruebas'];export const PERSONAS=[{nombre:'Persona de Spectro Ficticia',categoria:'Empleado',depto:'Pruebas'}];`;
// El lector de PDF real, salvo la lectura del archivo: devuelve window.__pdfFalso.
const pdfVales=fs.readFileSync(path.join(root,'js/pdf-vales.js'),'utf8')
 .replace('export async function extractVouchersFromPdf(','async function __lectorReal(')+
 `\nexport async function extractVouchersFromPdf(file,onProgress=()=>{}){onProgress({page:1,pages:1,found:window.__pdfFalso.length});return {vouchers:JSON.parse(JSON.stringify(window.__pdfFalso)),problemas:[]};}\n`;
assert.ok(pdfVales.includes('async function __lectorReal('),'pdf-vales.js cambió: revisa la sustitución');
// qrcode.js de la CDN: dibuja el PNG que la prueba generó para ese texto.
const qrcodeFalso=`window.__qrImgs=window.__qrImgs||{};window.QRCode=function(div,o){const c=document.createElement('canvas');const i=window.__qrImgs[o.text];
 c.width=i?i.naturalWidth:(o.width||64);c.height=i?i.naturalHeight:(o.height||64);const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);if(i)x.drawImage(i,0,0);div.appendChild(c);};
 window.QRCode.CorrectLevel={L:1,M:0,Q:3,H:2};`;
async function visible(page,sel,timeout=20000){return page.waitForSelector(`${sel}:not([hidden])`,{timeout});}
// Personal: el beneficiario se elige con «Cambiar ›» y la hoja inferior.
async function elegir(page,nombre){await page.click('#beneficiario-cambiar');await visible(page,'#ben-sheet');await page.click(`#ben-sheet-lista [data-nombre="${nombre}"]`);await page.waitForSelector('#ben-sheet',{state:'hidden'});}
async function abrirAlta(page){await page.click('#beneficiario-cambiar');await visible(page,'#ben-sheet');await page.click('#ben-sheet-agregar');await visible(page,'#ben-modal');}
const TITULAR=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','js/espacio.js'),'utf8').match(/predeterminado: Object\.freeze\(\{ nombre: "([^"]+)"/)[1];
async function pin(page,valor='0000'){await visible(page,'#admin-pin-modal');await page.fill('#admin-pin-input',valor);await page.click('#admin-pin-ok');}

(async()=>{
 const {reglasDePrueba,cargarReglas}=await import('./apoyo/identidad.mjs');
 const out=process.env.VALES_CAPTURAS?path.join(process.env.VALES_CAPTURAS,'personal'):path.join(root,'docs/capturas-personal');
 fs.mkdirSync(out,{recursive:true});
 const browser=await chromium.launch({headless:true,args:['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults']});
 const hechos={};
 try{
  await fetch(`${host}/emulator/v1/projects/${project}/databases/(default)/documents`,{method:'DELETE'});
  await fetch(`${authHost}/emulator/v1/projects/${project}/accounts`,{method:'DELETE'});
  const uid1=await crearCuenta(OP1.correo,CLAVE);
  await cargarReglas(host.replace('http://',''),project,reglasDePrueba({[uid1]:0,uidFicticioOperadorDos0000002:0}));

  // --- PNG de QR ficticios (generados aquí, decodificables con jsQR) ---------
  const png=async t=>(await QR.toDataURL(t,{errorCorrectionLevel:'M',margin:4,width:180})).split(',')[1];
  const qrTexto=f=>`FICTICIO|${f}|PRUEBA`;
  const vacio='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='; // 1×1 blanco: ilegible
  const day=n=>{let d=new Date();d.setDate(d.getDate()+n);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
  const montos={500001:200,500002:200,500003:200,500004:200,500005:200,500006:200,500007:500,500008:500,500009:500,500010:500,500011:1000,500012:300,500013:200,500014:500,500015:200,500016:250};
  const vale=async(f,extra={})=>({folio:String(f),monto:montos[f],vencimiento:day(90),qrImageBase64:await png(qrTexto(f)),decodedPayload:qrTexto(f),decodeError:false,pagina:1,...extra});
  const PDF=[];
  for(let f=500001;f<=500012;f++)PDF.push(await vale(f));          // 12 legibles nuevos
  PDF.push(await vale(500013,{qrImageBase64:vacio,decodedPayload:null,decodeError:true})); // ilegible → bloqueado (D6)
  PDF.push(await vale(500014));                                     // mismo folio que uno de Spectro con OTRO QR → revisión (D5)
  PDF.push(await vale(500015));                                     // su QR ya es de Spectro → nunca entra
  PDF.push(await vale(500001));                                     // repetido dentro del PDF
  PDF.push(await vale(500016));                                     // denominación no admitida → incompatible

  // --- Spectro: lo que ya existe (no debe cambiar nada) ----------------------
  const inv=(folio,monto)=>({folio,monto,status:'disponible',vencimiento:day(30),qrImageBase64:vacio,asignadoA:null,asignadoEn:null,batchId:null,importadoEn:new Date(),importadoPor:'Prueba'});
  await seed('inventario/007765',inv('007765',200));
  await seed('inventario/117701',inv('117701',300));
  await seed('vales/historico',{nombre:'Persona de Spectro Ficticia',categoria:'Empleado',monto:300,registradoPor:'Operador ficticio',fechaVale:new Date(),anulado:false});
  await seed(`codigos/${huella(qrTexto(500015))}`,{espacio:'spectro',folio:'500015',creadoEn:new Date(),creadoPor:'Registro',creadoPorUid:'x'});
  await seed('folios/500014',{espacio:'spectro',folio:'500014',huella:huella('FICTICIO|500014|SPECTRO'),creadoEn:new Date(),creadoPor:'Registro',creadoPorUid:'x'});
  const spectroAntes=JSON.stringify([...(await list('inventario')),...(await list('vales'))].map(d=>[d.name,d.fields]));

  const context=await browser.newContext({viewport:{width:390,height:900},isMobile:true,hasTouch:true});
  await context.addInitScript(qrcodeFalso);
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const dialogos=[];page.on('dialog',d=>{dialogos.push(d.message());d.dismiss();});
  await context.route(u=>{const o=new URL(u).origin;return o!==host&&o!==authHost;},async route=>{
   const u=new URL(route.request().url());
   if(u.hostname==='www.gstatic.com')return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(cache,path.basename(u.pathname)))});
   if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.endsWith('/jsQR.js'))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(jsqr)});
   if(u.origin!==origin)return route.fulfill({contentType:'application/javascript',body:'/* externa desactivada */'});
   if(u.pathname==='/js/config.js')return route.fulfill({contentType:'application/javascript',body:config});
   if(u.pathname==='/js/pdf-vales.js')return route.fulfill({contentType:'application/javascript',body:pdfVales});
   return route.continue();
  });

  // --- 1. Entrar directo a Personal (la URL trae el espacio): sin selector -----
  await page.goto(origin+'/?espacio=personal');
  await visible(page,'#login-form');await page.fill('#login-email',OP1.correo);await page.fill('#login-password',CLAVE);await page.click('#login-entrar');
  await visible(page,'#nombre-form');await page.fill('#nombre-input',OP1.nombre);await page.click('#nombre-guardar');
  await visible(page,'#pin-nuevo-form');await page.fill('#pin-nuevo','0000');await page.fill('#pin-nuevo-2','0000');await page.locator('#pin-nuevo-form button[type="submit"]').click();
  await page.waitForSelector('#app-screen:not([hidden])');
  assert.equal(await page.locator('#selector-espacio').isHidden(),true,'con ?espacio= no se pregunta');
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.espacio),'personal');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),'#24478f','azul marino');
  assert.equal(await page.locator('#btn-espacio').innerText(),'Personal\n⇄');
  assert.equal(await page.title(),'Vales · Personal');
  // Vacío: sin personas y sin existencias; «Registrar» bloqueado.
  await page.waitForFunction(()=>document.querySelector('#stock-200')?.textContent==='Agotado');
  assert.equal(await page.locator('#btn-registrar').isDisabled(),true);
  assert.equal(await page.locator('#aviso-inventario-vacio').isVisible(),true);
  assert.deepEqual(await page.locator('#persona option').allInnerTexts(),['Selecciona una persona…',TITULAR,'＋ Agregar persona…'],'catálogo vacío: el titular y «Agregar»');
  assert.equal(await page.locator('#persona').isHidden(),true,'Personal no enseña el <select>');
  assert.equal(await page.locator('#beneficiario-nombre').innerText(),TITULAR,'el titular, elegido sin tocar nada');
  hechos.vacio=true;

  // --- 2. Agregar una persona desde el registro (D1, D2) ----------------------
  await abrirAlta(page);
  await page.fill('#ben-nombre','Ana Pérez');await page.click('#ben-guardar');
  assert.match(await page.locator('#ben-error').innerText(),/categoría/i,'la categoría es obligatoria');
  await page.check('input[name="ben-categoria"][value="Socio"]');
  await page.screenshot({path:path.join(out,'alta-persona-390.png')});
  await page.click('#ben-guardar');await page.waitForSelector('#ben-modal',{state:'hidden'});
  await page.waitForFunction(()=>document.querySelector('#persona').value==='Ana Pérez');
  {const d=await get('espacios/personal/beneficiarios/ana-perez');
   assert.equal(field(d,'nombre'),'Ana Pérez');assert.equal(field(d,'categoria'),'Socio');assert.equal(field(d,'activo'),true);assert.equal(field(d,'creadoPorUid'),uid1);}
  // Mismo nombre con otra grafía: la misma persona, no se duplica.
  await abrirAlta(page);
  await page.fill('#ben-nombre','ana perez');await page.check('input[name="ben-categoria"][value="Familia"]');await page.click('#ben-guardar');
  await visible(page,'#ben-error');await page.click('#ben-cancelar');
  assert.equal((await list('espacios/personal/beneficiarios')).length,1);
  // Admin: otra persona, ocultarla y volver a mostrarla (no se borra).
  await page.click('[data-view="admin"]');await visible(page,'#ben-admin');
  await page.click('#ben-agregar');await visible(page,'#ben-modal');await page.fill('#ben-nombre','Luis Gómez');await page.check('input[name="ben-categoria"][value="Empleado"]');await page.click('#ben-guardar');
  await page.waitForSelector('[data-ben-id="luis-gomez"]');
  await page.click('[data-ben-id="luis-gomez"]');await page.waitForFunction(()=>document.querySelector('[data-ben-id="luis-gomez"]')?.textContent==='Mostrar');
  assert.equal(field(await get('espacios/personal/beneficiarios/luis-gomez'),'activo'),false);
  assert.equal(await page.locator('#persona option',{hasText:'Luis Gómez'}).count(),0,'oculto: no aparece en el registro');
  await page.screenshot({path:path.join(out,'admin-catalogo-390.png'),fullPage:true});
  await page.click('[data-ben-id="luis-gomez"]');await page.waitForFunction(()=>document.querySelector('[data-ben-id="luis-gomez"]')?.textContent==='Ocultar');
  assert.equal(await page.locator('#persona option',{hasText:'Luis Gómez'}).count(),1);
  hechos.catalogo=true;

  // --- 3. Importación cerrada hasta el registro global -----------------------
  await page.click('[data-view="inventario"]');
  assert.equal(await page.locator('#inv-titulo').innerText(),'Inventario de vales · Personal');
  await visible(page,'#inv-import-bloqueado');
  assert.equal(await page.locator('#btn-importar-pdf').isDisabled(),true);
  await page.screenshot({path:path.join(out,'importacion-bloqueada-390.png')});
  await seed('control/registroGlobal',{completo:true});
  await page.click('#btn-inv-actualizar');
  await page.waitForFunction(()=>!document.querySelector('#btn-importar-pdf').disabled&&document.querySelector('#inv-import-bloqueado').hidden);
  hechos.compuerta=true;

  // --- 4. Vista previa → PIN → lotes; otro teléfono se adelanta en el 2.º -----
  await page.evaluate(v=>{window.__pdfFalso=v;},PDF);
  async function abrirPdf(){const fc=page.waitForEvent('filechooser');await page.click('#btn-importar-pdf');(await fc).setFiles({name:'vales-personal.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 ficticio')});
   await visible(page,'#imp-modal',30000);}
  await abrirPdf();
  assert.equal(await page.locator('#imp-destino').innerText(),'Destino: inventario PERSONAL');
  const previa=await page.locator('#imp-cuerpo').innerText();
  assert.match(previa,/Entrarán 14 al inventario Personal/);assert.match(previa,/No se importarán 3/);
  assert.match(await page.locator('#imp-confirmar').innerText(),/Importar 14 vales a PERSONAL/);
  for(const w of [360,390,430]){await page.setViewportSize({width:w,height:900});await page.screenshot({path:path.join(out,`vista-previa-${w}.png`)});}
  await page.setViewportSize({width:390,height:900});
  assert.equal((await list('espacios/personal/inventario')).length,0,'la vista previa no escribe nada (D7)');
  // Mientras se mira la vista previa, «otro teléfono» registra el QR de 500012 en Spectro.
  await seed(`codigos/${huella(qrTexto(500012))}`,{espacio:'spectro',folio:'500012',creadoEn:new Date(),creadoPor:'Otro teléfono',creadoPorUid:'x'});
  await page.click('#imp-confirmar');
  assert.match(await page.locator('#admin-pin-action').innerText(),/Importar 14 vales al inventario PERSONAL/);
  await pin(page);
  await visible(page,'#inv-error',30000);
  assert.match(await page.locator('#inv-error').innerText(),/se detuvo: 10 de 14 vales quedaron guardados/);
  assert.equal((await list('espacios/personal/inventario')).length,10,'el primer lote (10) quedó; el segundo no entró a medias');
  await page.screenshot({path:path.join(out,'importacion-interrumpida-390.png')});
  // Recuperación: el mismo PDF otra vez.
  await abrirPdf();
  const previa2=await page.locator('#imp-cuerpo').innerText();
  assert.match(previa2,/Entrarán 3 al inventario Personal/);assert.match(previa2,/No se importarán 14/);
  await page.click('#imp-confirmar');await pin(page);
  await page.waitForFunction(()=>/3 vales importados a PERSONAL/.test(document.querySelector('#inv-resumen').textContent));
  const invP=await list('espacios/personal/inventario');
  assert.equal(invP.length,13);
  const porFolio=Object.fromEntries(invP.map(d=>[idDe(d),d]));
  assert.equal(porFolio['500012'],undefined,'el QR que ya era de Spectro nunca entra');
  assert.equal(porFolio['500015'],undefined);assert.equal(porFolio['500016'],undefined);
  assert.equal(field(porFolio['500013'],'motivoRevision'),'qr-ilegible');assert.equal(field(porFolio['500013'],'status'),'revision_requerida');
  assert.equal(field(porFolio['500014'],'motivoRevision'),'folio-repetido');
  assert.equal(field(porFolio['500001'],'huella'),huella(qrTexto(500001)));
  const codigos=await list('codigos'),folios=await list('folios');
  assert.equal(codigos.filter(d=>field(d,'espacio')==='personal').length,12,'11 disponibles + el repetido');
  assert.equal(folios.filter(d=>field(d,'espacio')==='personal').length,11);
  assert.equal(field(await get('folios/500014'),'espacio'),'spectro','el folio de Spectro no se pisa');
  // Tercera vez: nada nuevo.
  await abrirPdf();
  assert.match(await page.locator('#imp-cuerpo').innerText(),/No hay vales nuevos para el inventario Personal/);
  assert.equal(await page.locator('#imp-confirmar').isHidden(),true);
  await page.click('#imp-cancelar');
  hechos.importacion={lotes:'10 + 3 tras la interrupción',omitidos:'otro espacio, repetido en el PDF, incompatible'};

  // --- 5. Aprobar: el ilegible con una foto del QR (D6) y el repetido tal cual (D5)
  const fotoTexto=qrTexto(500013);
  const fotoPng=await png(fotoTexto);
  await page.evaluate(async([t,b])=>{const i=new Image();i.src='data:image/png;base64,'+b;await i.decode();window.__qrImgs[t]=i;},[fotoTexto,fotoPng]);
  await page.selectOption('#inv-filtro-status','');await page.waitForSelector('[data-approve-folio="500013"]');
  assert.equal(await page.locator('[data-approve-folio="500013"]').innerText(),'Leer QR y aprobar');
  const fc=page.waitForEvent('filechooser');await page.click('[data-approve-folio="500013"]');
  // Primero una foto sin QR: sigue bloqueado.
  (await fc).setFiles({name:'foto.png',mimeType:'image/png',buffer:Buffer.from(vacio,'base64')});
  await visible(page,'#inv-error');assert.match(await page.locator('#inv-error').innerText(),/sigue bloqueado/);
  const fc2=page.waitForEvent('filechooser');await page.click('[data-approve-folio="500013"]');
  (await fc2).setFiles({name:'foto.png',mimeType:'image/png',buffer:Buffer.from(fotoPng,'base64')});
  await visible(page,'#admin-pin-modal');assert.match(await page.locator('#admin-pin-action').innerText(),/con esta lectura de su QR: «FICTICIO\|500013\|PRUEBA»/);
  await pin(page);
  await page.waitForFunction(()=>!document.querySelector('[data-approve-folio="500013"]'));
  {const d=await get('espacios/personal/inventario/500013');
   assert.equal(field(d,'status'),'disponible');assert.equal(field(d,'huella'),huella(fotoTexto));assert.equal(field(d,'aprobadoPorUid'),uid1);
   assert.notEqual(field(d,'qrImageBase64'),vacio,'la imagen guardada es la del QR leído');
   assert.equal(field(await get(`codigos/${huella(fotoTexto)}`),'espacio'),'personal');
   assert.equal(field(await get('folios/500013'),'huella'),huella(fotoTexto),'el folio libre queda registrado');}
  await page.click('[data-approve-folio="500014"]');
  assert.match(await page.locator('#admin-pin-action').innerText(),/ya existe con OTRO QR/);
  await pin(page);await page.waitForFunction(()=>!document.querySelector('[data-approve-folio="500014"]'));
  assert.equal(field(await get('espacios/personal/inventario/500014'),'status'),'disponible');
  await page.screenshot({path:path.join(out,'inventario-390.png'),fullPage:true});
  hechos.aprobaciones=true;

  // --- 6. Registrar un vale de Personal ---------------------------------------
  await page.click('[data-view="registro"]');
  await page.waitForFunction(()=>document.querySelector('#stock-200')?.textContent==='7 disponibles');
  await elegir(page,'Ana Pérez');await page.click('[data-monto="200"]');
  for(const w of [360,390,430]){await page.setViewportSize({width:w,height:900});await page.screenshot({path:path.join(out,`registro-${w}.png`),fullPage:true});}
  await page.setViewportSize({width:390,height:900});
  await page.click('#btn-registrar');await visible(page,'#confirm-modal');
  assert.equal(await page.locator('#c-categoria').innerText(),'Socio','la categoría sale del catálogo');
  await page.click('#btn-confirmar');await visible(page,'#qr-modal');
  const valesP=await list('espacios/personal/vales');assert.equal(valesP.length,1);
  const vp=valesP[0],folioP=field(vp,'folio');
  assert.equal(field(vp,'nombre'),'Ana Pérez');assert.equal(field(vp,'categoria'),'Socio');assert.equal(field(vp,'registradoPorUid'),uid1);
  assert.equal(field(vp,'qrCode'),`FOLIO-${folioP}`);
  assert.equal(field(await get(`espacios/personal/inventario/${folioP}`),'status'),'asignado');
  assert.ok(Number(folioP)>=500001&&Number(folioP)<=500013,'un folio de Personal');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#persona').inputValue(),TITULAR,'tras la entrega vuelve al titular');
  hechos.registro=true;

  // --- 7. Bloquear y desbloquear: se queda en Personal (D9) -------------------
  await page.click('#btn-bloquear');await visible(page,'#pin-form');await page.fill('#pin-input','0000');
  await page.waitForSelector('#pin-screen',{state:'hidden'});
  assert.match(page.url(),/espacio=personal/);assert.equal(await page.locator('#btn-espacio').innerText(),'Personal\n⇄');

  // --- 8. Cambiar a Spectro desde el encabezado (sin volver a pedir el PIN) ----
  await elegir(page,'Ana Pérez');
  await page.click('#btn-espacio');await visible(page,'#selector-espacio');
  await page.waitForFunction(()=>[...document.querySelectorAll('.espacio-opcion [data-vales]')].every(n=>n.textContent!=='Consultando…'));
  assert.equal(await page.locator('.espacio-opcion[data-espacio="personal"] [data-vales]').innerText(),'12 vales disponibles');
  assert.equal(await page.locator('.espacio-opcion[data-espacio="spectro"] [data-vales]').innerText(),'2 vales disponibles');
  assert.equal(await page.locator('.espacio-opcion[data-espacio="spectro"] [data-saldo]').innerText(),'$500');
  assert.equal(await page.locator('.espacio-opcion[data-espacio="personal"] .espacio-opcion-actual').isVisible(),true);
  await page.screenshot({path:path.join(out,'selector-cambio-390.png')});
  // Con algo a medio capturar no se cambia (se perdería).
  await page.click('.espacio-opcion[data-espacio="spectro"]');
  await visible(page,'#selector-error');assert.match(await page.locator('#selector-error').innerText(),/Termina o cancela/);
  await page.click('#selector-cancelar');await page.waitForSelector('#selector-espacio',{state:'hidden'});
  await elegir(page,TITULAR); // el titular solo no es «algo a medio capturar»
  await page.click('#btn-espacio');await visible(page,'#selector-espacio');
  await Promise.all([page.waitForURL(/espacio=spectro/),page.click('.espacio-opcion[data-espacio="spectro"]')]);
  await page.waitForSelector('#app-screen:not([hidden])');
  assert.equal(await page.locator('#pin-screen').isHidden(),true,'no vuelve a pedir el PIN');
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.espacio),'spectro');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),'#ed1c24');
  assert.equal(await page.locator('#btn-espacio').innerText(),'Spectro\n⇄');
  // Spectro sólo ve lo suyo.
  await page.waitForFunction(()=>document.querySelector('#stock-200')?.textContent==='1 disponible');
  assert.deepEqual(await page.locator('#persona option').allInnerTexts(),['Selecciona una persona…','Persona de Spectro Ficticia']);
  assert.equal(await page.locator('#persona').isVisible(),true,'Spectro conserva su selector');
  assert.equal(await page.locator('#beneficiario').isHidden(),true,'Spectro no tiene beneficiario predeterminado');
  assert.equal(await page.locator('#persona').inputValue(),'','Spectro empieza sin persona elegida');
  await page.waitForSelector('#vales-body tr');
  const filas=await page.locator('#vales-body tr').allInnerTexts();
  assert.equal(filas.length,1);assert.ok(!filas.join(' ').includes('Ana Pérez'),'el vale de Personal no aparece en Spectro');
  await page.click('[data-view="inventario"]');await page.selectOption('#inv-filtro-status','');await page.waitForSelector('#inv-body tr');
  assert.equal(await page.locator('#inv-body tr').count(),2);
  assert.equal(await page.locator('#inv-titulo').innerText(),'Inventario de Vales Combusa');
  await page.screenshot({path:path.join(out,'spectro-tras-cambio-390.png'),fullPage:true});
  assert.equal(JSON.stringify([...(await list('inventario')),...(await list('vales'))].map(d=>[d.name,d.fields])),spectroAntes,'Spectro: ni un campo cambió');
  hechos.cambio=true;

  assert.deepEqual(errors,[]);
  assert.deepEqual(dialogos,[],'sin alert/confirm');
  await context.close();
  console.log(JSON.stringify(hechos,null,1));
  console.log('✅ Personal de punta a punta: catálogo, compuerta, importación recuperable, D5/D6, registro, D9 y aislamiento.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
