# Pool Club · Cuentas

Aplicación web para llevar las cuentas de un local de pool y bar desde el celular: abrir cuentas, cargar fichas y bebidas, cobrar (efectivo, transferencia o mixto), cerrar cuentas, caja por turno e historial.

- **Base de datos Postgres.** En producción, Supabase. Sin conexión configurada, usa un Postgres embebido en `data/pgdata` (funciona sin internet).
- **Se puede publicar en Vercel** (pantallas estáticas + una función para la API) o usar en la red del local con `npm start`. Con la misma `DATABASE_URL`, ambos comparten los mismos datos.
- **Pensada para celular** (360–430 px), y funciona también en tablet y computadora.

## Cómo ejecutarla en la computadora del local

Requiere Node.js 22.13 o superior.

```powershell
npm install
```

```powershell
npm start
```

Abrí `http://localhost:3000` en la computadora. Para usarla desde el celular, conectalo a la misma red Wi‑Fi y abrí la dirección **"En la red"** que muestra la consola (por ejemplo `http://192.168.0.10:3000`). Desde el navegador del celular podés elegir "Agregar a la pantalla de inicio" para abrirla como una app.

`npm start` lee `.env.local` si existe. Variables:

| Variable | Para qué | Valor por defecto |
|---|---|---|
| `DATABASE_URL` | Conexión a Postgres (Supabase: la del *Transaction pooler*, puerto 6543) | — (usa la base embebida `data/pgdata`) |
| `SETUP_CODE` | Código fijo para el primer acceso (obligatorio en Vercel si la base está vacía) | se genera uno y aparece en la consola |
| `PORT` | Puerto | `3000` (demo: `3001`) |
| `HOST` | Interfaz de red | `0.0.0.0` (toda la red local) |
| `TRUST_PROXY` | `1` si está detrás de un proxy HTTPS | — |

`.env.local` no se sube a GitHub (está en `.gitignore`).

## Publicar en Vercel

El repositorio ya trae `vercel.json` y la función `api/index.js`: Vercel sirve las pantallas desde `public/` y la API desde esa función.

1. En Vercel, **Project → Settings → Environment Variables**, agregá para *Production* (y *Preview* si lo usás):
   - `DATABASE_URL`: el mismo valor que en `.env.local` (Supabase, *Transaction pooler*, puerto 6543).
   - `SETUP_CODE` (opcional): solo hace falta si la base está vacía y hay que crear la primera administradora.
2. Volvé a desplegar (**Deployments → Redeploy**) o subí un commit a `main`.

Las tablas se crean solas la primera vez que la app se conecta. En Vercel no se usa `data/`: todo queda en Supabase.

La API corre en São Paulo (`"regions": ["gru1"]` en `vercel.json`), cerca de la base de Supabase (`sa-east-1`). Si la base estuviera en otra región, cambiá ese valor por la región de Vercel más cercana.

Una variable nueva en Vercel recién se aplica en el **próximo despliegue**: después de cargarla, hacé *Redeploy*.

## Base de datos y primer acceso

No hay que crear tablas a mano: se crean (y se actualizan) solas al arrancar.

Con la base vacía:

1. Abrí la app: aparece "Configuración inicial".
2. Ingresá el **código de configuración**. En la computadora, sale en la consola de `npm start` (8 dígitos). En Vercel, es el valor de `SETUP_CODE`.
3. Completá el nombre del local, el precio de la ficha y el usuario y contraseña de la administradora.
4. Cargá los productos en la pestaña **Productos** y los empleados en **⋮ → Usuarios**.

El código solo sirve mientras no exista ningún usuario. En la computadora, después de 5 intentos fallidos se reemplaza por uno nuevo; con `SETUP_CODE` los intentos se limitan por tiempo.

### Traer los datos de la versión anterior (SQLite)

Si usabas la versión anterior, los datos están en `data/pool.sqlite`. Para copiarlos a la base actual (Supabase si hay `DATABASE_URL`):

```powershell
npm run import-sqlite
```

Copia usuarios, productos, turnos, cuentas, consumos, pagos y actividad, con sus ids, fechas y precios. Solo copia si la base de destino está vacía.



### Nombre y marca del local

"Pool Club" es un nombre provisional. Hay dos formas de cambiarlo:

- **Desde la app** (sin tocar código): menú **⋮ → Datos del local**. El nombre aparece arriba en todas las pantallas, en el resumen para el cliente y en el nombre de la app instalada.
- **El valor por defecto y los colores de marca** están en un solo archivo: `public/js/brand.js`. Lo usan la interfaz, el servidor y la imagen del resumen. Si cambiás los colores, actualizá también las variables del principio de `public/css/app.css`.

### Copias de seguridad

Supabase hace copias diarias de la base. Además, podés guardar una copia propia en un archivo:

```powershell
npm run backup
```

Guarda todas las tablas en `backups/pool-AAAA-MM-DD_HHMM.json` (se puede hacer con la app en uso).

## Modo demostración

```powershell
npm run demo
```

Abre en `http://localhost:3001` con datos de prueba en **otra base** (`data/demo-pg`), nunca en la real ni en Supabase. La app muestra una franja "MODO DEMO". Usuarios: `rocio` / `demo1234` (administradora) y `empleado` / `demo1234`. Para reiniciar la demo, borrá la carpeta `data/demo-pg`.



