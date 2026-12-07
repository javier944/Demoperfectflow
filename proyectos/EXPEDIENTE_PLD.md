# Perfect Flow — Identidad, expediente PLD y retiros

## 1. Flujo recomendado

El expediente pertenece a cada comercio y cliente final (`clientId` + `websiteUsernameId`). Enterprise administra los comercios; la API del comercio conserva su evidencia operativa y Backoffice consulta y gestiona sus alertas. Landing y Demo siguen siendo independientes; Demo utiliza exclusivamente el comercio 1.

| Momento | Control | Resultado |
|---|---|---|
| Alta del cliente final | Identificación y KYC según la actividad regulada del comercio | Expediente inicial; solicitar INE cuando corresponda legalmente, antes de permitir la operación que exige identificación. |
| Validación de INE (fase siguiente) | Sesión V3 de Verificamex, lectura de INE, consulta oficial según disponibilidad, selfie, prueba de vida y coincidencia facial | Evidencia de identidad, no autorización bancaria por sí sola. |
| Depósito | Registro de transacción y, si el comercio los tiene, `deviceId`, `gameIp` y `deviceMac` | Historial y señales de coincidencia dentro del mismo comercio. |
| Primer retiro | Identidad vigente, cuenta validada mediante Penny Test y coincidencia del titular | Si falta identificación válida, solicitar INE antes de autorizar el retiro, sin posponer una obligación de identificación anterior. |
| RFC no reconocido | Captura del RFC personal completo y validación fiscal SAT por Verificamex | Evidencia fiscal asociada a identidad y sesión; no sustituye la coincidencia bancaria. |
| Selección de cuenta y retiro | Reglas, alertas y autorización según política del comercio | Registrar resolución, motivo y referencias de evidencia. |
| Retiros posteriores | Reutilizar evidencia vigente; reevaluar ante cambio de identidad, cuenta, contradicciones o riesgo | Evitar repetir la INE en cada operación sin necesidad. |

Un RFC válido en SAT prueba su registro fiscal, no la propiedad de una CLABE. Un nombre de cuenta coincidente no prueba por sí solo el RFC. Si falta evidencia bancaria de RFC, `matchRfc` permanece `null`, aun cuando exista un RFC fiscal verificado. La autorización de retiro sigue dependiendo de la cuenta elegible y de las políticas configuradas.

## 2. Comportamiento implementado: «No es mi RFC»

En el portal de retiro, después de la validación bancaria, cuando el cliente rechaza el RFC calculado aparece un campo para capturar el RFC personal de 13 caracteres. Se comprueba que su fecha coincida con la identidad KYC registrada y se consulta SAT por Verificamex desde el backend.

```http
POST /withdrawal-api/:sessionId/validate-rfc
Content-Type: application/json
```

```json
{
  "clabe": "{{clabe}}",
  "rfc": "{{capturedRfc}}"
}
```

- RFC válido, nombre y fecha compatibles: registra evidencia fiscal y permite continuar a seleccionar la cuenta.
- RFC inválido, nombre o fecha incompatibles: no confirma la identidad fiscal; solicita corrección o revisión.
- Proveedor no disponible: conserva la consulta técnica pendiente (RFC_PROVIDER_DEFERRED). No se marca validado ni se repite durante la misma sesión. El siguiente retiro recupera el RFC pendiente del mismo titular y referencia KYC.
- La sesión no acepta la confirmación declarativa del RFC anterior para sustituir una corrección pendiente. Se mantienen los requisitos independientes de titularidad bancaria, identidad, expediente y riesgo.
- Se conserva evidencia `FiscalRfcValidation` vinculada a comercio, cliente, KYC, verificación bancaria y sesión. Una consulta repetida del mismo RFC en la misma sesión no vuelve a llamar al proveedor. Se limita el número de RFC diferentes consultados por sesión.

Se utiliza la `VERIFICAMEX_API_KEY` existente en la API del comercio. No existe una nueva clave para esta función. La consulta fiscal es independiente del Penny Test y puede consumir tokens del proveedor. No necesita un nuevo webhook; es una consulta síncrona.

## 3. Depósitos: datos opcionales de dispositivo e IP

En el body habitual de `POST /api/v1/deposits` se pueden agregar:

```json
{
  "deviceId": "device-demo-001",
  "gameIp": "192.0.2.10",
  "deviceMac": "02:00:00:00:00:AB"
}
```

Estos campos son un fragmento del body, no reemplazan los campos obligatorios. El Demo comunica la IP observada por el servidor y permite declarar la MAC opcional en la configuración del laboratorio. Pueden omitirse o enviarse vacíos. `deviceId` es un identificador opaco que entrega el comercio, no la MAC. Un navegador convencional no expone la MAC del equipo. `gameIp` (alias `clientIp`) acepta IPv4/IPv6; el integrador debe obtenerla desde su infraestructura confiable, no inventarla a partir del servidor de Perfect Flow. La MAC es una señal distinta, declarada exclusivamente cuando el comercio la conoce. No se obtienen automáticamente huellas ni direcciones MAC del navegador. Una IP puede corresponder a múltiples personas detrás de la misma red; estos datos no constituyen prueba de identidad ni fraude.

| Regla | Umbral inicial de referencia | Uso |
|---|---|---|
| Dispositivo compartido (`sharedDevice`) | Un cliente adicional | Detectar perfiles diferentes que reportan el mismo identificador. |
| IP compartida (`sharedIp`) | Dos clientes adicionales | Detectar perfiles diferentes que reportan la misma dirección. |
| MAC compartida (`sharedMac`) | Un cliente adicional | Correlacionar MAC de registro y de juego de perfiles distintos. |

Las reglas están disponibles en Backoffice, desactivadas inicialmente para no cambiar la política de clientes existentes. El comercio configura periodo, umbral y acción. Recomendación inicial: notificar o revisar, especialmente para IP. Las coincidencias se calculan dentro del mismo comercio, cuentan perfiles distintos y excluyen el perfil evaluado. Si no hay dato, la regla no se evalúa. Las alertas contienen referencias a perfiles relacionados, no exponen los identificadores brutos.

## 4. Expediente PLD: diseño de la siguiente fase

