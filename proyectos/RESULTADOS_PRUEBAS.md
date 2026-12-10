## Estilo Xavier integral, matriz completa de sesiones/combinaciones, documentación rápida, Landing renovada y cierre de producción — 8 de diciembre de 2026

Aplicado primero en la fuente oficial `Demoperfectflow/proyectos` (`perfect-flow-api`, `perfect-flow-enterprise`, `perfect-flow-backoffice`, `perfect-flow-liveness`, `Demo`, `landingPerfectFlow`, `postman`, `GUIA_INTEGRACION_RAPIDA.md`, `GUIA_INSTALACION.md`, `RESULTADOS_PRUEBAS.md`) y sincronizado byte a byte por SHA-256 hacia `proyectos/` (únicamente los 5 proyectos comunes, `postman/` y guías compartidas; sin copiar `Demo` ni `landingPerfectFlow`, ni alterar `.env`, credenciales, tarifas ni bases de datos).

- **Ajuste visual de botón "Cerrar" en modales MFA (`mfa.css` en Enterprise y Backoffice):** `.pf-mfa .pf-mfa__secondary` limpia explícitamente el gradiente heredado (`background: #ffffff; background-image: none; color: var(--navy, #141d30); border-color: #cbd5e1;`).
- **Alineación integral al estilo de Xavier (`AGENTS.md` + `documentacion/ESTILO_XAVIER.md`):**
  - Eliminación total de helpers emisores/wrappers (`respond`, `reply`, `fail`, `respondError`, `sendError`, `send`, `run`, `relay`) en los 11 controladores pendientes (`perfect-flow-api`, `perfect-flow-enterprise`, `perfect-flow-backoffice`, `Demo`), dejándolos como funciones `async` exportadas con validación visible, retornos tempranos, `try/catch` explícito y `res.status(...).json(...)` (`controllerEmitters: 0`).
  - Separación por capas en `perfect-flow-liveness` (`src/services/imageValidation.service.js`, `src/controllers/liveness.controller.js`, `src/app.js`).
  - Refactorización de `perfect-flow-api/public/shared/InternalLivenessCapture.js` a componente de clase reutilizable (`constructor -> render -> updateStep -> destroy`) conservando compatibilidad con `mountInternalLivenessCapture`.
- **Correcciones reales detectadas con pruebas exhaustivas de matriz:**
  - `identityVerificationSession.service.js`: `assertPolicySnapshotCompatible` valida servicios internos (`name_matching`, `ine_document_math`) mediante `assertCommercialCapabilityEnabled`, evitando `409 IDENTITY_SESSION_POLICY_CHANGED` dentro de `/api/v1/kyc-sessions`.
  - `standaloneIdentityProvider.service.js`: `ine_document_math` extrae líneas MRZ desde `backFields.mrzLine1..3` o `backFields.mrz` además de `body.mrzLines`.
  - `merchantProductPolicy.service.js`: exige incondicionalmente los servicios obligatorios (`name_matching`, `ine_document_math`, `withdrawal_management`) al habilitar sesiones aunque no se envíe `sessionCompositions`.
  - `integration.controller.js`: `GET /api/v1/capabilities` expone `block`, `aliasEndpoint`, `executionModel`, `executionModelLabel`, `mandatoryServices`, `composition` y `mandatoryInSessions`.
- **Documentación fácil de integrar y colecciones Postman:** nueva `GUIA_INTEGRACION_RAPIDA.md` (5 pasos cURL + Node.js `fetch` por los 3 bloques), actualización de `GUIA_INSTALACION.md`, actualización de la guía interactiva de Landing (`guides/endpoints.js`, `GuideExamples.js`, `documentation.html`) y nueva carpeta *"Sesiones KYC y Servicios Independientes (v2026)"* en las 3 colecciones Postman (resolviendo `{{identitySessionId}}` con 0 variables faltantes).
- **Mejora visual de `landingPerfectFlow`:** nueva sección de 3 bloques (`#bloques`), estudio interactivo de integración API (`IntegrationShowcase.js` + `#integracion`), hoja de estilos `landing-premium.css`, iconos geométricos SVG limpios (0 emojis) y cobertura unitaria en `tests/integration-showcase.test.js`.

### Resultados verificados (aislados con `pruebas/solo-local.cjs`, fixtures sintéticos, sin `.env`, Atlas ni proveedores externos)

| Verificación | Oficial (`Demoperfectflow/proyectos`) | Copia (`proyectos`) |
|---|---|---|
| Suite completa `perfect-flow-api` (`102` archivos con `--experimental-vm-modules` + `pruebas/solo-local.cjs`, incluye nueva matriz `all-sessions-and-combinations.test.js` y contratos Postman/Guía) | **1,433 aprobadas / 0 fallos / 9 omitidas** (`1,442` total) | Misma fuente SHA-256 (`0` diffs) |
| Suite `perfect-flow-liveness` (ONNX C++ real: YuNet + MiniFASNetV2 + MobileFaceNet, auth HTTP, degradación `/health` 503 y espejo) | **5 aprobadas / 0 fallos** | **5 aprobadas / 0 fallos** |
| Suite completa `perfect-flow-enterprise` (backend + frontend, incluye combinaciones bancarias auto/manual, `ine_document_math`, `withdrawal_management` y `per_service` vs `package`) | **1,093 BE + 45 FE aprobadas / 0 fallos** | Misma fuente SHA-256 (`0` diffs) |
| Suite completa `perfect-flow-backoffice` (backend + frontend) | **10 BE + 71 FE aprobadas / 0 fallos** | Misma fuente SHA-256 (`0` diffs) |
| Suite completa `Demo` (backend + frontend) | **87 BE + 158 FE aprobadas / 0 fallos** | No aplica (solo oficial) |
| Suite completa `landingPerfectFlow` (backend + frontend, incluye `integration-showcase.test.js`) | **6 BE + 20 FE aprobadas / 0 fallos** | No aplica (solo oficial) |
| Compilación de producción (Babel + Webpack) | **9/9 PASS** (API, Enterprise BE/FE, Backoffice BE/FE, Demo BE/FE, Landing BE/FE) | **5/5 PASS** (API, Enterprise BE/FE, Backoffice BE/FE) |
| Auditoría sintáctica (`pruebas/source-audit.js`) | `736 JS, 70 CSS, 2,487 localImports, 0 findings` | Incluida en mismo audit (`0 findings`) |
| Sincronización SHA-256 (5 proyectos comunes + `postman/` + 3 guías compartidas) | **1,021/1,021 archivos idénticos** (`0` diffs, `0` faltantes, `0` sobrantes) | **1,021/1,021 archivos idénticos** |

**Limitaciones reales y alcances no ejecutados (declaración honesta):**
- Las 9 pruebas omitidas en `perfect-flow-api` y las suites `*.mongo.test.js` requieren una instancia local de `mongod` en modo replica set (no instalado en esta máquina); todas las demás pruebas se ejecutaron en aislamiento local con `pruebas/solo-local.cjs` sin contactar MongoDB Atlas, proveedores externos reales ni modificar ningún `.env` o servidor vivo.

---

## Motor OCR interno propio (`perfect-flow-ocr`), respaldo transparente AWS y reemplazo auditable post-OCR — 6 de diciembre de 2026

Aplicado primero en la fuente oficial `Demoperfectflow/proyectos` (`perfect-flow-api`, `perfect-flow-enterprise`, `perfect-flow-ocr`, `GUIA_INSTALACION.md`, `RESULTADOS_PRUEBAS.md`) y sincronizado byte a byte por SHA-256 hacia `proyectos/`, sin modificar `.env`, credenciales, tarifas activas ni bases de datos.

- **Microservicio OCR propio (`perfect-flow-ocr`):** servicio HTTP independiente en Node.js (módulos ES, `node:http` nativo, 0 dependencias externas obligatorias, autenticación en tiempo constante con `X-Internal-OCR-Secret`, `GET /health`, `POST /internal/ocr/ine/front`, `POST /internal/ocr/ine/back`), más contenedor listo para despliegue `perfect-flow-ocr/python-onnx/` (FastAPI + RapidOCR/PaddleOCR ONNX con proyección de coordenadas ROI a tarjeta completa y comparación de secreto en tiempo constante).
- **Respaldo transparente a Amazon AWS y eventos separados en Facturación / Enterprise (ocultos al cliente):**
  - `perfect_flow_ocr` registrado como proveedor independiente en `ine_ocr_front` / `ine_ocr_back` con costo externo de referencia `$0.00`. Si el OCR propio resuelve completo y supera la validación matemática de 3 vías, se registra 1 evento `identity_ocr_front_internal` / `identity_ocr_back_internal` y **0 llamadas a AWS**.
  - Ante error o lectura incompleta del OCR propio, entra Amazon AWS de forma transparente para el usuario final registrando 2 `eventType` distintos en `BillingEvent`: el intento interno (`identity_ocr_*_internal`, `status: "fallback_triggered"`, `providerStatus: "FALLBACK_TO_AWS"`, excluido de doble cobro comercial) y la ejecución AWS (`identity_ocr_*_aws`, `status: "billable"`, `verificationSource: "aws"`).
  - Ninguna respuesta pública o pantalla del portal expone nombres de proveedores o motores (`perfect_flow_ocr`, `paddleocr`, `amazon`, `aws`, `textract`, `bedrock`, `verificamex`).
- **Precisión OCR y contrato orientado a datos:**
  - Fusión multi-foto anti-holograma (`fuseAntiGlareFrames` / `fuseRectifiedBurstJpegs` en `DocumentPhoto.js` y `DocumentBurst.js`) sobre ráfaga de tomas rectificadas, conservando inmutable `originalImage`.
  - Extracción por zonas ROI sobre imagen rectificada (`src/utils/ineRoiLayout.js`: `NOMBRE`, `CURP`, `FECHA_NACIMIENTO`, `VIGENCIA`, `DOMICILIO`, `MRZ_BAND`, `CIC_ID_BAND`).
  - Validación matemática determinista de 3 vías (`src/utils/ineOcrValidation.js`, sin adivinar caracteres): dígito verificador CURP RENAPO módulo 10, dígitos verificadores ICAO-9303 del MRZ TD1 (CIC, nacimiento, vigencia y dígito compuesto) y cruce determinista frente ↔ reverso ↔ CURP.
  - Contrato uniforme `ocrData` (`datos`, `confianzaPorCampo`, `validaciones`, `camposConInconsistencia`, `rfcRecalculado`), con enmascaramiento estricto en el portal público y preservación exacta de `documentReadings`.
- **Reemplazo auditable de datos inconsistentes, recálculo RFC y pase de retiro:** política explícita por comercio `withdrawalIdentityAutoReplaceFromOcr` (predeterminada en `false` en `WithdrawalRiskSchema`); cuando está habilitada y los datos INE confiables concuerdan con la titularidad bancaria, reemplaza atómicamente los campos inconsistentes en `WithdrawalProfile`, recalcula el RFC (`generarRfc`), guarda auditoría de evento/fecha/hora (`triggerEventType`, `triggerOperationId`, `replacedFields`, `rfcBefore`, `rfcAfter`, `replacedDate`, `replacedTime`, `replacedAtUtc`) en `IdentityCorrection.replacementAudit` y `WithdrawalProfile.lastIdentityReplacement` / `identityReplacementHistory`, rehabilita la cuenta y deja pasar el retiro (`status: "verified"`, `ready: true`).

### Resultados verificados (aislados con `pruebas/solo-local.cjs`, fixtures sintéticos, sin `.env`, Atlas ni proveedores reales)

| Verificación | Oficial (`Demoperfectflow/proyectos`) | Copia (`proyectos`) |
|---|---|---|
| Compilación `perfect-flow-api` (Babel 249 archivos + Webpack producción) | **PASS** (0 errores) | **PASS** (0 errores) |
| Compilación `perfect-flow-enterprise` (Babel BE 129 archivos + Webpack FE) | **PASS** (0 errores) | **PASS** (0 errores) |
| Suite unitaria completa `perfect-flow-api` (`97` archivos con `pruebas/solo-local.cjs`, incluye `internal-ocr-and-replacement.test.js` 3/3) | **1,404 aprobadas / 0 fallos / 14 omitidas** (`1,418` total) | **1,404 aprobadas / 0 fallos / 14 omitidas** (`1,418` total) |
| Suite unitaria completa `perfect-flow-enterprise/backend` (con `ENTERPRISE_JWT_SECRET` sintético para MFA, sin `*.mongo.test.js`) | **1,055 aprobadas / 0 fallos** | **1,055 aprobadas / 0 fallos** |
| Suite unitaria completa `perfect-flow-enterprise/frontend` | **44 aprobadas / 0 fallos** | **44 aprobadas / 0 fallos** |
| Auditoría sintáctica (`pruebas/source-audit.js`) | `729 JS, 68 CSS, 2,463 localImports, 0 findings` | Incluida en mismo audit (`0 findings`) |
| Sincronización SHA-256 (`perfect-flow-api` 430 + `perfect-flow-enterprise` 320 + `perfect-flow-ocr` 6 + guías 2) | **758/758 archivos idénticos, 0 diferencias** | **758/758 archivos idénticos, 0 diferencias** |
| Chromium `document-photo.browser.js` + `document-burst.browser.js` | **PASS** | **PASS** |
| Chromium `withdrawal-identity-check.browser.js` | **18/18 PASS** | **18/18 PASS** |
| Chromium `identity-correction.browser.js` | **5/5 PASS** | **5/5 PASS** |
| Chromium `document-capture-intelligent.browser.js` | **18/18 PASS** | Verificada en oficial (`18/18 PASS`) |

**Limitaciones reales y alcances no ejecutados (declaración honesta):**
- Python y Docker no están instalados en esta máquina Windows, por lo que el motor opcional `perfect-flow-ocr/python-onnx/` (`FastAPI + RapidOCR/PaddleOCR ONNX`) se dejó completo y listo para despliegue en contenedor Linux/Docker, mientras que el microservicio HTTP `perfect-flow-ocr` en Node.js, la validación matemática de 3 vías, el respaldo transparente a AWS, los 2 `eventType` separados en `BillingEvent` / Enterprise, el reemplazo auditable con recálculo RFC y el pase de retiro se ejecutaron y verificaron de extremo a extremo en pruebas HTTP y unitarias locales bajo `pruebas/solo-local.cjs`.
- Las 14 pruebas omitidas de API y las suites `*.mongo.test.js` de Enterprise requieren una réplica local de MongoDB (`mongod` no instalado localmente); no se contactó MongoDB Atlas ni proveedores reales (AWS/Verificamex/STP) ni se alteró ningún `.env`.

---

## Calidad de captura documental antes de Amazon (cierre segunda reauditoría QA) — 6 de diciembre de 2026

Aplicado primero en la fuente oficial `Demoperfectflow/proyectos/perfect-flow-api` (más `GUIA_INSTALACION.md` y colecciones Postman) y sincronizado byte a byte por SHA-256 hacia `proyectos/`, manteniendo sin cambios `.env`, credenciales, tarifas, bases de datos y compatibilidad total de contratos HTTP/Postman vigentes.

- **Procesado local selectivo sin degradar y versión completa/optimizada/original (`DocumentPhoto.js`):** `shouldEnhanceDocument` evita aplicar filtros LAB/CLAHE/unsharp y matrices innecesarias en fotos grandes limpias (`>= 1560 px`, luz uniforme y contraste bueno) o fuera de presupuesto móvil (`> 2.6 MP`), conservando `selectedVersion: "full_rectified"` y `upscaleFactor = 1`; cuando sí se requiere mejora (resolución moderada `720..1559 px`, sombra desigual o bajo contraste), aplica ampliación bicúbica selectiva (`cv.INTER_CUBIC`, hasta `2x`, `<= 2.6 MP`, `<= 2 MB` JPEG) y mejora clásica moderada en canal L (LAB); la evaluación óptica base siempre corre sobre la rectificada sin filtros (jamás enmascara desenfoque, oscuridad ni reflejos).
- **Revisión local estricta cero-PII, bloqueo objetivo, MRZ línea 2 y fusión sin contradicciones (`DocumentLocalOcr.js`, `DocumentCapture.js`, `DocumentBurst.js`):**
  - Bloqueo restrictivo ante defecto objetivo comprobado localmente en frente (`low_legibility`: confianza `< 58` o proporción legible `< 38%`) y reverso (`back_low_legibility`), estableciendo `failure: "unreadable"`, sin checkbox de aceptación manual y pidiendo repetir únicamente ese lado; los defectos ópticos nunca admiten checkbox.
  - Frente con texto genérico (`0` señales críticas y `< 2` rótulos INE) nunca se marca como `ready`; ante fallo técnico/incertidumbre o timeout en dispositivo lento (`reason: "timeout"`) muestra estado inconcluso honesto (`Revisión local inconclusa`, `Tiempo local agotado: revisa o repite`) y reintento gratuito sin envío automático.
  - En `DocumentLocalOcr.js`, asociación estricta de `fecha de nacimiento` con rótulo `NACIMIENTO` (rechazando `FECHA EMISIÓN`/`REGISTRO`/`VIGENCIA` y ambigüedades), rechazo de `CALLE`/`COLONIA`/domicilio como valor de `nombre`, rechazo de `CLAVE DE ELECTOR` como `CURP`, reconocimiento de confusiones tipográficas justificadas (`NOMBFE`, `NACIMIENT0`, `V1GENCIA`), cumplimiento estricto de `maxSide` y `maxPixels` en `prepareZoomedOcrRegion` (con tope `<= 2 MB` JPEG y limpieza en `finally`).
  - **MRZ parcial (`mrzSecondLineCount === 0`):** nunca declara toda la zona confirmada ni omite el rescate por ser `readable`; si hay presupuesto ejecuta segunda pasada local dirigida a la banda MRZ línea 1/2 (`focusLine2: true`, mismo worker, $0 externo) y, si línea 2 sigue ausente, deja revisión explícita (`status: "review"`, `reason: "partial_mrz"`, 0 POST automático) diferenciando en checklist y chips `MRZ línea 1 (IDMEX)` (`good`) frente a `MRZ línea 2 (datos)` (`warning`).
  - **Fusión entre pasadas locales sin OR/MAX contradictorio:** compara evidencia de pase 1 y pase 2 exclusivamente en memoria temporal (liberada en `finally` y jamás devuelta ni registrada); ante discrepancia en cualquier campo (frente o reverso) pone ese campo en `0`, reporta `conflictingFieldCount >= 1` y deja `status: "review"`, `reason: "conflicting_local_passes"` sin inventar ni reconciliar caracteres y con cero exposición de texto sensible.
  - Comparación local `image` (optimizada) vs `fullImage` (rectificada limpia) dentro del presupuesto compartido en `DocumentCapture.reviewLocalLegibility` con rescate automático a `fullImage` (`fallbackToFullRectified: true`, $0 externo, original inmutable). En `DocumentBurst.js`, un fotograma de vídeo alternativo sin documento detectado ni texto legible nunca desplaza a tomas nativas con defecto óptico comprobado (`failure: "unreadable"`).
