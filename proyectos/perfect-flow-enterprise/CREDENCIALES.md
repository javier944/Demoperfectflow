# Instalación y aprovisionamiento de Perfect Flow

Enterprise administra los clientes. Cada comercio tiene su propia API y Backoffice con sus propias bases. Landing y Enterprise son productos corporativos separados; Demo consume la API y el portal de acceso, sin una base propia.

## 1. MongoDB Atlas

En Atlas abre **Database & Network Access → Database Users → Add New Database User**. Selecciona autenticación por contraseña y asigna el rol de base de datos específico. No uses roles globales como readWriteAnyDatabase.

| Servicio | Base actual | Usuario recomendado | Rol |
|---|---|---|---|
| Enterprise | perfectflow_enterprise | perfectflow_enterprise_rw | readWrite |
| Landing | perfectflow_landing | perfectflow_landing_rw | readWrite |
| Reportes de Landing (Enterprise) | perfectflow_landing | perfectflow_landing_ro | read |
| API de un cliente | perfectflow | perfectflow_api_rw | readWrite |
| Backoffice de un cliente | perfectflow_backoffice | perfectflow_backoffice_rw | readWrite |
| Reportes de la API (Backoffice y Enterprise) | perfectflow | perfectflow_backoffice_ro | read |

Para un nuevo cliente crea su propio clúster operativo o bases separadas, con sus propios usuarios. La API y Backoffice de ese cliente usan el mismo clúster; sus bases tienen nombres distintos. Enterprise y Landing no se alojan en la base de un comercio. Copia las URI de Drivers indicando explícitamente la base, y codifica los caracteres especiales de las contraseñas en la URI.

Los .env activos inicialmente contienen solo las URI actuales. No se reutilizan las antiguas claves de los servicios.

## 2. Iniciar Enterprise desde cero

Desde PowerShell:

```powershell
cd perfect-flow-enterprise/backend
npm.cmd run create:admin
npm.cmd run dev
```

El comando prepara los secretos JWT, MFA, cifrado y canal administrativo de Enterprise si faltan, genera su .env y crea el administrador una sola vez. Conserva la configuración de una instalación existente. Si hay datos cifrados, la clave anterior es necesaria: no se sustituye automáticamente. Para una nueva instalación, selecciona development o production y sus URLs. El comando prepara también los .env corporativos de Enterprise frontend y Landing, si sus URI están disponibles.

Para la interfaz de Enterprise, ejecuta en otra terminal desde perfect-flow-enterprise/frontend:

```powershell
npm.cmd run dev
```

Inicia sesión, vincula el autenticador y entra a **Empresas** para registrar el comercio.

## 3. Aprovisionar un comercio

En **Aprovisionamiento**:

1. Indica el clientId y consulta el comercio.
2. Completa una sola vez las URLs y las tres URI: API RW, API RO, Backoffice RW. Demo se configura únicamente en su apartado independiente para el cliente 1.
3. Pulsa **Generar instalación** y descarga el .env de Perfect Flow API. Instálalo en perfect-flow-api/.env e inicia la API con npm.cmd run dev.
4. Pulsa **Comprobar y activar instalación**. Enterprise comprueba que la URI de reportes y la API sean del comercio correcto; activa el puente y la API Key pfm_.
5. Descarga los demás archivos y colócalos en sus carpetas con el nombre .env:
   - perfect-flow-backoffice/backend/.env
   - perfect-flow-backoffice/frontend/.env
   - client-integration contiene el .env de conexión de la aplicación del comercio.
6. Inicia Backoffice. En la misma pantalla puedes crear el superadmin de Backoffice y guardar los límites y módulos.
7. Conserva los archivos en un lugar privado; no guardes credenciales reales en Postman ni en Git.

No existe una variable por cada cliente en el .env de Enterprise. El registro individual conserva la URL y las credenciales cifradas de cada destino. Los secretos solo se muestran durante la preparación/activación y los archivos no se guardan en el navegador.

Para rotación usa el mismo formulario. Las nuevas claves de infraestructura se instalan primero en la API; Enterprise comprueba el despliegue antes de rotar el puente y la API Key. Conserva el MFA de Backoffice existente. Para una primera instalación de Backoffice se genera automáticamente.

## 4. Verificamex

Introduce en la instalación la API Key de tu cuenta y la clave de firma de webhooks de Verificamex. No se generan localmente: pertenecen al proveedor. La URL pública HTTPS debe terminar en /webhooks/verificamex. En desarrollo local se requiere una URL HTTPS alcanzable por el proveedor; una dirección localhost no recibe notificaciones externas. En local puedes conservar la clave de firma aunque la URL esté vacía; si no se configura webhook, se conserva la consulta de conciliación. En producción con Verificamex, configura URL y firma.

