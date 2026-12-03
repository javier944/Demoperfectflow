# Perfect Flow · Flujo único de instalación y pruebas

## 1. Arquitectura

Enterprise administra centralmente las empresas y sus despliegues. Cada cliente tiene una API y Backoffice propios, sus bases de datos y credenciales independientes. Landing es un proyecto corporativo independiente. Demo no tiene una base propia: consume exclusivamente la API del cliente 1 y se aprovisiona desde su apartado separado.

No compartas una API dedicada, una base operativa ni una API Key entre dos clientes.

## 2. MongoDB Atlas

Crea los usuarios en **Database & Network Access → Database Users → Add New Database User**. Aplica únicamente el rol de la base indicada.

| Proyecto / uso | Base de datos sugerida | Usuario sugerido | Rol |
|---|---|---|---|
| Enterprise | perfectflow_enterprise | perfectflow_enterprise_rw | readWrite |
| Landing | perfectflow_landing | perfectflow_landing_rw | readWrite |
| Reportes de Landing en Enterprise | perfectflow_landing | perfectflow_landing_ro | read |
| API del comercio | perfectflow | perfectflow_api_rw | readWrite |
| Reportes de la API | perfectflow | perfectflow_backoffice_ro | read |
| Backoffice del comercio | perfectflow_backoffice | perfectflow_backoffice_rw | readWrite |

Cada cliente crea sus propios usuarios operativos, aunque los nombres de las bases sean iguales en clústeres distintos. Si los clientes comparten un clúster, usa nombres de bases diferentes. API y Backoffice de un cliente usan el mismo clúster con dos bases. Enterprise conserva la URI de solo lectura en el registro individual del comercio; no necesita una variable MongoDB por cliente.

Copia las URI de Drivers con la base explícita. No compartas la contraseña ni coloques credenciales reales en Postman exportado.

## 3. Iniciar los productos corporativos

Desde la carpeta proyectos, abre una terminal para cada servicio. Utiliza npm.cmd en PowerShell.

1. Enterprise backend: conserva ENTERPRISE_MONGO_URI y LANDING_READONLY_MONGO_URI y ejecuta:
   ```powershell
   cd perfect-flow-enterprise/backend
   npm.cmd run create:admin
   npm.cmd run dev
   ```

   El primer comando genera las claves corporativas faltantes, crea el administrador inicial y prepara el .env de Enterprise. Opcionalmente puede generar la configuración independiente de Landing: si se emite landing.env en Enterprise/backend, colócalo como .env del backend Landing en Demoperfectflow sin sustituir credenciales vigentes. Selecciona development en local. Una segunda ejecución conserva el administrador y las claves existentes.

2. Enterprise frontend, desde perfect-flow-enterprise/frontend:
   ```powershell
   npm.cmd run dev
   ```
   Abre http://localhost:8090. Inicia sesión y configura MFA.

3. Landing backend, en la copia independiente Demoperfectflow/proyectos/landingPerfectFlow/backend (no está en proyectos del cliente 2):
   ```powershell
   npm.cmd run dev
   ```
   Su API local es http://127.0.0.1:3001. Si vas a abrir el sitio compilado, compila primero landingPerfectFlow/frontend con npm.cmd run build. También puedes ejecutar npm.cmd run dev en su frontend para desarrollar en el puerto 8080.

Landing administra su propio sitio y portal, no la instalación de los clientes.

## 4. Registrar y aprovisionar un cliente normal (por ejemplo, cliente 2)

En Enterprise:

1. Administración → Empresas → registra clientId, razón social y correo del comercio.
2. Administración → Aprovisionamiento → consulta el clientId.
3. Completa las direcciones privadas/públicas de API y Backoffice y las tres URI MongoDB del cliente:
   - MONGO_URI: lectura y escritura de su API.
   - PERFECT_FLOW_READONLY_MONGO_URI: solo lectura de la misma base operativa.
   - BACKOFFICE_MONGO_URI: lectura y escritura en la base independiente de Backoffice.
4. Configura Verificamex con los datos emitidos por el proveedor. En local puedes dejar vacía VERIFICAMEX_WEBHOOK_URL y conservar la clave de firma. En producción usa la URL HTTPS pública de la API seguida de /webhooks/verificamex y su firma.
5. Pulsa **Generar instalación**. Descarga perfect-flow-api-CLIENTE.env y colócalo como perfect-flow-api/.env en la instalación de ese comercio.
6. Inicia la API desde su carpeta con npm.cmd run dev.
7. Regresa a Enterprise y pulsa **Comprobar y activar instalación**. Solo después de que la API y la URI de reportes hayan sido verificadas, Enterprise emite las claves de Backoffice y de integración.
8. Descarga los archivos, renómbralos .env y colócalos en:
   - perfect-flow-backoffice/backend/.env
   - perfect-flow-backoffice/frontend/.env
   - client-integration: configuración del integrador externo del cliente; no corresponde al Demo.
