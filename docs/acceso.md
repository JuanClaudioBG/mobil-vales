# Acceso con cuentas (F1): contención, alta, publicación y rollback

Este documento acompañó a la rama `f1-autenticacion`. **F1 está publicada y
operativa desde el 14 dic 2026**. Desde ese día rigen las reglas de F2, que
conservan este modelo de acceso: primero el ruleset `240c94b0…` y, desde el
15 dic, `a35729bf…`, que sólo añade la categoría «Titular» en Personal. Estado vigente:
`docs/HANDOFF.md`. Cada paso que toca producción (Firebase Console, reglas,
GitHub Pages) lo hace el propietario del proyecto, con autorización.

> En este repositorio público no van correos, contraseñas, PIN ni nombres de
> los operadores. Aquí se les llama **operador 1** y **operador 2**.

---

## 1. Modelo de acceso

| Pieza | Qué hace | Dónde |
| --- | --- | --- |
| **Cuenta** (correo y contraseña) | Identifica al operador. La sesión queda guardada en el icono del teléfono (IndexedDB). La contraseña sólo se escribe en el alta y para recuperar la sesión. | Firebase Authentication |
| **Reglas** | **Autorizan** de verdad: sólo los dos UID de `operadores()` leen o escriben, siempre con proveedor `password`, y sólo con sesiones iniciadas después de su `sesionDesde`. Además validan la forma de cada documento y la asignación, la anulación y la devolución de folios, igual que antes. | `firestore.rules` |
| **PIN local** (4 dígitos) | Protección **complementaria** del teléfono: se pide al abrir la app, tras 5 min sin uso, al volver de segundo plano después de 60 s y para confirmar anulaciones, aprobaciones de folios en revisión e importaciones. Esperas de 30 s, 1, 2, 5 y 10 min desde el 5.º error; al 10.º se cierra la sesión. Se guarda sólo su derivación PBKDF2-SHA-256 (310 000 iteraciones, sal aleatoria) en el teléfono. | `js/pin-local.js`, `js/acceso.js` |
| **Registrado por** | Sale de la cuenta: nombre (`token.name`) y UID. No se teclea. Las reglas exigen que ambos coincidan con el token. Lo mismo para `anuladoPor`, `importadoPor` y `aprobadoPor`. Los documentos históricos, sin UID, siguen siendo válidos y anulables. | `js/app.js`, `js/inventario.js` |

El PIN **no** es la barrera de autorización: quien copiara el almacenamiento
del teléfono podría probar las 10 000 combinaciones fuera de línea. Lo que
protege los datos son la cuenta y las reglas.

---

## 2. Contención urgente (antes de publicar F1)

> **Estado actual: reglas F2 con «Titular»** (ruleset
> `a35729bf-c4e9-42df-b728-3121e9928f96`, 15 dic 2026, 12:23 CST), con el mismo
> acceso por cuenta. Antes: `240c94b0-464c-4a4a-800f-3b911e576f6a` (14 dic, 19:04 CST). Vuelta atrás:
> `docs/espacios.md`, «Recuperación».
>
> **F1 PUBLICADA el 14 dic 2026, 17:36 CST.** Reglas R2 (ruleset
> `ab533e83-bcef-4470-b80a-30f6a7c4fdcc`, idéntico a `firestore.rules`) y app
> `2026-12-14-1` (`main` = `c8c6d16`). Si surge un problema de seguridad se
> vuelve **sólo** a la pausa (`reglas/pausa.rules`), nunca a las reglas públicas.
>
> **Antes: PAUSA desde el 13 dic 2026, 19:39 CST** (ruleset
> `ec04b938-1f50-4296-9e8b-22feda25e252`, idéntico a `reglas/pausa.rules`). Se
> eligió la opción A porque la imagen del QR basta para canjear gasolina. La
> propagación se comprobó con una sonda sin credenciales a un documento que no
> existe (`sonda-pausa-inexistente-0000`): 404 con las reglas públicas, 403 con la
> pausa; no se leyó ni escribió ningún documento. La pausa no invalida copias de
> QR hechas antes (ni las compartidas o descargadas en teléfonos).
>
> **No desplegar desde `main`:** su `firestore.rules` todavía es el público y
> `firebase.json` apunta a él.