| Sección | Evidencia a conservar |
|---|---|
| Identidad | Identificador del cliente, nombre legal, fecha de nacimiento, RFC, CURP y datos requeridos por el régimen aplicable; fuente y fecha de cada validación. |
| Identificación oficial | ID de sesión V3 de Verificamex, resultado de INE/lista nominal cuando aplique, resultado de coincidencia facial y prueba de vida, dictamen y referencias de documentos protegidos. |
| Fiscal | RFC capturado, resultado SAT, coincidencia de nombre y fecha, evidencia fiscal y referencia KYC. Implementado para el nuevo flujo. |
| Bancaria | Referencia de CLABE y titular, Penny Test, evidencias de validación y discrepancias. |
| Operaciones | Historial de depósitos, retiros, referencias, monto, fecha, moneda y estado. |
| Riesgo | Coincidencias de RFC, cuenta, dispositivo e IP, reglas aplicadas, alertas, revisiones y decisión con responsable y fecha. |
| Elementos regulatorios adicionales | Según actividad y reglas aplicables: actividad/ocupación, beneficiario controlador, perfil transaccional, documentación y actualizaciones. |
| Auditoría | Quién accedió, solicitó, comprobó, modificó o resolvió; origen, fecha y referencias de cada evidencia. |

Integración propuesta de INE: crear la sesión V3 desde el servidor, asociarla al comercio y cliente final, usar su flujo alojado para capturar documento y biometría, recibir notificación autenticada y recuperar el resultado oficial del proveedor. El webhook de identidad debe distinguirse del existente para Penny Test y ser idempotente. No aceptar como aprobación una captura OCR o una redirección del navegador. Recuperar los archivos requeridos mientras sus URLs firmadas sean válidas; conservar evidencia requerida en almacenamiento protegido, no conservar únicamente los enlaces temporales. Establecer control de acceso, cifrado, trazabilidad, aviso de privacidad y periodos de retención. No distribuir imágenes de INE o biometría en reportes generales de Enterprise.

La LFPIORPI prevé obligaciones de identificación y conservación para sujetos obligados; el artículo 18, cuando sea aplicable, contempla conservación mínima de diez años. Las entidades financieras se rigen también por las disposiciones específicas correspondientes; el artículo 15 prevé conservación de documentación. Definir actividad regulada, umbrales, momento obligatorio de identificación y datos específicos con el responsable de cumplimiento de cada comercio. La aplicación de reglas y la existencia de un expediente no implican por sí mismas el cumplimiento integral de PLD.

**Estado:** la fase de identidad V3, prueba de vida, webhook firmado, recuperación y almacenamiento cifrado de archivos, captura de datos y declaraciones y consulta de expedientes está implementada. El análisis regulatorio de listas/PEP, avisos oficiales y expediente integral certificado todavía necesitan su integración específica; no se declara completo un expediente por tener únicamente identidad verificada.

## 5. Postman y fuentes

Importa [la colección unificada](postman/Perfect_Flow.postman_collection.json) y [el entorno local](postman/Perfect_Flow_Local.postman_environment.json). Completa `capturedRfc`, `clabe`, `withdrawalPortalId` en una sesión válida y usa `depositDeviceId` y `depositClientIp` solo cuando dispongas de ellos.