## Pruebas

```powershell
npm test
```

Levanta el servidor con un Postgres embebido temporal y recorre los escenarios de validación (cuentas, fichas, bebidas, anulaciones, cambios de precio, pagos parciales y mixtos, cobros simultáneos, cierre, persistencia, reintentos sin duplicar, turno que cruza medianoche, permisos y copia de datos desde SQLite). No toca Supabase.

## Cómo funciona

- **Cuenta**: la unidad principal (persona o grupo). La mesa es opcional y se puede cambiar sin perder consumos.
- **Consumos**: guardan el nombre y el precio del momento. Cambiar el catálogo no altera lo ya cargado. No se borran: se **anulan** con motivo, y queda quién y cuándo.
- **Pagos**: separados de los consumos. Un cobro mixto genera dos pagos (efectivo y transferencia). No se puede cobrar más que el saldo ni cerrar una cuenta con saldo pendiente; "Cerrar cuenta al cobrar" solo se habilita si el pago cubre todo el saldo. Corregir un pago (anularlo con motivo) es exclusivo de la administradora.
- **Turnos**: los pagos se asignan al turno en el que se reciben. Si no hay turno abierto, se abre solo con la primera carga, cobro o cierre de cuenta (y se puede cargar el efectivo inicial después). Cerrar un turno no toca las cuentas abiertas: siguen para el turno siguiente. Al cerrar se guardan las cifras oficiales del turno: si después se anula un pago, la devolución se descuenta del turno en que se anula, sin reescribir el turno ya cerrado.
- **Sin duplicados**: cada operación viaja con un identificador único; si se corta la conexión y se reintenta, el servidor devuelve el resultado ya guardado en lugar de repetirlo. Cuando una operación no se confirmó, la app deja fijo lo enviado: solo se puede reintentar exactamente lo mismo o salir a revisar. Los cobros además verifican que el saldo no haya cambiado, y las ediciones de cuentas y productos usan número de versión para no pisar cambios de otro dispositivo.
- **Permisos** (validados en el servidor): el empleado abre cuentas, carga consumos, anula consumos con motivo, cobra y abre/cierra turnos. La administradora además gestiona usuarios, productos y precios, corrige pagos, reabre cuentas cerradas y ve el registro de actividad.
- **Importes** en centavos enteros (sin errores de coma flotante), mostrados en pesos argentinos. Horarios en `America/Argentina/Tucuman`.

## Diseño

Estética "Club clásico": fondo crema, superficies claras, verde botella para acciones, bordó para las mesas y dorado para filetes y bordes. Títulos y montos en serif; controles y textos operativos en sans serif. Todo el sistema visual (colores, tipografías, medidas, componentes) está en `public/css/app.css`, organizado por secciones y con variables al principio.

- Pensada primero para celular: sin desplazamiento horizontal desde 360 px, controles de al menos 48 px, textos operativos de 16 px o más y áreas seguras respetadas.
- "Agregar bebida" y "Cobrar" ocupan toda la pantalla en el celular; en computadora se abren como diálogos.
- Las tipografías son las del sistema (no se descargan fuentes), para que funcione sin internet en la red del local.

## Estructura

```
api/index.js     función de Vercel (usa el mismo servidor)
vercel.json      configuración de Vercel (reescrituras y encabezados)
server/
  index.js       arranque local (puertos, modo demo, código de configuración)
  app.js         enrutador, archivos estáticos, seguridad
  routes.js      API: acceso, cuentas, consumos, pagos, turnos, productos, usuarios
  domain.js      cálculos de totales, reportes de turno, consultas
  db.js          esquema Postgres, migraciones, transacciones, idempotencia, auditoría
  auth.js        contraseñas (scrypt), sesiones y límite de intentos
  seed-demo.js   datos de demostración
public/
  index.html, css/app.css
  js/brand.js    nombre por defecto y colores de marca
  js/main.js     enrutador y menú
  js/views/      pantallas (cuentas, detalle, catálogo, cobro, resumen, caja, historial, administración)
test/            escenarios de validación
scripts/
  backup.js        copia de seguridad en JSON
  import-sqlite.js copia los datos de la versión anterior (SQLite)
```

## Limitaciones conocidas

- **Compartir nativo requiere HTTPS.** En la red local por `http://` el celular no ofrece "Compartir"; la app muestra "Descargar" (imagen) y "Copiar texto". En la versión de Vercel (HTTPS) el botón Compartir sí aparece.
- **Con `DATABASE_URL`, la computadora del local también necesita internet**, porque los datos están en Supabase. Para usarla sin internet, quitá `DATABASE_URL` de `.env.local` (usa la base embebida, con datos separados de los de Supabase).
- Todas las escrituras se hacen de a una (un candado en la base), igual que antes con SQLite: para un local es de sobra y evita inconsistencias entre celulares.
- **Sin modo offline**: si se corta la conexión, la app avisa y permite reintentar sin duplicar, pero no guarda operaciones para enviarlas después.
- Un solo local y un solo turno abierto a la vez.
- El límite de intentos de ingreso es por usuario además de por dispositivo: alguien que pruebe contraseñas al azar puede bloquear el ingreso de ese usuario durante 10 minutos.