- **Conservación segura de originales en sesiones compuestas sin omisión silenciosa (`SessionOriginalBudget.js`, `public/identity-session/index.js`, `StandaloneIdentityOperation.js`, `standaloneIdentityOperation.service.js`, `standaloneIdentityProvider.service.js`, `GUIA_INSTALACION.md`, Postman):** compatibilidad total hacia atrás sin ampliar límites globales del servidor (6 MiB); acepta opcionalmente `originalImage` (`ine_ocr_front`/`ine_ocr_back`) y `sourceOriginalImage` (`face_comparison`), sellados cifrados (`encryptedOriginalEvidence` con `select: false`, `originalImageDigest` SHA-256), enviando al proveedor siempre la derivada optimizada. En el portal de sesión compuesta, si el agregado supera el presupuesto seguro (`5.5 M` base64), intenta compresión JPEG acotada del original cuando es viable y, si aún excede, bloquea el envío con aviso claro para repetir/comprimir dentro de límites en lugar de omitir silenciosamente el original. La prueba de vida permanece exclusivamente en vivo.
- **Amazon después (`awsBedrockIne.service.js`, `WithdrawalIdentityCheckFlow.js`):** Textract principal + Bedrock Nova Pro regional como respaldo aprobado (`textract_bedrock_fallback`), verificado con pruebas simuladas de respuesta completa, incompleta rescatada, ambigua/contradictoria, fallo confirmado (`not_sent`, 0 cobro comercial), fallo incierto (`uncertain`, sin reenvío ni cobro duplicado) e idempotencia.

### Resultados verificados (aislados con `pruebas/solo-local.cjs`, fixtures sintéticos, sin `.env`, Atlas ni proveedores reales)

| Verificación | Oficial (`Demoperfectflow/proyectos`) | Copia (`proyectos`) |
|---|---|---|
| Compilación Babel (245 archivos) + Webpack producción (`npm.cmd run build`) | **PASS** (0 errores) | **PASS** (0 errores) |
| Suite unitaria completa API (`96` archivos con `pruebas/solo-local.cjs`) | **1,363 aprobadas / 1,377 total / 0 fallos / 14 omitidas** (MongoDB réplica real) | **1,363 aprobadas / 1,377 total / 0 fallos / 14 omitidas** |
| Contratos Postman (`postman-artifacts`, `postman-routes-http`, `unified-postman`, incluidos arriba) | **433/433 PASS** (0 fallos) | **433/433 PASS** (0 fallos) |
| Auditoría sintáctica (`pruebas/source-audit.js`) | `727 JS, 68 CSS, 2,449 localImports, 0 findings` | Incluida en mismo audit (`0 findings`) |
| Sincronización SHA-256 `perfect-flow-api` + Postman + `GUIA_INSTALACION.md` + `RESULTADOS_PRUEBAS.md` | **422/422 archivos API + colecciones + docs idénticos, 0 diferencias** | **422/422 archivos API + colecciones + docs idénticos, 0 diferencias** |
| Chromium `document-photo.browser.js` (OpenCV WASM: `highRes` limpia sin filtros, 2x selectivo, reflejo, desenfoque por zonas, 90/180/270°, vertical, corte, full+opt+original) | **PASS** | **PASS** |
| Chromium `document-burst.browser.js` (ráfaga, movimiento, reflejo, corte) | **PASS** | **PASS** |
| Chromium `document-local-ocr.browser.js` (Tesseract WASM: 4/4 campos críticos frente, falta de vigencia con 2ª lectura ampliada `<=2x`, MRZ reverso, 0 PII, 0 red externa) | **PASS** | **PASS** |
| Chromium `document-capture-intelligent.browser.js` (`320/390/430/1280 px`, bloqueo `low_legibility` sin checkbox, genérico 0 señales, dispositivo lento timeout honesto + reintento gratis, MRZ parcial línea 1 vs 2) | **17/17 PASS** | **17/17 PASS** |
| Chromium `withdrawal-identity-check.browser.js` (`320/390/430 px`, consentimiento activo + foto insuficiente -> 0 POST -> recaptura 4 señales -> 1 POST, recarga en vista previa, liveness en vivo) | **18/18 PASS** | **18/18 PASS** |
| Chromium `aws-liveness.browser.js` (`320/390/430/1280 px`, PLD integral con bloqueo local 0 AWS + recaptura, fuente y `public-build`, permiso denegado, cancelación, bundle bajo CSP) | **9/9 PASS** | **9/9 PASS** |
| Chromium `identity-session.browser.js` (`320/390/430/1280 px`, `ine_ocr_front` bloqueo local 0 POST + `originalImage`, `face_comparison` `sourceOriginalImage` + bloqueo ante exceso sin omisión silenciosa, 2 niveles iframe Demo → portal → liveness) | **8/8 PASS** | **8/8 PASS** |
| Chromium `identity-correction.browser.js` (`320/390/430/1280 px`, sin `ImageCapture`, cámara denegada, corrección post-INE) | **5/5 PASS** | **5/5 PASS** |
| Chromium `document-ocr-assets.browser.js` + `document-opencv.browser.js` (CSP y workers locales) | **2/2 PASS** | **2/2 PASS** |

**Limitaciones y alcances pendientes (declaración honesta):**
- Las pruebas utilizaron fixtures sintéticos sin datos personales, cámara simulada en Chromium (ejecutando suites Chromium en serie para evitar contención artificial de CPU sobre Tesseract WASM) y clientes simulados de AWS Textract/Bedrock con `pruebas/solo-local.cjs`; no se consumieron credenciales ni proveedores reales ni se alteró MongoDB Atlas ni `.env`.
- Las 14 pruebas omitidas corresponden a persistencia/transacciones contra réplica MongoDB real (`mongod` local no instalado en este entorno).
- Queda pendiente únicamente la validación física consentida con teléfonos reales (iOS/Android) e INE física real coordinada con Xavier/QA cuando autoricen pruebas en vivo.

---

## Servicios independientes y sesiones compuestas — 6 de diciembre de 2026

Aplicado primero sobre la fuente oficial `Demoperfectflow/proyectos` y sincronizado por hash SHA-256 únicamente en fuentes comunes (`perfect-flow-api`, `perfect-flow-backoffice`, `perfect-flow-enterprise`, `postman` y documentación común) hacia `proyectos`, conservando intactos `.env`, despliegues, credenciales, bases de datos y sin copiar `Demo` ni `landingPerfectFlow`.

- **Servicios independientes y sesiones compuestas (`perfect-flow-api` + `Demo`):** catálogo real `GET /api/v1/capabilities` fail-closed (`503 CAPABILITIES_UNAVAILABLE`), política comercial versionada por comercio (`MerchantProductPolicy` con `contracted`/`enabled`, `sessionBillingModes: package | per_service` y `webhookPolicy.allowedOrigins`), servicio productivo de riesgo independiente (`POST /api/v1/risk-evaluations`), sesión compuesta de verificación de identidad independiente de PLD (`/api/v1/identity-sessions*`) con `sessionVersion` optimista, `policySnapshot` confrontado en ejecución (`409`), reglas condicionales evaluadas (`409 IDENTITY_SESSION_CONDITION_PENDING`), reuso estricto sólo de evidencia corroborada y vigente ligada a `profileIdentityVersion` (incluida prueba de vida), entrega webhook confiable con lease exclusivo + firma HMAC con secreto independiente + destinos autorizados, y facturación de paquete `identity_verification_session` únicamente en veredicto terminal con intento real (sin doble cobro ni fabricación de intentos).
- **Portal compuesto en Perfect Flow API (`/identity-session/:sessionId`) e integración Demo:** portal oscuro corporativo embebible (`allowSessionFraming` + `allowIdentitySessionCapture`, reservando `allowDocumentOcrAssets` exclusivamente para `/shared/ocr/*`), captura reutilizando `DocumentCapture` y `LoadingIndicator`, prueba de vida embebida en la misma sesión (2 niveles de iframe `Demo → /identity-session → /identity-liveness` con `frame-ancestors` restringido a orígenes exactos autorizados y reanudación tras recarga sin duplicar sesión), `postMessage` restringido a origen con datos mínimos y verificación autoritativa en Demo.
- **Unificación PLD + correcciones + Backoffice + Enterprise:** continuidad de la misma sesión de retiro tras corrección PLD y recarga (`GET`/`POST` compartidos en `resolvePendingPldAndIdentityStep`, sin bloqueo circular con identidad independiente); corroboración oficial independiente de OCR; protección transaccional fiscal en `validatePldRfc`; revisión manual en Backoffice con evidencia autorizada y aserción de operador fail-closed; aprovisionamiento/rotación independiente de clave de operador con CAS y `operatorAssertionVersion` monotónico + verificación de hash en todas las rutas (`409 OPERATOR_ASSERTION_STALE_VERSION` / `OPERATOR_ASSERTION_VERSION_CONFLICT`).
- **Costos reales, Bedrock vs Textract y analítica (`perfect-flow-enterprise`):** traza real de OCR integral desde `onStep`/`ocrExecution` (nunca atribuyendo Bedrock a Textract); tarifas separadas por modelo/tokens Bedrock; consolidación de pasos hijos de paquete (incluidos hijos fallidos/inciertos omitidos del snapshot y vínculo entre fechas) manteniendo margen `null` (no comparable) ante cualquier costo incierto; `dailyTrends` sin convertir desconocidos a cero; fallback bancario primario vs respaldo; filtro de servicio visible y exportación CSV completa (>30 filas, paginada por el período filtrado) con aclaración explícita de que la asociación comercial no es conciliación con factura externa.

### Resultados verificados (aislados con `pruebas/solo-local.cjs`, fixtures sintéticos, sin `.env`, Atlas ni proveedores reales)

| Verificación | Resultado |
|---|---|
| Auditoría de fuentes (`pruebas/source-audit.js`) | `711 JS, 67 CSS, 2,362 localImports, 0 findings` |
| Suite completa `perfect-flow-api` (sin `*.mongo.test.js`) | **1,331 aprobadas, 0 fallidas, 9 omitidas** (`1,340` total) |
| Suite completa `perfect-flow-backoffice` + `perfect-flow-enterprise` (sin `*.mongo.test.js`) | **1,076 aprobadas, 0 fallidas, 1 omitida** (`1,077` total) |
| Suite completa `Demo` (BE+FE) + `landingPerfectFlow` (FE) | **252 aprobadas, 0 fallidas, 0 omitidas** (`252` total) |
| Contratos Postman (`postman-artifacts`, `unified-postman`, `postman-routes-http`, incluidos arriba) | **433 aprobadas, 0 fallidas** (ejemplos completos con `sessionBillingModes`) |
| Compilaciones Babel + Webpack (API, Backoffice BE/FE, Enterprise BE/FE, Demo BE/FE, Landing BE/FE) | **9/9 aprobadas** (exit code 0) |
| Chromium `perfect-flow-api/tests/identity-session.browser.js` | **6/6 aprobadas** (320/390/430/1280px, tema oscuro/logo/CSS, liveness embebida + recarga, 2 niveles de iframe `Demo → portal → liveness`, `postMessage` restringido y enlace inválido) |
| Chromium `perfect-flow-api/tests/identity-correction.browser.js` | **5/5 aprobadas** (320/390/430/1280px + cámara denegada) |
| Chromium `perfect-flow-enterprise/frontend/tests/provider-costs.browser.js` | **Aprobada** contra `dist/` compilado (4 roles, responsive, tarifas, consumo y CSV) |
| Sincronización SHA-256 (`Demoperfectflow/proyectos` → `proyectos`) | **1,190 archivos comunes verificados, 0 diferencias** (sin `.env*`, `node_modules`, `build`, `dist`, `public-build`, `Demo` ni `landingPerfectFlow`) |

**Limitaciones reales y alcances no ejecutados (declaración honesta):**
- `mongod` local no está instalado en este equipo (`Get-Command mongod` vacío), por lo que los archivos `*.mongo.test.js` (persistencia y transacciones sobre replica set real de MongoDB) **no fueron ejecutados**; las pruebas transaccionales corrieron sobre el doble en memoria (`memoryDatabase.js`).
- No se contactó MongoDB Atlas ni proveedores externos reales (AWS Textract/Bedrock/Rekognition, Verificamex, STP, SAT); todas las pruebas usaron fixtures sintéticos con `pruebas/solo-local.cjs` y cámara simulada.
- `electronic_signature` (candidato Adobe Acrobat Sign) permanece explícitamente como `integrated: false` / `observedStatus: "pending_integration"` (no se simula disponibilidad).
- Ningún precio comercial real de `identity_verification_session` ni tarifas externas se activaron automáticamente en producción.

---

## Verificación adicional en la misma sesión de retiro — 4 de diciembre de 2026

- Nueva política por comercio accesible en Backoffice → Reglas de riesgo, independiente de PLD. Selecciona servicios contratados desde Enterprise, configura activación, número de retiro, acumulado y vigencia. Predeterminado desactivado; conservar configuración al apagar.
- El portal exige cuenta elegible y RFC cuando corresponde; prioriza PLD exigible y ejecuta comprobaciones adicionales pendientes dentro de la misma sesión. Captura móvil guiada, consentimiento, OCR, prueba de vida y comparación facial según controles. El retiro se autoriza sólo en servidor; discrepancia genera alerta y no crea gestión ni movimiento financiero. El Demo ya no tiene panel separado de identidad; conserva la sesión normal de retiro.
- Se verificó reutilización de evidencia compatible y vigente sin duplicar eventos; vigencia cero comprueba por retiro. La facturación usa conceptos independientes existentes y no cobra otra ejecución sólo por consultar/reutilizar.

| Verificación | Resultado |
|---|---|
| Regresión unitaria integral | 175 archivos, 2,418 aprobadas, 1 omitida, 0 fallos |
| Contratos HTTP Postman (incluidos arriba) | 394/394 en oficial y copia |
| Contratos estáticos de Postman | 12/12 |
| Prueba integral sesión, OCR, match, alerta, desactivación y reutilización | Aprobada en ambas |
| Prueba de persistencia MongoDB local (proveedor simulado; doce solicitudes concurrentes, un evento) | 1/1 en cada instalación |
| Portal de retiro (Chromium) | 8/8 escenarios en cada instalación |
| Backoffice reglas (Chromium) | 13/13 en cada instalación |
| Compilaciones | Babel API 2/2, Webpack portal 2/2, Webpack Backoffice 2/2 y Demo 1/1 |
| Auditoría de código | 694 JS, 67 CSS, 2,297 imports, 0 hallazgos |
| Sincronización SHA-256 | 889 fuentes/pruebas/configuración; 0 diferencias o faltantes |

No se modificaron bases Atlas, credenciales ni `.env`. Los proveedores y las cámaras se simularon en el laboratorio; la aceptación biométrica real requiere una prueba física consentida. Las bases efímeras locales de persistencia fueron retiradas y la réplica de pruebas se cerró.

---

## Identidad móvil y servicios independientes — 4 de diciembre de 2026

Aplicado sobre la fuente oficial `Demoperfectflow/proyectos`; API, Backoffice y Enterprise comunes sincronizados hacia `proyectos`. Se conservan los `.env`, los despliegues y sus bases.