**Situación verificada (12 dic 2026, sólo lectura):** las reglas publicadas
permiten **leer sin sesión** `vales` e `inventario`. Cualquiera que conozca el
`projectId` (que viaja en `js/config.js`, público) puede descargar todo el
historial **y el `qrImageBase64` de los folios disponibles**. No hay registros
de acceso a datos, así que no se puede saber si alguien lo hizo.

> Si el QR basta para canjear un vale en la gasolinera, cada folio disponible
> expuesto equivale a dinero. Ese es el criterio para decidir la pausa.

### Opción A — Pausa inmediata (recomendada si el QR basta para canjear)

1. Firebase Console → **Firestore Database → Reglas**.
2. Sustituir todo el texto por el de `reglas/pausa.rules` → **Publicar**.
3. En ~1 minuto nadie lee ni escribe desde la app (tampoco los operadores).
   Los datos no se tocan. El respaldo con gcloud sigue funcionando (no pasa por
   las reglas).
4. Mientras dure, la app **no muestra QR ni asigna folios**. Si hay que
   entregar vales, apuntar en papel folio, persona, monto y fecha. Ojo: al
   volver, «¿Vale de fecha anterior?» asigna el **siguiente folio disponible**
   de esa denominación (el número más bajo sin vencer), no necesariamente el
   que se entregó; para que coincidan hay que entregar en ese mismo orden o
   registrar el folio exacto con una función que hoy no existe. Lo más seguro
   es que la pausa dure poco.
5. La pausa termina al publicar F1 (sección 5). **No** se sale de la pausa
   volviendo a las reglas anteriores (eso reabre la lectura pública).

### Opción B — Corte directo con pausa breve (si se prefiere no parar antes)

Hacer la sección 5 de una sola vez (30–60 min). La exposición termina en
cuanto se publican las reglas nuevas (paso 5.4); entre ese paso y el alta de
los teléfonos la app vieja ya no lee nada, que equivale a una pausa corta.

**Sin regla intermedia.** El plan anterior incluía unas reglas «R1» de
transición. Con la app vieja sin cuentas, R1 sólo serviría de pausa, así que se
va directo de las reglas actuales a las de F1.

---

## 3. Instrucciones para Firebase Console

### 3.0 Resumen (lo hace el propietario, con autorización)

1. Console → proyecto **mobil-vales** → **Authentication** → **Comenzar**.
2. **Sign-in method** → **Correo electrónico/contraseña** → Habilitar (sin
   «vínculo de correo») → Guardar.
3. **Settings**: protección contra enumeración activada; plantillas en español.
4. **Users** → **Agregar usuario** → correo real del operador 1 y una contraseña
   temporal larga generada por el gestor de contraseñas (nadie la usará).
5. Igual con el operador 2.
6. Copiar el **UID** de cada uno (columna «UID de usuario») y mandarlos: no son
   secretos. **Nunca** mandar correos ni contraseñas por chat.
7. Cada operador, en el icono de su iPhone: escribe su correo → «¿Olvidaste tu
   contraseña?» → abre el enlace del correo (revisar «no deseado») → fija su
   contraseña.
8. Después: alta del teléfono (sección 4).

El detalle de cada paso está a continuación.

Todo en el proyecto `mobil-vales`, plan **Spark** (no hace falta cambiarlo: el
inicio de sesión con correo y contraseña no tiene costo en Spark). No se agrega
ningún propietario nuevo al proyecto.

### 3.1 Activar el proveedor

1. **Authentication → Comenzar** (la primera vez).
2. **Sign-in method → Correo electrónico/contraseña → Habilitar.** Dejar
   **desactivado** «Vínculo de correo electrónico (acceso sin contraseña)».
   Guardar.
3. No activar ningún otro proveedor (ni anónimo, ni Google, ni teléfono).