- [Verificamex: datos fiscales SAT](https://identity.docs.verificamex.com/en/miscellaneous/rfc-fiscal-data/)
- [Verificamex: crear sesión V3](https://identity.docs.verificamex.com/identity-verification-v3/create-verification-session/)
- [Verificamex: consultar sesión V3 y archivos](https://identity.docs.verificamex.com/identity-verification-v3/show-verification-session/)
- [Verificamex: seguridad de webhooks](https://identity.docs.verificamex.com/webhooks/webhooks-security/)
- [Cámara de Diputados: LFPIORPI](https://www.diputados.gob.mx/LeyesBiblio/pdf_mov/Ley_Federal_para_la_Prevencion_e_Identificacion_de_Operaciones-Recursos-Procedencia_Ilicita.pdf)
- [Cámara de Diputados: LFPDPPP](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf)

## 6. Funcionamiento implementado de identidad V3

### Preparación del comercio

1. En Enterprise, en Empresas, genera/prepara la instalación. La API recibe `PLD_EVIDENCE_KEY`: una clave exclusiva de 32 bytes en hexadecimal que Enterprise conserva cifrada por comercio y entorno. **No la sustituyas al rotar las credenciales de autenticación**, pues protege documentos históricos. Para una instalación operativa existente, prepara el paquete y copia únicamente la nueva variable (conserva las otras URI y secretos).
2. Perfect Flow API utiliza la `VERIFICAMEX_API_KEY` existente y el mismo webhook HTTPS y clave de firma ya configurados para Penny Test. El webhook distingue el objeto de identidad del objeto bancario. En local sin URL pública, la API también consulta el detalle automáticamente. No abras el puerto local a Internet para simular el webhook.
3. Reinicia API y Backoffice. En Demo, el botón «Validar INE real» utiliza solamente el comercio 1. El nombre del perfil debe corresponder al titular real; el proceso puede consumir tokens. La simulación actual se conserva separada.

### Contrato del comercio (API)

Todas las rutas de comercio emplean X-API-Key, X-Client-Id y JSON si corresponde. Para comenzar, consulta GET /api/v1/pld/consent y presenta exactamente el texto devuelto al titular, junto con el aviso de privacidad del comercio.

POST /api/v1/kyc/session

Headers adicionales: Content-Type: application/json e Idempotency-Key estable para esa intención.

~~~json
{
    "websiteUsernameId": "jugador-001",
    "customerName": "NOMBRE LEGAL DEL TITULAR",
    "biometricConsent": true,
    "consentVersion": "pld-identity-2026-11-27"
}
~~~

La API devuelve data.sessionId, data.status y data.verificationUrl cuando está disponible. Abre el enlace alojado de Verificamex. No confíes en una redirección del navegador como evidencia de aprobación.

GET /api/v1/kyc/session/:sessionId?websiteUsernameId=jugador-001

La consulta retorna creating, open, verifying, verified, review, failed o unavailable. La API usa POST de creación V3 y GET de detalle V2 de acuerdo con el contrato oficial del proveedor. Solicita INE, CURP y LIVENESS_DETECTION; coteja el resultado final, nombre, fecha, vigencia y adultez. No recopila geolocalización ni afiliación política. Se conserva la evidencia del expediente antes de actualizar una identidad nueva. Un KYC externo previamente aprobado no se sustituye automáticamente ante otra referencia o discrepancia.

POST /api/v1/pld/profile: datos de ocupación, nacionalidad, país de nacimiento, domicilio estructurado, contacto y confirmación del domicilio. POST /api/v1/pld/declarations: declaración de conocimiento de beneficiario controlador, veracidad, aviso de privacidad y referencia de aceptación electrónica. Una referencia declarada no equivale por sí sola a una firma jurídicamente válida.

GET /api/v1/pld/status/:websiteUsernameId: estado de identidad, fiscal, datos, declaraciones y referencias de evidencias. La respuesta de identidad es distinta del estado integral PLD. Los detalles y descargas son exclusivos del Backoffice autorizado.

### Evidencias

El expediente vincula las sesiones, datos estructurados protegidos, consentimiento, historial de declaraciones y referencias de archivos. Los PDFs e imágenes de Verificamex se descargan desde enlaces temporales documentados y se conservan cifrados AES-256-GCM en GridFS en la base operativa del comercio, no en los documentos del expediente ni en el disco temporal de Heroku. Cada archivo incluye un hash de integridad; la clave de cifrado no está en MongoDB de la API. Se elige GridFS para no agregar un proveedor externo de almacenamiento en esta fase; puede sustituirse por almacenamiento privado de objetos en una fase posterior. Backoffice permite consulta y descarga autenticada y registra el operador; Enterprise tiene acceso únicamente a resúmenes, no imágenes/biometría. El reinicio de Demo protege los expedientes reales.

### Contexto específico de casinos en línea (27/11/2026)

El SAT publica los umbrales 325 y 645 UMA para identificación y avisos, respectivamente. Con UMA diaria 2026 de $117.31 son $38,125.75 y $75,664.95. Se considera la naturaleza de los actos, las operaciones vinculadas y las reglas de acumulación aplicables, no simplemente el saldo o una suma de todos los depósitos y retiros. El régimen electrónico exige integración previa cuando corresponde; no debe diferirse automáticamente al primer retiro. La reforma de reglas con entrada general el 30/11/2026 incorpora evaluación de riesgos y controles adicionales sujetos a transitorios. La fase siguiente debe contemplar operaciones de juego aportadas por el casino, listas y PEP con su fuente y fecha, perfil transaccional, expediente actualizado, revisión y preparación de avisos. La obligación de conservar al menos diez años se cuenta desde la actividad vulnerable.

- https://sppld.sat.gob.mx/pld/interiores/umbrales.html
- https://www.inegi.org.mx/contenidos/saladeprensa/boletines/2026/uma/uma2026.pdf
- https://dof.gob.mx/nota_detalle_popup.php?codigo=5795797
- https://identity.docs.verificamex.com/identity-verification-v3/webhooks/
- https://identity.docs.verificamex.com/identity-verification-v3/show-verification-session/

Después de identidad real, POST /api/v1/pld/rfc recibe los identificadores del jugador y su RFC capturado; permite validar fiscalmente por solicitud explícita del comercio. En el flujo de retiros sólo se solicita la consulta SAT cuando el titular rechaza/corrige el RFC o existe una consulta técnica pendiente de un retiro previo, independientemente del número de retiro. El resultado SAT no certifica titularidad bancaria. En Backoffice, la vista presenta también los depósitos y retiros pagados observados de los últimos seis meses calendario, desglosados por moneda y sin sumarlos como una sola operación reportable, más la coincidencia de CURP dentro del comercio sin exponer la CURP de terceros.

El selector de Enterprise «Identidad INE + prueba de vida» prepara PLD_IDENTITY_ENABLED en la API. Deshabilitar nuevas sesiones no borra documentos ni impide consultar expedientes anteriores. No cambia los requisitos KYC ya existentes de los retiros de clientes con proveedor externo.

### Documentación aportada por el jugador

POST /api/v1/pld/documents acepta los identificadores habituales del jugador y `category` (address_proof, fiscal_certificate u other_identification), `mimeType` (application/pdf, image/jpeg, image/png) y `contentBase64` (hasta 4 MiB). Se autentica antes de aceptar el cuerpo; conserva la evidencia cifrada y su hash. La carga es idempotente por comercio, jugador, categoría y contenido. En Backoffice, un administrador descarga, comprueba y decide aceptar/rechazar con motivo; el auditor únicamente consulta. Esta revisión no sustituye la validación oficial de identidad ni acredita por sí misma que el documento sea auténtico. No se aprueba el expediente integral sólo por subir un archivo.

Si ya hay una identidad V3 aprobada, vigente y coincidente, una nueva intención reutiliza el expediente sin crear otra sesión de proveedor. Si hay motivo de actualización, el backend del comercio puede enviar `reverify: true` con una nueva intención, consentimiento vigente y el nombre del titular. Una discrepancia frente a la identidad anterior requiere revisión.

### Prueba desde el Demo del cliente 1

Perfect Flow API controla una sola sesión de retiro. Al elegir la cuenta bancaria, si el RFC mostrado no pertenece al titular, se solicita el RFC correcto. Si el titular rechaza el RFC calculado, se solicita el correcto y se valida mediante Verificamex/SAT, sea el primer retiro o uno posterior. La incompatibilidad bancaria real no se autoriza sólo con una validación fiscal. Al confirmarse, el portal continúa automáticamente con la misma cuenta, sin otra selección. Si existe evidencia fiscal vigente del mismo titular, se reutiliza, incluso al renovar INE cuando el nombre, fecha, RFC y evidencia original coinciden; queda auditada la reutilización. La aceptación de un RFC calculado es una declaración, no una validación fiscal; no dispara por sí sola una consulta SAT. Un RFC faltante o que no coincide requiere captura o revisión, nunca se asume válido.

El portal presenta INE y prueba de vida cuando la política lo requiere, y conserva los datos y archivos verificados por Verificamex. No muestra formularios completos de expediente ni permite subir documentos dentro del retiro. Si el comercio ya aportó perfil y declaraciones no se repiten. Si sólo faltan declaraciones y hay un aviso configurado, muestra una confirmación breve; la versión y la referencia electrónica se registran automáticamente en el servidor. Si faltan datos del perfil o evidencia comercial, el portal indica que el comercio debe completar el expediente, y permite consultar su estado en la misma sesión. No se autoriza mientras falte un requisito aplicable.

**Gestión del comercio y Backoffice:** el comercio puede aportar datos reales previamente con POST /api/v1/pld/profile y POST /api/v1/pld/declarations (autenticados con X-API-Key y X-Client-Id). Para el perfil, enviar datos de nacimiento, nacionalidad, actividad y domicilio confirmado, o usar `addressSource: "verified_ine"` y `addressConfirmed: true` si el titular confirma el domicilio de su INE vigente. La API recupera el domicilio real del expediente verificado, no del texto suministrado por el navegador. No deduce ocupación, nacionalidad ni confirmaciones. Los administradores pueden registrar, consultar y completar esos datos desde Backoffice > Expedientes PLD; el auditor conserva acceso de lectura. Los documentos adicionales, cuando correspondan, se adjuntan desde Backoffice o API del comercio y siguen pendientes de revisión hasta su resolución. Si se registran declaraciones por el comercio, éste debe conservar su evidencia y enviar la versión y referencia reales de aceptación.

El aviso de privacidad se acepta directamente con el casino. Perfect Flow solicita al titular confirmar esa aceptación previa en la misma sesión de retiro, junto con las declaraciones de recursos propios, beneficiario controlador y veracidad. No requiere URL ni versión del aviso para continuar. En Backoffice > Reglas de riesgo > Identificación y expediente PLD, `pldPrivacyNoticeVersion` es una referencia opcional proporcionada por el comercio. No se inventa una versión ni se certifica una firma. La confirmación se registra con fecha, referencia, sesión y origen `customer_confirmed_at_merchant`; el casino conserva la evidencia original de la aceptación.

Rutas del portal (prefijo /withdrawal-api/:portalKey/pld): GET consent; POST session; GET session/:identitySessionId; GET expedient; POST rfc; POST declarations. POST rfc recibe `{}` para validar el RFC existente si aún necesita evidencia, o `{"rfc":"RFC_REAL_DEL_TITULAR"}` si falta o requiere captura. POST declarations recibe `knowsBeneficialOwner`, `dataAccurate: true`, `privacyNoticeAccepted: true` y `declarationConsentVersion` obtenida de GET expedient. No acepta referencias técnicas ni cambios de titular del navegador. POST session conserva Idempotency-Key. Las rutas públicas de profile/documents fueron sustituidas por las rutas autenticadas del comercio y Backoffice.

Rutas Backoffice autenticadas con token de administrador/superadministrador: POST /api/pld/expedients/:websiteUsernameId/profile, /declarations y /documents; GET del expediente conserva el titular y permite consultar archivos y estados. La revisión de documentos existentes continúa por PATCH /api/pld/expedients/:websiteUsernameId/documents/:documentId. El servidor Backoffice fija el comercio y operador al comunicarse con Perfect Flow API. Todo está incluido en las colecciones Postman.

El Demo del cliente 1 únicamente abre la URL de Perfect Flow API y consulta el estado del retiro. No crea formularios de expediente propios ni inventa datos para completar un retiro de prueba.

## Identificacion PLD al retirar (politica por comercio)

En Backoffice > Reglas de riesgo > Identificacion y expediente PLD, configura:

- `pldWithdrawalNumber`: numero de retiro desde el que se exige la identificacion. Por defecto 1 (primer retiro).
- `pldAccumulatedAmount`: monto acumulado en la moneda de la politica. Por defecto 0 (criterio monetario desactivado).

Cualquiera de los criterios activa la validacion. Se consideran los retiros autorizados, pagados o devueltos de todo el historial del jugador y el retiro solicitado, sin contar borradores, cancelados o reintentos. Si el importe o moneda no permiten calcular un monto configurado, se solicita identificacion en vez de asumir cero. El parametro de negocio no sustituye los calculos regulatorios de operaciones vinculadas, depositos y avisos. Los controles KYC, bancarios y de riesgo previos permanecen.

Con `PLD_IDENTITY_ENABLED=true` (predeterminado en instalaciones nuevas de Enterprise), la API permite abrir la sesion de retiro al titular con KYC previo. Tras elegir y confirmar la cuenta y comprobar RFC cuando corresponde, si se alcanza un umbral y falta expediente, el mismo portal solicita las evidencias. No crea movimiento financiero ni autoriza hasta completar los requisitos, y vuelve a comprobar PLD y riesgo en la transaccion final. Los siguientes retiros reutilizan evidencia vigente. La politica no sustituye revision regulatoria ni avisos. El modulo desactivado conserva los controles KYC y bancarios existentes; no se realiza captura biometrica sin consentimiento.

Postman: usa GET /api/risk/policy y PUT /api/risk/policy desde Backoffice con token y version vigente. POST /api/v1/withdrawals/session devuelve el portal sin exigir previamente PLD cuando KYC y demas requisitos iniciales estan confirmados. POST /withdrawal-api/:portalKey/select-account devuelve scenario pld_required, codigo PLD_WITHDRAWAL_REQUIRED y data.pending si se requiere el expediente. GET /withdrawal-api/:portalKey/state permite reanudar esa misma seleccion. Completa los pasos PLD en el portal y vuelve a confirmar la cuenta en la misma sesion.

## Activacion, facturacion y reportes de identidad

En Backoffice > Reglas de riesgo > Identificacion y expediente PLD, el interruptor `settings.pldEnabled` permite activar o desactivar el control automatico. Desactivado: el retiro conserva las comprobaciones KYC, titularidad bancaria y riesgo anteriores; no abre nuevas sesiones de INE. Los expedientes, consumos y alertas historicos permanecen. Las sesiones ya abiertas pueden finalizar y reconciliarse. La instalacion requiere `PLD_IDENTITY_ENABLED=true` para habilitar el proveedor. El interruptor no sustituye las obligaciones legales del comercio.

El Demo no tiene boton independiente ni un flujo PLD alternativo. Perfect Flow API presenta la captura de Verificamex embebida en el portal de retiro o permite escanear un QR generado localmente; no abre otra ventana. El iframe de integracion del comercio tiene que delegar los permisos de camara/microfono al portal y a los dos dominios oficiales aprobados del proveedor.

Facturacion: `pld_identity_verification` es un concepto independiente del KYC externo/simulado. Una respuesta final FINISHED o FAILED del proveedor correspondiente a una sesion real registra un evento con cantidad 1 y referencia de sesion, idempotente. Las consultas de estado, reutilizacion, intentos pendientes y fallo de comunicacion sin resultado confirmado no crean cargos. Si el proveedor confirma el resultado pero el archivo local no se ha archivado, el consumo se conserva y el expediente permanece pendiente hasta reconciliarse. Enterprise permite definir su tarifa USD por cliente; no se aplica un precio inventado ni se reescriben cierres historicos.

Backoffice > PLD > Expedientes presenta el reporte de validaciones: filtros por usuario, estado, fechas y pagina; sesion, resultado, coincidencia facial, motivo, fecha y consumo. GET /api/pld/identity-sessions (Bearer) y GET /internal/backoffice/pld/identity-sessions (puente autenticado y clientId); sin body. No incluye CURP, RFC, archivos, enlaces privados ni valores cifrados. Las notificaciones de identidad incluyen revision, fallo, comunicacion no confirmada y coincidencias de CURP dentro del mismo comercio. Atender la alerta no modifica el dictamen de identidad ni autoriza un retiro.

### Enlace de captura V3

Conservar exactamente el campo `verification_url` de la respuesta POST V3, incluyendo el parametro firmado `t`. El proveedor puede entregar `validacionidentidad.com` o `kyc.verificamex.com` por HTTPS. El UUID de la ruta de captura puede ser distinto del campo `uuid` de la respuesta, como se confirmo con el servicio real. El campo `uuid` identifica la sesion que se consulta por API V2; el identificador de la URL pertenece al portal de captura y no debe compararse ni reemplazarse. La consulta del resultado comprueba el UUID de API y `optionals.perfectFlowSessionId` para mantener el vinculo con el expediente. No sustituirlo por `form_url` del listado V2: este enlace no incluye la firma necesaria para la captura. Las sesiones abiertas con enlaces anteriores incompatibles requieren una nueva intencion consentida; no se alteran las identidades aprobadas.

### Continuar la captura desde el teléfono

El portal de retiro de Perfect Flow API ofrece dos opciones: captura en computadora dentro del mismo portal, o escanear desde el telefono un QR local con la URL firmada de la misma sesion de Verificamex. No crea otra sesion ni envia el enlace a un generador externo. El portal consulta el resultado hasta su confirmacion y conserva el expediente cifrado. El QR se retira al terminar la captura o cerrar el flujo. No se requiere numero telefonico.

### Custodia de evidencia de identidad

Perfect Flow API conserva en la base operativa del comercio (GridFS `pld_evidence`) una copia cifrada AES-256-GCM de cada imagen, PDF y video que Verificamex entrega. El expediente registra la referencia local, tipo MIME, tamaño y hash SHA-256. Los videos WebM y MP4 se conservan hasta 32 MiB por archivo; las imágenes y PDFs hasta 8 MiB. Las URLs firmadas se usan solo para la descarga; no son los documentos del expediente.

Se archivan los intentos finalizados incluso cuando la identidad queda rechazada o en revisión. Una aprobación nueva con resultado 100 requiere que la evidencia de anverso, reverso y al menos un video quede almacenada. Si falta una descarga se registra el estado pendiente y se vuelve a consultar la sesión existente, sin crear otra verificación, repetir facturación ni cambiar dictámenes finales. El Backoffice del comercio puede consultar y descargar las evidencias por intento mediante sus rutas autenticadas, con auditoría de acceso. Enterprise solo recibe resúmenes sin archivos ni biometría.

### Marca de Perfect Flow en la captura

La API agrega `custom_branding` al body de creación de sesión de identidad V3. El logo oficial se conserva en `perfect-flow-api/public/shared/perfect-flow-wordmark.png` y se envía como Data URI PNG Base64, sin depender de Postimg ni de una URL de desarrollo. Webpack copia el recurso a `public-build/shared` para producción. Los colores del portal son `#AD1C66` y `#202938`. La marca se aplica a las sesiones nuevas.

## Señales opcionales de registro y juego

Los endpoints `POST /api/v1/accounts/profile` y `POST /api/v1/rfc/profile` aceptan los siguientes campos opcionales:
```json
{
  "registrationIp": "192.0.2.10",
  "registrationDeviceId": "device-demo-001",
  "registrationDeviceMac": "02:00:00:00:00:AB"
}
```
Se conserva el primer valor informado de cada campo; abrir sesión nuevamente no lo sustituye. En cada `POST /api/v1/deposits` se admiten `gameIp` (alias compatible de `clientIp`), `deviceId` y `deviceMac` como señales de juego. El identificador opaco no es una MAC. La IP admite IPv4/IPv6; la MAC válida de 48 bits se normaliza a mayúsculas separadas por dos puntos (admite valor compacto, con guiones o con dos puntos). Una MAC vacía o ausente es opcional, y si se proporciona un valor inválido se devuelve `INVALID_DEVICE_MAC` (400). No deben enviarse direcciones de marcador, broadcast o multicast. No se presupone identidad por coincidencia de IP o MAC.

Backoffice > Reglas de riesgo: Dispositivo coincidente, IP coincidente y MAC coincidente comparan registros y operaciones del mismo comercio dentro del periodo configurado. Se cuentan otros usuarios únicos, sin duplicar registros ni depósitos. Si la regla está activa, se generan avisos de registro o depósito y la señal se vuelve a comprobar en el retiro. Una IP compartida puede ser red familiar, VPN o red móvil; revisar contexto antes de decidir. Las coincidencias no prueban fraude.

Demo: después de acceder y seleccionar el perfil, POST /client-api/profile/register comunica la IP observada por el backend y un UUID local del navegador si está disponible. Cada depósito comunica su IP de juego. En la configuración del laboratorio se pueden declarar (por separado) la MAC de registro y la MAC de juego, opcionales. Si no se conocen, se dejan en blanco. La MAC no se puede obtener de un navegador convencional. La regla MAC coincidente usa `sharedMacMinimum` (mínimo de otros jugadores), con alertas `SHARED_MAC` y motivo de evaluación `shared_mac`; conserva referencias de coincidencias sin exponer la MAC sin procesar. En localhost/proxy de desarrollo se observará loopback; no se inventa una IP pública. En despliegues con proxy, DEMO_TRUST_PROXY_HOPS se configura sólo si el número de saltos corresponde a infraestructura controlada y no hay acceso directo al servicio; por defecto no se confía en X-Forwarded-For. Los valores no son factores de autenticación.

## Exportación corporativa del expediente

La reforma de las Reglas de Carácter General, Anexo 3, inciso b), numerales ii), iii) y iv), establece para los supuestos aplicables: constancia CURP o cédula fiscal cuando el titular cuente con ellas (la constancia CURP puede omitirse si figura en identificación oficial); comprobante de domicilio si la identificación no lo contiene o no coincide; constancia firmada de la pregunta sobre beneficiario controlador y, si lo conoce y dispone de información, identificación y documentación correspondiente. La ocupación se recoge cuando se establece relación de negocios. Fuente: https://dof.gob.mx/nota_detalle_popup.php?codigo=5795797 . La versión del aviso de privacidad es trazabilidad interna, no sustituye una firma ni acredita por sí sola cumplimiento integral.

Backoffice > Expedientes PLD muestra los datos en tarjetas y conserva estados pendientes. Crear PDF genera el resumen corporativo con identificadores, fiscal, perfil, declaraciones, consentimiento, monitoreo e inventario. Descargar ZIP contiene PDF, expediente.json, inventario.json con SHA-256 de archivos y todas las evidencias archivadas devueltas por la consulta de exportación, incluidos intentos anteriores. No inicia sesiones ni descarga archivos del proveedor. PDF y ZIP requieren token Backoffice y alcance del comercio, mantienen auditoría y no se guardan en disco en el servidor. Por seguridad, si hay más de 1000 documentos/intentos, 2000 eventos de auditoría o 128 MiB de evidencias, se rechaza la exportación en lugar de entregar un ZIP parcial. Los archivos pueden descargarse individualmente.

GET /api/pld/expedients/:websiteUsernameId/export/pdf y /export/zip; respuesta binaria. Categorías adicionales de documentos: curp_certificate, beneficial_owner_declaration, beneficial_owner_identification, representation_document, privacy_notice_evidence. No se considera una declaración firmada únicamente por generar el PDF.

## 9. Alcance del expediente para casinos en línea de México (28/11/2026)

Perfect Flow sirve como proveedor de verificación de identidad, titularidad y monitoreo de pagos del casino; el permisionario sigue siendo responsable de identificar a sus jugadores y cumplir sus obligaciones. El expediente y el PDF están orientados a juegos con apuesta por internet (LFPIORPI, artículo 17, fracción I), no a los requisitos de apertura de cuentas bancarias.

| Control del casino | Alcance actual |
| --- | --- |
| Identificación previa a la actividad vulnerable por vía electrónica (reglas, art. 18) | El comercio debe asegurarla. El control de retiro es adicional; no define cuándo nace la obligación legal. |
| Identidad, edad, INE, CURP y prueba de vida | Verificamex y evidencias archivadas en el expediente. La edad debe comprobarse antes de permitir apostar. |
| RFC, domicilio, ocupación, declaraciones y documentos | Captura y revisión documental en API/Backoffice; aplicar anexos según tipo y situación del jugador. |
| Beneficiario controlador | Registrar declaración acreditada y conservar la constancia firmada; si conoce a otro titular, recabar los datos/documentos correspondientes. |
| Titularidad de la cuenta de retiro y pagos | Validación bancaria y reglas existentes. No sustituye la identificación del jugador. |
| Identificación: 325 UMA; aviso: 645 UMA | Umbrales sectoriales publicados por SAT. En 2026 equivalen a $38,125.75 y $75,664.95. No son únicamente montos de depósitos o retiros. No usar montos fijos en pesos para años posteriores. |
| Historial y acumulación de operaciones | Perfect Flow aporta pagos observados; falta integrar apuestas, premios y demás operaciones del casino, sus fechas y la clasificación/acumulación legal. Los seis meses calendario de la vista operativa no son el cálculo legal de acumulación. |
| Clasificación de riesgo, listas/PEP y perfil transaccional | Se requieren fuentes y evidencia del casino; las alertas técnicas actuales no sustituyen estos controles. |
| Avisos regulatorios | Falta integrar preparación, revisión, presentación y acuse oficial del aviso de juegos y sorteos. El PDF/ZIP no es un aviso oficial. |
| Conservación | Evidencias cifradas y exportación autorizada; el permisionario debe garantizar retención legal, respaldo, recuperación y acceso ante requerimientos. |

La reforma de las reglas entra en vigor el 30/11/2026 en general, con transitorios (por ejemplo, las disposiciones de clasificación del riesgo, conocimiento del cliente y beneficiario controlador de los nuevos capítulos se aplican a operaciones desde el 01/03/2027). Revisar el manual del permisionario, anexos aplicables, permiso y obligaciones de avisos conforme a las fechas de entrada en vigor. La opción de desactivar el control de retiros de Perfect Flow no desactiva las obligaciones del casino.

Fuentes:
- SAT: https://sppld.sat.gob.mx/pld/interiores/juegosysorteos.html (incluye formatos oficiales y fechas de transición).
- SAT: https://sppld.sat.gob.mx/pld/interiores/umbrales.html
- DOF, reglas y transitorios: https://dof.gob.mx/nota_detalle_popup.php?codigo=5795797
- Reglamento de la Ley Federal de Juegos y Sorteos: https://www.diputados.gob.mx/LeyesBiblio/regley/Reg_LFJS.pdf

## 10. Consulta fiscal por corrección o pendiente previo

- La misma sesión conserva la comprobación bancaria y fiscal. Si las evidencias aportadas coinciden, o si el titular acepta expresamente el RFC calculado, no se consume una consulta SAT por el número de retiro.
- Si el titular indica que el RFC mostrado no le pertenece, POST /withdrawal-api/:sessionId/validate-rfc valida el RFC corregido ante Verificamex/SAT y lo coteja con el titular. Una discrepancia bancaria independiente mantiene sus controles/revisión.
- La consulta PLD POST /withdrawal-api/:sessionId/pld/rfc opera si existe una corrección fiscal pendiente en esa sesión o del retiro anterior; si no se necesita y tampoco existe evidencia SAT, responde RFC_SAT_NOT_REQUIRED. Un RFC confirmado por el jugador no se presenta como verificado por SAT.
- Cada consulta real es idempotente por intención. Si falla técnicamente, queda pendiente para el siguiente retiro; una discrepancia real permanece en revisión. El siguiente retiro puede enviar { "clabe": "{{clabe}}" } a validate-rfc o {} a pld/rfc para recuperar el RFC previamente capturado del mismo titular y referencia KYC. El resultado fiscal previamente válido se reutiliza sin una nueva consulta.

## 11. Domicilio e identificación del titular dentro del retiro

Después de aprobar INE y prueba de vida, la misma sesión de retiro pregunta si el domicilio de la identificación corresponde al domicilio actual. Si el titular confirma el domicilio de la INE válida, se registra fecha, origen y vínculo de identidad sin solicitar otro archivo. Si el domicilio difiere o no consta en la identificación, el titular captura su dirección actual y adjunta un comprobante PDF/JPG/PNG (máximo 4 MiB). Se conserva cifrado y vinculado al expediente; requiere revisión desde Backoffice. Un rechazo permite aportar un nuevo comprobante. Las confirmaciones previas de la misma identidad se reutilizan. La confirmación no sustituye los restantes datos del perfil ni las declaraciones.

GET /withdrawal-api/:sessionId/pld/expedient devuelve el paso de domicilio y el texto de INE cuando corresponda a la sesión vigente. POST /withdrawal-api/:sessionId/pld/domicile acepta { "matchesIne": true } o { "matchesIne": false, "address": { ... }, "mimeType": "application/pdf", "contentBase64": "..." }. Se autentica antes de recibir archivos grandes. No acepta identificadores de otro comercio o jugador. Postman incluye ambos ejemplos; usa la variable pldDocumentBase64 sólo con el documento autorizado.

El expediente muestra tipo Credencial para votar, autoridad Instituto Nacional Electoral y CIC (o identificador ciudadano si el proveedor lo entrega). La nacionalidad mexicana se registra como evidencia de la INE auténtica validada; el país de nacimiento se recaba por separado, sin asumir que nació en México. No se inventa el número de identificación si no lo devuelve el proveedor. No se requiere una nueva consulta de CURP por estos pasos. La constancia de beneficiario controlador debe conservarse firmada; una aceptación registrada no equivale por sí sola a una firma certificada. Puede adjuntarse desde Backoffice con la categoría beneficial_owner_declaration, sin permitir que el operador firme en nombre del jugador.

Fuentes: https://identity.docs.verificamex.com/identity-verification-v3/show-verification-session/ ; https://www.ine.mx/credencial/documentos-necesarios/ ; https://dof.gob.mx/nota_detalle_popup.php?codigo=5795797

## Diagnóstico de consultas fiscales

La consulta GET https://api.verificamex.com/identity/v1/miscellaneous/sat/rfc-data/{rfc} devuelve razón social y validez fiscal en el objeto rfc sin envoltura data. La validación de nombre requiere ese dato; el endpoint de validez simple no sustituye la comprobación. Según documentación del proveedor, la consulta fiscal exitosa consume 5 tokens.

Cada intento fallido conserva en FiscalRfcValidation.diagnostic el motivo técnico, código HTTP del proveedor (si lo hubo) y tiempo transcurrido. La bitácora RFC_PROVIDER_DIAGNOSTIC incluye únicamente requestId y estos metadatos; no guarda el cuerpo de error, RFC, nombre, URL ni la credencial. El portal devuelve RFC_PROVIDER_DEFERRED cuando la falla técnica se conserva como pendiente, o RFC_PROVIDER_UNAVAILABLE si no puede confirmar ese estado. No revela diagnósticos internos ni marca el RFC como verificado. No repite la consulta dentro de la misma sesión.

Para separar configuración y saldo de un fallo fiscal, GET https://api.verificamex.com/identity/v1/profile permite revisar autenticación y available_transactions sin enviar un RFC. Un perfil exitoso no prueba que el servicio fiscal del SAT esté disponible. Consulta la documentación oficial: https://identity.docs.verificamex.com/miscellaneous/rfc-fiscal-data/ y https://identity.docs.verificamex.com/authentication/auth-user/.

## 12. Perfil y declaraciones simplificados del casino online

El comercio envía teléfono y correo electrónico válidos al registrar/actualizar al jugador (POST /api/v1/accounts/profile y POST /api/v1/rfc/profile). No se repiten estos campos en la sesión del jugador, ni se presume que están verificados. Los perfiles históricos sin contacto quedan pendientes de información del comercio. El backend normaliza a mayúsculas nombres, apellidos, nacionalidad, país, ocupación, domicilio y demás datos humanos; no transforma correos, credenciales, identificadores técnicos ni contenidos binarios.

La nacionalidad MEXICANA se obtiene de la comprobación INE auténtica. El país de nacimiento MEXICO se deriva exclusivamente cuando la CURP validada corresponde a un código de entidad federativa mexicana. NE o código no concluyente requiere recabar el país real del jugador, sin una segunda consulta de CURP. No se infiere el país de nacimiento simplemente por tener INE.

En una sola sesión: confirmar identidad/INE, confirmar domicilio (sólo pedir comprobante si difiere/no hay domicilio disponible), declarar propiedad de los recursos y si actúa por cuenta propia, declarar si conoce un beneficiario controlador, completar ocupación/país faltantes y confirmar veracidad y la aceptación previa del aviso de privacidad con el casino, sin URL obligatoria. Los datos del comercio ya registrados se reutilizan. Las declaraciones de fondos ajenos o beneficiario conocido requieren revisión del comercio; no equivalen a aprobación automática ni a firma legal certificada. Se conserva la evidencia histórica de aceptación del titular en el expediente, con auditoría. El PDF y ZIP muestran estados, no certifican cumplimiento integral.

La recepción del resultado de identidad usa el webhook y consulta de estado local; los archivos se archivan en un proceso durable con concurrencia acotada, sin volver a crear sesión ni perder evidencias. No se autoriza el retiro si sus requisitos no están completos.

### Contratos del flujo actualizado

- POST /api/v1/accounts/profile y POST /api/v1/rfc/profile: body incluye websiteUsernameId, customerName, phone y email. Datos de ocupación y país de nacimiento pueden aportarse si ya constan al comercio. No enviar el contacto del operador como contacto del jugador.
- GET /withdrawal-api/:sessionId/pld/expedient informa profileRequirements (merchantContactRequired, occupationRequired, countryOfBirthRequired, recordRequired, complete). POST /withdrawal-api/:sessionId/pld/profile recibe sólo occupation y/o countryOfBirth cuando estén pendientes; {} si el expediente necesita registrar datos existentes. El contacto ya proviene de las rutas del comercio.
- POST /withdrawal-api/:sessionId/pld/declarations exige fundsOwnAndOnOwnBehalf y knowsBeneficialOwner (booleanos), dataAccurate, privacyNoticeAccepted, declarationConsentVersion. Si conoce beneficiario, debe declarar beneficialOwnerInfoAvailable y, si dispone, aportar beneficialOwnerName/beneficialOwnerDetails. No se captura el consentimiento en nombre del jugador. El checkbox confirma que ya aceptó el aviso en el casino; no es una nueva aceptación de un aviso mostrado por Perfect Flow.
- POST /api/pld/expedients/:websiteUsernameId/declarations/review, con sesión administrativa Backoffice: declarationFingerprint obtenido del GET del expediente, status accepted o rejected, reason y evidenceReference cuando se acepta. El operador debe contar con evidencia real de la revisión. Una nueva respuesta no borra una situación previa que exige revisión.
- Demo: el perfil ficticio de laboratorio tiene contacto ficticio reservado. Para el jugador personalizado captura teléfono y correo en el laboratorio y envíalos en su perfil; si se usa escenario configurado desde entorno, DEMO_CUSTOMER_PHONE y DEMO_CUSTOMER_EMAIL son los datos del jugador. No usa correo ni contraseña del portal.

## Clientes verificados y consulta SAT pendiente

Backoffice > Expedientes PLD permite filtrar Todos los clientes, Clientes verificados y Clientes no verificados, con paginación y búsqueda por ID. GET /api/pld/expedients?identityStatus=verified|unverified|all&page=1. La API lista los perfiles del comercio, incluso los que nunca iniciaron una verificación, y sólo considera identidad PLD verificada cuando el expediente conserva una sesión aprobada de ese titular vinculada a la referencia KYC registrada. No equivale a afirmar que todo el expediente esté completo ni sustituye las comprobaciones en el retiro.

La consulta fiscal se realiza cuando el RFC requiere corrección o existe una consulta pendiente de un retiro previo. El proveedor dispone de 30 segundos y el portal de 45 segundos para la consulta inicial. Si ocurre un fallo técnico, se conserva el resultado no disponible, el diagnóstico y el RFC capturado; se devuelve RFC_PROVIDER_DEFERRED y no se vuelve a consultar durante la misma sesión. No hay botón de reintento. El siguiente retiro consulta el dato pendiente del mismo comercio, titular y referencia KYC; si se modificó la identidad, no se reutiliza el dato sin cotejo. Si el expediente PLD y la cuenta están acreditados independientemente, el control fiscal adicional puede quedar pendiente para ese siguiente retiro, sin marcar el RFC como verificado. La confirmación obligatoria de titularidad bancaria, la revisión de RFC inválidos o no coincidentes y los controles de riesgo continúan siendo exigibles.
### Facturación de la consulta fiscal SAT

El sexto concepto comercial es `fiscal_rfc_validation`, independiente de `rfc_calculation` e identidad PLD. Al recibir datos fiscales válidos como respuesta del proveedor, se registra un evento por consulta (también si el RFC resulta inválido), en la misma transacción que la evidencia. Fallos técnicos, reintentos de la misma sesión y reutilización de evidencia no generan otro cargo. Enterprise > Empresas > Procesadores y tarifas permite configurar su precio de venta en USD por comercio; no se aplica una tarifa por defecto ni se cobran consultas históricas retroactivamente.

### Integración AWS: estado de calidad y evidencias (03/12/2026)

El flujo operativo se conserva en Verificamex. Amazon Textract y Rekognition tienen adaptadores backend, pero no la captura de Face Liveness integrada en el navegador. No se activa una nueva sesión AWS real por presencia de credenciales ni se pide al titular subir documentos para una sesión no completable. El portal permite consultar el estado sin repetir captura. Biometría sin comprobaciones oficiales INE/CURP no acredita expediente completo. Los fotogramas de auditoría AWS no son video. La facturación distingue Verificamex y AWS sin habilitar doble cargo por sesión. La tecnología no sustituye las obligaciones del casino.

### Captura AWS y expediente (04/12/2026)

El portal ya integra el componente oficial Face Liveness. El flujo híbrido usa AWS para OCR/biometría y Verificamex para Lista Nominal/RENAPO. Se archivan evidencias recibidas cifradas (frente, reverso, referencia, auditoría y comprobaciones oficiales). AWS no entrega video completo; no se acredita este archivo ni se afirma cumplimiento integral por existir fotogramas. Si se requiere video completo, conservar el flujo integral Verificamex. Demo local permite la prueba manual; cliente 2 permanece deshabilitado hasta validar la cámara y evidencia real. El consentimiento de la sesión precede la captura; no se comparte imagen o biometría sin consentimiento. El navegador no recibe claves permanentes, las credenciales de transmisión sólo se mantienen en memoria.

Decisión del propietario 04/12/2026: el flujo híbrido conservará las imágenes de referencia y auditoría AWS, sin repetir la prueba de vida ni comprar una segunda validación de Verificamex para video. El expediente identifica la ausencia de video completo.



## Servicios unitarios fuera de PLD

Perfect Flow también puede prestar OCR frontal, OCR reverso, comparación facial, prueba de vida independiente, Lista Nominal INE, CURP RENAPO y consulta fiscal RFC personal sin activar el expediente PLD de retiros. Se habilitan individualmente por comercio en Enterprise y tienen eventos comerciales unitarios propios. Cada operación queda aislada del expediente y de las decisiones de retiro. Una lectura OCR no comprueba vigencia, una comparación de fotos no prueba presencia en vivo y una validación biométrica aislada no acredita cumplimiento PLD. Las obligaciones del casino siguen siendo las que correspondan a su actividad y a su cliente.

La integración conserva el flujo integral de retiro y las reglas de expediente existentes. Los resultados unitarios no se utilizan automáticamente para aprobar expedientes o retiros. El sistema sólo permite respaldo ante una no-entrega confirmada; una discrepancia de identidad o respuesta incierta requiere seguimiento sin duplicar llamadas.

El portal de prueba de vida independiente abre una captura oficial AWS en navegador móvil, con consentimiento explícito y sin exigir INE. La cámara se abre en contexto seguro. No existe ruta que permita sustituir la prueba de vida por fotografías cargadas.

## Comprobación adicional de identidad del retiro

Esta configuración es independiente del expediente PLD y se administra por comercio en Backoffice → Reglas de riesgo. No sustituye el expediente completo ni cambia su definición. Si ambos flujos están activos, se ejecuta primero el PLD exigible; una captura integral vigente con evidencia compatible puede cubrir los controles adicionales. Si la vigencia es 0, debe corresponder al mismo retiro; no se reutiliza una captura anterior de otra sesión. El resultado de OCR no es una validación de Lista Nominal y la presencia en vivo no acredita por sí sola que el rostro coincida con el documento.

La verificación adicional mantiene un registro `WithdrawalIdentityCheck` cifrado para documentos, referencias de operaciones de identidad, referencia de prueba de vida y huellas ligadas a comercio, usuario, sesión, perfil, cuenta y política. No modifica el expediente, no publica los documentos ni claves en el navegador/alertas y conserva la trazabilidad de facturación mediante las referencias existentes. Las discrepancias o indisponibilidad de un proveedor no se interpretan como verificación exitosa. No se autoriza el retiro por un clic ni por un resultado enviado por el navegador.