9. Inicia Backoffice backend y frontend con npm.cmd run dev en sus carpetas respectivas.
10. En Enterprise → Aprovisionamiento → mismo cliente → Superadmin del Backoffice, consulta el estado y crea el superadmin. Abre Backoffice e inicia sesión. Comprueba módulos, límites, procesadores y reportes.

La API del cliente 2 está prevista en el puerto 4000; Backoffice en 4001 y su frontend en 8081.

## 5. Configurar Demo (únicamente cliente 1)

Este flujo es independiente del cliente 2:

1. Registra el cliente 1 en Empresas y aprovisiona su API siguiendo el paso 4. Usa bases independientes y una instalación de API distinta. Si ambos clientes funcionan al mismo tiempo en local, una opción es API cliente 1 en 4100 y API cliente 2 en 4000. Si el cliente 1 requiere Backoffice, puede usar 4101 y su frontend 8083.
2. En Enterprise → Administración → **Demo**, se consulta automáticamente el cliente 1. No se solicita otro clientId. Introduce las URLs de su API y del Demo.
3. Si el cliente 1 ya cuenta con una API Key, utiliza esa clave vigente; si necesitas sustituirla, selecciona rotar y confirma. El cliente 2 nunca se modifica.
4. Pulsa Generar archivos de Demo. Descarga:
   - client-demo-backend-1.env → Demo/client-demo-backend/.env.
   - client-demo-frontend-1.env → Demo/client-demo-frontend/.env.
   - demo-api-config-1.env → agrega sus variables al .env de la API del cliente 1. No sustituyas las URI ni los secretos existentes.
5. Reinicia exclusivamente la API del cliente 1. Inicia Demo backend y frontend con npm.cmd run dev desde sus carpetas.
6. En Landing solicita acceso al portal si aún no tienes cuenta. En Enterprise → Acceso documentación, aprueba la cuenta.
7. Abre http://localhost:5501 e inicia sesión con la cuenta aprobada del portal. Demo queda restringido al cliente 1.

No uses la API Key del cliente 2 en Demo. El backend de Demo no inicia con otro clientId. El reinicio permanece limitado a los usuarios de demostración registrados, sin borrar operaciones reales.

## 6. Postman: una sola colección

Importa estos dos archivos dentro de Postman:

- postman/Perfect_Flow.postman_collection.json: todos los proyectos, agrupados en cinco carpetas.
- postman/Perfect_Flow_Local.postman_environment.json: entorno local y variables de conexión.

Selecciona **Perfect Flow - Local**. Configura las credenciales emitidas por Enterprise en las variables vacías. La colección incluye método, URL, headers y cuerpo JSON para cada escritura; las consultas GET no necesitan cuerpo.

Orden recomendado:

1. Enterprise: login, MFA y consulta de sesión; alta de Empresas y aprovisionamiento.
2. Perfect Flow API: salud y capacidades; pruebas de las operaciones del comercio seleccionado.
3. Backoffice: login, MFA, consultas y reportes.
4. Landing: alta y aprobación de acceso al portal.
5. Demo: login del portal, sesión y operaciones de demostración. Las rutas directas de Demo de Perfect Flow API usan demoApiUrl, demoClientId y demoClient1ApiKey separados de la API del cliente 2.

Para crear una instalación por API, usa las solicitudes **Preparar instalación completa**, **Comprobar/guardar despliegue** y **Completar paquete de instalación**, instalando y arrancando la API entre la primera y segunda. Puedes hacerlo desde la pantalla de Enterprise sin introducir manualmente los headers.

Los webhooks de Verificamex requieren un cuerpo y firma válidos del proveedor. No ejecutes toda la colección en bloque contra producción: incluye operaciones de escritura y conciliación.

## 7. Producción

Usa la misma versión del código y las mismas variables, con URLs HTTPS reales y las Config Vars separadas de cada aplicación Heroku. El puerto de cada backend lo proporciona el hosting. Crea los archivos con el entorno apropiado. No pongas secretos del backend en Webpack o en los archivos del navegador.