### 3.2 Configuración

En **Authentication → Configuración (Settings)**:

- **Protección contra la enumeración de correos**: comprobar que está
  **activada** (los proyectos nuevos la traen así). La app ya responde con el
  mismo mensaje para correo inexistente y contraseña equivocada.
- **Política de contraseñas** (si aparece): exigir al menos 12 caracteres.
- **Acciones de usuario → «Habilitar la creación (registro)»** (si aparece):
  **desactivarla**, para que nadie cree cuentas con la `apiKey` pública. Si no
  aparece en el plan actual, no cambiar de plan por esto: una cuenta creada por
  un tercero no tiene acceso, porque su UID no está en las reglas (lo prueba
  `tests/verify-reglas-acceso.mjs`).
- **Plantillas → idioma**: Español, para el correo de «restablecer contraseña».

### 3.3 Crear las dos cuentas (sin compartir contraseñas)

1. **Authentication → Users → Agregar usuario.**
2. Correo real del operador 1 y una contraseña **temporal larga y aleatoria**
   que nadie necesita recordar (p. ej. generada por el llavero de iCloud y
   descartada). Agregar.
3. Repetir con el operador 2.
4. Copiar el **UID** de cada fila (columna «UID de usuario»). No es secreto,
   pero sí exacto: 28 caracteres, sin guiones.
5. Cada operador fija **su** contraseña desde la app: en la pantalla de entrada
   escribe su correo y toca **«¿Olvidaste tu contraseña?»**; le llega el
   enlace. Así ninguna contraseña pasa por otra persona, por un chat ni por el
   repositorio.

### 3.4 Poner los UID en las reglas

En `firestore.rules`, función `operadores()`, sustituir los marcadores:

```
'UID-PENDIENTE-OPERADOR-1': 0,   →   '<UID del operador 1>': 0,
'UID-PENDIENTE-OPERADOR-2': 0    →   '<UID del operador 2>': 0
```

El número es `sesionDesde` (0 = todas las sesiones valen). Mientras queden los
marcadores, **nadie** tiene acceso (los marcadores llevan guiones y no pueden
ser UID): un despliegue accidental falla cerrado.

Antes de publicar, correr la suite (sección 7). `verify-reglas-acceso` y
`verify-sin-secretos` comprueban que el mapa tiene exactamente dos entradas
UID → número y nada más.

### 3.5 Publicar las reglas

Una de las dos:

- **Console:** Firestore Database → Reglas → pegar el contenido completo de
  `firestore.rules` → **Publicar**.
- **CLI:** `npx -y firebase-tools@latest deploy --only firestore:rules`
  (con el proyecto `mobil-vales` seleccionado).

Comprobar en **Reglas → Área de pruebas (Rules Playground)**:

| Simulación | Resultado esperado |
| --- | --- |
| `get /vales/<cualquier id>` sin autenticación | **Denegado** |
| Igual, autenticado con el UID del operador 1, proveedor `password` | Permitido |
| Igual, autenticado con otro UID | **Denegado** |

Si la simulación autenticada del operador saliera denegada, puede ser porque el
token simulado no lleva `auth_time`: en ese caso la prueba que vale es el alta
real (sección 4), y las dos filas «Denegado» siguen siendo obligatorias.

**Historial de reglas:** Console guarda versiones anteriores. **No** usar
«Revertir» hacia la versión anterior a F1: reabre la lectura pública.

---

## 4. Alta de los dos celulares

Requisitos: reglas de F1 publicadas con los dos UID (3.5) y la app nueva
publicada (5.5).

En **cada** iPhone, con **su** cuenta. Se hace **dentro del icono instalado**:
el icono guarda la sesión aparte de Safari, y lo que se haga en Safari no le
sirve.

1. Abrir el icono. Si aparece la pantalla vieja («Ingresa el PIN de acceso»),
   esperar un minuto con la app abierta: se actualiza sola. También vale
   cerrarla desde el selector de apps y volver a abrirla.
