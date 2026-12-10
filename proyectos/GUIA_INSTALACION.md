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

En Enterprise, abre **Proveedores** y selecciona el comercio y su instalación. El catálogo indica qué conectores están integrados, qué capacidades tienen, qué servicios están configurados en esa instalación y cuáles están pendientes. «Configurado» se refiere exclusivamente a las comprobaciones locales; no prueba que una API externa esté disponible, que sus credenciales sean válidas remotamente ni que exista un contrato comercial. AWS integra adaptadores backend y el componente oficial Face Liveness del portal. Está disponible para prueba manual sólo en el despliegue Demo habilitado; aún no se acredita una captura biométrica real completa. Adobe Sign sigue como candidato. Ohio admite OCR y comparación de rostro, pero no Face Liveness. No se realizan llamadas cobrables para mostrar el catálogo.

- **Verificación bancaria:** utiliza el administrador STP/Verificamex existente, con activación, prioridad, respaldo, intervalos, versión e historial. El servidor rechaza configuraciones nuevas que no cubren el principal o el respaldo habilitado con conectores configurados localmente. El respaldo solo se ejecuta cuando hay certeza de que no se envió la operación anterior; ante un resultado incierto se concilia la misma referencia, no se genera otro cobro.
- **STP en producción:** el conector instalado conserva direcciones de pruebas. Enterprise advierte esta limitación y la API no permite guardar una nueva política con STP habilitado en producción hasta incorporar las direcciones oficiales. También se bloquea el envío de nuevas órdenes STP en producción; las consultas y conciliaciones de órdenes existentes se conservan. No se redirigen operaciones inciertas a otro proveedor.
- **Identidad PLD y consulta fiscal:** continúan usando Verificamex. La configuración local AWS requiere un rol exclusivo, autorización explícita de captura y evidencia cifrada, y no sustituye las consultas oficiales. Las sesiones históricas AWS se consultan sin repetir documentos ni iniciar otro cargo. Una biometría favorable sin controles oficiales INE/CURP queda pendiente de revisión y las capturas de auditoría no se presentan como un video.
- **Expedientes:** almacenamiento GridFS cifrado en la instalación del comercio. Candidatos de almacenamiento externo requieren un adaptador probado y condiciones de evidencia y retención equivalentes antes de activarse.
- **Facturación:** se conservan los seis eventos comerciales y el séptimo `pld_identity_verification_aws` para futuros resultados AWS o híbridos, con tarifa independiente explícita. Los registros contradictorios de ambos conceptos PLD para la misma sesión requieren conciliación antes de cerrar, sin modificar cierres previos. El módulo legado y `/api/provider-costs` siguen retirados. La nueva consulta interna vive exclusivamente en Facturación, con tarifas versionadas y las rutas `/api/billing/provider-costs` y `/api/billing/provider-rates`.
- **Independencia:** la política bancaria continúa guardada en cada API del comercio. Enterprise no participa en el flujo en tiempo real. No compartir credenciales o bases; la configuración de proveedor se conserva por instalación. Las API públicas y el contrato del casino se mantienen sin cambios.

Rutas adicionales importables en Postman: `GET /api/provider-services?clientId=...` (Enterprise), `GET /internal/backoffice/provider-services` (API interna), `GET /api/identity-providers?clientId=...`, `GET /api/identity-providers/history?clientId=...` y `PUT /api/identity-providers?clientId=...` (Enterprise), `GET/PUT /internal/backoffice/identity-providers?clientId=...` y su historial (API interna). La consulta GET de Identidad PLD devuelve `data.pldEnabled`, efectivo según la política del comercio y `PLD_IDENTITY_ENABLED=true`; si está desactivado, la configuración se conserva sólo para lectura y PUT responde `403 PLD_CONFIGURATION_DISABLED`. El historial, configuración bancaria y servicios independientes permanecen disponibles. Las rutas anteriores de `validation-providers`, historial e incidencias siguen vigentes. Usa el entorno del comercio y sus credenciales autorizadas. Los costos y ejemplos de Postman deben validarse con el contrato comercial antes de usarse en producción.

### Navegación y credenciales AWS de desarrollo (03/12/2026)

Selecciona el comercio y utiliza las pestañas Catálogo, Identidad PLD, Configuración bancaria e Historial. Los diagnósticos de configuración son locales y nunca acreditan conectividad remota. Para las pruebas con una cuenta autorizada, usar un perfil AWS CLI temporal (por ejemplo `perfectflow`) en lugar de guardar claves permanentes en `.env`. Nunca publicar las credenciales del backend en el navegador. AWS_REGION coincide con la región autorizada. Face Liveness requiere región compatible y la integración del cliente oficial; no crear recursos fuera de región. La ruta `POST /withdrawal-api/:sessionId/pld/session/:identitySessionId/aws-credentials` recibe `{}` y emite una sola autorización efímera; `POST /withdrawal-api/:sessionId/pld/session/:identitySessionId/aws-complete` recibe `{frontImage:{mimeType,base64},backImage:{mimeType,base64}}`. Los contratos se prueban con fixtures sintéticos; una prueba biométrica real requiere consentimiento y comprobar el flujo.

Comprobación del 03/12/2026: perfil `perfectflow` autorizado, plan Free activo en Ohio. CompareFaces y DetectText respondieron HTTP 200 con datos ficticios; Textract figura sólo en el plan Paid de la nueva experiencia de AWS y Face Liveness no está disponible en Ohio. DetectText es una alternativa por estudiar para OCR, no sustituye validación oficial ni acredita un expediente PLD. No cambiar el plan ni la región sin decisión del propietario. Ejecutar las aplicaciones locales desde una terminal que tenga `AWS_PROFILE=perfectflow` únicamente cuando corresponda al entorno de desarrollo; las credenciales temporales se renuevan independientemente del archivo `.env`.

### Proveedores por servicio y costo interno — 03/12/2026

En Enterprise → Proveedores → Identidad PLD, el comercio tiene un borrador de asignación por capacidad: OCR frente (`ine_ocr_front`), OCR reverso (`ine_ocr_back`), rostro (`face_comparison`), prueba de vida (`face_liveness`), Lista Nominal (`ine_nominal`) y CURP RENAPO (`curp_renapo`). Se selecciona `aws`, `verificamex` o `none` por control. El proveedor principal preselecciona la configuración compatible; se muestran consecuencias antes de guardar. Verificamex V3 es un paquete integral, no seis llamadas separadas: la asignación operativa debe cubrir los seis controles. La ruta híbrida implementada en adaptadores requiere los cuatro controles AWS y los dos oficiales Verificamex; no admite mezcla de etapas arbitraria. No se pueden activar asignaciones incompletas ni no ejecutables. AWS guarda evidencia de imágenes y fotogramas, no video completo. La captura guiada existe y Virginia está autorizada; se habilitó únicamente para prueba manual de Demo. Desactivar respaldo es una advertencia; para AWS → Verificamex el respaldo integral requiere certeza de no envío. Verificamex → AWS solo no reemplaza las verificaciones oficiales. No hay cambios a los retiros históricos ni a la política de riesgo PLD del comercio.

La política conserva `serviceAssignments`, `primaryProvider`, `officialComplement` y `fallbackEnabled` en el contrato de proveedor de identidad. La configuración antigua se interpreta conforme al modo implementado; los nuevos cambios usan su versión, motivo y actor. Las nuevas sesiones conservan la configuración aplicable al iniciar; no cambiar decisiones ya tomadas por modificar el borrador.

En **Enterprise → Facturación**, los administradores/auditores pueden consultar los costos internos por comercio y período junto con proveedor y servicio realmente ejecutado. Sólo administrador declara una tarifa interna USD por proveedor/capacidad, con hasta seis decimales y versión. La tarifa es aplicable desde su registro; no retroactiva. Las cifras de referencia pública son sugerencias, no se guardan automáticamente ni equivalen a un cargo contractual. RFC calculado internamente y gestión de retiro tienen costo externo cero, no costo operativo cero. Un intento no enviado no equivale a validación cobrable; respuesta incierta, tarifa ausente o falta de evidencia se distingue de costo cero. El precio de venta del cliente, eventos comerciales y cierres previamente emitidos se conservan. No exponer costos internos de Perfect Flow a Backoffice del comercio.

Rutas: `GET /api/billing/provider-costs?clientId=...&startDate=AAAA-MM-DD&endDate=AAAA-MM-DD&page=1&limit=30`, `PUT /api/billing/provider-rates` (admin). El body de tarifa incluye `clientId`, `provider`, `service`, `unitCostUsd`, `active`, `expectedVersion` y `reason`. Las rutas anteriores de identidad conservan su método y URL e incorporan `serviceAssignments` al PUT. Usar las colecciones importables actualizadas, sin publicar valores privados.