Para la rotación de claves corporativas de cifrado y MFA consulta perfect-flow-enterprise/CREDENCIALES.md.

## Identidad, RFC, retiros y expediente PLD

Consulta [el flujo de identidad y expediente PLD](EXPEDIENTE_PLD.md): corrección fiscal, señales opcionales de dispositivo e IP, reglas, verificación INE y expediente.

## 8. Cliente 1 — clúster Atlas exclusivo de Demo

El comercio corporativo 1 tiene razón social Perfect Flow Demo. Su instalación no sustituye la del cliente 2. El clúster **perfectflow-demo** (`perfectflow-demo.lnhocnh.mongodb.net`) se ha informado activo en Atlas, separado del operativo. Las dos bases y sus usuarios son:

| Variable | Base | Usuario | Rol |
|---|---|---|---|
| MONGO_URI | perfectflow | perfectflow_demo_api_rw | readWrite |
| PERFECT_FLOW_READONLY_MONGO_URI | perfectflow | perfectflow_demo_backoffice_ro | read |
| BACKOFFICE_MONGO_URI | perfectflow_backoffice | perfectflow_demo_backoffice_rw | readWrite |

Los usuarios se han creado en Atlas con alcance individual de base. Coloca las URI del clúster Demo al aprovisionar el cliente 1 en Enterprise. Cada instalación conserva su propio archivo .env; no compartas credenciales ni uses archivos .env.client1 de la instalación del cliente 2. Comprueba la autorización de red del proyecto en Atlas.

### Arranque local de las instalaciones independientes

Desde la carpeta padre de proyectos y Demoperfectflow, abre una terminal PowerShell para cada servicio. En cada carpeta ejecuta `npm.cmd run dev`.

| Instalación | Carpeta | Puerto |
|---|---|---|
| Corporativo | proyectos/perfect-flow-enterprise/backend | 4010 |
| Corporativo | proyectos/perfect-flow-enterprise/frontend | 8090 |
| Cliente 2 | proyectos/perfect-flow-api | 4000 |
| Cliente 2 (cuando se use) | proyectos/perfect-flow-backoffice/backend | 4001 |
| Cliente 2 (cuando se use) | proyectos/perfect-flow-backoffice/frontend | 8081 |
| Cliente 1 | Demoperfectflow/proyectos/perfect-flow-api | 4100 |
| Cliente 1 | Demoperfectflow/proyectos/perfect-flow-backoffice/backend | 4101 |
| Cliente 1 | Demoperfectflow/proyectos/perfect-flow-backoffice/frontend | 8083 |
| Demo | Demoperfectflow/proyectos/Demo/client-demo-backend | 3000 |
| Demo | Demoperfectflow/proyectos/Demo/client-demo-frontend | 5501 |
| Landing | Demoperfectflow/proyectos/landingPerfectFlow/backend | 3001 |
| Landing | Demoperfectflow/proyectos/landingPerfectFlow/frontend | 8080 |

Enterprise se ejecuta una sola vez desde proyectos. Demo utiliza PERFECT_FLOW_CLIENT_ID=1 y PERFECT_FLOW_API_URL=http://127.0.0.1:4100; su API key se emite desde Enterprise. Backoffice del cliente 2 sólo se inicia cuando se necesita.

La sesión de retiro conserva la cuenta y la identidad. Si el jugador rechaza su RFC, se valida ante SAT. Si el servicio fiscal falla técnicamente, se conserva el pendiente y se consulta en el siguiente retiro (sin botón de reintento). Se mantienen la titularidad bancaria y las demás reglas. Si requiere PLD, se completa INE, domicilio y los datos y declaraciones pendientes dentro de la misma sesión; después el jugador puede continuar el retiro. En Backoffice se consultan clientes verificados y no verificados, documentos y estado fiscal. Demo muestra fechas DD/MM/AAAA; los campos de fecha sin hora se envían como AAAA-MM-DD conforme al contrato de la API. Las pruebas simuladas no equivalen a validaciones reales.

### Confirmación y cierre de sesiones en el Demo