- Captura de INE guiada en la misma sesión PLD: cámara, marco, recorte, indicadores de luz y nitidez aproximados, revisión del frente/reverso, repetir y cancelar sin dejar la cámara abierta. Prueba de vida oficial AWS con cámara, no con imágenes cargadas. En OCR independiente sí es opcional una imagen existente.
- Servicios independientes por comercio (OCR frontal/reverso, comparación, prueba de vida, INE, CURP y SAT), política versionada en Enterprise y siete conceptos comerciales nuevos. No se requiere PLD; no se facturan etapas independientes por una sesión integral PLD. AWS no acredita INE/CURP oficial; respaldo solamente ante no envío confirmado, nunca por rechazo o resultado incierto.
- Costos internos y venta separados: reportes por proveedor efectivo, servicio, referencia y consumo; tarifas de referencia no modifican ni crean precios de venta por su cuenta. Las operaciones inciertas quedan sin costo conciliado, no se presume cero.
- Demo cliente 1: pruebas independientes OCR frontal/reverso y prueba de vida; conserva sus APIs reales, control de contexto y fechas visuales DD/MM/AAAA. Postman unificado con 389 solicitudes, cuerpos, headers y entornos.

### Resultados comprobados

| Verificación | Resultado |
|---|---|
| Auditoría de fuentes | 690 JS, 69 CSS, 2,258 imports; 0 hallazgos |
| Regresión unitaria integral (`pruebas/run.js unit`) | 170 archivos; 2,387 aprobadas, 1 omitida, 0 fallos |
| Contratos HTTP Postman (incluidos arriba) | 389/389; validación de artefactos 12/12 |
| MongoDB de pruebas local, réplica aislada | 15/15 regresión + 4/4 nuevas de identidad independiente |
| Captura y portal Chromium | 8/8 móvil/escritorio; Demo independiente 3/3 |
| Enterprise Chromium | 8/8 oficial y 8/8 copia; costos USD/MXN aprobados en ambas |
| Builds | API, Enterprise backend/frontend y Backoffice backend/frontend en oficial/copia, y Demo backend/frontend: 12/12 |
| SHA-256 de fuentes, pruebas y configuración común de compilación | 876 archivos, 0 faltantes y 0 diferencias entre oficial/copia |

Las pruebas MongoDB nuevas utilizaron una base temporal con proveedor simulado: doce solicitudes idénticas concurrentes producen una sola operación/llamada/evento; rollback atómico de resultado y facturación; respaldo seguro. Se cerró el proceso de prueba. La captura en navegadores se realizó con cámara simulada/controlada, no se acredita una verificación biométrica real ni se efectuaron cargos de proveedores, modificaciones de Atlas, despliegues o cambios de secretos. Falta validación física de cámara en dispositivos reales y consumo real autorizado.

---

# Resultados de pruebas — 3 de diciembre de 2026

## Integración Amazon AWS (Identidad PLD), interfaz 3 columnas y evento comercial independiente — 3 de diciembre de 2026

Aplicado primero en `Demoperfectflow/proyectos` y sincronizado con SHA-256 verificado (`diff=0`) hacia `proyectos` sin tocar `.env`, credenciales ni servicios externos:

- **Integración AWS + complemento/respaldo Verificamex (`perfect-flow-api`):** Amazon Textract (`DetectDocumentText` frente y reverso del INE en `us-east-2`), Rekognition `CompareFaces` (`us-east-2`), Rekognition `Face Liveness` (validación estricta de región compatible como `us-east-1`, bloqueando `us-east-2`), complemento oficial opcional INE Lista Nominal + CURP RENAPO con Verificamex, respaldo automático bidireccional sin duplicar sesiones ni cobros, captura dentro de la misma sesión de retiro (`POST /withdrawal-api/:sessionId/pld/session/:identitySessionId/aws-complete`), archivo cifrado en GridFS (`INE_FRONT`, `INE_BACK`, `CROP_LIVE_PORTRAIT`, `LIVENESS_AUDIT_1..4`, sin requerir video en AWS) y evento comercial único `pld_identity_verification_aws`.
- **Enterprise y Backoffice:** interfaz de **3 columnas** (`Conector 1`, `Conector 2`, `Respaldo y cobertura`) en `validation-providers.html`, sin umbrales (solo `Espera de comunicación`), validación en vivo de servicios descubiertos cuando se elige un solo proveedor, retiro completo de "Costos internos de proveedores" (`/api/provider-costs`), 7mo evento comercial USD `pld_identity_verification_aws` (sin alterar los 6 precios existentes) y visor PLD de Backoffice actualizado con `LIVENESS_AUDIT_1..4`.
- **Resultados verificados (`pruebas/resultados/`):** `source-audit.js` (664 JS, 65 CSS, 2,186 imports, **0 hallazgos**); **14/14 builds** aprobados; `pruebas/run.js unit` (**163 archivos, 2,008 aprobadas, 0 fallos**); unitarias comunes en oficial (**128 archivos, 1,762 aprobadas, 0 fallos**, incluyendo `aws-identity-integration.test.js` 8/8); MongoDB 9.0 real (**12/12 + 12/12** incluyendo concurrencia real de `IdentityProviderPolicy`, más `revision.test.js` **96/96 x 2**); Chromium (**8/8 suites** + **5 suites adicionales, 52/52 checks** incluyendo `provider-services.browser.js` 6/6); Postman **365 solicitudes** con SHA-256 idéntico (`ebdead50e24f`) en 3 copias y `0` secretos; sincronización SHA-256 en cero diferencias (`327 + 230 + 302 = 859` archivos).
- **Pendiente externo:** activación y pruebas en vivo con credenciales reales de AWS (`us-east-2` + `us-east-1` + Cognito Identity Pool) y endpoints oficiales de Verificamex.

---

## Cierre de los tres pendientes visuales detectados por Codex — 1 de diciembre de 2026

Aplicado primero en `Demoperfectflow/proyectos` y sincronizado inmediatamente hacia `proyectos` conservando intactas la lógica aprobada de `Verificar cuenta`, el método de programación y la paleta institucional de Perfect Flow:

- **1. Gradiente preservado en todos los inputs, selects y textareas (sin sobrescritura por `background` abreviado):** se reemplazó `background:` abreviado por `background-color:` en `.login__form input` y `.login__form input:focus` de `perfect-flow-enterprise/frontend/src/styles/login.css` y `perfect-flow-backoffice/frontend/src/styles/login.css`, y en el resto de campos auditados de las 5 interfaces (`forms.css`, `mfa.css`, `operations.css`, `charts.css`, `api-errors.css`, `admin-forms.css`, `bank-incidents.css`, `dashboard-charts.css`, `risk-rules.css`, `index.css` de Backoffice/Enterprise; `withdrawal/styles.css` de API; `base.css`, `session-and-console.css` y `brand.css` de Demo; `guides.css`, `index.css` y `portal.css` de Landing). Se verificó en Chrome que los inputs de login, filtros y selects conservan el color original y mantienen `background-image: linear-gradient(...)` durante toda la transición de `1.5s ease-in-out` (`mid ~19–20% 100%` → `end 100% 100%`).
- **2. Estabilidad del timeline de Landing a `320 px` (`263 px` de iframe):** en `withdrawal-preview.css` y `portal-preview.css` se retiró el estiramiento forzado de `min-height: 100svh` en modo embebido para respetar el `ResizeObserver` natural del iframe, se reservó altura estable para títulos multilínea y pasos/horarios (`.session-progress__status` y `.session-progress__step` en `<= 440px`, `<= 360px` y `<= 300px`) y se unificó el peso tipográfico de las etapas (`font-weight: 600`), eliminando el salto de `13.6 px` al cambiar de etapa (`delta = 0 px` en 320, 360, 390, 768, 1280, 1440 y 1536 px).
- **3. Prueba visual común `pruebas/visual-pages-browser.js`:** actualizada para apuntar a la fuente oficial `Demoperfectflow/proyectos`, esperar `--portal-panel: #141d30` y validar el efecto real de `backgroundSize` (`0% 100%` → progreso intermedio durante `1.5s` → `100% 100%` y retorno/persistencia al escribir) en lugar de `scaleX`, manteniendo intactas todas las aserciones de estabilidad, desbordamiento y contraste.
- **Sincronización SHA-256 (`Demoperfectflow/proyectos` → `proyectos`):** `perfect-flow-api` (312 archivos, 0 diferencias), `perfect-flow-backoffice` (230 archivos, 0 diferencias), `perfect-flow-enterprise` (298 archivos, 0 diferencias), sin tocar `.env`, secretos, puertos ni bases de datos.
- **Resultados verificados:** `pruebas/source-audit.js` (650 JS, 65 CSS, 2,131 imports, 0 hallazgos); **8/8 builds de frontend aprobados**; **`pruebas/visual-pages-browser.js` 15/15 aprobados** (Demo 1440/768/390/360 + Landing 1440/768/390/360/320 + `portal`/`signup`/`leads`); **5/5 checks de transición de gradiente** en login/select/filtros de Backoffice y Enterprise; unitarias de Demo, API portal (x2) y Landing aprobadas; **85/85 checks en las 7 suites de Chromium** (Backoffice x2, Enterprise x2, Demo `cashier.js` y `manual-session.js`, Landing `documentation.js`).
- **No ejecutado en esta pasada exclusivamente visual:** suites con MongoDB/réplica, commits, pushes, despliegues ni consumo de APIs externas.

---

## Corrección funcional y visual prioritaria (`Verificar cuenta`, relleno animado `1500ms` y `withdrawal-preview`) — 1 de diciembre de 2026

Aplicado primero en la fuente oficial `Demoperfectflow/proyectos` y sincronizado inmediatamente hacia `proyectos` sin tocar `.env`, secretos, puertos ni bases de datos:

- **Flujo `Verificar cuenta` (Demo):** en `ManualVerificationFlow.js` y `DemoApi.js` se retiró el envío implícito de `useRecentValidation: true`; pulsar **Verificar cuenta** sin `trackingCode` siempre abre una nueva sesión bancaria para el cliente activo sin reutilizar sesiones ni resultados anteriores, mientras que una consulta explícita con `trackingCode` continúa abriendo exclusivamente esa operación. Se ampliaron las pruebas unitarias (`manual-session.test.js`, `perfect-flow-adapter.test.js`) y las aserciones de Chromium (`manual-session.js`, `cashier.js`) cubriendo abrir → cerrar → reabrir, cambio de cliente, respuesta tardía, pendiente vs. completada, `trackingCode` explícito y errores.
- **Relleno animado lento de izquierda a derecha (`1500ms ease-in-out`):** aplicado en las cinco interfaces (`perfect-flow-enterprise`, `perfect-flow-backoffice`, `perfect-flow-api/public`, `Demo/client-demo-frontend` y `landingPerfectFlow/frontend`) mediante variables CSS (`--control-fill-duration: 1500ms`, `--control-fill-easing: ease-in-out`) y tintes tonales derivados del fondo de cada botón/enlace/campo (`::after` con `isolation: isolate` y `z-index: -1` en botones/enlaces; `background-size: 0% 100% → 100% 100%` en `input`, `select` y `textarea`). Se conserva el texto/íconos/flechas siempre encima, los controles `:disabled` no animan (`0s`, `0% 100%`), se respeta `prefers-reduced-motion: reduce` (`0s`) y se corrigió el respaldo de fondo de `.scenario-lab__secondary` (`#1a253d`).
- **Vista de retiro de la Landing (`withdrawal-preview`) y timeline de portales API:** en `portal-preview.css`, `withdrawal-preview.css`, `index.css` y `perfect-flow-api/public/shared/styles.css` se eliminó el override vertical residual (`inset-block: 35px 3px`), se centraron exactamente los conectores horizontales entre círculos (`15px` en `32px` escritorio, `13px` en `28px` móvil), se unificaron los tokens Perfect Flow con palomita verde sólida (`#2bd69d`/`#07211a`) sin mezcla de estados, se pausó también el conector animado al pulsar **Pausar**, se eliminaron cortes feos de palabras en móvil (360/390 px) y se ajustó la altura del iframe sin recortes (`clippedY: false`, `clippedX: false` en 360, 390, 768, 1280 y 1536 px).
- **Sincronización SHA-256 (`Demoperfectflow/proyectos` → `proyectos`):** `perfect-flow-api` (312 archivos, 0 diferencias), `perfect-flow-backoffice` (230 archivos, 0 diferencias), `perfect-flow-enterprise` (298 archivos, 0 diferencias).
- **Compilaciones, pruebas y auditorías ejecutadas:** `pruebas/source-audit.js` (650 JS, 65 CSS, 2,131 imports, 0 hallazgos); **9/9 builds afectados aprobados** (API x2, Backoffice FE x2, Enterprise FE x2, Demo BE, Demo FE, Landing FE); pruebas unitarias de Demo (`manual-session.test.js`, `interface.test.js`, `cashier-flow.test.js`, `perfect-flow-adapter.test.js`), API portal (`withdrawal-pld-portal-ui.test.js` x2) y Landing (`npm run test`) aprobadas; **85/85 checks de Chromium aprobados** (Backoffice 12+12, Enterprise 11+11, Demo `cashier.js` 6, Demo `manual-session.js` 7, Landing `documentation.js` 26); auditoría computada de movimiento (`1.5s ease-in-out`, `z-index: -1`, `0s` en `:disabled` y `prefers-reduced-motion`), **0 botones transparentes / 0 inputs sin borde** en las 5 interfaces, e inspección visual de capturas en 360, 390, 768, 1280 y 1536 px.
- **No ejecutado en esta ronda:** suites con MongoDB/réplica (no se modificaron modelos ni consultas de base de datos), despliegues, commits, pushes ni llamadas a APIs externas.

---

## Corrección visual prioritaria de botones e inputs — 1 de diciembre de 2026

Aplicado primero en la fuente oficial `Demoperfectflow/proyectos` y sincronizado inmediatamente hacia `proyectos` conforme a la regla permanente de sincronización:

- **Botones primarios y secundarios:** se restituyó el relleno interactivo (`::after` en hover/focus-visible/active con `prefers-reduced-motion: reduce`) en tonos oficiales de Perfect Flow (magenta corporativo `#84164f`/`#a91d61`/`#b42068` y marino `#10182a`/`#141d30`/`#22304d`) sin colisionar con los indicadores de carga (`::before`) ni con los puntos del monitor 3D. Los botones secundarios pasaron a fondos claramente visibles y contrastados en tema claro (`#f2edf5` con borde `#cfc4d8`) y tema oscuro (`#22304d` con borde `#526589`), corrigiendo controles previamente transparentes (`.demo-sign-out`, `.portal-login__password button`, `.button.ghost`, `.portal-button--outline`).
- **Inputs, selects y textareas:** se restituyó el relleno de foco (`background-size: 0% 100% → 100% 100%`), fondo contrastante (`#f2f5fa` sobre claro, `#0d1526` sobre oscuro), borde visible (`#b6c3d6` / `#4d6082`), placeholders legibles, foco magenta y estados diferenciados para `:disabled`, `[readonly]` y `:user-invalid`.
- **Sincronización SHA-256 (`Demoperfectflow/proyectos` → `proyectos`):** `perfect-flow-api` (312 archivos, 0 diferencias), `perfect-flow-backoffice` (230 archivos, 0 diferencias), `perfect-flow-enterprise` (298 archivos, 0 diferencias).
- **Auditoría, compilaciones y pruebas:** `pruebas/source-audit.js` (650 JS, 65 CSS, 2,130 imports, 0 hallazgos), **8/8 builds de frontend aprobados**, unitarias de interfaz (`withdrawal-pld-portal-ui.test.js` x2 y `Demo/interface.test.js`) aprobadas, **85/85 pruebas de Chromium aprobadas** (Backoffice 12+12, Enterprise 11+11, Demo `cashier.js` 6, Demo `manual-session.js` 7, Landing `documentation.js` 26), auditoría de estilos computados en las 5 interfaces con **0 botones transparentes** y **0 inputs sin borde**, y **24/24 capturas DESPUÉS** (360, 390, 768, 1280 y 1536 px) con **0 px de desborde** y **0 errores JS**.

---

## Rediseño visual integral Perfect Flow — 1 de diciembre de 2026

Se ejecutó el rediseño visual integral en las cinco interfaces (`perfect-flow-api/public`, `perfect-flow-backoffice/frontend`, `perfect-flow-enterprise/frontend`, `Demo/client-demo-frontend` y `landingPerfectFlow/frontend`) unificando la paleta institucional de Perfect Flow (azul marino profundo `#10182a`/`#141d30`, magenta corporativo `#84164f`/`#a91d61`/`#b42068`, superficies claras/oscuras limpias y semántica estricta verde/ámbar/rojo), eliminando restos del tema azul/cian/menta previo, deduplicando reglas CSS repetidas (`.report-dialog` y bloque duplicado en `enterprise/charts.css`), retirando BOM UTF-8 residual y manteniendo intactos contratos HTTP/Postman, reglas de negocio y el indicador único de carga.

- **Sincronización SHA-256 (`proyectos/` ↔ `Demoperfectflow/proyectos/`):** `perfect-flow-api` (312 archivos, 0 diferencias), `perfect-flow-backoffice` (230 archivos, 0 diferencias), `perfect-flow-enterprise` (298 archivos, 0 diferencias). Sin copiar ni modificar `.env` ni credenciales.
- **Auditoría sintáctica (`pruebas/source-audit.js`):** 650 archivos JavaScript, 65 hojas CSS, 2,130 imports locales, **0 hallazgos**.
- **Compilaciones (`npm.cmd run build`):** **14 de 14 aprobadas** (5 en `proyectos/` + 9 en `Demoperfectflow/proyectos/`).
- **Unitarias y catálogo HTTP/Postman (sin MongoDB externo):** **3,550 casos aprobados, 0 fallos** en 283 archivos de prueba (2 omitidos correspondientes a `mongo-integrity.test.js` por no levantar MongoDB al no modificarse lógica backend/persistencia).
- **Chromium (Chrome local + Playwright):** **85 de 85 aprobados, 0 fallos** (`Backoffice admin-pages.browser.js`: 12 + 12; `Enterprise admin-pages.browser.js`: 11 + 11; `Demo cashier.js`: 6 en estático y webpack 360/390/1280 px; `Demo manual-session.js`: 7; `Landing documentation.js`: 26).
- **Verificación visual ANTES/DESPUÉS y resiliencia:** 24 capturas ANTES + 24 capturas DESPUÉS en anchos **360, 390, 768, 1280 y 1536 px** con **0 px de desborde horizontal** y **0 errores de página**; además se validó red lenta + CPU 4x + foco por teclado + `prefers-reduced-motion: reduce` + indicador único de carga sin modales encimados (6/6 checks aprobados).