2. **«Entra con tu cuenta»**: correo y contraseña. El llavero de iCloud puede
   guardarla.
3. **«¿Con qué nombre quieres aparecer en los registros?»** (sólo la primera vez
   de cada cuenta): el nombre que debe verse en «Registrado por». Puede ser el
   mismo que ya aparece en los registros históricos.
4. **«Crea el PIN de 4 dígitos de este teléfono»**, dos veces. Puede ser el
   mismo en los dos teléfonos si así lo prefieren. No reutilizar los PIN que
   estaban escritos en `js/config.js` antes de F1 (están en el historial
   público del repositorio), ni el código de desbloqueo del teléfono.
5. Comprobar **sin escribir nada**:
   - Registro muestra «Registrado por **tu nombre**» y el 🔒 arriba a la derecha.
   - Admin → «Sesión en este teléfono» muestra tu nombre y tu correo.
   - El historial carga; un QR existente se abre con «Ver».
   - 🔒 bloquea; el PIN desbloquea y todo sigue igual.

No hacer registros de prueba en producción: el primer registro real sirve de
comprobación (debe guardar sin error y mostrar el QR).

---

## 5. Publicación (orden y tiempos)

La pausa ya está activa (sección 2), así que el corte no añade interrupción: el
objetivo es salir de la pausa lo antes posible y sin atajos. Cada paso marcado
con **[autorización]** toca producción y se pide por separado.

**Antes del día del corte:**

| Paso | Acción | Comprobación |
| --- | --- | --- |
| 5.0 | **[autorización]** Respaldo cifrado de producción (`docs/respaldo.md`). Con la pausa los datos no cambian: la foto es exacta. | `verificar.mjs` OK y restauración de prueba en el emulador. **Hecho el 13 dic 2026, 21:38 CST** (771 vales, 710 folios). |
| 5.0b | Probar la app en el iPhone real con la vista previa por https (sección 6). | Alta, PIN, registro y QR en el icono instalado. **Hecho el 13 dic 2026**; queda pendiente el QR en el selector de apps (§9). |

**El día del corte (30–45 min, los dos operadores disponibles):**

| Paso | Acción | Comprobación |
| --- | --- | --- |
| 5.1 | **[autorización]** Console: activar correo/contraseña y crear las dos cuentas (3.0). | Copiar los dos UID. Sin efecto en la app. |
| 5.2 | Poner los UID en `firestore.rules` (3.4), correr la suite completa (7) y hacer commit. | Suite completa en verde. Local. |
| 5.3 | **[autorización]** Publicar `firestore.rules` sólo si el ruleset publicado sigue siendo la pausa (`ec04b938…`). | El ruleset publicado coincide **byte a byte** con `firestore.rules` (sha256). La sonda sin credenciales sigue en 403. |
| 5.4 | **[autorización]** Subir `version.json` (`AAAA-MM-DD-N`, commit `chore: version …`), llevar la rama a `main` y hacer push. | `version.json` publicado en GitHub Pages (1–2 min; hasta 10 por caché). |
| 5.5 | Cada operador fija su contraseña (3.3.5) y da de alta su teléfono (4). | El historial carga: es la prueba de que R2 reconoce su UID. |
| 5.6 | Comprobar desde una ventana privada, sin cuenta: pantalla de entrada y ningún dato. | |
| 5.7 | El primer registro real sirve de comprobación (sin registros de prueba). | Guarda y muestra el QR. |

**Propagación de R2.** La sonda sin credenciales no distingue la pausa de R2
(las dos responden 403), así que R2 se valida con: (a) el ruleset publicado es
exactamente el archivo, (b) el Rules Playground (3.5) y (c) el alta: si el
historial carga con la cuenta del operador, R2 está activa. Si a los 2 minutos
sigue sin cargar, esperar hasta 10 minutos antes de concluir nada.