Región: el propietario completó la activación avanzada el 03/12/2026 y actualizó la política regional de AWS Organizations para permitir las acciones específicas de Textract y Rekognition en Virginia (`us-east-1`). ListAdapters y ListCollections responden correctamente; el perfil temporal local `perfectflow` y los dos .env de desarrollo usan AWS_REGION=us-east-1, AWS_REKOGNITION_LIVENESS_REGION=us-east-1 y AWS_PROFILE=perfectflow. No se cambiaron secretos ni URI. OCR y CompareFaces respondieron HTTP 200 con datos sintéticos; Face Liveness creó una sesión y reportó CREATED, sin captura. La creación de sesión no acredita prueba de vida. Desde 04/12/2026 ya se integró el cliente oficial con autorización temporal controlada; la primera captura real completa se mantiene pendiente. En producción, cada despliegue deberá usar sus propias credenciales de ejecución, no el perfil local.

Las sesiones de identidad con un intento observado sin evento comercial conciliado aparecen por separado con costo desconocido, nunca cero presunto y sin atribuir una ejecución no confirmada. Los intentos bancarios sin evento conciliado se muestran por separado, y las referencias sin tarifa contractual figuran como no estimables.

### Captura AWS Face Liveness y aprovisionamiento — 04/12/2026

La captura se mantiene dentro de la misma sesión de retiro de Perfect Flow API. Preparar frente y reverso de la INE y aceptar el aviso de procesamiento en Virginia y fotosensibilidad. El navegador monta únicamente el componente oficial FaceLivenessDetectorCore compilado con Webpack. Perfect Flow API crea una sesión efímera AWS (vigencia aproximada 3 minutos) y entrega una sola autorización STS para transmitir. No se entrega la credencial del backend, no se escribe en almacenamiento del navegador/MongoDB, ni se registran secretos. AWS devuelve el resultado, una imagen de referencia y fotogramas de auditoría; no entrega el video completo. Si un comercio exige video completo, mantén Verificamex integral. No se repite una prueba automáticamente ni se sustituye un rechazo biométrico.

Cada instalación local tiene un rol de transmisión distinto en AWS, permitido únicamente para rekognition:StartFaceLivenessSession en us-east-1. El backend conserva sus credenciales de ejecución separadas; producción necesita un rol AWS de ejecución autorizado propio para asumir su rol de transmisión y no debe usar el perfil local. No habilitar roles guest ni compartir credenciales.

Variables API por instalación:
- AWS_REGION=us-east-1
- AWS_REKOGNITION_LIVENESS_REGION=us-east-1
- AWS_PROFILE=perfectflow (desarrollo local mediante aws login)
- AWS_LIVENESS_STREAM_ROLE_ARN (ARN del rol de transmisión exclusivo de ese comercio)
- AWS_LIVENESS_CAPTURE_ENABLED: true sólo para prueba manual de Demo local; false en cliente 2 y en todos los .env generados por Enterprise hasta validación.
- PLD_EVIDENCE_KEY: clave de cifrado existente, válida, no rotarla sin proceso de recuperación de evidencia.

En Enterprise → Empresas → aprovisionamiento instala los parámetros AWS no secretos por comercio y entorno; el perfil sólo se permite en desarrollo. El generador conserva el ARN/perfil si no se sustituyen explícitamente y no crea ni exporta claves AWS. En Proveedores → Identidad PLD, seleccionar comercio 1 y revisar cobertura; el cambio a híbrido es explícito, requiere guardar con motivo. Antes de cambiar una instalación que atiende jugadores reales, confirmar la prueba de cámara, almacenamiento de evidencia, consentimiento, políticas de privacidad y uso de datos de AWS. Las pruebas automáticas no se presentan como biometría real.

Contratos de Identity PLD: POST /withdrawal-api/:sessionId/pld/session crea la preparación con consentimiento; POST /withdrawal-api/:sessionId/pld/session/:identitySessionId/aws-credentials con {} emite autorización temporal única; POST .../aws-complete con imágenes frente y reverso verifica el resultado desde el servidor. Ante caducidad o resultado incierto se consulta estado y no se repite proveedor automáticamente. Facturación separa pasos realmente observados de intentos no conciliados y conserva precios de venta.

Decisión del propietario 04/12/2026: el flujo híbrido conservará las imágenes de referencia y auditoría AWS, sin repetir la prueba de vida ni comprar una segunda validación de Verificamex para video. El expediente identifica la ausencia de video completo.

### Tarifario y costos internos — Facturación

En Enterprise → Facturación, selecciona el comercio y el período y pulsa Consultar costos internos. Se separan tres conceptos: el tarifario unitario de referencia (siempre visible tras consultar, incluso sin consumo), las tarifas internas que administra Perfect Flow por comercio y entorno, y el consumo observado del período. No confundir precio público sugerido con cargo conciliado del proveedor; tampoco confundir ausencia de operaciones con un servicio de costo cero. Consulta un rango más amplio cuando el día no tenga operaciones. Las tarjetas por evento distinguen proveedor y combinación de servicios, sin duplicar el paquete integral de identidad.