- Un depósito queda registrado únicamente cuando `POST /api/v1/deposits` devuelve `status: recorded`. Tanto con `confirmedData: true` como con `false`, la confirmación al jugador es «El depósito se registró correctamente». El estado de la cuenta y la validación bancaria se conservan aparte; si quedan pendientes, la referencia sigue disponible en Seguimiento. No se vuelve a enviar el depósito por cerrar una ventana.
- «Verificar cuenta» inicia una nueva sesión desde el Demo solo para el cliente con identidad confirmada por Perfect Flow. Una consulta de seguimiento con referencia explícita obtiene el resultado de esa operación, sin iniciar una nueva validación. El backend del Demo revalida este estado antes de abrir una sesión nueva; el contrato publicado de la API de integradores se conserva.
- El Laboratorio concentra la política vigente, casos individuales, lote y apertura del cajero en «Pruebas de riesgo». La configuración y autorización de riesgo se mantienen en Backoffice.
- El comercio conserva el resultado consultando `GET /api/v1/accounts/verification-session/:sessionId` o `GET /api/v1/withdrawals/session/:sessionId` antes de cerrar la sesión. El primero devuelve estado, referencia, elegibilidad y coincidencia bancaria; el segundo devuelve autorización, datos de la cuenta cuando corresponde y estado financiero. El cierre con `POST .../:sessionId/close` confirma `SESSION_CLOSED`, no representa un pago ni sustituye la consulta del resultado. No se envían datos bancarios sensibles mediante eventos del navegador ni por un webhook de cierre. El seguimiento de una validación iniciada y la conciliación permanecen disponibles por los canales autorizados.

Para Postman, importa la colección única y ambos entornos; elige Perfect Flow - Cliente 1 Demo antes de probar las rutas directas de API y Backoffice del cliente 1. Completa las credenciales privadas correspondientes al cliente 1.

## Direcciones automaticas por comercio

Enterprise conserva los destinos registrados y sugiere los disponibles al consultar el comercio en Empresas. Cliente 1 usa inicialmente API 4100, Backoffice backend 4101 y frontend 8083; cliente 2 conserva 4000, 4001 y 8081. Los siguientes comercios obtienen puertos diferentes. La sugerencia se basa en los despliegues registrados y los servicios corporativos, no en todos los procesos del sistema operativo. Si otro administrador registra primero el mismo destino, vuelve a consultar con **Actualizar direcciones disponibles** antes de generar la instalacion. Las direcciones se reservan al registrar el despliegue, no al consultar la sugerencia.

En produccion utiliza dominios HTTPS reales: es posible repetir el puerto 443 en diferentes dominios, no la misma URL entre comercios. Cada cliente conserva sus propias dos bases MongoDB y usuarios. Enterprise rechaza conflictos de direcciones o bases antes de generar claves y comprueba nuevamente al activar.

Postman: `GET {{enterpriseUrl}}/api/companies/{{clientId}}/deployment/suggestions`, header `Authorization: Bearer {{enterpriseToken}}`, sin body. La solicitud actualiza las variables de direcciones del entorno seleccionado. Para el cliente 1 selecciona el entorno Demo; luego continua con Preparar instalacion completa y Comprobar y registrar despliegue.

## PLD en el cajero del Demo

En Backoffice del cliente, configura Identificacion y expediente PLD: primer retiro y monto acumulado 0 como valores iniciales. El comercio crea el retiro y abre la URL de Perfect Flow API. Dentro del mismo portal el jugador selecciona la cuenta, confirma RFC y, si corresponde, completa INE/prueba de vida, perfil y declaraciones antes de autorizar. La API conserva importe, sesion y evidencia. Solo se requiere PLD_IDENTITY_ENABLED=true y las credenciales de Verificamex ya aprovisionadas. Consulta EXPEDIENTE_PLD.md.

## Activar o desactivar PLD y consultar su facturacion

En Backoffice > Reglas de riesgo > Identificacion y expediente PLD, guarda el interruptor y los umbrales. El portal de Perfect Flow API solicita INE al requerirse, sin formularios duplicados en el Demo. Consulta PLD > Expedientes para ver el historial de validaciones; Notificaciones muestra las alertas de identidad. En Enterprise > Empresas > Procesadores y tarifas configura la tarifa USD del concepto Validacion de identidad PLD (`pld_identity_verification`), independiente del KYC externo. Importa nuevamente la coleccion Postman para consultar el reporte de identidad y guardar la politica actualizada.

## Pruebas de esta versión

Consulta [los resultados completos de pruebas](RESULTADOS_PRUEBAS.md), con HTTP, MongoDB temporal, compilación y comprobaciones de interfaz.

### Facturación de la consulta fiscal SAT