**Desde dónde se despliega.** Sólo desde `f1-autenticacion` (o desde `main`
una vez fusionada) y siempre nombrando el proyecto (`--project mobil-vales`):
no hay `.firebaserc`, así que sin ese parámetro el CLI no despliega. Todas las
demás ramas y carpetas de trabajo (`main` antes de fusionar, `fix/*`, `ui/*`,
`agent/*`, `f0-*` y sus copias en `origin`) llevan el `firestore.rules`
público: **nunca** se despliega desde ellas. Si al fusionar una rama antigua
hay conflicto en `firestore.rules`, se conserva R2, nunca la versión de la
rama. `tests/verify-reglas-sin-publicas.mjs` falla si la rama lleva reglas
públicas, un `.firebaserc` o un `firebase.json` que despliegue otro archivo.

**Orden obligatorio: reglas (5.3) antes que app (5.4).** Con las reglas
anteriores, la app nueva no puede guardar: escribe `registradoPorUid`, que esas
reglas no admiten. Con las reglas nuevas, la app vieja no lee nada. Por eso no
hay un estado intermedio útil y el corte se hace de una vez.

**Cachés mezcladas.** Si un teléfono combina archivos nuevos con viejos:

- `index.html` viejo con módulos nuevos: avisa «Hay una versión nueva de la
  app. Ciérrala y vuelve a abrirla».
- `app.js` viejo con `config.js` nuevo: `ACCESS_PIN` y `ADMIN_PIN` valen `null`,
  así que ningún PIN la desbloquea.

En los dos casos no se ve ningún dato, porque las reglas ya lo impiden.

---

## 6. Vista previa local (cuentas y datos ficticios)

```bash
node herramientas/vista-previa/vista-previa.mjs
# abrir http://127.0.0.1:8780 con la vista móvil del navegador
```

Levanta los emuladores de Firestore y Authentication en `127.0.0.1` (proyecto
`demo-vales-vista-previa`, que no existe en Firebase) y sirve la app con un
`config.js` ficticio. Crea dos cuentas `@ejemplo.invalid` (la consola muestra
las contraseñas de ejemplo) y siembra un inventario y un historial inventados.
Mientras corre acepta `revocar uno`, `revocar dos`, `restaurar` y `salir`.

**En el iPhone, por https (red local):** el PIN necesita WebCrypto, que Safari
sólo da en `https` o en `localhost`. Con la vista previa corriendo:

```bash
node herramientas/vista-previa/iphone-https.mjs --iphone <IP del iPhone>
```

La IP está en Ajustes → Wi-Fi → ⓘ. La pasarela sirve la vista previa por https
en la IP privada de la Mac y:

- sólo acepta conexiones de esa IP;
- sólo deja pasar la app y las llamadas del SDK del cliente al proyecto demo-;
  rechaza las rutas de administración de los emuladores, crear o borrar
  cuentas y el token de administrador del emulador;
- con una CSP, impide que la página hable con servicios de Google
  (producción);
- no abre túneles ni usa servicios externos.

El certificado lo firma una autoridad local limitada a la IP de la Mac (30
días) cuya clave se borra al firmar. La pasarela explica cómo instalarla en el
iPhone (AirDrop → Perfil → Confianza) y cómo quitarla al terminar. Si la IP de
la Mac cambia, genera un certificado nuevo y hay que volver a instalarlo.

El icono de prueba se llama **«Vales prueba»** (la pasarela cambia el nombre de
la página) y guarda su sesión aparte del icono de producción, «Vales», que no
se toca. Al terminar se borra sólo «Vales prueba».

---

## 7. Pruebas

Suite completa (ver comandos en `docs/HANDOFF.md`), con un emulador de
Firestore, uno de Authentication y servidores locales:

- **Reglas:** `verify-reglas` (71 comprobaciones, con token de operador),
  `verify-reglas-acceso` (matriz de identidades, revocación, autoría,
  históricos, pausa), `verify-reglas-margen` (margen de expresiones ≥ 60) y
  `verify-reglas-pausa` (27 operaciones × 7 identidades denegadas con la pausa,
  datos intactos y la sonda 404 → 403).
