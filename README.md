# ⛽ Registro de Vales de Gasolina

App web sencilla (HTML + CSS + JavaScript vanilla, **sin paso de build**) para
registrar vales de gasolina en Firestore. Se despliega directamente en **GitHub
Pages**.

- Colecciones en Firestore: `vales` e `inventario`
- Acceso con **cuenta de Firebase Authentication** (correo y contraseña) de los
  dos operadores, más un **PIN local** de 4 dígitos en cada teléfono
  (ver `docs/acceso.md`)

---

## Seguridad (léela)

Desde F1 (rama `f1-autenticacion`; ver `docs/acceso.md`):

- **Quién** accede lo deciden Firebase Authentication y `firestore.rules`: sólo
  los UID de `operadores()`, con cuenta de correo y contraseña. Sin sesión no
  se lee ni se escribe nada.
- El **PIN local** es una protección complementaria del teléfono (bloqueo por
  inactividad, segundo plano y confirmación de acciones sensibles). No está en
  el código: cada teléfono guarda sólo su derivación PBKDF2.
- La configuración de Firebase (`apiKey`, `projectId`) es pública por diseño;
  no da acceso por sí sola.
- En el repositorio no van correos, contraseñas ni PIN.

> Hasta que F1 se publique, las reglas en producción siguen permitiendo leer
> sin sesión. La contención y el orden de publicación están en `docs/acceso.md`.

---

## 1. Configurar Firebase (manual)

1. Crea un proyecto en la [Consola de Firebase](https://console.firebase.google.com/).
2. Crea una base de datos **Cloud Firestore** (modo producción).
3. Registra una **App web** y copia el objeto de configuración.
4. Pega esos valores en **`js/config.js`** (reemplaza los `REEMPLAZAR_…`).
5. Activa **Authentication → correo/contraseña**, crea las cuentas y pon sus
   UID en `operadores()` de `firestore.rules` (`docs/acceso.md`, sección 3).

### Publicar las reglas de seguridad

```bash
npx -y firebase-tools@latest login
npx -y firebase-tools@latest use <TU_PROJECT_ID>
npx -y firebase-tools@latest deploy --only firestore:rules
```

> Consejo: valida antes con
> `npx -y firebase-tools@latest deploy --only firestore:rules --dry-run`

---

## 2. Probar localmente

Vista previa con emuladores, cuentas y datos **ficticios** (no toca
producción):

```bash
node herramientas/vista-previa/vista-previa.mjs
# abre http://127.0.0.1:8780
```

Para probar en un iPhone de la misma red Wi-Fi (HTTPS local, sin exponer los
emuladores; ver `docs/acceso.md` §6):

```bash
node herramientas/vista-previa/iphone-https.mjs --iphone <IP-del-iPhone>
```

Servir el repo tal cual (`python3 -m http.server`) apunta al proyecto real:
sólo sirve para mirar la pantalla de entrada.

---

## 3. Desplegar en GitHub Pages

1. Sube este directorio a un repositorio de GitHub.
2. En el repo: **Settings → Pages**.
3. En **Source**, elige la rama (p. ej. `main`) y la carpeta `/ (root)`.
4. Guarda. Tu app estará en `https://<usuario>.github.io/<repo>/`.

El archivo `.nojekyll` ya está incluido para que GitHub Pages sirva los archivos
tal cual.

### Aviso automático de nuevas versiones

Antes de publicar un cambio significativo, sube a mano el valor `version` de
`version.json` (formato sugerido: `AAAA-MM-DD-N`). Es el único archivo que hay
que tocar: la app guarda la versión que leyó al cargar y consulta el JSON sin
caché cada 60 segundos.

Al detectar un valor distinto la app **se recarga sola**, sin preguntar y sin
que el usuario tenga que pulsar nada. Antes de recargar comprueba que no haya
nada a medias; se considera que NO es seguro recargar si:

- hay una persona seleccionada en el formulario, montos en el carrito o texto
  en «Notas»;
- se está guardando un registro en Firestore;
- hay un modal abierto (confirmación, QR del vale o PIN de administrador) —el
  QR es la única copia que el usuario tiene del vale recién generado;
- hay una importación de PDF en curso.

En ese caso aparece la barra roja «🔄 Actualización disponible — se aplicará
cuando termines», puramente informativa (no tiene botón), y la app reintenta
cada 2 segundos: en cuanto el usuario cierra el modal o termina el registro,
se recarga al instante.

---

## Estructura del proyecto

```
Mobil/
├── index.html            # Interfaz (acceso + captura + historial + admin + inventario)
├── css/styles.css        # Estilos
├── js/
│   ├── config.js         # ⚙️  Config de Firebase y catálogo (sin PIN)
│   ├── acceso.js         # Cuenta (Firebase Auth) + PIN local + bloqueo
│   ├── pin-local.js      # Derivación y esperas del PIN (sin DOM)
│   ├── app.js            # Lógica de la app + Firestore
│   └── inventario.js     # Inventario de folios de Combusa
├── firestore.rules       # Reglas: operadores autorizados + forma e integridad
├── reglas/pausa.rules    # Pausa operativa de emergencia (todo cerrado)
├── herramientas/         # Respaldo cifrado y vista previa local
├── docs/                 # acceso.md, respaldo.md, HANDOFF.md
├── firestore.indexes.json
├── firebase.json
├── .nojekyll
└── README.md
```

## Modelo de datos (`vales`)

| Campo           | Tipo      | Requerido | Restricción                  |
| --------------- | --------- | --------- | ---------------------------- |
| `nombre`        | string    | sí        | 1–100 caracteres             |
| `categoria`     | string    | sí        | `Empleado` o `Familia`       |
| `monto`         | number    | sí        | 200, 300, 500 o 1000         |
| `fecha`         | timestamp | sí        | `serverTimestamp()`          |
| `registradoPor` | string    | sí        | 1–100; desde F1 = nombre de la cuenta (`token.name`) |
| `registradoPorUid` | string | altas nuevas | UID de la cuenta; falta en históricos |
| `anuladoPor` / `anuladoPorUid` | string | anulaciones nuevas | cuenta que anula |
| `notas`         | string    | no        | 0–500 caracteres             |