El sexto concepto comercial es `fiscal_rfc_validation`, independiente de `rfc_calculation` e identidad PLD. Al recibir datos fiscales válidos como respuesta del proveedor, se registra un evento por consulta (también si el RFC resulta inválido), en la misma transacción que la evidencia. Fallos técnicos, reintentos de la misma sesión y reutilización de evidencia no generan otro cargo. Enterprise > Empresas > Procesadores y tarifas permite configurar su precio de venta en USD por comercio; no se aplica una tarifa por defecto ni se cobran consultas históricas retroactivamente.

### Controles PLD en Backoffice

En Reglas de riesgo, el botón Activar PLD / Desactivar PLD modifica el borrador de la política del comercio, junto con el número de retiro y monto acumulado; guarda con el botón de la política. Los filtros Todos los clientes, Clientes verificados y Clientes no verificados están dentro de la tarjeta Identificación y expediente PLD, debajo de los parámetros, únicamente cuando PLD está activado en la política guardada; seleccionar un cliente abre su expediente en Expedientes PLD. El expediente y su reporte conservan su pantalla independiente. Los administradores y superadministradores pueden editar; los auditores pueden consultar.

### Continuar al retiro desde el seguimiento del depósito

En Demo, cuando Perfect Flow confirma que el depósito está registrado y la validación bancaria tiene estado verified, se muestra Continuar al retiro. Abre el formulario Retirar del cajero; la sesión se crea únicamente al elegir método e importe y enviar la solicitud. Ver validación en una sesión conserva la consulta bancaria asociada. Los estados pendientes, fallidos o sujetos a conciliación no muestran el acceso directo al retiro.

## Proveedores por comercio — administración sencilla

En Enterprise, abre **Proveedores** y selecciona el comercio y su instalación. El catálogo indica qué conectores están integrados, qué capacidades tienen, qué servicios están configurados en esa instalación y cuáles están pendientes. «Configurado» se refiere exclusivamente a las comprobaciones locales; no prueba que una API externa esté disponible, que sus credenciales sean válidas remotamente ni que exista un contrato comercial. AWS y Adobe Sign aparecen como candidatos, no como adaptadores activos. No se realizan llamadas cobrables para mostrar el catálogo.

- **Verificación bancaria:** utiliza el administrador STP/Verificamex existente, con activación, prioridad, respaldo, intervalos, versión e historial. El servidor rechaza configuraciones nuevas que no cubren el principal o el respaldo habilitado con conectores configurados localmente. El respaldo solo se ejecuta cuando hay certeza de que no se envió la operación anterior; ante un resultado incierto se concilia la misma referencia, no se genera otro cobro.
- **STP en producción:** el conector instalado conserva direcciones de pruebas. Enterprise advierte esta limitación y la API no permite guardar una nueva política con STP habilitado en producción hasta incorporar las direcciones oficiales. También se bloquea el envío de nuevas órdenes STP en producción; las consultas y conciliaciones de órdenes existentes se conservan. No se redirigen operaciones inciertas a otro proveedor.
- **Identidad PLD y consulta fiscal:** continúan usando Verificamex. El paquete de identificación se conserva completo, incluidos los controles de identidad, la evidencia y las reglas del comercio; no se pueden seleccionar capacidades que aún no ejecuta el sistema.
- **Expedientes:** almacenamiento GridFS cifrado en la instalación del comercio. Candidatos de almacenamiento externo requieren un adaptador probado y condiciones de evidencia y retención equivalentes antes de activarse.
- **Costos internos:** artículo separado del precio de venta. En Enterprise un administrador puede declarar tarifas USD por proveedor/servicio, versionadas desde su vigencia. El reporte distingue costo estimado, cero declarado, tarifa ausente, operaciones inciertas y cobertura de fuentes. Un costo estimado no equivale a una factura real del proveedor ni modifica cargos al comercio. Auditor consulta; otros roles no ven costos internos.
- **Independencia:** la política bancaria continúa guardada en cada API del comercio. Enterprise no participa en el flujo en tiempo real. No compartir credenciales o bases; la configuración de proveedor se conserva por instalación. Las API públicas y el contrato del casino se mantienen sin cambios.

Rutas adicionales importables en Postman: `GET /api/provider-services?clientId=...` (Enterprise), `GET /internal/backoffice/provider-services` (API interna), `GET /api/provider-costs?clientId=...&startDate=AAAA-MM-DD&endDate=AAAA-MM-DD` y `PUT /api/provider-costs` (Enterprise). Las rutas anteriores de `validation-providers`, historial e incidencias siguen vigentes. Usa el entorno del comercio y sus credenciales autorizadas. Los costos y ejemplos de Postman deben validarse con el contrato comercial antes de usarse en producción.