---

## Verificación independiente posterior a Antigravity — 1 de diciembre de 2026

Estos resultados sustituyen los conteos anteriores de esta página para la versión actual, que incluye el sexto concepto SAT y el reinicio integrado al Laboratorio.

| Proyecto | Cliente 2 | Cliente 1 |
|---|---:|---:|
| Perfect Flow API (914 pruebas + 99 con MongoDB local) | 1,013 | 1,013 |
| Backoffice backend | 65 | 65 |
| Backoffice frontend | 66 | 66 |
| Enterprise backend (489 pruebas + 7 MongoDB local) | 496 | 496 |
| Enterprise frontend | 29 | 29 |
| Demo backend | — | 75 |
| Demo frontend | — | 134 |
| Landing backend | — | 6 |
| Landing frontend | — | 19 |
| **Total** | **1,669** | **1,903** |

**3,572 casos aprobados, cero fallos.** Las suites de MFA inicialmente omitidas por falta de réplica se ejecutaron aparte y pasaron. Las 14 compilaciones Babel/Webpack finalizaron correctamente. Chromium: 24 recorridos Backoffice, 22 Enterprise, 30 portales, 7 sesión manual Demo, 6 cajero Demo y 26 Landing: **115 aprobados**.

Auditoría sintáctica: 651 JavaScript, 65 CSS, 2,130 imports locales y cero hallazgos. Se compararon 651 fuentes comunes mediante SHA-256: sin diferencias. Las 356 solicitudes de Postman fueron recorridas por HTTP por instalación y las colecciones comunes y guías coinciden.

**Facturación:** se comprobó en lectura directa de Enterprise que los dos clientes conservan las seis tarifas activas USD: RFC 0.25, bancaria automática 1.75, bancaria manual 2.00, gestión de retiro 0.50, PLD 2.00 y SAT 0.50. El cálculo sintético completo con bancaria automática suma USD 5.00 por cliente. El cargo SAT es único, técnico no facturable y los cierres conservan importes históricos. **Demo:** la prueba de reinicio general verifica el formulario integrado en el Laboratorio, sin modal adicional, en 360, 390 y 1280 px, en fuentes y bundle.

No se modificó código funcional, precios, bases operativas ni archivos .env durante esta revisión. Las pruebas utilizaron proveedores simulados y MongoDB temporal exclusivamente en localhost; se detuvo la réplica. La consulta de tarifas fue exclusivamente de lectura. No se generaron cargos reales. La revisión no sustituye una prueba real de conectividad en producción. No hay una revisión Git anterior rastreada que permita atribuir cada cambio individual a Antigravity.

---


## Revisión integral y sincronización

Se auditaron las fuentes activas de ambas instalaciones (`proyectos` para cliente 2 y `Demoperfectflow/proyectos` para cliente 1, Demo y Landing), se retiraron envoltorios genéricos (`safe`, `execute`, `operation`, `request`, `saveExpedient`) y emisores (`reply`, `respond`, `response`, `failure`) en los controladores recientes de PLD, despliegue y preparación de Demo, se eliminó el archivo obsoleto sin uso `perfect-flow-api/public/shared/portal.js`, se reutilizaron `element` y `MexicoDateFormatter` (`DD/MM/AAAA`) en las vistas PLD de Backoffice, se retiraron BOM UTF-8 residuales y se corrigieron las rutas de Demo/Landing en `pruebas/run.js`, `pruebas/source-audit.js` y `Demoperfectflow/proyectos/Demo/client-demo-frontend/tests/browser/manual-session.js`.

Las fuentes comunes de Perfect Flow API (314 archivos), Backoffice (230 archivos) y Enterprise (298 archivos) se sincronizaron y verificaron byte por byte con **cero diferencias**, sin tocar archivos `.env` ni credenciales.

La auditoría sintáctica (`pruebas/source-audit.js`) analizó **651 archivos JavaScript, 65 hojas CSS y 2,128 imports locales** con **0 hallazgos**.

## Pruebas unitarias, HTTP y persistencia MongoDB local

| Proyecto | proyectos | Demoperfectflow/proyectos |
|---|---:|---:|
| Perfect Flow API (incluye 96 casos de regresión y 3 de integridad con MongoDB local) | 1,012 | 1,012 |
| Backoffice backend | 65 | 65 |
| Backoffice frontend | 66 | 66 |
| Enterprise backend (incluye 7 casos MongoDB de facturación USD y MFA por separado) | 456 | 456 |
| Enterprise frontend | 29 | 29 |
| Demo backend | — | 75 |
| Demo frontend | — | 134 |
| Landing backend | — | 6 |
| Landing frontend | — | 19 |
| **Total** | **1,628** | **1,862** |

**3,490 casos aprobados; 0 fallos; 0 omitidos.** Las 10 suites con persistencia real (`mongo-integrity.test.js`, `revision.test.js`, `commercial-mongo-usd.test.js`, `mfaEnrollment.mongo.test.js` y `mfaLogin.mongo.test.js` en ambas instalaciones) se ejecutaron contra una réplica MongoDB temporal aislada en `127.0.0.1` que se detuvo y eliminó al finalizar.

## Postman y catálogo HTTP

No se alteraron rutas ni contratos de API. La colección única (`postman/Perfect_Flow.postman_collection.json`), las cinco colecciones individuales y los dos entornos (`Local` y `Cliente1_Demo`) permanecen sincronizados entre `postman/`, `proyectos/postman/` y `Demoperfectflow/proyectos/postman/`.

La colección contiene **356 solicitudes**: 99 Enterprise, 114 Perfect Flow API, 72 Backoffice, 32 Landing y 39 Demo. Todas se recorrieron por HTTP contra servicios locales de prueba en ambas instalaciones (**358 casos** en `postman-routes-http.test.js`, **9** en `postman-artifacts.test.js` y **2** en `unified-postman.test.js`: **369 aprobados por instalación**, incluidos en los totales de API).

## Compilación e interfaz (Chromium)

- **Compilaciones Babel/Webpack:** **14 de 14 aprobadas** (5 en `proyectos` y 9 en `Demoperfectflow/proyectos`).
- **Chromium (Playwright + Chrome local):** **85 casos aprobados, 0 fallos**:
  - Backoffice (`admin-pages.browser.js`): 12 en `proyectos` y 12 en `Demoperfectflow/proyectos` (incluye filtros PLD de clientes verificados y no verificados).
  - Enterprise (`admin-pages.browser.js`): 11 en `proyectos` y 11 en `Demoperfectflow/proyectos`.
  - Demo cajero (`cashier.js`): 6 recorridos (360/390/1280 en estático y Webpack).
  - Demo sesión manual (`manual-session.js`): 7 recorridos.
  - Landing y documentación (`documentation.js`): 26 recorridos.

## Alcance y pendientes fuera de simulación local

Las pruebas emplearon fixtures sintéticos, servidores HTTP locales y una réplica MongoDB temporal en `127.0.0.1` eliminada al terminar. No se modificaron archivos `.env`, credenciales ni bases Atlas, no se realizaron commits/pushes/despliegues y no se invocaron servicios reales de pago, SAT ni Verificamex. Quedan fuera de esta comprobación local: conectividad real con Atlas/Cloud Run/Heroku/GoDaddy, webhooks en vivo de Verificamex/STP y pruebas visuales independientes `pruebas/visual-pages-browser.js` y `pruebas/dashboard-points-browser.js` (no ejecutadas aparte de las 85 comprobaciones de navegador anteriores).

Documentación: [instalación y aprovisionamiento](GUIA_INSTALACION.md) · [expediente PLD](EXPEDIENTE_PLD.md).

## Revisión 02/12/2026 — transiciones, cajero y cierre de sesiones

Cambios en la fuente oficial `Demoperfectflow/proyectos` y sincronización de las fuentes comunes en `proyectos`. Se conservan los contratos de integración de Perfect Flow y las configuraciones particulares de cada entorno.

| Verificación automatizada | Aprobadas |
|---|---:|
| Backoffice frontend (66 × 2) | 132 |
| Enterprise frontend (29 × 2) | 58 |
| API: contratos documentados y portales PLD (36 × 2) | 72 |
| API: integración cajero, concurrencia, excepciones y alcance (23 × 2) | 46 |
| Demo frontend | 143 |
| Demo backend | 78 |
| Landing frontend | 19 |
| **Total de las suites seleccionadas** | **548** |

Chrome local, con servicios sintéticos: **108 comprobaciones aprobadas en la versión final** (46 recorridos administrativos en dos instalaciones, 30 portales API en fuente y Webpack, 13 vistas Landing, 4 vistas Demo, 6 recorridos cajero, 9 sesiones manuales). El fallo inicial de transiciones nativas de navegación se resolvió con entradas CSS de 1.5 s; el selector de la prueba de riesgo se ajustó al nuevo texto. Se verificaron ambos escenarios de depósito, seguimiento después del cierre, bloqueo de nueva verificación sin KYC, retirada autorizada y consulta autenticada antes de cerrar.

Compilaciones finales: 9/9 (API public, Backoffice frontend y Enterprise frontend en ambas instalaciones; Demo frontend/backend y Landing frontend en la oficial). Webpack mantiene advertencias de tamaño del logo y, en API, de antigüedad del catálogo Browserslist. No hay errores de compilación.

SHA-256: 757 fuentes/pruebas comunes comparadas sin diferencias. Guía y colección Postman comunes sincronizadas. Pruebas locales con datos ficticios; sin pago real, sin consultas externas cobrables, sin modificaciones de MongoDB Atlas ni .env y sin despliegue.

## Revisión 02/12/2026 — proveedores por comercio

Fuente oficial `Demoperfectflow/proyectos`; sincronización de las fuentes comunes en `proyectos`. Catálogo, política bancaria, historial y costos internos en Proveedores de Enterprise. Los proveedores aún no integrados permanecen deshabilitados. Las comprobaciones de configuración son locales; no equivalen a una validación de credenciales a distancia.

| Grupo de comprobaciones seleccionadas | Aprobadas |
|---|---:|
| API: catálogo, resiliencia, límites STP, cajero y contratos (92 por copia) | 184 |
| Enterprise: costos internos y permisos (9 por copia) | 18 |
| Enterprise: puente autenticado hacia API (3 por copia) | 6 |
| Enterprise frontend (33 por copia) | 66 |
| API: facturación, eventos USD, identidad PLD y RFC fiscal (36 por copia) | 72 |
| Enterprise: facturación comercial, libro mayor y HTTP USD (295 por copia) | 590 |
| Colección Postman: registro de rutas HTTP y autorización (362 por copia) | 724 |
| Artefactos y colección unificada Postman (11 por copia) | 22 |
| Chrome: configuración, guardado de política y costos, auditor móvil y rol sistemas | 4 |

Los grupos se informan por separado; pueden compartir contratos probados. Colección unificada: 360 solicitudes, incluyendo 4 nuevas rutas para catálogo y costos. Las comprobaciones de Postman prueban registro de rutas y respuestas de autorización sintéticas, no operaciones reales de proveedores. Las seis compilaciones de API, Enterprise backend y Enterprise frontend (ambas instalaciones) finalizaron correctamente. Advertencias preexistentes de Webpack/Browserslist, sin errores de compilación.

SHA-256: 799 archivos comunes de fuentes y pruebas comparados, sin diferencias (excluidos resultados de ejecución, imágenes y compilaciones). Guía y tres copias de la colección unificada sincronizadas. No se alteraron `.env`, secretos, precios de venta ni bases reales, y no se realizaron solicitudes externas cobrables ni despliegues. STP conserva sus direcciones de pruebas; se bloquean nuevas órdenes en producción, sin afectar consultas o conciliaciones históricas. Quedan pendientes las credenciales, direcciones y pruebas reales de proveedores externos, incluyendo la implementación y validación contractual de los candidatos AWS y Adobe.

---

## Revisión integral y matriz de combinaciones — 2 de diciembre de 2026

Auditoría completa de los 5 proyectos en ambas instalaciones (`Demoperfectflow/proyectos` como fuente oficial y sincronización verificada hacia `proyectos`), incorporando el cierre de todas las observaciones de auditoría sobre validación estricta de `clientId`, matriz de combinaciones, concurrencia, costos/márgenes y evidencia renovada en `pruebas/resultados/` (detalle fila por fila en `documentacion/MATRIZ_PRUEBAS_INTEGRAL_02_12_2026.md`).

### Defectos reales corregidos
1. **Validación estricta de comercio (`clientId`) en Proveedores sin fallback implícito:**
   - `perfect-flow-enterprise/backend/src/controllers/validationProviders.controller.js`: `GET /api/validation-providers`, `GET /api/validation-providers/history` y `PUT /api/validation-providers` rechazan valores omitidos o vacíos con `400 DEPLOYMENT_CLIENT_REQUIRED`, formatos/arreglos inválidos con `400 INVALID_CLIENT_ID` y discrepancias `query`/`body` con `400 DEPLOYMENT_CLIENT_MISMATCH`.
   - `perfect-flow-enterprise/backend/src/services/perfectFlow.service.js`: si un registro de despliegue existe pero carece de `apiUrl` o `infrastructureSecret`, falla explícitamente con `503 DEPLOYMENT_INCOMPLETE` en lugar de caer silenciosamente en `PERFECT_FLOW_INTERNAL_URL` (otro comercio).
   - `perfect-flow-enterprise/frontend/src/pages/validation-providers.js`: sin comercio seleccionado no dispara solicitudes HTTP y mantiene `#providerSettings` bloqueado hasta seleccionar explícitamente el comercio.
2. **Aislamiento de `intervalSeconds` de STP (`perfect-flow-api/src/services/clabeValidation.service.js`):** la sobreescritura a `60 s` por `VERIFICAMEX_WEBHOOK_URL` se acotó exclusivamente a `provider === "verificamex"`, preservando el intervalo de STP (`37..59 s`).
3. **Encabezado borrado en `Expedientes PLD` (`perfect-flow-backoffice/frontend/src/pages/pld.js`):** se reordenó `mainContent.replaceChildren()` antes de `setTitle(...)` y se cambió a `mainContent.append(panel)`, restituyendo `<h2>Expedientes PLD</h2>` y el aviso de cumplimiento.
4. **Fechas visuales `DD/MM/AAAA` en Proveedores (`perfect-flow-enterprise/frontend/src/application/ProviderCostsView.js` y `pages/validation-providers.js`):** fechas visibles formateadas con `MexicoDateFormatter` conservando `YYYY-MM-DD` en todas las solicitudes HTTP.
5. **Postman y pruebas:** se añadieron `clientId={{clientId}}` a las 3 solicitudes de `/api/validation-providers*` en las 3 copias sincronizadas de Postman (`50fa0a09ef14`), soporte posicional `$` en `perfect-flow-api/tests/helpers/memoryDatabase.js`, prueba real de concurrencia de política en `mongo-integrity.test.js`, ampliación completa de combinaciones de proveedores/costos y timeout de `360 s` en `pruebas/run.js` para completar los 6 recorridos de `cashier.js`.

### Resultados verificados sin duplicación (evidencia renovada en `pruebas/resultados/`)

| Proyecto | `proyectos` (Cliente 2) | `Demoperfectflow/proyectos` (Cliente 1 / oficial) |
|---|---:|---:|
| Perfect Flow API (`66` unit/HTTP `953` + `revision.test.js` `96/96` y `mongo-integrity` `4/4` en MongoDB real) | 1,053 | 1,053 |
| Backoffice backend | 65 | 65 |
| Backoffice frontend | 66 | 66 |
| Enterprise backend (`505` unit/HTTP + `7` MongoDB real: comercial USD y MFA) | 512 | 512 |
| Enterprise frontend | 33 | 33 |
| Demo backend | — | 78 |
| Demo frontend | — | 143 |
| Landing backend | — | 6 |
| Landing frontend | — | 19 |
| **Total unitarias + HTTP + MongoDB real (sin duplicar `revision.test.js`)** | **1,729** | **1,975** |