El catálogo público se basa en las referencias del 03/12/2026 y conversión histórica de $19.6127 MXN/USD, no un tipo cambiario en vivo: Verificamex, escalón base $0.8925 MXN por token, antes de IVA y descuentos (https://verificamex.com/precios/verificacion-identidad); AWS tarifas públicas por página/comparación/prueba de vida (https://aws.amazon.com/textract/pricing/ y https://aws.amazon.com/rekognition/pricing/). El precio STP depende de su contrato y no tiene sugerencia inventada. El administrador puede usar una referencia individual o aplicar las referencias que aún no tienen tarifa, con motivo y confirmación. Las tarifas existentes, incluso inactivas, se conservan y las nuevas versiones aplican desde su vigencia; los precios de venta y cierres no se modifican. Sólo admin/auditor consultan este módulo, sólo admin registra tarifas. No existe acceso del casino a nuestros costos internos.

API Enterprise: GET /api/billing/provider-costs; PUT /api/billing/provider-rates; POST /api/billing/provider-rates/apply-references con {clientId, reason}. No ejecutar la última operación automáticamente junto con colecciones de pruebas.

El consumo histórico sin una tarifa registrada puede mostrar una estimación por referencias públicas sólo cuando existe evidencia de la operación y su precio de referencia. Esta cifra orientativa no se utiliza para facturar, cambiar cierres o calcular un margen contractual; un resultado incierto o sin referencia permanece no estimable. La opción Consultar este mes amplía únicamente la consulta de costos internos.



## Servicios de identidad independientes (sin expediente PLD)

Estos servicios se contratan y habilitan por comercio y por despliegue desde Enterprise → Proveedores → Servicios independientes. No requieren activar el expediente PLD ni abrir una sesión de retiro; tampoco lo completan ni modifican el perfil bancario. Por defecto todos están desactivados.

1. Enterprise: consultar la política del comercio y verificar la disponibilidad local de cada proveedor. Para AWS OCR y comparación no se exige configurar la captura de prueba de vida. Para prueba de vida sí: región compatible, rol de streaming restringido y **AWS_LIVENESS_CAPTURE_ENABLED=true**. No utilizar las credenciales secretas dentro del navegador.
2. Seleccionar y habilitar únicamente los servicios contratados. Elegir proveedor principal y, cuando exista soporte, proveedor alternativo. El respaldo sólo actúa cuando se confirma que la solicitud principal no fue enviada; un rechazo, timeout incierto o resultado ambiguo no se reintenta por otro proveedor.
3. Guardar el cambio con motivo y versión. Revisar en Facturación USD las tarifas comerciales por evento y los costos internos por proveedor y servicio. Las tarifas de referencia no son cargos conciliados.
4. API: usar X-Client-Id y X-API-Key del comercio desde su backend. Cada ejecución POST requiere Idempotency-Key nueva para una operación nueva; conservar la misma referencia para recuperar un reintento sin cargos duplicados. No publicar credenciales ni datos biométricos en URLs o logs.
5. Demo (cliente 1): iniciar sesión, elegir jugador, abrir Cajero → Retirar y seleccionar la cuenta. La captura guiada se muestra en la misma sesión de Perfect Flow API únicamente si las reglas de retiro o PLD la exigen. No existe un panel de identidad separado en el Demo. La cámara requiere HTTPS (localhost funciona en local). Las APIs independientes siguen disponibles para integraciones autorizadas.
6. Comprobar el resultado y la referencia de operación. Los estados de operaciones inciertas se consultan sin crear una segunda solicitud. Verificar que se registró un solo evento comercial y el proveedor real. Las respuestas no acreditan la totalidad del expediente PLD.
7. Postman: importar `postman/Perfect_Flow.postman_collection.json` y el entorno por despliegue. Completar únicamente las variables necesarias en valores locales. Para cada llamada unitaria usar la carpeta «Identidad independiente» del proyecto correspondiente. Los formularios de imagen reciben JPEG/PNG de hasta 2 MiB por archivo. No ejecutar toda la colección contra servicios reales: las validaciones individuales pueden consumir tokens y generar eventos facturables.

### Servicios y eventos comerciales

| Servicio | Evento | Proveedores compatibles |
| --- | --- | --- |
| OCR frontal INE | identity_ocr_front | Amazon AWS / Verificamex |
| OCR reverso INE | identity_ocr_back | Amazon AWS / Verificamex |
| Comparación facial | identity_face_comparison | Amazon AWS / Verificamex |
| Prueba de vida independiente | identity_face_liveness | Amazon AWS (captura en vivo) |
| Lista Nominal INE | identity_ine_nominal | Verificamex |
| CURP RENAPO | identity_curp_renapo | Verificamex |
| Consulta de datos fiscales RFC personal | identity_fiscal_rfc_validation | Verificamex |

No se exige un INE para abrir la prueba de vida independiente; el usuario necesita una cámara y completar la interacción oficial del proveedor. La sesión integral PLD mantiene sus eventos existentes y no genera estos eventos unitarios adicionales. Los datos y resultados necesarios de los servicios independientes se guardan cifrados, separados del expediente; las imágenes de entrada a OCR/comparación no se conservan en claro. La verificación de vida guarda las imágenes de auditoría que entrega AWS; AWS no entrega video completo. No activar servicios para fines distintos de los contratados o sin autorización del titular.

Fuentes de contrato de Verificamex: [OCR frente](https://identity.docs.verificamex.com/ine-validation/frontal-ocr-ine/), [OCR reverso](https://identity.docs.verificamex.com/ine-validation/reverse-ocr-ine/), [comparación facial](https://identity.docs.verificamex.com/ine-validation/compare-face/), [Lista Nominal](https://identity.docs.verificamex.com/ine-validation/nominal-list-validation/), [CURP](https://identity.docs.verificamex.com/renapo/curp-validation/).

### Captura de identificación desde celular o computadora

Los portales de Perfect Flow permiten tomar la fotografía del frente y reverso del INE con visor vertical 3:4, sin recortar la imagen, o subir cada lado en JPG/PNG de hasta 2 MB. Ambas alternativas pasan por la misma preparación y revisión de legibilidad antes de enviar. El archivo original se conserva según los controles y límites existentes. La prueba de vida sigue exigiendo captura en vivo: no admite archivos, fotos ni videos guardados.

## Verificación adicional de identidad en retiros (independiente de PLD)

1. Enterprise → Proveedores → Servicios independientes: habilita para la empresa solamente los servicios contratados y configurados. Esto no activa por sí solo la verificación en retiros.
2. Backoffice → Reglas de riesgo → Verificación adicional de identidad en retiros: activa la regla y selecciona los controles. Por defecto está desactivada; al desactivar conserva configuración y evidencias. Los controles no dependen del interruptor general de análisis de riesgo ni del PLD.
3. OCR frontal es el mínimo para comparar nombre y datos del perfil/titular bancario. OCR reverso es necesario para Lista Nominal; comparación facial requiere prueba de vida. La prueba de vida y OCR solos no acreditan identidad oficial ni que el rostro pertenezca al documento.
4. Define el número de retiro (desde 1), monto acumulado, moneda de la política y vigencia de evidencia (días; 0 solicita una comprobación nueva por retiro). El criterio de monto 0 está deshabilitado. No se suman monedas distintas ni se interpretan importes desconocidos como cero. Se reutiliza sólo evidencia completa vigente y compatible con el titular, cuenta, configuración y controles actuales.
5. El jugador abre la sesión de retiro normal: cuenta elegible y confirmación fiscal cuando corresponde; PLD si lo exige su política; después comprobaciones adicionales pendientes. La captura guiada utiliza cámara en el propio portal, consentimiento, frente/reverso y prueba de vida AWS según configuración. La consulta del resultado no envía otro POST al proveedor. Las comprobaciones oficiales se ejecutan en servidor con los datos extraídos; el cliente no puede declarar resultados.
6. Se comprueba nombre, fecha de nacimiento, CURP cuando está registrada, consistencia RFC y titular bancario verificado. Si un dato requerido falta, no coincide o el resultado es incierto, se bloquea la autorización y, cuando se detecta una discrepancia en la ejecución, se crea una alerta «Identidad en retiro». La revisión de una alerta no autoriza el pago por sí sola.
7. Facturación: las llamadas adicionales observadas utilizan los eventos independientes existentes. El expediente PLD completo, con evidencia compatible y vigente, puede cubrir los controles sin otra ejecución ni cargo. No se registra un nuevo evento al consultar, reutilizar una comprobación o reintentar el mismo paso. Los costos externos estimados y venta comercial se consultan separados en Enterprise.

La API de sesión devuelve `scenario: "identity_check_required"` / `code: "WITHDRAWAL_IDENTITY_REQUIRED"` y `canWithdraw: false` hasta que se completen los controles. Autorización financiera sólo tras reevaluación en servidor, cuenta y RFC válidos y reglas de riesgo aplicables.


## Coincidencia de identidad por empresa

En Backoffice → Reglas de riesgo → Coincidencia de identidad, `identityMatchMode` admite:

- **Estricto:** una diferencia de escritura requiere revisión.
- **Equilibrado (predeterminado):** una errata menor se puede resolver si el servidor confirma identificadores completos personales coherentes, provenientes de fuentes independientes, y evidencia de la cuenta vigente. Un RFC calculado o declarado no sustituye una fuente externa.
- **Flexible:** conserva los mismos controles de autorización. En Equilibrado y Flexible, si faltan evidencias suficientes para una errata menor y la verificación adicional de identidad está habilitada, puede mostrar «Confirmar identidad para revisión» en la misma sesión; ejecuta sólo los servicios contratados/configurados. No se exige confirmar los datos previamente registrados antes de leer el INE, porque podrían contener una errata o dato fiscal incorrecto. El portal conserva la selección de la cuenta de revisión mediante verificationId y exige consentimiento documental. La recopilación de evidencia requiere revisión y no autoriza el retiro por sí sola. El modo Estricto no abre esta ruta de revisión guiada.

Ejemplos ficticios: GARCÍA / GARCIA normaliza la escritura; LOPE / LOPEZ es una diferencia que requiere comprobar evidencia; nombres incompatibles o identificadores externos contradictorios bloquean. No existe un porcentaje configurable para autorizar por similitud.

La comparación nominal V3.1 registra motivo y versión. Se conserva el nombre original del perfil y el del banco; no se reescribe KYC ni se crea una autorización manual artificial. La corrección que requiera validar una identidad se revisa por el comercio con su evidencia y controles autorizados. Si la evidencia original ya permite resolver la diferencia, no se ejecuta una nueva prueba de centavo. Las comprobaciones adicionales se facturan únicamente cuando se ejecutan y conservan la idempotencia del servicio.

**Caso práctico:** ISAS / ISLAS, con RFC únicamente calculado y evidencia bancaria válida, permanece en revisión. Puede continuar en el mismo retiro con los controles adicionales habilitados sin repetir el depósito ni iniciar otra comprobación bancaria. En el registro de cuenta confirmada POST /api/v1/accounts/verified, una evaluación guardada que requiere revisión devuelve HTTP 202, success: true, status: "review", code: "ACCOUNT_IDENTITY_REVIEW", canWithdraw: false y billable: false. Un rechazo real permanece HTTP 422. Al consultar el portal se muestra sólo la evaluación más reciente por cuenta y el motivo real de bloqueo.

## Demo local desde celular mediante HTTPS

Para el cliente 1 únicamente, conserva API y backend privados en los puertos internos. El frontend HTTPS del Demo sirve el acceso, los portales y sus recursos desde un único origen. En la instalación de ensayo del 04/12/2026, el origen es https://192.168.100.10:5551; cambia la IP cuando cambie la red. La dirección HTTP de escritorio localhost:5501 permanece disponible. En el API Demo, configura PERFECT_FLOW_PUBLIC_URL con ese origen HTTPS y añade ese origen a DEMO_PORTAL_EMBED_ORIGIN (separado por coma, conservando el escritorio). El proxy mantiene PERFECT_FLOW_PORTAL_BACKEND_URL=http://127.0.0.1:4100; no se cambia MongoDB ni el cliente 2. No desactives Secure, HttpOnly, CSP ni las comprobaciones de identidad.

Arranque de desarrollo (WebPack): en Demo/client-demo-frontend, con un certificado local vigente, SAN de la IP correcta y CA de confianza instalada solamente en los dispositivos de prueba, ejecuta npm.cmd run dev -- --host 192.168.100.10 --port 5551 --server-type https --server-options-key <ruta-server.key> --server-options-cert <ruta-server.crt> --no-open. Para conservar el HTTP de escritorio y redirigir accesos LAN, configura en su terminal DEMO_LOCAL_HTTPS_ORIGIN=https://192.168.100.10:5551 antes de npm.cmd run dev -- --host 0.0.0.0. Ésta es una opción de webpack exclusivamente para ensayo local; producción no la usa. Los GET LAN HTTP redirigen al origen fijo y el POST HTTP LAN responde 426 sin procesar credenciales.

El certificado temporal emitido el 04/12/2026 y su clave de servidor residen fuera del Git en %LOCALAPPDATA%\PerfectFlow\LocalTLS\20261204-141158; sólo el certificado CA público está en el escritorio. No copies ni compartas server.key. El certificado de servidor expira el 04/03/2027. La clave privada de la CA se eliminó después de firmarlo. Retira la confianza del certificado de desarrollo de los dispositivos cuando terminen las pruebas. No expongas los puertos por el router. Al volver a usar solamente HTTP localhost, restaura PERFECT_FLOW_PUBLIC_URL y DEMO_PORTAL_EMBED_ORIGIN según api-public-urls-original.txt en el directorio TLS y reinicia el API Demo.

## Indicador de comprobaciones de identidad durante el retiro

El portal muestra una sola animación visible y centrada en la tarjeta de identidad mientras espera respuesta. El estado devuelto por GET /withdrawal-api/:sessionId/identity-check/state incluye processing, reviewReason y serviceProgress, con serviceId, state y provider. El campo técnico provider conserva el conector observado de una operación persistida del mismo comercio, usuario y sesión. La interfaz del jugador usa sólo la marca Perfect Flow y estados comprensibles; no muestra el nombre comercial del conector. waiting = sin iniciar; processing = solicitud en curso; received = respuesta del proveedor recibida, no equivale a comprobación validada; completed = comprobación registrada; unavailable = resultado no confirmado. Un estado review no mantiene una carga automática ni solicita otro servicio. Durante procesamiento confirmado se consulta el mismo estado de forma acotada; no se vuelve a enviar la captura. Tras el límite de consultas se permite actualizar manualmente. El estado de revisión nunca reserva, autoriza ni factura un retiro. Si se completaron todas las comprobaciones de un caso destinado a revisar la diferencia del titular, el portal muestra Documentos recibidos y aclara que no hace falta tomar otras fotos, pero falta confirmar que la cuenta bancaria pertenece al titular. El OCR de las dos caras no sustituye la corroboración bancaria/fiscal ni la revisión del comercio. El modo equilibrado o flexible no convierte una errata en coincidencia sin evidencia confiable.

Marca pública: se neutralizan nombres comerciales del proveedor en las pantallas propias de cajero, identidad, retiro y prueba de vida, incluidos mensajes de error destinados al titular. Se conserva información veraz sobre el tratamiento por un proveedor tecnológico, consentimiento biométrico y avisos aplicables. Los componentes externos que tengan sus propios avisos/marcas permanecen sujetos a sus condiciones. No se cambia el proveedor contratado, los identificadores técnicos de API, las referencias, evidencia, tarifas, informes de administración, consumos ni auditoría.

## Captura documental profesional en la sesión de retiro

Desde el 05/12/2026 la cámara es libre. No presenta marco de encuadre, guías, esquinas móviles ni editor manual. El usuario sólo abre la cámara, coloca su credencial completa en la imagen y presiona Tomar foto cuando está lista. Puede ver toda la imagen del sensor sin recortes de la interfaz. Tras un único indicador de procesamiento se muestra la fotografía preparada, que puede ampliar, repetir o aceptar. Repetir vuelve directamente a la cámara, sin cargos.

Procesamiento local automático: se comparte el componente de Perfect Flow API entre la identidad adicional del retiro y el flujo PLD integral AWS. Se utiliza ImageCapture de alta resolución cuando está disponible; si no, se conserva el fotograma completo del video. OpenCV combina detección de bordes y segmentación por contraste, luminancia y color, confirma el contorno fotografiado a mayor resolución y rectifica la perspectiva si puede comprobar las cuatro esquinas. No obliga al usuario a ajustar el contorno. No intenta recuperar porciones que no se fotografiaron. Si se observa corte, desenfoque o reflejo inequívocos, se pide repetir la foto; una señal incierta requiere confirmación visual expresa. La corrección automática no acredita la autenticidad ni autoriza la identidad.

Captura en ráfaga: Tomar foto obtiene hasta tres candidatos en memoria; hasta dos fotografías nativas y un fotograma alternativo, o fotogramas distintos cuando no se dispone de ImageCapture. Se selecciona por nitidez, resolución, luz, detalle distribuido y ausencia de reflejos, con preferencia por la imagen que supera los controles de legibilidad. Se conservan sólo la elegida y su original correspondiente; las descartadas se liberan. La cámara y las esperas se cancelan al salir.

Control preliminar de lectura: Tesseract.js 7.0.0 con el modelo español (@tesseract.js-data/spa 1.0.0) ejecuta OCR local en un Web Worker. Devuelve exclusivamente estados y métricas de calidad, no datos de identidad ni texto reconocido persistido o enviado. La cámara solicita enfoque, exposición y balance de blancos continuos cuando existen; el usuario puede tocar para enfocar en dispositivos compatibles y encender o apagar la luz sólo cuando la cámara ofrece esa función. El motor, WASM, worker y modelo español se sirven del mismo origen (/shared/ocr), sin CDN. Se conserva la opción Repetir foto; no se altera la autorización de retiro ni se cobran consultas locales.

Selección de imagen para reverso: se comprueba nitidez de las bandas de texto, no solamente la calidad global o el QR. El OCR local evalúa legibilidad de la zona MRZ/identificadores (no validez de identidad), y prueba otra candidata de la ráfaga cuando la lectura es incierta. Las lecturas locales de candidatas y el pase dirigido de OCR comparten un presupuesto de 12 segundos a partir de la primera foto preparada. Si se agota el tiempo o la señal no es concluyente, se solicita una revisión expresa; cuando se observa ilegibilidad se exige repetir. No se envían imágenes descartadas ni se mezclan valores de varias fotografías.

OCR del reverso AWS: Textract DetectDocumentText mantiene una solicitud por lado. El intérprete compartido reconoce la estructura documentada del INE y usa confianza y geometría de los bloques; reconoce el carácter de control y distingue CIC, OCR e identificador ciudadano. No completa dígitos faltantes ni convierte una lectura incierta en validación. Se conserva el resultado interpretado cifrado; no se registran las líneas MRZ originales en logs ni se aumenta el contrato público. Cuando la fecha de nacimiento del reverso es comprobable por sus controles impresos, se contrasta con el frente; si los valores divergen o la segunda línea observada no ofrece confianza suficiente, la operación permanece en revisión, sin iniciar más comprobaciones oficiales. Si ese dato no se pudo observar, no se presume coincidencia y siguen aplicando todos los controles contratados anteriores. El OCR no sustituye Lista Nominal, RENAPO, prueba de vida, ni otras autorizaciones.

No hay nuevas APIs, dependencias ni cambios de tarifas. El procesamiento de imagen es local antes del envío y los reintentos locales no generan cargos de AWS. Si ya se registró una operación con lectura incompleta, conserva su resultado y evidencia; no se modifica el historial ni se repite una operación facturable automáticamente.

La captura no usa una CDN ni envía fotogramas automáticamente. El usuario debe aceptar la foto y autorizar el servicio; sólo entonces se utiliza el proveedor configurado. Repetir la captura antes del envío no genera cobros. Se conserva una copia optimizada para OCR y, cuando existe una imagen original diferente, se conserva cifrada la fotografía sin rectificación (si es necesario, se ajusta a los límites de tamaño). El frente y el reverso mantienen el JPEG/PNG de hasta 2 MiB por imagen. En el expediente integral AWS, los originales se identifican como INE_FRONT_ORIGINAL e INE_BACK_ORIGINAL. La foto original no sustituye la imagen utilizada para OCR, ni constituye otra validación o evento comercial.

Implementación: OpenCV.js 5.0.0 (versión fijada en package/lock), compilación Webpack con licencia y comprobación de integridad del archivo de origen. El recurso WASM se carga del mismo origen cuando se necesita; su transferencia gzip es de aproximadamente 3.8 MB y no requiere una CDN. La política permite únicamente WebAssembly en el portal de retiro, no la evaluación dinámica de JavaScript. Si el motor no puede inicializarse, la captura libre continúa con Canvas y una confirmación visual explícita. La prueba de vida sigue siendo independiente y requiere cámara en vivo: no se sustituye por una foto ni se habilita una aprobación automática por OCR.

Contratos compatibles: en POST /withdrawal-api/:sessionId/identity-check/document, el campo opcional originalImage tiene la misma estructura {mimeType,base64} que image, sin modificar side o consent. El límite JSON de esta ruta autenticada es 6 MiB. En POST /withdrawal-api/:sessionId/pld/session/:identitySessionId/aws-complete, frontOriginalImage y backOriginalImage son opcionales; frontImage y backImage siguen siendo obligatorios. El límite JSON de esta ruta autenticada es 12 MiB. En servicios independientes y sesiones compuestas (`POST /api/v1/identity-services/:serviceId`, `POST /api/v1/identity-sessions/:sessionId/steps/:serviceId` y `POST /identity-session-api/:sessionId/steps/:serviceId`, límite JSON 6 MiB sin ampliar límites globales), `originalImage` (para `ine_ocr_front`/`ine_ocr_back`) y `sourceOriginalImage` (para `face_comparison`) también son opcionales y compatibles hacia atrás: el proveedor recibe siempre la derivada optimizada y el original distinto se custodia cifrado (`encryptedOriginalEvidence`, `select: false`, con huella SHA-256). En el portal de sesión compuesta, si el agregado supera el presupuesto seguro del límite de 6 MiB, intenta compresión JPEG acotada del original cuando es viable y, si aún excede, avisa al usuario para repetir/comprimir dentro de límites en lugar de omitir el original silenciosamente. No enviar originales idénticos ni propiedades adicionales. Ningún campo original se devuelve al navegador como parte del estado de la sesión. Los originales PLD se consultan en el expediente mediante permisos existentes. Las integraciones anteriores siguen siendo válidas.

### Mejoras de calidad fotográfica (sin encuadre visible ni editor manual)

- Rectificación de perspectiva con interpolación bicúbica (`INTER_CUBIC`) y límite objetivo elevado hasta 2400 px en JPEG dentro del contrato vigente de 2 MiB; la fotografía original cifrada permanece intacta byte a byte.
- Detección de contorno reforzada con respaldo `adaptiveThreshold`, `convexHull` y segmentación cromática CIE LAB (`lab-chroma` y distancia al fondo exterior `lab-background`, inspirada en `identiflow`) para separar la credencial sobre mesas de madera, beige, mármol o fondos claros, siempre validada contra soporte real de bordes RGBA.
- Evaluación de nitidez y contraste por zona útil del lado capturado: en el frente se inspecciona la zona central de datos (nombre/CURP, evitando que un retrato nítido enmascare texto borroso); en el reverso se prioriza la franja exterior de la zona MRZ y su contraste (evitando que un QR central nítido enmascare una MRZ borrosa).
- Ráfaga y OCR preliminar local: segundo pase dirigido en la región frontal de datos, desempate mediante `legibilityScore` numérico (sin almacenar ni enviar texto leído) y recuperación por rotación pura sin pérdida (`180°` en tarjetas rectificadas y `90°/270°/180°` en fotos sin rectificar sin texto legible), conservando siempre el original intacto.
- Cámara con enfoque y exposición continuos/táctiles protegidos por capacidades reales del dispositivo (`focusMode`, `exposureMode`, `pointsOfInterest`), flash desactivado y linterna manual únicamente cuando el hardware la soporta.
- Parser frontal AWS Textract endurecido: exige confianza mínima en CURP, fecha de nacimiento y vigencia, rechaza CURPs contradictorias duplicadas, tolera etiquetas ligeramente afectadas por holograma (`NOMBFE`/`NOMBR3`), limpia sangrado en línea de `SEXO H/M/X`, soporta separadores de fecha (`/`, `-`, `.`) y desempata apellidos compuestos (ej. `DE LA CRUZ`) mediante iniciales RENAPO de la CURP sin inventar caracteres.
- **Motor opcional Amazon Bedrock Vision (Nova Pro / Claude Haiku 4.5 vía Converse API):** dentro del mismo conector `aws` (sin alterar contratos ni facturación comercial), permanece **desactivado por defecto** y **jamás se activa de forma implícita por `AWS_BEDROCK_OCR_MODEL_ID`**. Para habilitarlo requiere aprobación explícita en `.env` del API:
  - `AWS_BEDROCK_OCR_APPROVED=true` (obligatoria; sin este valor `resolveAwsOcrEngine` siempre usa `textract`).
  - `AWS_INE_OCR_ENGINE=bedrock` (o `textract_bedrock_fallback` para intentar primero Textract y rescatar automáticamente con Bedrock si faltan nombre/CURP/MRZ; sin definir permanece `textract`).
  - `AWS_BEDROCK_OCR_MODEL_ID=us.amazon.nova-pro-v1:0` (predeterminado) o `us.anthropic.claude-haiku-4-5-20251001-v1:0` (requiere aceptar una vez el formulario de uso de Anthropic en consola Bedrock).
  - `AWS_BEDROCK_REGION=us-east-1` (opcional; por defecto usa `AWS_REGION`).
  - **Facturación y trazabilidad por motor:** Textract se tarifa por página (`ine_ocr_front`/`ine_ocr_back`); Bedrock se tarifa por modelo y tokens de entrada/salida por 1K tokens (`bedrock_nova_pro_input_1k`, `bedrock_nova_pro_output_1k`, `bedrock_claude_haiku_45_input_1k`, `bedrock_claude_haiku_45_output_1k`), jamás como tarifa Textract. Los rescates `textract_bedrock_fallback` suman ambos intentos técnicos con roles `primary` y `fallback`/`rescue` y propagan `fallbackUsed: true` sin duplicar el cargo comercial. Si faltan tokens o tarifa, el costo queda como desconocido (`USAGE_NOT_AVAILABLE` / `RATE_NOT_AVAILABLE`), nunca cero.
  - **Seguridad y post-validación:** `maxTokens: 512` y `temperature: 0` explícitos; toda CURP devuelta por Bedrock se verifica con dígito verificador oficial RENAPO módulo 10 y catálogo de 33 entidades, y toda línea MRZ del reverso se verifica con los dígitos de control ICAO 9303 antes de aceptarse. El rol/usuario IAM requiere `bedrock:InvokeModel` sobre tanto el ARN del perfil de inferencia (`arn:aws:bedrock:<region>:<account>:inference-profile/<profile-id>`) como el modelo base con región comodín (`arn:aws:bedrock:*::foundation-model/<model-id>`).

## Corrección de identidad tras validar el INE y confirmación del RFC nuevo

Cuando el perfil registrado contiene una errata o dato incompleto (por ejemplo, apellido `ISAS` vs `ISLAS`, fecha de nacimiento o CURP), el portal abre la captura directa del INE sin preguntar previamente «¿Son tus datos?». La recepción de OCR se separa de la coincidencia de identidad: una discrepancia corregible mantiene la comprobación activa (`correctionStatus: "collecting"`) hasta completar los pasos configurados, sin cerrar el flujo ni repetir OCR.

- **Custodia cifrada de CURP:** `WithdrawalProfile` almacena `curpEncrypted` y `curpDigest` cifrados (`select: false`), junto con `identityVersion`, `lastIdentityCorrectionId` y `lastIdentityCorrectedAt`; nunca guarda CURP en claro ni la expone en logs o respuestas públicas.
- **Aplicación automática o revisión del comercio:** la corrección del perfil se aplica de forma atómica únicamente cuando concurren fuentes oficiales independientes (Lista Nominal INE + CURP RENAPO) y evidencia bancaria válida no simulada; jamás por OCR aislado, indicadores del navegador ni `demo_simulation`. Si falta respaldo oficial, la respuesta es incierta o existe un RFC previo validado ante SAT que entra en conflicto, la propuesta (`IdentityCorrection`) permanece en `pending_review` con alerta de riesgo (`RiskAlert`) para resolución del Backoffice del comercio.
- **Rutas internas de Backoffice (aisladas por `clientId` y puente Backoffice; roles permitidos `admin`, `superadmin`, `compliance`, `operations`, `risk_officer`, `supervisor` para decisión; `auditor` sólo lectura; Enterprise no puede autorizar):**
  - `GET /internal/backoffice/identity-corrections` (paginado: `page`, `limit`, `total`, `totalPages`)
  - `GET /internal/backoffice/identity-corrections/:correctionId`
  - `GET /internal/backoffice/identity-corrections/:correctionId/evidence` (resumen autorizado y lista de evidencias accesibles vía proxy autenticado del comercio, sin enlaces públicos ni PII masiva)
  - `PATCH /internal/backoffice/identity-corrections/:correctionId/decision` (requiere cabecera firmada `X-Backoffice-Operator-Assertion` con secreto independiente `PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET`, recibe `decision: "approve" | "reject"`, `reason`, y bloqueo optimista `expectedProfileVersion` / `expectedProfileFingerprint`).
- **Aprovisionamiento independiente de `PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET`:**
  - En instalaciones nuevas, Enterprise (`finishInstallation`) genera y entrega `PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET` separado de `BACKOFFICE_CLIENT_BRIDGE_SECRET` y `BACKOFFICE_JWT_SECRET`.
  - En comercios ya existentes, Enterprise expone `POST /api/companies/:clientId/backoffice-secrets/operator-assertion` (creación/rotación independiente sin alterar API Key, puente ni JWT) y `POST /api/companies/:clientId/backoffice-secrets/operator-assertion/activate` (reintento de activación sin rotar), que registran el secreto cifrado en `PUT /internal/backoffice/bridge-credentials/:clientId/operator-assertion`. Revocar el puente (`DELETE /internal/backoffice/bridge-credentials/:clientId`) revoca y sincroniza ambos estados.
  - En Perfect Flow API, la resolución de la credencial provisionada por comercio falla cerrado (`503`) ante errores de BD o descifrado; nunca recurre silenciosamente al secreto legacy de entorno ante fallos técnicos.
- **Rutas de Backoffice (proxy autenticado hacia API):**
  - `GET /api/identity-corrections` (`admin`, `superadmin`, `auditor`)
  - `GET /api/identity-corrections/:correctionId` (`admin`, `superadmin`, `auditor`)
  - `GET /api/identity-corrections/:correctionId/evidence` (`admin`, `superadmin`, `auditor`)
  - `PATCH /api/identity-corrections/:correctionId/decision` (`admin`, `superadmin`; firma HMAC-SHA256 con el ID estable de `req.user` y preserva la decisión confirmada con `auditStatus: "pending_reconciliation"` si falla la bitácora local secundaria).
- **Continuidad de sesión y corroboración oficial en PLD integral:** `processPldIntegralCorrection` unifica las correcciones de identidad entre retiro y PLD integral, exigiendo campos oficiales separados (`curp_data`/`renapo`) sin rellenar jamás con OCR; la evidencia oficial incompleta/parcial se distingue del rechazo definitivo y queda en `pending_review` (`OFFICIAL_CORROBORATION_INCOMPLETE`). Al aplicarse la corrección, `pendingPldAccount` se conserva marcado para revalidación (`requiresRevalidation: true`) dentro de la misma sesión de retiro sin repetir OCR ni autorizar el retiro automáticamente. Tanto `validateWithdrawalRfc` como `validatePldRfc` protegen la escritura fiscal con transacción + bloqueo optimista de `identityVersion` (`409 RFC_IDENTITY_CHANGED`).
- **Confirmación del RFC nuevo en la misma sesión:** al aplicarse la corrección (automática o aprobada en Backoffice), el servidor recalcula el RFC con los datos nuevos (`rfcSource: "calculated"`), invalida confirmaciones previas de la sesión, conserva intactos los registros históricos de `FiscalRfcValidation` sin heredar la validación SAT del RFC anterior, reevalúa titularidad bancaria/PLD/riesgo y solicita al usuario confirmar el RFC nuevo (`HTTP 428`) dentro de la misma sesión de retiro. Confirmar el RFC nuevo registra autodeclaración (`rfcSource: "confirmed"`) y continúa sin repetir OCR; rechazar («No es mi RFC») permite capturar y validar el RFC real ante SAT (o continuar con validación diferida si SAT no está disponible) sin repetir OCR. Nunca se relaja `KYC_IMMUTABLE_IDENTITY` ni se autoriza un retiro por OCR o autodeclaración.
- **Postman:** las colecciones actualizadas (`postman/Perfect_Flow.postman_collection.json` y `postman/Perfect_Flow_API.postman_collection.json`) incluyen la carpeta/solicitudes de corrección de identidad en Backoffice con variables sintéticas (`identityCorrectionId`, `identityProfileFingerprint`).

## Cajero y sesiones de Perfect Flow · experiencia móvil y escritorio

El Demo utiliza una interfaz unificada de cajero en azul marino, magenta y cian, con iconos de depósito, retiro y verificación de cuenta, controles táctiles de tamaño consistente, monto destacado y avisos claramente diferenciados. En móvil las sesiones de Perfect Flow ocupan el espacio disponible del dispositivo con un encabezado compacto y cierre accesible; el desplazamiento se mantiene dentro del portal para evitar marcos y barras duplicados. Las tarjetas del portal muestran estados y proveedor observado de forma compacta, incluyendo las revisiones de identidad pendientes, sin ocultar requisitos ni simular aprobaciones. Se conserva la animación suave y la preferencia de movimiento reducido. Los cambios son de interfaz: no cambian contratos, autorizaciones, facturación, proveedores ni flujo de negocio.

## Servicios independientes, sesiones compuestas y contratación comercial

Contrato arquitectónico: **un servicio tiene una sola implementación; una sesión orquesta varios servicios**.

- **Catálogo y capacidades efectivas (`GET /api/v1/capabilities`):** informa `capabilitiesStatus: "available"` (o `503 CAPABILITIES_UNAVAILABLE` con `capabilitiesStatus: "unknown"` ante error de lectura), diferenciando `services` (productos comerciales individuales vs `evidence_storage` con `kind: "internal_capability"` y `electronic_signature` con `integrated: false`, `observedStatus: "pending_integration"`) y `sessions` (`account_verification`, `identity_verification`, `pld_expedient`, `withdrawal`) con su cobertura real (`complete`, `warning`, `incomplete`, `disabled`).
- **Política comercial por comercio (`MerchantProductPolicy`):** administrada en Enterprise (pestaña **Sesiones y contratación** de Proveedores -> `GET/PUT /api/merchant-products` -> API `GET/PUT /internal/backoffice/merchant-products`) con versión optimista, `changeId` UUID, motivo obligatorio, validación de incompatibilidades (incluida coherencia PLD vs retiro), modalidad de cobro `sessionBillingModes` (`per_service` | `package`, preservada ante ediciones parciales) y bloqueo contra cambios de filtro no recargados (`loadedClientId`). Se exige en servidor (`403 SESSION_NOT_CONTRACTED` / `SERVICE_NOT_CONTRACTED` / `SERVICE_DISABLED`) en sesiones, liveness independiente, validación bancaria, RFC, riesgo y PLD, preservando el seguimiento `GET` de operaciones ya iniciadas y la compatibilidad por defecto para comercios existentes sin registro explícito. Desactivar PLD jamás desactiva servicios individuales contratados.
- **Sesión compuesta de identidad independiente (`/api/v1/identity-sessions` y portal `/identity-session/:sessionId`):**
  - `POST /api/v1/identity-sessions` (requiere `X-Client-Id`, `X-API-Key`, `Idempotency-Key` 8–128 chars; `createsPldExpedient: false`; soporta `requiredServices`, `conditionalServices`, `conditionalRules`, `externalReference`, `webhookUrl`, `expiresInMinutes`, `reuseValidSteps`, `reuseMaxAgeMinutes`; devuelve `portalUrl` autenticado por `#token=` sin secretos persistidos en claro).
  - `GET /api/v1/identity-sessions/:sessionId` (consulta estado, pasos, evidencias, `nextStep`, fechas UTC, expiración, sincronización nativa de `face_liveness` y reconciliación idempotente de facturación de paquete).
  - `POST /api/v1/identity-sessions/:sessionId/steps/:serviceId` (reutiliza `runStandaloneIdentityOperation` y `StandaloneLivenessService` con actualización atómica optimista por `sessionVersion`, validación de `policySnapshot` -> `409 IDENTITY_SESSION_POLICY_CHANGED`, bloqueo `409 IDENTITY_SESSION_CONDITION_PENDING` contra pasos condicionales no evaluados, reutilización estricta sólo de evidencia verificable/vigente ligada al `profileIdentityVersion` actual y corroboración honesta `subjectCorroboration`).
  - `POST /api/v1/identity-sessions/:sessionId/close` (cierre manual limpio sin aprobación falsa).
  - `POST /api/v1/identity-sessions/:sessionId/retry-notification` (reintento de notificación terminal con lease exclusivo `notificationLeaseUntil`, firma HMAC `X-PerfectFlow-Signature`, `redirect: "error"`, anti-SSRF y deduplicación por `notificationEventId`; sólo marca `delivered` tras confirmar `ProcessEvent` y webhook).
  - **Portal de sesión compuesta en Perfect Flow API:** `GET /identity-session/:sessionId` y `/identity-session-api/:sessionId/{state,steps/:serviceId,close}`, mobile-first (320/390/430/1280px), marca Perfect Flow sin exponer nombres de proveedor al usuario final, fechas `DD/MM/AAAA`, un único indicador de carga, reutilización de `DocumentCapture` y captura viva `face_liveness`, reanudación tras recarga vía `sessionStorage` y limpieza de cámara al cancelar/cerrar.
  - **Facturación comercial de paquete (`identity_verification_session`):** sólo se registra 1 evento comercial `billable` al alcanzar estado terminal (`completed` | `review` | `rejected`) con al menos un intento técnico real (jamás en `in_progress`, cancelado o expirado sin envío), con sincronización monotónica por `sessionVersion`; los pasos hijos `package_step` se atribuyen al paquete por `sessionReference` sin doble cobro ni doble conteo en reportes de Enterprise/Backoffice (sin activar precios reales automáticamente).
- **Aprovisionamiento monotónico de aserción de operador:** `PUT /internal/backoffice/bridge-credentials/:clientId/operator-assertion` acepta `operatorAssertionVersion` monotónico y rechaza con `409 OPERATOR_ASSERTION_STALE_VERSION` cualquier activación rezagada de una versión anterior.
- **Analítica de costos y exportación en Enterprise (`ProviderCostView`):** `dailyTrends` conserva `null` / `No estimable` para costos desconocidos y márgenes no comparables (jamás cero), distingue intentos primarios vs respaldo bancario (ej. STP→Verificamex), añade filtro visible por servicio técnico, exporta CSV completo (resumen agrupado + detalle por evento/sesión con `sessionReference` y `No disponible`/`No estimable`) y aclara explícitamente que la asociación con un evento comercial no equivale a conciliación con factura del proveedor.
- **Evaluación de riesgo independiente (`POST /api/v1/risk-evaluations`):** reutiliza el motor productivo de reglas del comercio sin depender de `/api/v1/demo-lab/risk/preview`, exige `Idempotency-Key`, registra `ProcessEvent` y respeta la política comercial del comercio.
- **Pruebas pendientes de ejecución real autorizada (fuera de alcance en modo aislado):** conectividad en vivo contra AWS Textract/Rekognition/Bedrock, Verificamex, STP y SAT con credenciales reales, verificación sobre MongoDB local/Atlas (no hay `mongod` instalado en este entorno local) y la integración futura de firma electrónica externa (candidato Adobe Acrobat Sign).

## Captura y lectura del INE en la sesión de retiro

- La revisión inicial, antes de enviar, muestra indicadores orientativos de resolución, iluminación/reflejos, nitidez y legibilidad. En el frente, comprueba también una señal local del rótulo de vigencia y cuatro dígitos, sin almacenar ni retornar el texto personal reconocido localmente. Conserva el archivo original; el indicador no acredita vigencia ni se considera validación oficial.
- `GET /withdrawal-api/:sessionId/identity-check/state` y las respuestas del portal de comprobación documental de una sesión autorizada pueden incluir `data.documentReadings` (`status: read_not_confirmed`; `front`: nombres, apellidos, fecha de nacimiento ISO, vigencia y CURP enmascarada; `back`: CIC e identificador ciudadano enmascarados). El portal muestra DD/MM/AAAA y «No leída» para datos faltantes. No se exponen OCR crudo, domicilio, imágenes ni referencias internas en ese resumen. El cuerpo de las solicitudes no cambia. Una consulta GET no reenvía la imagen, no consume otro OCR y no autoriza el retiro.
- Se reconoce el rótulo VIGENCIA aun con confusiones tipográficas razonables, años/rangos con separadores Unicode, fechas válidas y valor asociado por posición. No se toma un año de registro o emisión como vigencia. Años contradictorios, valores que no se distinguen o vencidos permanecen en revisión.
- Motor de respaldo opcional, comprobado en el Demo: `AWS_INE_OCR_ENGINE=textract_bedrock_fallback`, `AWS_BEDROCK_OCR_APPROVED=true`, `AWS_BEDROCK_REGION=us-east-1`, `AWS_BEDROCK_OCR_MODEL_ID=amazon.nova-pro-v1:0`. Es la invocación regional directa de Nova Pro en Virginia; el perfil multirregión `us.amazon.nova-pro-v1:0` presentó 403 en el entorno probado. La aplicación mantiene Textract como principal y sólo consulta Bedrock cuando faltan campos clave; conserva el valor completo del rango de vigencia y elige el año final de manera determinista. Las discrepancias no se sustituyen por un valor inventado. Enterprise reconoce ambos identificadores de Nova Pro bajo las mismas tarifas por tokens, conservando el modelo real de cada intento.
- Antes de habilitar en producción con identificaciones reales, verificar los permisos del servicio, consentimiento y configuración de registro de invocaciones (texto e imágenes) en AWS; en el entorno de diagnóstico la consulta de dicha configuración devolvió un 403 por SCP. No se relajaron estas políticas. El Demo y la operación conservan configuraciones privadas independientes.

### Resolución real de discrepancias menores durante el retiro

Perfect Flow separa calidad de fotografía, lectura documental y corroboración bancaria. El portal recupera `reviewReason` y, cuando corresponde, `nextAction` (`COMPLETE_REAL_IDENTITY`, `VERIFY_OFFICIAL_IDENTITY`, `VERIFY_BANK_ACCOUNT` o `MERCHANT_REVIEW`); `officialChecksIncluded` indica controles oficiales incluidos en el plan. La API conserva el mismo `sessionId`, la evidencia y los intentos facturados; consultar estado nunca reenvía una operación. Para discrepancias menores en perfiles reales, cuando los servicios INE Lista Nominal y CURP RENAPO estén contratados, activos y disponibles, se incluyen antes del consentimiento y se ejecutan según la política del comercio. La corrección automática requiere que ambos padrones corroboren los datos observados, que el titular bancario esté corroborado por evidencia confiable, y que no exista conflicto fiscal/identidad verificada. Se recalcula RFC tras aplicar la corrección atómica; el retiro se reevalúa, nunca se autoriza por OCR solo. Una simulación del laboratorio no constituye KYC real y no puede convertirse en identidad validada mediante OCR. Debe realizarse una verificación auténtica del perfil. Si los servicios oficiales están desactivados, el cliente recibe la causa específica y el expediente queda pendiente. Esto no activa automáticamente PLD ni modifica la contratación o tarifas de un comercio.

Para el entorno Demo de prueba, habilitar `ine_nominal` y `curp_renapo` en Empresa/Proveedores sólo cuando se quieran realizar consultas reales y estén contratadas; utilizar un perfil con evidencia KYC real del comercio y una cuenta corroborada. Las pruebas sintéticas conservan su separación de los registros reales. El plan ya iniciado se congela para evitar volver a cobrar capturas anteriores.

### Calidad local y resolución de identidad (06/12/2026)

- La captura rectifica únicamente un contorno corroborado por bordes y contraste, en múltiples escalas; exige márgenes y cuatro lados visibles. No amplía artificialmente la resolución nativa ni recorta partes dudosas. Evalúa por separado la calidad óptica y el OCR orientativo local. Una fotografía nítida y bien encuadrada puede contener texto que el OCR local no logra reconocer; la pantalla lo explica y permite revisar la imagen ampliada, sin afirmar una aprobación inexistente.
- El OCR local usa regiones de interés a resolución nativa y reconocimiento dirigido a la zona MRZ del reverso; prueba orientaciones alternativas dentro del presupuesto de procesamiento. Las líneas incompletas, caracteres dudosos y campos contradictorios no se inventan. No devuelve texto personal local en métricas ni crea una validación oficial.
- Si el perfil difiere por una letra, no se rechaza definitivamente por ese único dato: se conserva evidencia, se comprueba la identidad y se vuelve a evaluar con la titularidad bancaria. La aprobación automática exige controles suficientes y evidencia real. La simulación aislada del laboratorio no se utiliza como evidencia de producción. No volver a enviar una sesión con resultado ya registrado ni repetir cargos por actualizar la pantalla.

### Captura ampliada y sustitución de identidad histórica (06/12/2026)

- La revisión local tiene un presupuesto máximo compartido de 60 s por lado (40 s para el primer candidato y el tiempo restante para candidatos alternativos); la carga del motor puede esperar hasta 20 s dentro de los límites. Se mantiene un único indicador y la cancelación. En móvil frente/reverso se pueden ampliar aproximadamente al 200 % conservando proporción nativa y desplazamiento en ambos ejes; en escritorio al 160 %. El original no se altera.
- Si el registro anterior tiene procedencia de simulación, las lecturas OCR no lo convierten automáticamente en una identidad real. Para una nueva revisión nominal, sólo se amplía el plan si existe evidencia bancaria independiente vigente y están habilitados/contratados los seis controles: frente, reverso, INE Lista Nominal, CURP RENAPO, prueba de vida y comparación facial. Se informa al usuario antes de consentir. Si falta titularidad independiente, la lectura no dispara nuevos cargos oficiales/biométricos por esta ampliación de plan.
- Cuando los seis controles y la titularidad real son suficientes, se autentican nuevamente en la transacción las operaciones cifradas, los hashes y referencias, la prueba de vida, la versión del perfil y el consentimiento de la misma sesión. El perfil pasa a procedencia real `perfect_flow_identity`, conserva auditoría cifrada de la procedencia anterior, se recalcula RFC e invalidan confirmaciones previas, y se vuelve a evaluar el retiro. No se aprueba por OCR o una coincidencia nominal aislada, ni se reactiva un check antiguo con nuevos cargos sin consentimiento. Un registro histórico con sólo OCR preserva su evidencia y necesita comprobación real para poder sustituirse.
- Estado GET de identidad: `realEnrollmentRequired`, `realEnrollmentIncluded` y `realBankConfirmationRequired` aparecen en la revisión de un perfil histórico. No cambian el cuerpo de las peticiones, no constituyen autorización y GET nunca ejecuta un proveedor.

## Operación exclusivamente real (06/12/2026)

- Las rutas de generación de KYC simulado, aprobación sandbox y depósitos generados por el laboratorio quedan retiradas del flujo activo. Las solicitudes antiguas devuelven un error explícito; no se escriben verificaciones simuladas ni se facturan consultas por una solicitud retirada. Los perfiles y verificaciones históricos de pruebas conservan su registro de auditoría y no acreditan identidad, cuenta ni autorización real. No se convierten por renombrar proveedor, referencia, cliente o entorno.
- La API de integración `POST /api/v1/rfc/profile` requiere evidencia KYC real emitida por un proveedor y comunicada por el backend autorizado del comercio. El navegador del Demo no puede declarar verificado un perfil. El estado KYC histórico se presenta como no verificado; se utiliza un nuevo identificador real o una verificación auténtica para sustituir la evidencia anterior. La revisión nominal autorizada conserva su ruta de corrección con evidencia genuina.
- En Demo, captura explícita del perfil real (ID, nombre, teléfono, correo); `GET /client-api/kyc/real/consent`, `POST /client-api/kyc/real/session` y `GET /client-api/kyc/real/session/:sessionId` llaman al motor integral real de Perfect Flow, respetan consentimiento e idempotencia y confirman sólo evidencia completa del proveedor. Este alta requiere la capacidad integral contratada y habilitada; Verificamex debe estar configurado para captura inicial. AWS PLD sigue ligado a la sesión de retiro. No se habilita PLD automáticamente al retirar simulación; un comercio puede aportar su KYC externo real por la API de integración. Los servicios independientes no equivalen por sí solos a una verificación de perfil.
- El Demo ya no fabrica depósitos/confirmaciones bancarias. El registro de depósitos real sigue disponible en `POST /api/v1/deposits` desde un backend de comercio acreditado con referencias auténticas del procesador. Si no existe una integración real de pagos, el cajero no puede afirmar que se recibió un depósito. Las verificaciones bancarias continúan por proveedores reales habilitados. El conector STP incorporado apunta a sandbox y no está disponible para nuevas verificaciones productivas; no se inventan URLs ni se utiliza evidencia de sandbox para autorizar.
- Enterprise no genera valores de procesador test ni variables para activar simulaciones. El aprovisionamiento deja vacío el procesador cuando no existe integración legítima. Los secretos, URI y puertos se conservan, y los historiales no se borran. Los fixtures de pruebas automatizadas están aislados de producción y no se ejecutan contra proveedores ni MongoDB real.

## Motor OCR propio (`perfect-flow-ocr`), respaldo transparente AWS y reemplazo auditable post-OCR (06/12/2026)

- **Microservicio OCR interno (`perfect-flow-ocr`):** API separada en Node.js (módulos ES, puerto por defecto `4020`, sin dependencias npm externas obligatorias) autenticada con cabecera constante `X-Internal-OCR-Secret`. Expone `GET /health`, `POST /internal/ocr/ine/front` y `POST /internal/ocr/ine/back`. Incluye además en `perfect-flow-ocr/python-onnx/` un motor opcional FastAPI + RapidOCR/PaddleOCR ONNX (`Dockerfile`, `requirements.txt`, `app.py`) listo para contenedor Linux/Docker conectado mediante `OCR_ONNX_ENGINE_URL`.
- **Variables en `perfect-flow-api/.env` (por instalación, sin exponer secretos al navegador):**
  - `PERFECT_FLOW_OCR_URL=http://127.0.0.1:4020`
  - `PERFECT_FLOW_OCR_SECRET=<secreto compartido con perfect-flow-ocr>`
  - En `perfect-flow-ocr`: `PORT=4020`, `PERFECT_FLOW_OCR_SECRET=<mismo secreto>`, y opcionalmente `OCR_ONNX_ENGINE_URL=http://127.0.0.1:8000` si se despliega el contenedor Python/ONNX.
- **Proveedor y respaldo transparente:** en Enterprise → Proveedores → Servicios independientes, `ine_ocr_front` e `ine_ocr_back` admiten `perfect_flow_ocr` como proveedor principal y `aws` como respaldo transparente. Cuando el OCR propio responde completo y supera la validación matemática de 3 vías, Amazon no se invoca (`0` llamadas externas). Si el OCR propio falla o entrega lectura incompleta/inválida, Amazon entra de forma transparente para el cliente final. Los portales y respuestas públicas nunca revelan el nombre del proveedor o motor.
- **Eventos diferenciados en Facturación / Enterprise (ocultos al cliente final):**
  - OCR interno propio: `identity_ocr_front_internal` / `identity_ocr_back_internal` (`verificationSource: "perfect_flow_ocr"`, costo externo de referencia `$0.00`). Cuando dispara respaldo a Amazon, queda registrado con `status: "fallback_triggered"` y `providerStatus: "FALLBACK_TO_AWS"` para conservar trazabilidad completa sin duplicar el cobro comercial.
  - Respaldo Amazon AWS: `identity_ocr_front_aws` / `identity_ocr_back_aws` (`status: "billable"`, `verificationSource: "aws"`).
- **Mejoras de extracción, fusión anti-holograma y contrato orientado a datos:**
  - Fusión multi-foto anti-holograma en captura de ráfaga (`DocumentPhoto.js` + `DocumentBurst.js`), sustituyendo únicamente píxeles con reflejo especular entre tomas rectificadas sin alterar `originalImage`.
  - Extracción por zonas (ROI) sobre la credencial rectificada (`src/utils/ineRoiLayout.js`: `NOMBRE`, `CURP`, `FECHA_NACIMIENTO`, `VIGENCIA`, `DOMICILIO`, `MRZ_BAND`, `CIC_ID_BAND`).
  - Validación matemática determinista de 3 vías sin adivinar caracteres (`src/utils/ineOcrValidation.js`): dígito verificador CURP RENAPO módulo 10, dígitos verificadores ICAO-9303 del MRZ (CIC, fecha de nacimiento, vigencia y dígito compuesto TD1) y cruce determinista frente ↔ reverso ↔ CURP.
  - Contrato uniforme `ocrData` (`datos`, `confianzaPorCampo`, `validaciones`, `camposConInconsistencia`, `rfcRecalculado`), con enmascaramiento estricto en el portal público del usuario.
- **Reemplazo auditable de datos inconsistentes, recálculo de RFC y pase de retiro:** mediante la política explícita por comercio `withdrawalIdentityAutoReplaceFromOcr: true` (desactivada por defecto en `MerchantRiskPolicy`), cuando la lectura INE supera la validación matemática de 3 vías y coincide con la titularidad bancaria, el servidor reemplaza atómicamente los campos inconsistentes en `WithdrawalProfile`, recalcula el RFC (`generarRfc`), registra auditoría completa (`triggerEventType`, `triggerOperationId`, `replacedFields`, `rfcBefore`, `rfcAfter`, `replacedDate`, `replacedTime`, `replacedAtUtc`) en `IdentityCorrection.replacementAudit` y `WithdrawalProfile.lastIdentityReplacement` / `identityReplacementHistory`, rehabilita la cuenta coincidente y deja pasar el retiro (`status: "verified"`, `ready: true`).

## Motor biométrico propio en Node.js (`perfect-flow-liveness`) y organización en 3 bloques (08/12/2026)

- **Microservicio de prueba de vida y comparación facial (`perfect-flow-liveness`, puerto `4022`, 100 % JavaScript/Node.js sin Python):**
  - Ejecuta inferencia nativa C++ mediante `onnxruntime-node` + `sharp` usando tres modelos `.onnx` descargables con `npm.cmd run models:download`:
    - Detección y alineación facial (5 puntos): `face_detection_yunet_2023mar.onnx`.
    - Anti-spoofing pasivo (fotos impresas/pantallas): `2.7_80x80_MiniFASNetV2.onnx`.
    - Reconocimiento y comparación facial 1:1 (similitud coseno): `w600k_mbf.onnx`.
  - Expone `GET /health`, `POST /internal/liveness/verify` y `POST /internal/face/compare` protegidos por `X-Internal-Liveness-Secret`.
  - Variables generadas automáticamente desde **Enterprise -> Aprovisionamiento -> 5. Motores internos Perfect Flow (OCR y Prueba de vida)**: al preparar la instalación, Enterprise incluye `PERFECT_FLOW_OCR_URL`, `PERFECT_FLOW_OCR_SECRET`, `PERFECT_FLOW_LIVENESS_URL` y `PERFECT_FLOW_LIVENESS_SECRET` en `perfect-flow-api-<clientId>.env` y emite además los archivos descargables `perfect-flow-ocr-<clientId>.env` y `perfect-flow-liveness-<clientId>.env` con secretos únicos de 64 caracteres hexadecimales (u opcionalmente conserva el secreto existente si compartes el microservicio en local). En desarrollo apunta por defecto a `http://127.0.0.1:4020` (OCR) y `http://127.0.0.1:4022` (Liveness); en producción exige URL HTTPS explícita.
  - Proveedor en Enterprise: `perfect_flow_liveness` (con respaldo opcional `aws`) y eventos propios en facturación (`identity_face_liveness_internal`, `identity_face_comparison_internal`, `identity_face_liveness_aws`, `identity_face_comparison_aws`).
- **Organización de sesiones en 3 bloques y reglas obligatorias en Enterprise (`Proveedores y servicios → Sesiones y contratación`):**
  - **Bloque 1 — Sesión KYC (`identity_verification`):** accesible en `/api/v1/kyc-sessions` y `/api/v1/identity-sessions` (portal `/kyc-session/:sessionId`). Incluye el **Constructor de Sesión KYC** con plantillas de un clic (*KYC Básico*, *KYC Biométrico*, *KYC Oficial*), modalidad de cobro `package` (`identity_verification_session`) o `per_service`, y validación obligatoria en UI y servidor (`name_matching` obligatorio en todo KYC, `ine_document_math` obligatorio cuando hay OCR, `face_comparison` exige `ine_ocr_front` + `face_liveness`).
  - **Bloque 2 — Sesión KYC + PLD (`pld_expedient`):** expediente regulatorio completo con `name_matching` e `ine_document_math` obligatorios y soporte para `pld_identity_verification_internal`.
  - **Bloque 3 — Otros flujos y servicios adicionales:** `account_verification` (asíncrona bancaria automática o manual + `name_matching`), `withdrawal` (bancaria automática o manual + `name_matching`, `rfc_calculation`, `risk_evaluation`, `withdrawal_management`) y los 4 servicios comerciales independientes recién expuestos (`name_matching`, `ine_document_math`, `bank_validation_manual`, `withdrawal_management`).
- **Guía rápida para integradores:** consulta [GUIA_INTEGRACION_RAPIDA.md](GUIA_INTEGRACION_RAPIDA.md) para ejemplos paso a paso con cURL y Node.js de todos los bloques y APIs independientes.