La notificación firmada adelanta la consulta autenticada del UUID existente. No inicia otra validación ni autoriza por sí sola la cuenta. Las notificaciones se identifican de forma única y la conciliación sigue disponible si la notificación se retrasa.

Contrato: https://identity.docs.verificamex.com/penny-test/create-penny-test/
Firma: https://identity.docs.verificamex.com/webhooks/webhooks-security/

## 5. Demo independiente (exclusivo del cliente 1)

En Empresas registra el cliente 1, con su propia API y bases independientes; no reutilices el despliegue ni la API Key del cliente 2. Aprovisiona su API desde el formulario normal, que no contiene opciones del Demo. Para ejecutar las dos API localmente, utiliza instalaciones separadas y puertos distintos (por ejemplo 4100 para el cliente 1 y 4000 para el cliente 2).

En **Administración → Demo**, Enterprise consulta exclusivamente el cliente 1. Indica la dirección pública de su API y las URLs del Demo. El nombre del procesador real autorizado es opcional; no se genera un procesador `test` ni se permite registrar una confirmación de depósito ficticia. Usa la API Key vigente del cliente 1 o confirma explícitamente su rotación. Descarga los dos archivos .env propios del Demo y el archivo de configuración adicional de la API del cliente 1. Agrega ese último archivo a su .env, sin reemplazar las URI ni las claves existentes, y reinicia esa API.

Demo funciona en desarrollo y producción; su backend solo inicia con PERFECT_FLOW_CLIENT_ID=1. En ambos entornos usa las comprobaciones reales de la API y los proveedores autorizados en la política del comercio, sin simulaciones de identidad, banca, depósito o retiro. No se generan las antiguas opciones `DEMO_KYC_SIMULATION_USER_IDS`, `DEMO_BANK_VALIDATION_SIMULATION`, `DEMO_BANK_VALIDATION_PROVIDER` ni `DEMO_LAB_RISK_ENABLED`; elimina esas entradas obsoletas de instalaciones anteriores. En producción utiliza URLs HTTPS. Landing sigue siendo corporativo; la URL de autenticación se obtiene de LANDING_PORTAL_API_URL o LANDING_ORIGIN en Enterprise, no de los clientes. El reinicio histórico permanece aislado de expedientes reales y no forma parte de la operación del comercio. No habilites DEMO_LAB_DEDICATED en una base comercial.

En Heroku instala los valores del .env de cada servicio en sus Config Vars. En desarrollo usa PowerShell y npm.cmd. No almacenes secretos del backend en Webpack ni en el navegador.
## 6. Rotación de claves corporativas

El JWT puede renovarse e invalida sesiones. Las claves maestras de cifrado y MFA requieren una migración cuando ya hay datos protegidos. No es necesario rotarlas para cada cliente.
### Migración de las claves de cifrado de Enterprise

Para una instalación con usuarios o despliegues registrados, genera las dos claves corporativas por separado desde Enterprise con `npm.cmd run create:secrets -- development enterpriseEncryption` y `npm.cmd run create:secrets -- development enterpriseMfa` (usa production para ese entorno). Conserva las claves originales y agrega al `.env` del backend:

```env
ROTATION_NEXT_ENTERPRISE_SECRETS_MASTER_KEY=<nuevo valor de ENTERPRISE_SECRETS_MASTER_KEY>
ROTATION_NEXT_MFA_ENCRYPTION_KEY=<nuevo valor de MFA_ENCRYPTION_KEY>
```

Desde `perfect-flow-enterprise/backend` comprueba sin escrituras:

```powershell
npm.cmd run rotate:encryption -- --check
```

Detén todas las instancias de Enterprise antes de aplicar. No cambies las claves originales ni borres los valores provisionales.

```powershell
npm.cmd run rotate:encryption -- --apply
```

El comando migra los secretos de Backoffice, las URI y claves de los despliegues, los autenticadores registrados y las vinculaciones pendientes, dentro de una transacción MongoDB. Comprueba los valores cifrados con las claves nuevas sin imprimirlos. Solo después de recibir «Migración verificada» sustituye las dos variables originales por los valores provisionales, elimina las variables `ROTATION_NEXT_*` y reinicia Enterprise. Si se interrumpe la operación, conserva las cuatro variables: la migración puede verificarse y repetirse antes de activar el cambio.

La migración no modifica las cuentas, los códigos de los autenticadores, los hashes de reportes ni las operaciones comerciales.