- **Total automatizado backend/frontend/MongoDB (ambas instalaciones):** **3,704 casos aprobados, 0 fallos, 0 omitidos** (`1,729` en `proyectos` + `1,975` en `Demoperfectflow/proyectos`), incluyendo **214 casos** ejecutados contra un replica set temporal MongoDB 9.0 en `127.0.0.1` (detenido y eliminado al finalizar). En `pruebas/resultados/unit-summary.json` (`pruebas/run.js unit` sin URI MongoDB) figuran `164` archivos (`1,963 pass, 0 fail, 1 skipped` por el caso #91 de `revision.test.js`), cubierto **96/96** en `pruebas/resultados/official-installation-summary.json` sin duplicarse en el total.
- **Auditoría sintáctica (`pruebas/resultados/source-audit.json`):** `659` archivos JS, `66` hojas CSS, `2,170` imports locales — **0 hallazgos**.
- **Compilaciones Babel/Webpack (`build-summary.json` + `official-installation-summary.json`):** **14 de 14 aprobadas** (`9` + `5`).
- **Chromium (`browser-summary.json` 8/8 `exitCode: 0` + `official-installation-summary.json`):** **263 comprobaciones aprobadas, 0 fallos, 0 timeouts** (`admin-browser.js` 111, `portals-browser.js` 30, `visual-pages-browser.js` 15, `dashboard-points-browser.js` 8, `provider-services.browser.js` 6×2, Backoffice `admin-pages.browser.js` 12×2, Enterprise `admin-pages.browser.js` 11×2, Demo `cashier.js` 6 en `250.65 s`, Demo `manual-session.js` 9, Landing `documentation.js` 26).
- **Colección Postman unificada:** **360 solicitudes** (`102` Enterprise, `115` API, `72` Backoffice, `32` Landing, `39` Demo), SHA-256 idéntico (`50fa0a09ef14`) en las 3 copias, **0 secretos**, `373 × 2` casos PASS.
- **Sincronización SHA-256 (`Demoperfectflow/proyectos` → `proyectos`):** `perfect-flow-api` (`317` archivos, `diff=0`), `perfect-flow-backoffice` (`230` archivos, `diff=0`), `perfect-flow-enterprise` (`309` archivos, `diff=0`).
- **Matriz cuantificada (`documentacion/MATRIZ_PRUEBAS_INTEGRAL_02_12_2026.md`):** **110 combinaciones definidas — 102 `PASS`, 0 `FAIL`, 8 `NO EJECUTADO`** (exclusivamente integraciones reales externas/nube: STP productivo, Verificamex bancario y KYC en vivo, SAT en vivo, candidatos contractuales AWS/Adobe, MongoDB Atlas, despliegues Cloud Run/Heroku/GoDaddy y failover real de red). No se alteraron `.env`, secretos, precios comerciales USD ni bases de datos reales.

---

## Revisión de calidad y UX de Proveedores — 03/12/2026

Fuente oficial `Demoperfectflow/proyectos`; cambios comunes sincronizados a `proyectos`. Se conserva el método de Xavier, JavaScript/HTML/CSS, Babel/Webpack, rutas, precios comerciales y separación de bases.

### Correcciones verificadas

- Enterprise Proveedores: cuatro pestañas accesibles (Catálogo, Identidad PLD, Configuración bancaria e Historial), navegación por teclado y enlace directo, tarjetas de altura natural, tablas móviles en filas etiquetadas, un comercio explícito, borradores conservados al cambiar pestaña y descartados al cambiar comercio. Guardar una política no recarga la otra. Los roles de consulta son de solo lectura. Estados compatibles y pendientes no se confunden con conectividad real.
- AWS: se encontró que `WithdrawalPldFlow.js` sólo tenía un contenedor de Face Liveness sin cliente de captura. El backend de AWS está integrado, pero el flujo web todavía no. Se impide activar nuevas sesiones AWS, incluso con credenciales presentes, sin alterar referencias históricas. El portal muestra estado pendiente, sin pedir documentos ni repetir operación. Se admite perfil temporal `AWS_PROFILE` como configuración local; no acredita acceso remoto. Face Liveness no disponible en Ohio, región autorizada. No se habilita una ruta productiva por un mock.
- Identidad y evidencia: AWS sin comprobaciones oficiales no acredita identidad PLD completa; datos históricos incompletos quedan sujetos a revisión. Se ajustaron el contrato oficial y el análisis de respuesta INE/RENAPO de Verificamex, el registro de proveedor ejecutado en alertas/reportes y el manejo de resultados pendientes. No se simula video a partir de fotogramas.
- Operaciones y facturación: respaldo sólo tras confirmación de no envío, sin respaldo/recreación ante rechazo o resultado incierto. Finalización idempotente y exclusión de completados concurrentes; un evento por sesión entre conceptos AWS y Verificamex. Enterprise detecta registros históricos contradictorios para conciliación antes de cerrar; conserva cierres previos y tarifas independientes por comercio. Sin costos internos reintroducidos.
- Documentación y Postman: 365 solicitudes; se corrigió el cuerpo `frontImage`/`backImage` con mimeType y base64, muestra de guardado en Verificamex y captura de versión actual, inventario de rutas nuevas/retiradas, guías y limitaciones de AWS. No se expusieron secretos.

### Pruebas ejecutadas

| Grupo (ambas instalaciones salvo indicación) | Aprobadas |
|---|---:|
| API: AWS, catálogo, política, PLD, fiscal, resiliencia, facturación y contratos (129 × 2) | 258 |
| Portal de retiro: estado AWS histórico/no disponible y regresión (27 × 2) | 54 |
| Enterprise backend: proveedores, facturación comercial y permisos (363 × 2) | 726 |
| Backoffice backend (65 × 2) | 130 |
| Enterprise frontend (36 × 2) | 72 |
| Chrome: Proveedores responsive y roles (7 × 2) | 14 |
| Chrome: portales API público y compilado | 30 |
| Postman rutas HTTP y artefactos (378 × 2) | 756 |
| MongoDB 9.0 réplica temporal: revision 96, mongo-integrity 6, commercial-mongo-usd 1, por copia | 206 |

Grupos registrados por separado porque pueden solaparse. Todos los grupos anteriores terminaron con cero fallos y cero omisiones. La prueba de índices únicos antes omitida se ejecutó en la réplica local (96/96 en ambas), incluida la nueva restricción de un evento de identidad por sesión entre conceptos. La instancia temporal propia fue detenida y eliminada. Compilaciones API y Enterprise backend/frontend: 6/6, advertencias Webpack/Browserslist preexistentes sin errores. Auditoría sintáctica: 664 JS, 65 CSS, 2,188 imports locales, 0 hallazgos. SHA-256: 816 fuentes/pruebas comunes sin diferencias; colección unificada idéntica en las tres copias (EEFAC70D96F2). Las capturas y resultado de navegador de Proveedores están en `perfect-flow-enterprise/frontend/tests/results/provider-ux`.

El alcance de las pruebas es local y sintético. No se cambiaron credenciales, `.env`, bases reales, precios ni despliegues. Pendientes reales: autorización AWS del usuario, permisos/plan y prueba controlada Textract/CompareFaces en región permitida, cliente de captura y región compatible Face Liveness, validación de evidencias y pruebas externas del proveedor. Verificamex conserva el flujo operativo; no presentar AWS como operativo hasta cubrir estos requisitos.

### Comprobación real de AWS — 03/12/2026

Se autorizó con `aws login` el perfil temporal `perfectflow` (sin guardar claves permanentes en `.env`). STS confirmó la identidad del proyecto; AWS Free Tier confirmó `FREE` / `ACTIVE`, región `us-east-2`. El catálogo remoto del Agent Toolkit respondió. No se crearon recursos, no se cambió el plan y no se enviaron datos de jugadores.

| Prueba real aislada del flujo PLD | Resultado |
|---|---|
| Rekognition CompareFaces (Ohio, dos imágenes ficticias SFHQ del mismo ejemplo publicado) | HTTP 200, 1 coincidencia, similitud 99.99996948242188%; requestId `17087e0f-41e5-4bb4-b0c9-29a9fb11f91a` |
| Rekognition DetectText (Ohio, PNG artificial de texto simple) | HTTP 200, tres líneas correctas, confianza 99.9641%, 99.9489%, 100%; requestId `e5185bd4-ff83-40cd-8a54-e8cc803da2a0` |
| Textract | NO EJECUTADO: plan Free de la nueva experiencia no admite Textract; requiere plan Paid. |
| Face Liveness | NO EJECUTADO: no disponible en Ohio; el proyecto de nueva experiencia mantiene una región única. Falta el cliente oficial de captura del portal. |

Se efectuaron dos consultas directas mediante el SDK JavaScript v3 y credenciales temporales. Costo público de referencia USD 0.002 antes de créditos/impuestos (no equivale a un cargo confirmado). Origen ficticio: https://github.com/santiagodie/face-similarity-search-pipeline (galería SFHQ sintética); se eliminaron los archivos temporales. La comparación demuestra conectividad y respuesta del servicio, no capacidad de validar identidad oficial ni de completar una sesión PLD. DetectText es alternativa técnica para OCR básico, aún no integrada en el flujo. No se activaron nuevas sesiones AWS. Referencias: https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html y https://docs.aws.amazon.com/rekognition/latest/dg/face-liveness-faq.html.

## Matriz de servicios y costos internos de Facturación — 03/12/2026

- Proveedores: borrador de seis asignaciones por comercio con disponibilidad, complementos, respaldo y consecuencias. No se guardan combinaciones no soportadas o incompletas. Verificamex integral conserva operación; AWS sigue pendiente de captura real, permisos y evidencia equivalente. No se confunde video completo con imágenes de auditoría.
- Facturación: asignación del proveedor basada en pasos observados y no en la política actual; registro versionado en sesiones y eventos, deduplicación, intentos no enviados/indeterminados. Costos internos en USD por comercio, proveedor y servicio, tarifas de hasta seis decimales y vigencia desde su registro. Referencias orientativas no activadas, costo faltante explícito, histórico sin atribución no inventado. Los intentos bancarios sin evento se muestran aparte; las sesiones de identidad sin evento facturable quedan fuera y su costo es desconocido. La venta, los cierres y los siete conceptos comerciales no cambian. Roles: admin/auditor consultan; admin modifica tarifas.
- Postman: 367 solicitudes, contratos serviceAssignments, dos rutas nuevas GET /api/billing/provider-costs y PUT /api/billing/provider-rates, ejemplos 401/403 de las rutas afectadas capturados por HTTP local. Colecciones comunes idénticas en tres ubicaciones.

| Grupo comprobado en ambas instalaciones | Resultado por instalación |
|---|---:|
| API: política, sesión PLD, matriz de cobertura y pasos/costos observados | 40/40 |
| API: revisión integral con MongoDB local real | 96/96 |
| API: integridad y transacciones MongoDB local | 7/7 |
| Enterprise: regresión comercial, costos internos, HTTP y puente por comercio | 353/353 |
| Enterprise frontend: unitarias | 38/38 |
| Chromium: matriz de identidad, roles/responsive 320–1440 px | 7/7 |
| Chromium: costos internos, cuatro roles, móvil, guardado y costo no estimable | correcto |
| MongoDB: concurrencia de tarifa, versiones e independencia del comercio (ensayo adicional) | correcto |
| Postman rutas HTTP y artefactos | 381/381 |

Los grupos pueden solaparse; no deben sumarse como pruebas únicas. Compilaciones correspondientes API y Enterprise frontend/backend: 6/6; backend Enterprise recompilado tras la revisión final en ambos. Auditoría de fuentes: 668 JS, 65 CSS, 2,202 imports, cero hallazgos. SHA-256: 829 fuentes y pruebas comunes idénticas (excluye resultados generados). No se tocaron bases reales, archivos .env, secretos, precios de venta ni despliegues. MongoDB 9.0 de réplica local fue detenido y limpiado.

### AWS — comprobación posterior al cambio de plan

Perfil temporal perfectflow: AWS devuelve PAID / ACTIVE y 100 USD de créditos disponibles. Perfil aún en us-east-2. En us-east-1 se verificaron las operaciones de solo lectura ListAdapters (Textract) y ListCollections (Rekognition): ambas AccessDeniedException por denegación explícita de Service Control Policy. El cambio a Virginia permanece pendiente de activar/verificar las funciones avanzadas y habilitar la región en la política de organización. No se realizaron nuevas validaciones cobrables ni se creó infraestructura. AWS de identidad sigue sin activar para nuevos retiros hasta contar con captura oficial completa y pruebas reales del flujo.

### AWS Virginia — verificación posterior a activación avanzada (03/12/2026)

El propietario activó las funciones avanzadas y ajustó manualmente el bloque de restricciones regionales en AWS Organizations. Resultados reales, sin enviar datos de jugadores:

| Operación | Resultado |
|---|---|
| Textract ListAdapters / Rekognition ListCollections, us-east-1 | OK; listas vacías |
| CreateFaceLivenessSession / GetFaceLivenessSessionResults | OK, estado CREATED; sin foto, video ni chequeo de vida completado; sesión temporal |
| Textract DetectDocumentText por SDK (PNG ficticio) | HTTP 200, tres líneas reconocidas; requestId 7bd14ed3-aef3-4631-bd15-fe7083140f5f |
| Rekognition CompareFaces por SDK (misma imagen ficticia, SFHQ) | HTTP 200, 1 coincidencia, similitud 100%; requestId 088e42af-7dc6-4e33-bafb-676c0291c26d |
| Cadena de credenciales AWS SDK usando el perfil temporal perfectflow, en ambas instalaciones | HTTP 200 ListAdapters |

Los primeros intentos CLI con parámetros binarios anidados devolvieron UnsupportedDocumentException e InvalidImageFormatException; la prueba se repitió con bytes directos del SDK y fue exitosa. Se eliminaron las imágenes temporales. Configuración local de ambos .env de desarrollo: AWS_REGION y AWS_REKOGNITION_LIVENESS_REGION en us-east-1, AWS_PROFILE=perfectflow; mismo perfil CLI en us-east-1. No se cambiaron secretos ni URI ni se crearon recursos persistentes. El costo efectivo se verifica en la factura de AWS; no se supone saldo tras la migración de plan/organización. Los permisos y la creación de sesión no sustituyen una prueba de vida completada. Falta integrar la captura web oficial y sus permisos temporales, probar extremo a extremo y conservar evidencia; Verificamex sigue operativo.

## Captura web oficial AWS Face Liveness — 04/12/2026

Implementación de FaceLivenessDetectorCore dentro del portal de retiro de Perfect Flow API. El componente oficial se carga con Webpack bajo demanda; se conservan los módulos JavaScript propios, sin migrar el portal a React. Antes de crear sesión AWS se preparan ambas imágenes del INE. La emisión STS está ligada al titular, comercio, retiro y sesión; es atómica, única, sin persistencia de credenciales, limitada a transmisión y no se repite automáticamente. Expiración estimada AWS 3 minutos, límite de intentos y respaldo sólo cuando no se envió la solicitud. Consulta autoritativa desde servidor, respeto de evidencia y cobros. No hay cambios a precios de venta ni a políticas guardadas del comercio. Se añade visibilidad de intentos PLD no conciliados en Facturación: sin proveedor ejecutado confirmado, costo/venta/margen desconocidos, sin duplicar eventos. Aprovisionamiento conserva la región, rol y perfil por comercio/entorno; sin claves permanentes.

AWS real: se renovó el perfil temporal del proyecto operativo, con Virginia autorizada. Dos roles IAM de desarrollo independientes, uno por cliente, confían únicamente en el principal operativo local y permiten exclusivamente rekognition:StartFaceLivenessSession en us-east-1. AssumeRole con política de sesión y 900 segundos funcionó 2/2; comprobación real desde el adaptador SDK de ambas instalaciones 2/2, no se mostraron credenciales. Simulación IAM confirmó transmisión permitida en Virginia y denegadas en Ohio, creación/consulta de sesiones, Textract y listado de almacenamiento. Los roles se conservan para la prueba local. No se generaron validaciones biométricas reales en esta tarea. El 03/12 se habían comprobado separadamente OCR, CompareFaces y creación/consulta de sesión en Virginia.

| Grupo comprobado por instalación | Resultado |
|---|---:|
| API suite general aislada | 1090 aprobadas, 9 omitidas inicialmente; 0 fallos |
| API revisión de MongoDB real temporal | 96/96 |
| API integridad MongoDB real (incluye bloqueo simultáneo de Face Liveness y ausencia de secretos persistidos) | 8/8 |
| API suites específicas de identidad/STS y evidencia | 49/49 |
| Portal y encabezados de captura | 38/38 |
| Chromium: 7 escenarios raw/build, 320 a 1280px, cancelación, montaje real de componente bajo CSP con fixture | 7/7 |
| Postman HTTP y artefactos | 382/382 |
| Enterprise backend general aislado | 552 aprobadas, 3 grupos Mongo omitidos inicialmente; 0 fallos |
| Enterprise Mongo real: cierres y MFA | 7/7 (incluye subcasos de los 3 grupos) |
| Enterprise frontend | 40/40 |
| Aprovisionamiento UI sintética | 2/2 |
| Compilación API y Enterprise backend/frontend | 6/6 en total ambas instalaciones |

Los nueve casos omitidos de API (índices/integridad) se ejecutaron con réplica local temporal, igual que los tres grupos Mongo de Enterprise. Los grupos se solapan y no se suman como pruebas únicas. Auditoría: 671 archivos JS, 65 CSS, 2,210 imports locales, cero hallazgos. 834 fuentes y pruebas comunes coinciden SHA-256; package, lockfile, webpack, guías y tres colecciones Postman también coinciden. El componente AWS lazy pesa ~1.5 MiB incluyendo estilos; advertencias Webpack de tamaño, sin fallos. Las capturas del navegador son de fixtures, no prueban biometría. Colección unificada 368 solicitudes; ruta aws-credentials incluye ejemplo 404 local, no credenciales.

Configuración: Demo cliente 1 AWS_LIVENESS_CAPTURE_ENABLED=true, rol y evidencia válidos; listo para prueba manual seleccionando la política del comercio en Enterprise. Cliente 2 false y falta PLD_EVIDENCE_KEY en su .env actual: no se rotó ni inventó clave. Los códigos comunes son iguales; no se cambió ninguna URI, secreto, base Atlas, política guardada, ni producción. Los .env generados mantienen false. No se declara operación biométrica completa antes de prueba de cámara real hecha con consentimiento. Decisión del propietario: flujo híbrido utiliza imágenes de auditoría AWS sin segundo video Verificamex. Si se exige video completo, utilizar Verificamex integral.

## Costos internos: tarifario visible y formato de Facturación — 04/12/2026

Se separó el tarifario (referencias USD/MXN y tarifa registrada por proveedor/servicio), las alternativas de costo por evento (Verificamex integral, AWS + complemento oficial, bancaria, fiscal e internos), y el consumo del período (tarifa histórica y referencia orientativa independientes). Sin actividad se muestra estado diferenciado, no total cero engañoso. STP sin contrato permanece no estimable. Referencias públicas y tipo de cambio fechado, sin IVA/descuentos ni afirmar cargo conciliado. La referencia del flujo híbrido es USD 0.292038 (aprox. MXN 5.73); integral USD 0.910125 (aprox. MXN 17.85). Las tarifas de venta no cambian.

Diseño con tarjetas KPI, tablas y formularios responsive Perfect Flow, atajo mensual independiente, costos de microservicios con precisión, registro individual y acción explícita de admin POST /api/billing/provider-rates/apply-references; sólo servicios con referencia aún sin versión, nunca sobreescribe una tarifa previa, incluida inactiva. Auditor sólo lectura. Postman integrado: 369 solicitudes, ejemplo 401 capturado localmente. No se aplicaron tarifas reales, no se usó Atlas ni AWS, no se modificaron secretos ni ventas/cierres.

Pruebas por instalación: 17/17 específicas backend; regresión Enterprise backend 557 aprobadas de 560 (3 grupos Mongo omitidos, comprobados en tarea anterior); 40/40 frontend; Chromium con fixtures, roles, costos, móvil, confirmación y consulta mensual aprobado; Postman HTTP/artefactos 383/383. Ensayo MongoDB 9.0 réplica local de aplicación concurrente: 7 referencias únicas, dos tarifas anteriores intactas (una inactiva), ningún costo STP, otro comercio intacto, reintento sin duplicados; exitoso en ambos. Cuatro compilaciones Enterprise correctas, sólo advertencias preexistentes. Auditoría 671 JS/65 CSS/2210 imports, cero hallazgos; 834 archivos comunes verificados SHA-256 sin diferencias y colecciones idénticas. Constatado en localhost el HTML actualizado y la ruta de aplicación protegida devolviendo 401 sin autorización.

## Coincidencia de identidad y revisión guiada de retiro — 04/12/2026

Política de coincidencia por comercio: estricto, equilibrado (predeterminado) y flexible. La pantalla Reglas de riesgo ilustra cada modalidad mediante ejemplos; no expone umbrales técnicos. Una variación menor se clasifica como revisión, no como rechazo definitivo ni aprobación por similitud. Se exige evidencia independiente y vigente de titularidad, RFC personal completo, consistencia de identidad y ausencia de contradicciones para reconciliar automáticamente. No se altera el nombre original ni se confunde un dato declarado con uno verificado. En modo flexible, si está habilitada la comprobación adicional y falta corroboración, puede recabarse evidencia en la misma sesión para revisión: no se autoriza un retiro ni se facturan retiradas por esa recopilación. El cambio de política, cuenta o perfil invalida la selección anterior. Se registran la evidencia y la alerta; cada servicio externo ejecutado conserva su evento correspondiente. Las validaciones PLD y los controles contratados siguen siendo independientes.

Pruebas locales: 178 suites, 2.435 casos; primera ejecución 2.433 aprobados, un fallo por longitud del nuevo mensaje y un caso Mongo omitido (requiere réplica local). Mensaje corregido y suite de 4 casos repetida satisfactoriamente en ambas instalaciones: resultado consolidado 2.434 aprobados, 1 omitido, ningún fallo pendiente. Suite focalizada oficial: 413/413, incluida cobertura HTTP Postman de 395/395. Chromium con fixtures: 9/9 por instalación para comprobación de identidad y retiro, 14/14 por instalación en Backoffice. Compilaciones: 2 Babel API, 2 Webpack API pública, 2 Webpack Backoffice; correctas, con advertencias de tamaño de bundle en API pública. Auditoría: 696 JS, 67 CSS, 2.308 imports locales, cero hallazgos. 894 archivos comunes de fuentes, pruebas y configuración comparados con SHA-256: sin diferencias. Guía y colecciones Postman actualizadas. Se ensayaron diferencias de escritura, contradicciones, evidencia ausente, cuenta no elegible, selección ajena, cambio de política, reintentos y ausencia de autorización/facturación de retiro en revisión. No se modificaron bases Atlas, .env, credenciales, tarifas ni políticas guardadas; no se realizaron solicitudes reales a proveedores. La prueba de cámara y la integridad Mongo omitida no se consideran probadas en este ciclo.

## Corrección ISAS / ISLAS en Equilibrado — 04/12/2026

Diagnóstico de sólo lectura en el clúster Demo, limitado al usuario de laboratorio del cliente 1: la verificación vigente tenía status=review, nameMatchReason=possible_spelling_difference, versión 3.1, matchRfc=null y NO_TRUSTED_RFC; modo balanced, verificación adicional habilitada. El RFC calculado y el KYC simulado no acreditan identidad externa independiente. La diferencia no fue rechazo nominal del comparador; la respuesta HTTP 422 y la ausencia de captura guiada en Equilibrado hacían que el flujo se percibiera como rechazo.

Se quitó el override global antiguo que podía convertir review en rejected. La API devuelve HTTP 202 para una evaluación nueva en revisión, con canWithdraw=false; reconsulta 200 sin duplicar registro ni cargo. El portal muestra el último resultado de cada cuenta y diferencia fiscal, cuenta bancaria y rechazo manual de la errata. En Equilibrado y Flexible, los controles adicionales contratados/habilitados pueden ejecutarse en la misma sesión para aportar evidencia de revisión. Se conserva el bloqueo de autorizaciones y de facturación de retiro hasta contar con evidencia suficiente. El diagnóstico de sólo lectura con la lógica corregida confirmó el candidato disponible con OCR frontal y reverso del INE en la configuración del Demo; sin iniciar la operación, leer imágenes, invocar servicios externos ni cambiar ningún documento Atlas. Los dos OCR no se consideran validación biométrica u oficial por sí solos.

Pruebas: 467/467 de regresión API y Postman, 45/45 de contratos depósito/cajero, 5/5 de mensajes y 11/11 escenarios Chromium por instalación; 25/25 de Backoffice por instalación; 32/32 en Demo backend, 18/18 en Demo frontend. Los grupos se pueden solapar. Ocho compilaciones correctas: API Babel y pública, Backoffice frontend (ambas instalaciones), Demo frontend y backend; advertencias de tamaño de Webpack. Auditoría 696 JS, 67 CSS, 2.309 imports locales, sin hallazgos. 895 archivos comunes comparados por SHA-256 sin diferencias. Actualizadas guías y ejemplos Postman. Todas las ejecuciones de proveedor en pruebas fueron fixtures, sin consumo real. No se modificaron .env, claves ni datos del usuario.

## Acceso local móvil y portales HTTPS — 04/12/2026

Se comprobó que el acceso HTTP por IP descartaba la cookie Secure. Se habilitó un origen HTTPS local con certificado de desarrollo y redirección opcional Webpack; conserva localhost, bloquea POST LAN HTTP (426) y producción queda sin cambio. El API Demo del cliente 1 emite las sesiones en el origen HTTPS; proxy limita rutas públicas y recursos, conserva CSP y Permissions-Policy. Certificado confiable en el usuario Windows con autorización explícita, sin cambiar el almacén de máquina. Resultados: 5/5 unitarias de redirección y proxy, comprobación HTTP real local (localhost 200, LAN 302, login HTTP LAN 426), 3 páginas de sesión y 10 recursos HTTP 200 por TLS confiable de Windows; Chromium escritorio/móvil emulado 4/4 marcos de retiro/verificación correctamente cargados en contexto seguro con API de cámara disponible (respuestas sintéticas). No se realizaron capturas de identidad, cobros, peticiones a proveedores ni sesiones de datos reales en esas pruebas. Cliente 2, secretos y conexión MongoDB sin cambios.

## Indicador de identidad y estado del proveedor — 04/12/2026

Diagnóstico de sólo lectura, limitado al usuario de laboratorio Demo: AWS respondió al OCR frontal y quedó registrado como completed/accepted; la comprobación de Perfect Flow terminó en review (NAME_REVIEW). El reverso no se inició. El nuevo status reporta processing explícito, reviewReason controlado y serviceProgress por servicio; distingue proveedor observado, respuesta recibida, comprobación validada y consulta incierta. No revela resultados OCR, imágenes ni referencias privadas. La revisión terminal muestra el motivo y no presenta carga activa. En móvil y escritorio se usa un único indicador animado dentro del panel, visible durante POST/GET; al confirmar processing del servidor se programan hasta tres GET de la misma sesión, sin repetir POST, y luego consulta manual. Se conserva la autorización del servidor y no se cambian reglas de identidad.

Pruebas locales: regresión API 477/477 por instalación, Postman actualizado 407/407 por instalación, Chromium 14/14 por instalación (incluye móvil 320 px, carga OCR lenta, GET, respuesta AWS recibida y revisión terminal, límite de reconsultas y ausencia de POST duplicado). Compilaciones Babel y Webpack público correctas en ambas, advertencias de tamaño preexistentes. Auditoría 696 JS/67 CSS/2309 imports, sin hallazgos; archivos comunes modificados iguales por SHA-256. Comprobado que el API Demo recargó y su proxy HTTPS sirve el recurso actualizado (HTTP 200). Sin modificar datos Atlas, secretos, política ni generar consumos de proveedor durante pruebas.

## Lectura del nombre INE mediante Amazon Textract — 04/12/2026

Diagnóstico de sólo lectura del resultado existente en Demo: DetectDocumentText reportó 26 líneas, fecha de nacimiento/CURP/vigencia presentes, nombres y apellidos vacíos en los campos interpretados. La revisión NOMINAL no acreditó una contradicción del titular; la lectura estaba incompleta. El resultado anterior conserva campos interpretados, no las líneas originales, por lo que no se reconstruyó ni se reenviaron imágenes a Amazon. Se reforzó el parser compartido de OCR independiente e integral: conserva geometría/confianza de las líneas, reconoce encabezados de nombre y valores inline, ordena el bloque alineado bajo la etiqueta, conserva lectura explícita y deja ausencias/ambigüedades/baja confianza en revisión. Fecha derivada CURP en ISO con día/mes completos y validación de calendario. Una lectura sin nombre o apellido requerido usa DOCUMENT_NAME_UNREADABLE; no autoriza ni inventa datos. 65/65 pruebas focalizadas por instalación, 4 compilaciones API Babel/Webpack correctas (avisos de tamaño existentes), 7 archivos comunes sincronizados SHA-256. No hubo otro llamado a AWS ni cambios de datos. Encuadre guiado y detección previa a enviar OCR quedan como propuesta, no habilitados en este cambio.

## Encuadre inteligente del INE — 04/12/2026

Captura compartida local: guía móvil a pantalla completa dentro de la sesión, cuatro bordes y esquinas, análisis en Canvas con proporciones preservadas, nitidez interior, reflejos localizados, luz, perspectiva, resolución real del documento y estabilidad de varios fotogramas distintos. Las señales son aproximadas y no prueban autenticidad. La captura automática sólo prepara la vista previa con margen, sin enviar datos; pausa, captura manual, ampliación, repetición y aceptación explícita permanecen disponibles. Se cierra el stream al salir, cancelar, perder visibilidad o preparar la foto. No hay reintentos automáticos facturables ni dependencias nuevas.

Pruebas por instalación: 98/98 de regresión (incluye 8 calidad y 7 captura); Chromium 4/4 escenarios de encuadre inteligente con stream Canvas, 14/14 portal de retiro y 8/8 captura integral PLD/AWS; pantalla completa a 320/390 px, frente/reverso, documentos cortados/reflejos, aceptación/recaptura, permisos y cancelación, fotograma congelado y no reenvío. Webpack público 2/2 correcto, sólo advertencias de tamaño preexistentes. Auditoría 697 JS, 67 CSS, 2310 imports, cero hallazgos; 8 archivos modificados/guía sincronizados por SHA-256. HTTPS local sirve los módulos de captura actualizados. Pruebas sintéticas y cámara ficticia: no afirman calidad con una INE real particular; no se envió nada a proveedores ni se modificaron datos, secretos o tarifas.

## 04/12/2026 - Escáner documental profesional (captura local)

- API oficial y copia operativa: compilación Babel/Webpack correcta. 1,209 pruebas unitarias aprobadas de 1,210 por ejecución; 1 omitida al no habilitar MongoDB de pruebas. Sin errores.
- Chromium: 14 escenarios del retiro independiente, 8 del flujo PLD AWS, 7 de la cámara y 8 de procesamiento fotográfico con CV real. Se probó geometría, fondo blanco, reflejo, desenfoque, oscuridad, corte, fallback, consentimiento, cancelación, original cifrado, ausencia de cargas duplicadas y prevención de reenvíos.
- OpenCV: pruebas reales de carga local con CSP y gzip en desarrollo y producción de ambos repositorios (4 ejecuciones); 2 cabeceras y 6 escenarios de proxy HTTPS del Demo aprobados.
- Backoffice: 3 pruebas de evidencias y build correctos en ambos repositorios.
- Auditoría de fuentes: 699 JavaScript, 67 CSS, 2,313 importaciones locales; 0 hallazgos.
- Se verificó la ruta estática local del Demo por HTTPS. Todas las pruebas con datos sintéticos, sin servicios externos de identidad, sin cargos y sin modificar bases reales o .env. Advertencias Webpack de tamaños de los bundles de liveness/assets existentes; no impiden compilar.

## 05/12/2026 - Encuadre simplificado con mayor control de legibilidad

- Cámara: 12 pruebas unitarias y 7 escenarios Chromium aprobados; captura manual, marco amplio, una indicación, revisión ampliable, repetir directamente, original y bloqueo de imagen ilegible.
- Procesamiento fotográfico: 7 pruebas unitarias y 11 escenarios con OpenCV real aprobados; guía orientativa, inclinación moderada, fondo blanco, corte físico, reflejo, desenfoque parcial y revisión incierta. Control regional y conservación de detalle sin inventar datos.
- API: 1,211 pruebas aprobadas de 1,212 (1 omitida de MongoDB local); compilación Babel/Webpack correcta de oficial y copia. 14 escenarios de retiro y 8 de PLD AWS aprobados, en fuente y compilación cuando corresponde. Auditoría: 699 JS, 67 CSS y 2,314 imports locales, sin hallazgos.
- Acceso móvil HTTPS y recurso OpenCV comprimido comprobados. Sin llamadas a proveedores, cambios de .env, datos reales ni modificaciones de contratos o facturación.

## 05/12/2026 - Captura local en ráfaga y selección de mejor fotografía

- API: compilación Babel/Webpack oficial y copia correcta. Suite general 1,220 aprobadas de 1,221 (1 omitida de MongoDB local); tras ajuste de liberación y separación de fotogramas, 21/21 pruebas específicas de cámara y selección aprobadas.
- Cámara: 9 escenarios Chromium 320/390px aprobados; primera toma movida y segunda nítida, tres fotogramas alternativos visualmente distintos, toma nativa lenta sin solicitudes simultáneas, cancelación y liberación de recursos tardíos.
- Selector: integración Chromium con OpenCV real aprobada, comparando imágenes inclinada/nítida, movida, con reflejos, corte y fondo texturizado. La captura rechazada no se envía ni se conserva; la mejor mantiene su propio original.
- Portales: 14 escenarios retiro y 8 PLD AWS aprobados en la versión final. Las pruebas verificaron por SHA-256 que el original corresponde a una foto nítida de la ráfaga y una única solicitud de cada servicio contratado. Auditoría: 700 JS, 67 CSS, 2,318 imports locales sin hallazgos.
- API Demo 4100 reiniciada y HTTP 200 comprobado para DocumentBurst.js a través del proxy HTTPS móvil. Pruebas con datos sintéticos y sin consumo real ni cambios de contratos, facturación, .env o datos.

## 05/12/2026 - OCR preliminar local y controles adaptativos de cámara

- API: 1,236 pruebas aprobadas de 1,237 (1 omitida de MongoDB local); compilación Babel/Webpack correcta de ambos repositorios. Auditoría: 704 JavaScript, 67 CSS, 2,320 importaciones locales, 0 hallazgos.
- OCR: 12 unitarias y 3 escenarios Chromium reales (tarjeta sintética nítida, borrosa y sin texto) aprobados. Sólo señales de legibilidad, sin texto persistido, sin envío de imágenes ni datos fuera del navegador.
- Cámara: 18 unitarias y 11 escenarios Chromium aprobados (OCR disponible/no disponible/revisión, cancelación, enfoque/exposición compatibles, liberación de fuentes).
- Motor Tesseract.js 7.0.0 con Spanish model 1.0.0: 2 ejecuciones reales desarrollo/producción bajo CSP, sin eval JS ni orígenes externos; worker cancelable y recursos públicos con caché HTTP. Pruebas integrales: 14 escenarios de retiro y 8 de PLD AWS aprobados; contratos exactos sólo incluyen imágenes autorizadas y campos existentes. Sin pagos a proveedores ni cambios de .env, bases de datos o facturación.

## 05/12/2026 - Rediseño del cajero y sesiones

- Demo frontend: 151/151 unitarias; navegador estático aprobado en 320, 360, 390, 430 y 1280 px, y compilado en 360, 390 y 1280 px. La capa de sesión tuvo 3 escenarios adicionales de iframe, cierre, cabecera fija y scroll; QA visual en móvil y escritorio.
- API: 1,236/1,237 unitarias (1 omitida de MongoDB local), 11 escenarios visuales de los portales aprobados, 14 escenarios integrales de retiro y 8 de PLD AWS. Portales compartidos de retiro y verificación bancaria: 30 escenarios de navegador aprobados en fuente y compilación. Build Babel/Webpack correcto en oficial/copia y Demo. Auditoría: 704 JS, 67 CSS, 2,320 imports locales, 0 hallazgos.
- No se cambió la lógica de depósitos/retiros ni la seguridad, ni se hicieron consultas reales a proveedores o modificaciones de bases de datos.

## 05/12/2026 - Ajuste del encuadre después de tomar la foto

- API oficial y copia: 1,241 pruebas aprobadas de 1,250 en 85 archivos por instalación, 9 omitidas de integración MongoDB real; cero fallos. Compilación Babel/Webpack correcta, con advertencias preexistentes de tamaño.
- Editor: 2/2 unitarias y Chromium en ambas instalaciones (320/390 px, arrastre táctil y puntero, gestión de cuatro esquinas, teclado, rotación, geometría cruzada, restauración, cancelación y foto inválida). Sin errores CSP ni red externa.
- Procesamiento: 8/8 unitarias y escenarios Chromium con OpenCV real por instalación. Incluye rectificación manual JPEG/PNG, preservación byte a byte del original dentro del límite de tamaño, bloqueo de recortes, reflejos, desenfoque, esquinas cruzadas y ausencia de bordes comprobables.
- Cámara: 20/20 unitarias y 14/14 escenarios Chromium; ajuste opcional, cancelar restaura la vista previa, recálculo óptico/OCR local, confirmación expresa, resultados obsoletos descartados y un solo indicador de carga.
- Portales: 15/15 escenarios de retiro y 8/8 del flujo PLD AWS por instalación. Se verificó que mover y aplicar el encuadre en la misma sesión no genera un POST adicional, que el original corresponde a la foto nativa elegida por SHA-256 y que se requiere consentimiento antes del envío.
- Auditoría: 705 JavaScript, 67 CSS, 2,321 imports locales, sin hallazgos. 13 archivos de fuentes/pruebas/documentación sincronizados por SHA-256. API Demo local iniciada y HTTPS móvil HTTP 200 para la portada y los nuevos recursos de captura.
- Pruebas con documentos sintéticos y proveedores simulados, sin llamadas facturables ni cambios de credenciales, contratos, tarifas o datos reales. No se ha comprobado la calidad física de una INE particular en un teléfono real.

## 05/12/2026 - Escáner automático reforzado e interpretación del reverso INE

- Diagnóstico previo de sólo lectura: AWS completó ambos lados; el resultado interpretado tenía 23 líneas frontal, 10 reverso, MRZ y CIC presentes, identificador ciudadano ausente. La revisión DOCUMENT_BACK_REVIEW no fue error de comunicación. Se reprodujo con datos sintéticos que el parser anterior no reconocía el carácter de control del formato documentado.
- API oficial y copia: 1,260 pruebas aprobadas de 1,269 en 86 archivos; cero fallos, 9 omitidas por requerir MongoDB de integración real. Babel/Webpack compilados ambos; sólo advertencias de tamaño preexistentes.
- Parser/provider: 37/37 pruebas focalizadas por instalación; estructura, control impreso, geometría/confianza, fragmentos consistentes, rechazo de lectura parcial o ambigua, ceros iniciales y cruce de fecha observada. En pruebas conjuntas de identidad, PLD y privacidad, 57/57 aprobadas. No se amplía la respuesta pública del servicio independiente ni se exponen líneas originales MRZ.
- Captura: 46/46 unitarias por instalación, 15/15 escenarios Chromium, 5/5 Tesseract real por instalación, 9/9 pruebas DocumentPhoto y pruebas OpenCV en ambas instalaciones. Se probó sensor completo, bajo contraste, contraste cromático, vertical, contornos ambiguos, reverso inferior borroso y selección de otra foto cuando la OCR preliminar no es legible. El motor local no autoriza identidad ni transmite los datos leídos.
- Portales: 16 escenarios de retiro por instalación con consentimiento, OCR específica de reverso, discrepancia entre caras, original conservado y no repetición de operaciones. 8 escenarios de PLD AWS y diseño responsivo en 320/360/390/430/1024 px en oficial y copia. Prueba de navegador con proveedores y documentos sintéticos, nunca con INE real.
- Auditoría de fuentes: 706 JavaScript, 67 CSS, 2,323 importaciones locales, 0 hallazgos. 27 archivos de código, prueba y documentación comunes sincronizados por SHA-256. HTTPS local del Demo responde 200 y sirve las versiones exactas de DocumentPhoto, DocumentCapture, DocumentBurst y DocumentLocalOcr.
- Sin solicitudes facturables a Amazon/Verificamex, cambios a .env o datos reales, ni nuevas APIs, tarifas/dependencias o aprobaciones automáticas. La sesión anterior con lectura incompleta no se alteró.

## 05/12/2026 - Cámara libre sin encuadre visible ni editor manual

- Diagnóstico de sólo lectura de la última sesión Demo: entre 15:39 y 15:43 (hora local), las dos lecturas AWS constan completadas y aceptadas; status review, motivo NAME_REVIEW_EVIDENCE_READY y nameReviewOnly=true. No fue falla de OCR: la sesión se inició para aportar evidencia a una revisión de titular. El portal distingue Documentos recibidos, sin exigir repetir fotos ni autorizar el retiro.
- API oficial/copia: 1,252 pruebas aprobadas de 1,261 en 85 archivos, sin fallos; 9 omitidas de integración MongoDB real. Babel/Webpack correctos en ambas instalaciones (advertencias de tamaño preexistentes).
- Captura: 17/17 unitarias y 13/13 escenarios Chromium por instalación. Sin guía, máscara, marco, medidor ni editor; visualización del sensor completo, captura fuera del centro, control de luz cuando existe, frente/reverso, revisión, alternativa OCR, repetición y cancelación. 8/8 unitarias DocumentPhoto y 19 escenarios OpenCV por instalación; se conserva el procesamiento automático y original. QA visual sintética 320x568, 390x844, 844x390, 1280x720.
- Portales: 16/16 escenarios retiro y 8/8 PLD AWS por instalación. Incluye ambas caras registradas en revisión de titular, repetición local sin POST adicional, confirmación, protección contra reenvíos, y una sola carga.
- Auditoría 705 JavaScript, 67 CSS, 2,321 imports locales, sin hallazgos. 12 archivos modificados iguales por SHA-256; 3 archivos obsoletos del editor manual y sus pruebas exclusivas eliminados de cada instalación. HTTPS del Demo sirve los módulos actualizados (200) y el editor retirado responde 404.
- Pruebas sintéticas aisladas, sin capturas reales ni nuevos cargos o modificaciones de bases, secretos, tarifas, contratos y reglas de autorización.

## 05/12/2026 - Marca pública Perfect Flow y confirmación de titular antes de OCR

- Diagnóstico de sólo lectura en sesión Demo 16:14-16:18 (hora local): ambos OCR completados, motivo NAME_REVIEW_EVIDENCE_READY. La cuenta tenía una posible errata nominal (93/100), sin RFC bancario confiable corroborado y perfil RFC calculado. Modo Equilibrado, controles PLD adicionales apagados. La lectura documental no autoriza la titularidad; no se modificó ningún registro de autorización.
- API oficial/copia: 1,261 aprobadas de 1,270 pruebas en 86 archivos por instalación, sin fallos; 9 omitidas por integración MongoDB real. Compilación Babel/Webpack correcta (avisos de tamaño anteriores). 74/74 regresiones focalizadas backend, 10/10 de confirmación previa y 48/48 controles de marca y mensajes.
- Portales: 18/18 retiro, 8/8 PLD AWS y 10/10 pruebas responsivas (320/360/390/430/1024 px) por instalación. Se verifica que nombre y RFC se confirman antes de abrir INE; no hay POST al rechazar o carecer de datos; referencia de otra sesión u obsoleta rechazada; RFC calculado distinto de validación SAT; no autorización por declaración. Sesiones previas con evidencia preservan estado; un inicio no reenviado no se factura.
- Frontend Demo oficial: 152/152 unitarias, 3/3 pruebas Chromium y Webpack correcto. Pantallas propias con Perfect Flow sin marcas de proveedor, avisos legales externos respetados; Enterprise, Backoffice, metadatos de proveedor, integraciones y costos sin modificaciones.
- Se actualizaron tres colecciones Postman (general, API raíz y API propia), con los campos identityConfirmed y confirmationReference y variable de referencia para la misma sesión. JSON/ruta/body comprobados. Auditoría: 706 JS, 67 CSS, 2,335 imports locales; sin hallazgos. 27 archivos comunes verificados SHA-256. Demo oficial 7 archivos propios actualizados. HTTPS Demo 200 y recursos nuevos verificados por SHA-256.
- Sin consultas adicionales facturables, pagos, cambios de base, secrets o tarifas. Las pruebas de OCR/identidad son sintéticas y no sustituyen verificación real. La confirmación se vincula a la sesión y huella de datos actuales sin duplicar información personal en los logs.

## 05/12/2026 - Restauración de captura directa del INE y encargo a Antigravity

- Se retiró exclusivamente la confirmación de nombre/RFC antes del INE, porque el perfil puede contener errores. POST name-review/start vuelve al contrato {verificationId}; se conservan consentimiento documental, controles de titularidad/identidad, cámara libre y branding público neutro. No se cambió la autorización del retiro ni se sobrescribieron datos personales.
- Pruebas API oficial y copia: 1,258/1,267 aprobadas, cero fallos, 9 omitidas por integración MongoDB real; 74/74 regresiones backend por instalación, 7/7 UI focalizadas, 16/16 retiro Chromium por instalación. Se verificó inicio directo con un solo POST y sin tarjeta previa; consentimiento y comprobaciones obligatorias intactos. Build Babel/Webpack en ambas instalaciones (avisos preexistentes).
- Se restauraron tres colecciones Postman y guía. Auditoría 706 JS, 67 CSS, 2,331 imports locales, sin hallazgos. 12 archivos comunes sincronizados por SHA-256. HTTPS Demo 200: fuente vigente restaurada.
- Encargo preparado en INSTRUCCIONES_ANTIGRAVITY_CORRECCION_IDENTIDAD.md: corregir campos del perfil después de lectura/validación de identidad confiable, luego confirmar RFC correspondiente a datos nuevos en la misma sesión y reforzar calidad de foto sin encuadre visible/manual. Estas mejoras quedan pendientes de implementación por Antigravity; el archivo es una especificación, no un resultado de ejecución. No se realizaron consultas facturables ni cambios de bases/credenciales.

## 05/12/2026 - Corrección de identidad tras INE, confirmación del RFC nuevo y mejora de calidad fotográfica

- Corrección de identidad y confirmación fiscal: se separó la recepción de OCR de la coincidencia de identidad manteniendo la captura directa del INE sin tarjeta previa («¿Son tus datos?»). Se incorporó custodia cifrada de CURP (`curpEncrypted`/`curpDigest` con `select: false`) y `identityVersion` en `WithdrawalProfile`, el modelo cifrado `IdentityCorrection`, el servicio transaccional `identityCorrection.service.js` y las rutas de Backoffice aisladas por `clientId` (`GET /internal/backoffice/identity-corrections`, `GET /internal/backoffice/identity-corrections/:correctionId`, `PATCH /internal/backoffice/identity-corrections/:correctionId/decision`, roles autorizados y bloqueo optimista por versión/huella; Enterprise bloqueado y `demo_simulation` rechazado). La corrección automática exige respaldo oficial independiente (Lista Nominal INE + CURP RENAPO) y evidencia bancaria válida no simulada; jamás aplica por OCR solo ni sobrescribe silenciosamente un RFC validado ante SAT. Al aplicarse la corrección se recalcula el RFC nuevo (`rfcSource: "calculated"`), se invalidan confirmaciones anteriores, se conservan los registros históricos de `FiscalRfcValidation` sin transferir validación SAT previa, se reevalúa titularidad/PLD/riesgo y el usuario confirma el RFC nuevo (`HTTP 428`) o lo rechaza para validar su RFC real ante SAT (o continuar diferido) en la misma sesión sin repetir OCR. Se conserva intacto `KYC_IMMUTABLE_IDENTITY`.
- Calidad fotográfica y parser frontal: cámara libre sin encuadre visible ni editor manual; rectificación `cv.INTER_CUBIC` hasta 2400 px dentro del límite JPEG de 2 MiB preservando el original cifrado byte a byte; respaldo `adaptiveThreshold` validado por bordes RGBA; evaluación de nitidez y contraste por zona útil (zona central de datos en frente sin dejar que el retrato nítido enmascare texto borroso; franja exterior MRZ en reverso sin dejar que un QR nítido enmascare una MRZ borrosa); segundo pase dirigido de OCR local frontal con desempate numérico `legibilityScore` sin persistir ni transmitir texto; recuperación por rotación pura de 180° sin pérdida conservando el original intacto; controles de enfoque y exposición protegidos por capacidades reales del hardware; parser frontal AWS Textract reforzado (confianza mínima en CURP/nacimiento/vigencia, rechazo de CURP duplicada contradictoria y ancla de fecha de nacimiento).
- Pruebas API oficial y copia operativa (`Demoperfectflow/proyectos/perfect-flow-api` y `proyectos/perfect-flow-api`, con `pruebas/solo-local.cjs` y `--experimental-vm-modules`): **1,273 aprobadas de 1,287** en 90 archivos por instalación, **0 fallos**, **14 omitidas** por requerir MongoDB replica set real (`mongod` no instalado localmente). Incluye `identity-correction.test.js` (4/4), `identity-correction-backoffice.test.js` (3/3), pruebas reforzadas de fotografía/ráfaga/OCR/Textract (81/81) y regresión Postman (410/410) tras actualizar las colecciones con las 3 rutas de corrección de Backoffice.
- Pruebas Chromium / Playwright en ambas instalaciones (0 errores de consola/página, 0 solicitudes externas): `identity-correction.browser.js` (**5/5** por instalación: 320/390/430/1280 px, confirmar RFC nuevo, rechazar y validar SAT, SAT diferido, sin `ImageCapture`, permiso denegado, sin repetir OCR), `withdrawal-identity-check.browser.js` (**16/16** por instalación, `public` y `public-build`), `aws-liveness.browser.js` (**8/8** por instalación, `public` y `public-build`), `document-photo.browser.js` (OpenCV real: frente nítido, zona frontal borrosa, iluminación desigual, rotación 180°, ráfaga MRZ y frente), `document-burst.browser.js`, `document-capture-intelligent.browser.js` (**13/13** por instalación) y `document-local-ocr.browser.js` (Tesseract.js 7.0.0 real bajo CSP).
- Compilaciones y auditoría: `npm.cmd run build` (Babel 234 archivos + Webpack producción) correcto en oficial y copia operativa (únicamente las 2 advertencias preexistentes de tamaño en `withdrawal-liveness`). Auditoría de fuentes (`pruebas/source-audit.js`): **709 JS, 67 CSS, 2,357 imports locales, 0 hallazgos**. Sincronización oficial → copia verificada por SHA-256 con **0 diferencias** en fuentes, pruebas, Postman y documentación común.
- Alcance y limitaciones: todas las pruebas emplearon imágenes sintéticas, cámara ficticia y proveedores/bancos simulados en entorno 100% local; no se conectó a MongoDB Atlas, AWS real, Verificamex ni STP, no se modificaron archivos `.env`, secretos, tarifas ni datos productivos, ni se validó una credencial INE física en un teléfono real.

## 06/12/2026 - Mejoras de lectura INE inspiradas en identiflow + motor Amazon Bedrock (Nova Pro / Claude Haiku 4.5)

- Captura documental OpenCV y rotación 4 vías: se incorporó a `DocumentPhoto.js` el respaldo `convexHull` y los detectores cromáticos CIE LAB (`lab-chroma` y distancia al fondo exterior `lab-background`) validados contra bordes RGBA, además de `rotateDocumentImage` (`90°/180°/270°`) en `DocumentCapture.js` para rescatar tomas verticales sin rectificar preservando el original intacto.
- Parser frontal INE y conector Amazon Bedrock Converse API: se endureció `awsIdentity.service.js` con validación oficial RENAPO de CURP (`isValidCurpCheckDigit`, 33 entidades + dígito verificador módulo 10 + sexo `X`), limpieza de sangrado `SEXO H/M/X` en línea, tolerancia en etiqueta `NOMBFE`/`NOMBR3`, separadores de fecha flexibles (`/`, `-`, `.`) y desempate de apellidos compuestos (ej. `DE LA CRUZ`) mediante iniciales CURP. Se añadió `awsBedrockIne.service.js` (`@aws-sdk/client-bedrock-runtime` vía `ConverseCommand`, `maxTokens: 512`, `temperature: 0`), configurable mediante `AWS_INE_OCR_ENGINE` (`textract` | `bedrock` | `textract_bedrock_fallback`) y `AWS_BEDROCK_OCR_MODEL_ID` (`us.amazon.nova-pro-v1:0` o `us.anthropic.claude-haiku-4-5-20251001-v1:0`), integrado en servicios independientes y flujo integral PLD AWS con post-validación estricta RENAPO/ICAO 9303.
- Pruebas API oficial y copia operativa (91 archivos, `pruebas/solo-local.cjs` y `--experimental-vm-modules`): **1,280 aprobadas de 1,294** por instalación, **0 fallos**, **14 omitidas** (MongoDB replica set real). Incluye la nueva suite `aws-bedrock-ine.test.js` (`6/6`), `document-capture.test.js` con rotación `90°/270°` y `document-photo.browser.js` con superficie madera (`woodDesk`) y rotación `90°/180°/270°`.
- Pruebas Chromium en ambas instalaciones: `document-photo.browser.js` (OpenCV 5.0.0 real), `document-capture-intelligent.browser.js` (`13/13`) y `withdrawal-identity-check.browser.js` (`16/16`, `public` y `public-build`) aprobadas sin errores ni red externa.
- Compilaciones, auditoría y sincronización: `npm.cmd run build` (Babel `235` archivos + Webpack producción) correcto en oficial y copia; `pruebas/source-audit.js` reportó **710 JS, 67 CSS, 2,361 imports locales, 0 hallazgos**; sincronización oficial → copia verificada por SHA-256 con **0 diferencias**. Todas las pruebas se ejecutaron con datos sintéticos y clientes simulados, sin llamadas reales a Amazon Bedrock/Textract ni cambios a `.env`.


## 06/12/2026 - Cierre integral de hallazgos de auditoría independiente (P1, P2 y P3)

- Corrección de identidad, SAT y atribución criptográfica de operador (`perfect-flow-api`): se incorporó `src/utils/backofficeOperatorAssertion.js` con firma HMAC-SHA256 obligatoria (`X-Backoffice-Operator-Assertion` mediante `PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET`, independiente del secreto de infraestructura y con falla cerrada) verificada en `identityCorrection.controller.js`. En `identityCorrection.service.js`, `withdrawalNameReevaluation.service.js` y `accountEligibility.service.js` se consolidó la atomicidad de `WithdrawalProfile`, `IdentityCorrection`, `WithdrawalSession`, `AccountVerification`, `WithdrawalIdentityCheck` (exigiendo `checkId`, existencia y `matchedCount === 1`) y `RiskAlert` dentro de la misma `inTransaction()`; el bloqueo optimista exige coincidencia estricta con `profileVersionBefore` y `profileFingerprintBefore` originales y descifra el payload dentro de la transacción; la aprobación manual bloquea propuestas con rechazo oficial (`officialIneValid === false || officialCurpValid === false`) o sin reverso válido; `withdrawalIdentity.service.js` dejó de silenciar errores de persistencia en `markProposalOutcome`. Se añadió `identityVersion` en `FiscalRfcValidation` y se cerró transversalmente la reutilización de evidencias SAT anteriores a una corrección en `fiscalRfcValidation.service.js`, `pldFiscal.service.js`, `nameIdentityCorroboration.service.js` y en cambios exclusivos de CURP. Se excluyó el prefijo RFC de `computeIdentityCoreFingerprint` para no repetir OCR cuando SAT confirma un prefijo distinto y se unificó la compatibilidad de CURP sexo `X` (`[HMX]`) en todo `src/` (`0` coincidencias `[HM]` restantes).
- Amazon Bedrock OCR, paridad RENAPO/ICAO y captura documental: se aplicó `isValidCurpCheckDigit` también a Textract (`parseIneFrontLines`) y `isFrontOcrIncomplete`; `normalizeBedrockBackOutput` exige `^IDMEX\d{10}<<\d{13}$` e invalida `cic`/`id_ciudadano` si `mrz_line_2` no supera el control ICAO (`MRZ_SECOND_LINE_OBSERVED`); se incorporó presupuesto único de espera (`deadlineMs` con redondeo entero en `AbortSignal.timeout`), alineación regional a `us-east-2`, validación local de región/modelo Bedrock en `identityProviderConfiguration.js` y `standaloneIdentityPolicy.service.js`, y contabilización completa de motores, intentos fallback y consumo de tokens (incluso en errores de normalización primaria/fallback) en `pldOperationalEvents.service.js` y `StandaloneIdentityOperation.providerSteps` sin duplicar cargos comerciales ni exponer `ocrExecution` en `publicStandaloneIdentityData`. En `DocumentCapture.js` se repartió equitativamente el presupuesto entre rotaciones `90°/270°/180°` (tope `3500 ms` por ángulo) y en `DocumentPhoto.js` se clasificó `originalImageExact` / `originalImageKind` (`exact_native` vs `reencoded_unrectified`).
- Lanzador Windows (`Gestionar_Dev.ps1`): aislamiento estricto por instalación (`WorkspaceTag`, `Test-ProcessOrSubtreeExclusiveToService` con falla cerrada en recorridos que alcancen el límite de nodos, soporte acotado a hijo `node.exe` relativo bajo ancestro verificado y revalidación completa de `CreationDate`/`Name`/`CommandLine`/árbol justo antes de `taskkill.exe`), validación de `$LASTEXITCODE`, actualización incondicional de `$remainingState` con PIDs sobrevivientes, salida `exit 1` ante cierres pendientes o fallos, y modo `DryRun`/`status` estrictamente de solo lectura (`0` errores con el parser de PowerShell 5.1).
- Pruebas, compilaciones, auditoría y re-verificación independiente: suites API completas en oficial y copia (91 archivos, `pruebas/solo-local.cjs` y `--experimental-vm-modules`) **1,283 aprobadas de 1,297** por instalación (**0 fallos**, **14 omitidas** de MongoDB réplica real); 4 suites Chromium en ambas instalaciones (`document-photo.browser.js`, `document-capture-intelligent.browser.js` 13/13, `withdrawal-identity-check.browser.js` 16/16, `identity-correction.browser.js` 5/5) **aprobadas 100%** sin errores ni red externa; Babel (`236` archivos) + Webpack producción aprobados en ambas instalaciones; `pruebas/source-audit.js` (**711 JS, 67 CSS, 2,362 imports locales, 0 hallazgos**); sincronización SHA-256 oficial ↔ copia (**403/403** archivos API comunes con **0 diferencias**, Postman unificada `204e16220de3` idéntica en 3 copias y API `aed7b627218a` idéntica en 5 copias). Re-auditoría independiente de solo lectura con ChatGPT (OpenAI Codex CLI `gpt-6.2-sol`): dictamen **CERRADO** (**0 hallazgos P0/P1/P2 abiertos en el alcance revisado**). Pendiente externo: pruebas con credenciales reales de AWS/Bedrock/Verificamex, integración emisora de `X-Backoffice-Operator-Assertion` en Backoffice y pruebas físicas de cámara en dispositivos móviles.

## 06/12/2026 - Captura documental vertical y carga manual de ambos lados

- Visor de cámara 3:4 vertical, fotografía completa sin recorte ni marco manual; preferencia de alta resolución en retrato cuando el dispositivo está vertical. Frente y reverso permiten seleccionar JPG/PNG de hasta 2 MB, con la misma preparación y revisión de legibilidad que una foto de cámara y confirmación explícita antes de enviar. La comparación facial independiente conserva su entrada de imagen correspondiente; prueba de vida exclusivamente en vivo.
- Aplicado a los portales de retiro, PLD AWS y sesión compuesta. 65/65 pruebas unitarias focales; Chromium: 14/14 captura documental (incluida carga de ambos lados en PC 1280px, archivo inválido, conservación de original), 16/16 retiro, 8/8 PLD AWS, 6/6 sesión compuesta. Total navegador 44/44. Compilación Webpack de portales aprobada en ambas instalaciones. Sin invocaciones de proveedor ni cambios de credenciales o datos.
## 06/12/2026 - Calidad documental, vista cliente OCR y comprobación regional Nova Pro

- Diagnóstico de sólo lectura del último intento de retiro del Demo: el OCR Textract completó 23 líneas; nombre/apellidos, fecha de nacimiento, CURP y domicilio presentes, vigencia ausente. El estado era `DOCUMENT_EXPIRY_REVIEW`, no un rechazo AWS ni confirmación de documento caducado. Se consultaron únicamente metadatos y presencia de campos, sin imprimir datos personales, y no se repitió esa operación.
- Captura: lista de calidad local visible antes del envío, 5 indicadores para el frente y 4 para el reverso; señal orientativa de vigencia sin conservar texto OCR local; preservación de original, captura vertical y carga JPG/PNG. Vista cliente de campos OCR leídos en la sesión, fechas DD/MM/AAAA, CURP/CIC/ID enmascarados y ausencias explícitas, recuperada por GET sin repetir cargo. Sin cambios en los requisitos de autorización.
- Parser: vigencia asociada al rótulo y geometría, formatos de año/rango/fecha, ambigüedad y confianza; respaldo sólo por campos incompletos y motor aprobado. Bedrock transcribe el rango íntegro y el código elige su final. Enterprise asigna las mismas tarifas por token a `amazon.nova-pro-v1:0` y `us.amazon.nova-pro-v1:0`, sin crear tarifas duplicadas ni alterar montos registrados.
- QA local: regresión API en ambas instalaciones 1,340 aprobadas, 0 fallos, 1 omitida por instalación (excluidos archivos de réplica Mongo real); pruebas focales de captura 66/66, 14 escenarios Chromium más OCR local real de Tesseract sin red; Chromium retiro 16/16 por instalación, incluyendo la vista de datos leídos a 320px, ausencia de segundo envío y un solo loading; Enterprise costos 29/29 focales. Compilaciones API y Enterprise backend aprobadas en ambas instalaciones; las advertencias previas de tamaño de liveness permanecen. Auditoría 726 JS, 68 CSS, 2,448 imports locales, 0 hallazgos.
- Prueba real autorizada sin PII (hoja ficticia, no identificación oficial): perfil multirregión Nova Pro 403; invocación regional directa en Virginia aceptada; tras corregir instrucciones se obtuvo lectura de siete campos, año esperado 2032, fecha y nombres correctos en 1,895 ms; 2,090 tokens de entrada y 109 de salida en la última lectura. La primera lectura regional consumió 2,131 tokens y eligió el año incorrecto, por lo que se corrigió el prompt y repitió sólo la muestra sintética. No se cargaron documentos reales en la prueba. La verificación de registro de invocaciones fue denegada por SCP; no se alteraron controles AWS.
- Respaldo regional Bedrock activado exclusivamente en .env privado del Demo con autorización; conservados secretos/URI y configuración operativa del cliente 2. API Demo recargada y verificada HTTP 200, recursos nuevos HTTP 200, API operativa y Enterprise activos. Pendiente validación física móvil del documento e inspección de registro de invocaciones antes de producción.

## 06/12/2026 - Calidad fotográfica real, OCR local y corrección segura de discrepancias

- Diagnóstico de la sesión reportada por el usuario, exclusivamente comercio 1: dos lecturas de INE recibidas; coincidencia de nombre INE/titular bancario exacta (100 %), perfil/INE 93 % por diferencia en un apellido. El perfil original era simulado, no constaba corroboración bancaria independiente y los dos servicios oficiales estaban deshabilitados. No equivale a un rechazo definitivo de identidad ni a aprobación del retiro.
- La nueva detección conservadora de contorno recuperó el reverso almacenado sin repetir el consumo del proveedor: 2400 × 1514 px, confianza geométrica 0.975, resolución nativa 2784 × 1807, luz/nitidez/reflejos/ángulo/resolución adecuados. El frente original presentaba márgenes insuficientes y conserva revisión; no se fuerza un recorte. El OCR local del reverso sigue inconcluso sobre esta imagen específica aun cuando la lectura externa había sido recibida. No equivale a defecto óptico y se distingue de la validación oficial. Las pruebas sintéticas verifican MRZ dirigido en ambas orientaciones y el caso parcial; se conservan los límites de confianza y la evidencia original.
- El flujo real incluye complementos oficiales disponibles y contratados para discrepancias menores, conserva el plan por sesión, distingue causa y siguiente acción, corrige el perfil únicamente con evidencia suficiente y vuelve a evaluar el retiro. No cambia automáticamente una identidad simulada a real, no autoriza por OCR ni altera evidencias/contratación/credenciales.
- Regresión de API previa al ajuste final de MRZ/indicador: 1374/1375 pruebas aprobadas por instalación, 0 fallos, 1 omitida (excluidas suites MongoDB real). Regresión focal final: 116/116 por instalación; OCR local específico 33/33 y Chromium WASM real por instalación. Compilación Babel/Webpack final aprobada en ambas instalaciones, con dos advertencias de tamaño. La API de ambas instalaciones respondió HTTP 200 en /health/ready; el HTTPS móvil del Demo respondió 200. Las fuentes JavaScript de captura/retiro entregadas por la API oficial coinciden con los archivos actualizados. Archivos comunes comprobados por SHA-256. No se ejecutaron nuevas peticiones de proveedor, ni escrituras de datos en Atlas.
- Prueba final en Chromium: retiro 18/18 en cada instalación; captura inteligente 17/17 en la copia operativa, con fixture de calidad óptica corregida e idéntica por SHA-256 a la fuente oficial. La primera ejecución de captura oficial alcanzó el escenario final, donde la fixture omitía los indicadores ópticos; la prueba corregida confirmó el resultado. El Postman conserva JSON válido. Las pruebas de navegador no contactaron proveedores.

## 06/12/2026 - Mayor tiempo OCR, ampliación frontal y sustitución de identidad histórica

- Presupuesto local máximo 60 s por lado, ampliación nativa de frente/reverso en móvil, desplazamiento en ambos ejes y un único indicador. Chromium: 18/18 escenarios, incluido frente vertical al 200 %; prueba de temporizadores confirma límite acotado. 79/79 pruebas de captura/OCR en cada instalación.
- Se agregó una transición real de identidad histórica en revisión nominal, exclusivamente con seis comprobaciones genuinas y banco independiente. Los datos de perfil sólo se reemplazan tras autenticar evidencia y consentimiento persistidos, dentro de la transacción; se registra procedencia real, recalcula RFC y reevalúa titularidad. Sin banco independiente no se agregan controles oficiales/biométricos no previstos. No se modifica la aprobación de sesiones con sólo OCR ni se recobran controles por consultar estado.
- Pruebas focales finales: 135/135 en cada instalación, 0 fallos/omitidas, incluyendo verificaciones nuevas con 25 variantes de evidencia negativa. Compilación exitosa en ambas (avisos de tamaño del bundle), 18 archivos sincronizados por SHA-256, Postman JSON válido, ambas API /health/ready HTTP 200. Pruebas aisladas; no se realizaron consultas externas, operaciones financieras ni cambios de datos reales.

## 06/12/2026 - Retiro de simulaciones del flujo operativo

- API: no escrituras de KYC/banco simulados ni aceptación de referencias/procesadores de prueba. Estado KYC histórico no verificado y no elegible; se conserva la evidencia original. STP incorporado sólo sandbox: sin nuevos envíos/cargos y sin aprobación por evidencia histórica. Verificamex conserva idempotencia real. Los rechazos de simulación aplican en todos los entornos.
- Demo: alta con datos reales explícitos, consentimiento y sesión real de proveedor; rutas antiguas y generación de depósitos ficticios no escriben/consumen proveedor. El registro de depósitos legítimo de comercios permanece en API. No se elimina evidencia real ni se alteran tarifas/proveedores/credenciales. Se retiraron sólo opciones de entorno heredadas de simulación y el override; Enterprise aprovisiona procesadores reales sin valor test. Postman retiró ejemplos activos de simulación y agregó las rutas de KYC reales; la landing documenta el timeout de proveedor real.
- Regresión aislada definitiva: API 1400/1401 en cada instalación, 0 fallos, 1 omitida; suites comerciales 30/30 por instalación. Enterprise backend 894/894 y frontend 44/44 por instalación. Demo frontend 153/153 y backend 83/83 antes del retiro final de alias sandbox de vista de riesgo; prueba focal final 3/3. Compilaciones API/Enterprise/Demo/Landing correctas (advertencias de tamaños existentes), 412 archivos API src/public/tests verificados idénticos por SHA-256. Pruebas sin solicitudes externas ni escritura de MongoDB real.
- Diagnóstico local real de comercio 1 exclusivamente de lectura: API 4100, operativa 4000 y portal HTTP/HTTPS 200. El registro histórico reportado responde not_verified, alreadyVerified=false, requiere comprobación real. Capacidades vigentes: OCR de frente y reverso, banco y sesión de retiro habilitados; sesión PLD integral, INE Lista Nominal, CURP RENAPO y biometría deshabilitados. No se habilitaron estos productos ni se realizaron llamadas facturables sin la configuración correspondiente.