- **PIN:** `verify-pin-local` (derivación, esperas, cierre al 10.º error).
- **Navegador:** `verify-acceso-ui` (alta, desbloqueo, esperas, inactividad,
  segundo plano, bloqueo, cierre de sesión, acceso revocado, sin
  almacenamiento) y `verify-ui-release` (SDK real + emuladores: alta completa,
  registro con autoría, anulación con PIN, históricos, revocación, cuenta
  ajena rechazada).
- **Estáticas:** `verify-sin-secretos` (sin PIN, correos ni emuladores en lo
  publicado) y `verify-reglas-sin-publicas` (esta rama no puede desplegar
  reglas públicas: ver §5, «Desde dónde se despliega»).

---

## 8. Rollback y recuperación

**Principio:** volver a las reglas anteriores **no** es un rollback admisible,
porque reabre la lectura pública. Sólo se haría con una decisión expresa del
propietario, y por escrito.

| Problema | Qué hacer |
| --- | --- |
| La app nueva tiene un fallo que impide trabajar | Corregir y publicar una versión nueva. Mientras tanto, pausa (`reglas/pausa.rules`) y operación en papel. **No** volver a publicar la app vieja: sin cuentas no lee nada con las reglas nuevas. |
| Las reglas rechazan algo legítimo | Pausa si urge; corregir `firestore.rules`, correr la suite y volver a publicar. No usar «Revertir» del historial de reglas. |
| Teléfono perdido o robado | 1) En `operadores()`, poner el `sesionDesde` de esa cuenta en «ahora» (`date +%s` en la Mac) y publicar las reglas: en ~1 min se rechaza toda sesión anterior, aunque su token siga vigente. 2) Console → Users → **Inhabilitar** la cuenta y restablecer su contraseña. 3) Para volver: habilitar la cuenta y entrar con la contraseña nueva (sesión posterior a `sesionDesde`). |
| Olvido del PIN | «Olvidé mi PIN» → entrar con correo y contraseña → crear un PIN nuevo. |
| Olvido de la contraseña | «¿Olvidaste tu contraseña?» → enlace por correo. |
| 10 errores de PIN | La sesión se cierra en ese teléfono; volver a entrar con la contraseña. |
| Cambio de teléfono | Alta en el nuevo (4). En el viejo: Admin → «Cerrar sesión». Si el viejo ya no está a mano, revocar como si se hubiera perdido. |
| Datos dañados | Hay respaldo cifrado (`docs/respaldo.md`). Restaurar en producción **no** está cubierto: requiere una autorización aparte. |

`sesionDesde` revoca **todas** las sesiones de esa cuenta anteriores a ese
instante, en todos sus teléfonos. La persona vuelve a entrar con su contraseña
y conserva su PIN.

---

## 9. Límites conocidos

- Un teléfono **desbloqueado y con la app abierta** da acceso hasta que se
  bloquea (5 min sin uso, 60 s en segundo plano o 🔒).
- El nombre de «Registrado por» lo elige cada operador en su alta. Lo que
  identifica sin ambigüedad es `registradoPorUid`.
- Las reglas sólo evalúan el token: inhabilitar una cuenta en Console no corta
  su token vigente (dura hasta 1 h). Para cortar al momento, usar `sesionDesde`.
- El presupuesto de expresiones de las reglas está cerca del límite: margen de
  75 unidades con F1, frente a 83 antes. Ver `docs/HANDOFF.md`.
- Las copias de QR que ya existen fuera de Firestore no se pueden revocar:
  imágenes descargadas o compartidas (Fotos, WhatsApp, Archivos) y lo que
  alguien haya leído mientras las reglas eran públicas.
- **Mejora de privacidad pendiente: el QR se ve en el selector de apps del
  iPhone.** La app tapa su contenido al pasar a segundo plano
  (`body.privacidad`), pero en la prueba física del 13 dic 2026 la miniatura
  del selector siguió mostrando el QR: iOS la toma antes. Se decidió no
  retrasar la publicación por esto ni cambiarlo en esta fase. Mientras tanto,
  conviene cerrar el QR antes de cambiar de app.
