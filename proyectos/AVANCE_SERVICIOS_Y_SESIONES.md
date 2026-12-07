# Avance de implementación — Perfect Flow: servicios independientes y sesiones compuestas

- **Fecha y hora local:** 06/12/2026 09:30 (hora local)
- **Responsable de implementación:** Antigravity
- **Revisor independiente QA/UX:** Codex (`../proyectos/REVISION_QA_SERVICIOS_Y_SESIONES.md`)
- **Fuente oficial:** `Demoperfectflow/proyectos`
- **Copia operativa sincronizable (fuentes comunes):** `proyectos` (API, Backoffice, Enterprise, documentación y Postman; Demo y Landing permanecen exclusivamente en `Demoperfectflow/proyectos`)
- **Estado actual:** `en curso` — Etapa 0/1 completada (auditoría de inventario, lectura de bloqueantes de QA y plan por etapas).

---

## 1. Respuesta al punto de control inicial de Codex (`REVISION_QA_SERVICIOS_Y_SESIONES.md`)

Se revisó `../proyectos/REVISION_QA_SERVICIOS_Y_SESIONES.md` (punto de control del 06/12/2026) y se localizaron en la fuente oficial las causas raíz exactas de cada bloqueante previo:

1. **RFC antes de OCR en algunos escenarios:**
   - En `perfect-flow-api/src/controllers/withdrawalPortal.controller.js` (`selectPortalAccount`), la verificación de `requiresIdentityConfirmation` / `hasRfcConfirmation` se ejecuta antes de `requireWithdrawalPld` y `requireWithdrawalIdentity` (tanto fuera como dentro de la transacción), solicitando confirmar el RFC calculado antes de leer el INE y aplicar una eventual corrección de perfil.
   - Se debe revisar también la secuencia en `perfect-flow-api/public/withdrawal/WithdrawalPortal.js` para asegurar el orden estricto: lectura OCR/controles requeridos → corrección del perfil cuando la evidencia lo corrobore → recálculo y confirmación del RFC NUEVO (o consulta SAT si el titular lo rechaza, sin repetir OCR).
2. **Corrección de identidad no unificada con PLD integral:**
   - En `perfect-flow-api/src/services/pldAwsIdentity.service.js` (`evaluateAwsIdentityData` / `completeAwsIdentity`) y `perfect-flow-api/src/services/pldIdentity.service.js` (`evaluateIdentity` / finalización Verificamex), cualquier discrepancia de nombre/fecha/CURP cae en `IDENTITY_DATA_MISMATCH` sin pasar por el flujo unificado de `identityCorrection.service.js` (`classifyDocumentDiscrepancy`, `evaluateCorrectionEligibility`, propuesta cifrada `IdentityCorrection` y aplicación atómica).
3. **Falta interfaz y conexión segura para revisar correcciones desde Backoffice y aprovisionamiento de su credencial:**
   - En `perfect-flow-api` ya existen los endpoints `/internal/backoffice/identity-corrections*` y la verificación HMAC `backofficeOperatorAssertion.js` (`PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET`).
   - En `perfect-flow-backoffice` falta el puente firmado (`X-Backoffice-Operator-Assertion`), endpoints de backend y la pantalla/panel de revisión con evidencia, atribución de operador, permisos existentes (sin elevar privilegios) e historial.
   - En `perfect-flow-enterprise` falta el aprovisionamiento del secreto independiente de aserción de operador (separado del `bridgeSecret` e `infrastructureSecret`, sin exponerlo en GET ni en logs) y su soporte en el despliegue/instalación.
4. **Costos de Bedrock contabilizados como Textract y activación implícita:**
   - En `perfect-flow-api/src/services/awsBedrockIne.service.js` (`resolveAwsOcrEngine`), la presencia de `AWS_BEDROCK_OCR_MODEL_ID` activa implícitamente `bedrock` aunque no esté explícitamente habilitado/aprobado (`AWS_INE_OCR_ENGINE` o política explícita). Debe permanecer desactivado si no está explícitamente habilitado y aprobado.
   - En `perfect-flow-enterprise/backend/src/services/billingProviderCosts.service.js`, `PROVIDER_COST_SERVICES` sólo define tarifas de Textract por página (`aws:ine_ocr_front` / `aws:ine_ocr_back`) y `observedStep` descarta `engine`, `modelId`, `usage` (tokens) y `attemptRole` (`primary`/`fallback`), imputando ejecuciones Bedrock con la tarifa de Textract. Debe medirse y tarifarse separado (por modelo y tokens de entrada/salida, incluido rescate) y marcar pendiente/desconocido si falta tarifa o uso.
5. **Coherencia de identidad y fiscalidad durante actualizaciones concurrentes:**
   - En `withdrawalPortal.controller.js` (`validateWithdrawalRfc`, `confirmWithdrawalIdentity`), las actualizaciones de `WithdrawalProfile` y `WithdrawalSession` deben exigir coincidencia de `identityVersion`, `lastIdentityCorrectedAt` e identidad legal vigente dentro de la transacción para impedir que una respuesta SAT tardía o una confirmación obsoleta se aplique sobre una identidad recién corregida.
   - En `identityCorrection.service.js`, reforzar la invalidación de confirmaciones anteriores de identidad/sesiones abiertas, cobertura de CURP ausente/errónea/ambigua y fecha contradictoria, sin sobrescribir RFC corroborado sin revisión y evidencia adecuada.

---

## 2. Inventario inicial de referencia (fuente oficial `Demoperfectflow/proyectos`)

- **Auditoría sintáctica inicial (`pruebas/source-audit.js`):** 711 archivos JS, 67 archivos CSS, 2,362 imports locales, **0 hallazgos**.
- **Componentes base existentes reutilizables:**
  - `perfect-flow-api`: servicios independientes (`standaloneIdentityOperation.service.js`, `standaloneIdentityPolicy.service.js`, `standaloneIdentityProvider.service.js`, `standaloneLiveness.service.js`), verificación bancaria (`clabeValidation.service.js`, `accountVerificationPortal.service.js`), identidad de retiro (`withdrawalIdentity.service.js`), correcciones (`identityCorrection.service.js`, `identityCorrection.controller.js`), PLD (`pldIdentity.service.js`, `pldAwsIdentity.service.js`, `pldFiscal.service.js`, `withdrawalPld.service.js`), fiscal (`fiscalRfcValidation.service.js`, `rfc.service.js`), riesgo (`services/risk/*`), facturación (`billingEvents.service.js`, `bankBilling.service.js`, `pldOperationalEvents.service.js`), aserciones (`backofficeOperatorAssertion.js`).
  - `perfect-flow-backoffice`: backend (`operations.routes.js`, `pld.controller.js`, `withdrawalRisk.controller.js`, `reports.controller.js`, `perfectFlow.service.js`) y frontend (`pld.html/js`, `risk-rules.html/js`, `billing.html/js`, `reports`, `VerificationActions.js`).
  - `perfect-flow-enterprise`: backend (`companies.routes.js`, `enterprise.routes.js`, `identityServices.controller.js`, `validationProviders.controller.js`, `billingProviderCosts.service.js`, `backofficeSecrets.controller.js`, `backofficeSecrets.service.js`) y frontend (`companies.html/js`, `validation-providers.html/js`, `billing.html/js`, `IndependentIdentityServicesView.js`, `ProviderServicesView.js`, `ProviderCostView.js`).
  - `Demo`: backend/frontend con laboratorio de escenarios, cajero, verificación de cuenta y pruebas independientes.
  - `landingPerfectFlow`: documentación pública independiente.

---

## 3. Plan de implementación por etapas ejecutables

| Etapa | Alcance principal | Entregables verificables |
|---|---|---|
| **Etapa 1** | **Servicios independientes, sesiones compuestas, orden OCR→RFC, unificación de correcciones con PLD integral y concurrencia fiscal** (`perfect-flow-api` + portal de retiro) | - Corregir orden OCR/controles antes de RFC en retiro y PLD.<br>- Unificar correcciones de identidad entre servicios independientes/retiro y PLD integral (AWS + Verificamex).<br>- Blindar concurrencia (`identityVersion`, `lastIdentityCorrectedAt`, resultados SAT tardíos, RFC corroborado protegido, CURP ausente/errónea/ambigua, fecha contradictoria, prohibición `demo_simulation`).<br>- Completar catálogo de servicios individuales (incluyendo firma electrónica explícitamente pendiente) y contrato de sesiones compuestas reutilizables (verificación de cuenta, identidad, expediente PLD, retiro) con política versionada, pasos requeridos/condicionales, expiración UTC, idempotencia y aislamiento por comercio.<br>- Pruebas unitarias y de contrato nuevas + regresión API. |
| **Etapa 2** | **Revisión manual segura en Backoffice + aprovisionamiento de secreto independiente en Enterprise** | - Enterprise: generar, cifrar y aprovisionar secreto independiente de aserción de operador (`operatorAssertionSecret`, distinto de `bridgeSecret` e `infrastructureSecret`, nunca expuesto en GET/logs), activar hacia API y reflejar estado en UI.<br>- API: soportar verificación con credencial provisionada por comercio (con fallback controlado a variable de entorno) y mantener separación estricta de secretos.<br>- Backoffice backend + frontend: firma HMAC `X-Backoffice-Operator-Assertion`, endpoints de consulta/resolución respetando roles existentes (lectura vs escritura, sin elevar privilegios), interfaz compacta responsive (320/390/430/desktop) integrada en Expedientes/Revisión con evidencia, comparación antes/propuesto, motivo obligatorio e historial.<br>- Pruebas unitarias, HTTP y permisos (401/403/409). |
| **Etapa 3** | **Facturación técnica vs comercial: separación Textract vs Bedrock, reportes, gráficas y alertas** | - `awsBedrockIne.service.js`: desactivar Bedrock por defecto salvo habilitación explícita y aprobada (nunca por solo `AWS_BEDROCK_OCR_MODEL_ID`).<br>- Persistencia/telemetría técnica: registrar motor (`textract` / `bedrock`), `modelId`, unidades (`pages` vs `inputTokens`/`outputTokens`/`totalTokens`), rol (`primary`/`complement`/`fallback`), estado observado, moneda, versión de tarifa.<br>- Enterprise `billingProviderCosts.service.js` y `ProviderCostView.js`: tarifas separadas Textract (por página) vs Bedrock (por modelo y 1K/1M tokens entrada/salida, incluido rescate); costo desconocido explícito sin inventar cero; MXN informativo separado de USD contractual; reportes/gráficas por comercio, servicio, sesión, proveedor/motor, estatus, periodo, entorno, venta, costo interno/externo, margen directo comparable, intentos/fallas/respaldo/cobertura.<br>- Backoffice: visibilidad estricta sólo de su comercio y consumo comercial/operativo propio, cero exposición de márgenes ni tarifas internas de proveedores.<br>- Propagación de eventos/alertas pertinentes sin duplicados.<br>- Pruebas unitarias y de cálculo financiero. |
| **Etapa 4** | **UX Enterprise (Empresas, Servicios, Sesiones, Proveedores, Facturación, Incidencias), Demo y Landing** | - Enterprise: organizar vistas existentes sin menús duplicados ni formularios repetidos; mostrar contratado/habilitado/configurado/observado/dependencias; separar configuración local de conectividad comprobada; vista previa de sesiones y cobertura; consecuencias al deshabilitar controles; proveedores honestos por capacidad (Textract != INE oficial, Verificamex integral indivisible, AWS sin video completo, Bedrock opcional desactivado por defecto); una sola acción Guardar por grupo lógico con auditoría.<br>- Demo: consumir sesiones y servicios reales de API según habilitación del cliente 1, separando servicios individuales vs sesiones compuestas sin mostrar deshabilitados como utilizables ni exponer proveedor donde aplica marca Perfect Flow.<br>- Landing: actualizar documentación/catálogo de productos y enlaces si aplica, sin dependencias operativas. |
| **Etapa 5** | **Documentación, Postman, Matriz QA completa (unitarias, MongoDB local, builds, Chromium) y sincronización SHA-256** | - Actualizar `GUIA_INSTALACION.md`, catálogo de servicios/sesiones, matriz de dependencias/coberturas y colecciones Postman (API, Enterprise, Backoffice, Demo, Landing) sin secretos reales.<br>- Ejecutar matriz completa: unitarias, contrato, integración, MongoDB local temporal (si disponible), compilaciones Babel/Webpack, Chromium mobile/desktop (320/390/430/1280+), `source-audit.js`.<br>- Sincronizar fuentes comunes (`perfect-flow-api`, `perfect-flow-backoffice`, `perfect-flow-enterprise`, docs, Postman) hacia `../proyectos` verificando SHA-256 = 0 diferencias.<br>- Actualizar `RESULTADOS_PRUEBAS.md` y cerrar punto de control final en este documento. |

---

## 4. Restricciones activas y disciplina de seguridad

- No se leen, imprimen, exportan ni modifican archivos `.env`.
- No se ejecuta ningún comando destructivo de Git (`reset`, `clean`, `stash`, `commit`, `push`, `merge`, `pull`).
- Todas las pruebas se ejecutan con `../pruebas/solo-local.cjs`, fixtures sintéticos sin PII y sin contactar Atlas ni proveedores externos.
- Antes de cada nueva etapa se revisa `../proyectos/REVISION_QA_SERVICIOS_Y_SESIONES.md` para atender hallazgos de Codex sin borrar observaciones previas.

## 5. Siguiente paso inmediato

Ejecutar **Etapa 1**: corregir el orden OCR→RFC en retiro, unificar corrección de identidad con PLD integral, blindar concurrencia de identidad/fiscalidad, completar el catálogo de servicios y el contrato de sesiones compuestas, y validar con pruebas unitarias/contrato locales.


---

## Punto de control — Etapa 1 completada (06/12/2026)

- **Estado:** `para revisión` (Etapa 1 lista y ejecutable; continuando con Etapa 2).
- **Revisión QA previa:** se verificó `../proyectos/REVISION_QA_SERVICIOS_Y_SESIONES.md`; sin observaciones nuevas adicionales al punto inicial.

### Cambios realizados en `Demoperfectflow/proyectos/perfect-flow-api`
1. **Orden estricto OCR/Identidad/PLD antes de confirmar RFC:**
   - `src/controllers/withdrawalPortal.controller.js`: `selectPortalAccount` ahora exige `requireWithdrawalPld` y `requireWithdrawalIdentity` antes de solicitar confirmación de RFC (`428 KYC_IDENTITY_CONFIRMATION_REQUIRED` / `RFC_PROVIDER_DEFERRED`); `confirmWithdrawalIdentity` y `validateWithdrawalRfc` bloquean confirmación/validación prematura con `409 IDENTITY_VERIFICATION_REQUIRED_BEFORE_RFC` mientras existan controles de identidad obligatorios pendientes.
   - `src/controllers/withdrawalIdentity.controller.js` y `src/controllers/withdrawalPldPortal.controller.js`: se retiraron los bloqueos heredados que exigían `hasRfcConfirmation` antes de iniciar OCR o sesión PLD.
   - `public/withdrawal/WithdrawalPortal.js`: pulsar **Usar esta cuenta** consulta siempre al servidor (`/select-account`) en vez de abrir el formulario de RFC antes de OCR/PLD.
2. **Unificación de corrección de identidad con PLD integral (AWS híbrido y Verificamex integral):**
   - `src/models/IdentityCorrection.js`: campos `source` (`withdrawal_identity` | `pld_integral`) y `pldIdentitySessionId`.
   - `src/models/PldIdentitySession.js`: campos `correctionId` y `correctionStatus`.
   - `src/services/identityCorrection.service.js`: `processPldIntegralCorrection`, soporte atómico en `applyProfileCorrectionAtomic` y `resolveIdentityCorrection` para sesiones PLD integrales (actualiza `WithdrawalProfile`, `identityVersion`, CURP cifrada, recalcula RFC, invalida sesiones abiertas, marca `superseded` otras propuestas concurrentes del mismo usuario, y finaliza `PldIdentitySession` + `PldCase` cuando aplica; nunca auto-aplica `aws_only` ni sobrescribe RFC SAT/KYC ni `demo_simulation`), manejo seguro de discrepancias cuando aún no existe cuenta bancaria.
   - `src/services/pldAwsIdentity.service.js` y `src/services/pldIdentity.service.js`: conectados a `processPldIntegralCorrection`; los casos `no_match` (titular distinto) siguen deteniéndose en `review` (`IDENTITY_DATA_MISMATCH`) sin abrir corrección.
3. **Coherencia concurrente de identidad y fiscalidad:**
   - `src/models/WithdrawalSession.js` y `src/controllers/withdrawalPortal.controller.js`: `identityConfirmation.identityVersion`, verificación estricta de `identityVersion` + `lastIdentityCorrectedAt` en `hasRfcConfirmation`, y bloqueo optimista transaccional con `prepareRiskLock`/`acquireRiskLock` en `validateWithdrawalRfc` y `confirmWithdrawalIdentity` para rechazar (`409 RFC_IDENTITY_CHANGED`) resultados SAT tardíos o confirmaciones obsoletas tras una corrección concurrente.
4. **Catálogo unificado de servicios individuales y sesiones compuestas:**
   - `src/services/sessionCatalog.service.js`: catálogo de 12 servicios individuales (incluyendo `electronic_signature` explícitamente en `pending_integration`) y 4 sesiones compuestas (`account_verification`, `identity_verification`, `pld_expedient`, `withdrawal`) con aislamiento de PLD, política versionada, estado de cobertura y advertencias.
   - Integrado en `src/services/providerServices.service.js` y `src/controllers/integration.controller.js` (`GET /api/v1/capabilities`).

### Pruebas ejecutadas en Etapa 1 (todas locales con `../pruebas/solo-local.cjs`)
- `pld-identity.test.js`, `aws-identity-integration.test.js`, `withdrawal-pld-portal-ui.test.js`, `withdrawal-identity.test.js`: **96 aprobadas, 0 fallidas, 0 omitidas**.
- `identity-correction.test.js`, `identity-correction-backoffice.test.js`, `withdrawal-pld-single-session.test.js`, `withdrawal-pld-portal.test.js`, `withdrawal-identity-authorization.test.js`, `name-match-v3-withdrawal.test.js`: **49 aprobadas, 0 fallidas, 0 omitidas** (actualizados los 4 escenarios previos que exigían RFC antes de OCR/PLD).
- Nueva suite `tests/pld-unified-correction-and-sessions.test.js`: **4 aprobadas, 0 fallidas, 0 omitidas**.

### Pendientes / siguiente paso
- **Etapa 2:** Conectar Backoffice con la aserción criptográfica firmada de operador, agregar rutas e interfaz responsive de revisión de correcciones de identidad en Backoffice respetando roles existentes, y agregar aprovisionamiento seguro del secreto independiente de aserción en Enterprise sin exponerlo.


---

## Punto de control — Etapa 2 completada (06/12/2026)

- **Estado:** `para revisión` (Etapa 2 lista y ejecutable; continuando con Etapa 3).
- **Revisión QA previa:** se verificó `../proyectos/REVISION_QA_SERVICIOS_Y_SESIONES.md`; sin nuevos hallazgos registrados aún.

### Cambios realizados
1. **Aprovisionamiento seguro del secreto independiente de aserción de operador (`perfect-flow-api` + `perfect-flow-enterprise`):**
   - `perfect-flow-api/src/models/BackofficeBridgeCredential.js`: custodia cifrada `operatorAssertionSecretEncrypted` (`select: false`) e indicador `operatorAssertionConfigured`.
   - `perfect-flow-api/src/utils/backofficeOperatorAssertion.js`: cifrado/descifrado AES-256-GCM por comercio y `resolveOperatorAssertionSecretForClient` (prioriza secreto provisionado del comercio verificando que sea distinto del `bridgeSecret` e `infrastructureSecret`, con fallback controlado a `PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET`).
   - `perfect-flow-api/src/controllers/backofficeInternal.controller.js`: `PUT /internal/backoffice/bridge-credentials/:clientId` acepta `operatorAssertionSecret` opcional (64 hex, distinto de puente e infraestructura), lo cifra sin devolverlo jamás.
   - `perfect-flow-api/src/controllers/identityCorrection.controller.js` y `identityCorrection.service.js`: usa `resolveOperatorAssertionSecretForClient` y alinea `AUTHORIZED_OPERATOR_ROLES` incluyendo `superadmin` (sin habilitar roles de consulta).
   - `perfect-flow-enterprise/backend/src/models/MerchantBackofficeSecret.js`, `src/services/backofficeSecrets.service.js`, `src/controllers/backofficeSecrets.controller.js`, `src/services/installationEnvironment.service.js`: genera un secreto independiente `operatorAssertionSecret`, lo cifra en MongoDB, lo activa hacia API junto al puente, lo entrega una sola vez en `finishInstallation` (`PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET`) y en `GET /backoffice-secrets` sólo expone indicadores booleanos (`operatorAssertionSecretConfigured`, `operatorAssertionStatus`).
2. **Conexión segura y pantalla de revisión en Backoffice (`perfect-flow-backoffice`):**
   - `backend/src/utils/operatorAssertion.js`: firma HMAC-SHA256 `X-Backoffice-Operator-Assertion` exigiendo secreto independiente (`!== bridgeSecret`, `!== jwtSecret`).
   - `backend/src/services/perfectFlow.service.js`: soporte de `extraHeaders` sin exponer credenciales ni rutas privadas en logs.
   - `backend/src/controllers/identityCorrections.controller.js` y `backend/src/routes/operations.routes.js`: `GET /api/identity-corrections`, `GET /api/identity-corrections/:correctionId` (`admin`, `superadmin`, `auditor`) y `PATCH /api/identity-corrections/:correctionId/decision` (`admin`, `superadmin` exclusivamente; bloquea campos de suplantación en body, firma con `req.user` y registra auditoría sin PII).
   - `frontend/src/application/IdentityCorrectionsView.js` y `frontend/src/pages/pld.js`: interfaz compacta integrada en Expedientes PLD con filtros por estado/usuario, tabla comparativa antes/propuesto (fechas `DD/MM/AAAA`, CURP enmascarada, RFC actual vs calculado nuevo), indicadores de evidencia documental/oficial, alerta de perfil obsoleto (`staleProfile`), modo sólo lectura para `auditor` y formulario único de decisión con motivo obligatorio y bloqueo optimista para `admin`/`superadmin`.

### Pruebas ejecutadas en Etapa 2 (locales con `../pruebas/solo-local.cjs`)
- `perfect-flow-backoffice/backend/tests/identity-corrections.test.js`: **3 aprobadas, 0 fallidas, 0 omitidas**.
- `perfect-flow-enterprise/backend/tests/operator-assertion-provisioning.test.js` + suites de secretos/instalación/puentes de Enterprise: **25 aprobadas, 0 fallidas, 0 omitidas**.

### Pendientes / siguiente paso
- **Etapa 3:** Corregir activación implícita de Bedrock, separar medición/tarifas/costos de Textract (por página) vs Bedrock (por modelo y tokens, incluido rescate), ampliar reportes/márgenes/gráficas de Enterprise y verificar aislamiento estricto de Backoffice (sin márgenes ni costos internos).

---

## Punto de control — 06/12/2026 10:18 (hora local)

**Estado:** `para revisión` (Etapa 3 completada + atención integral a los 12 hallazgos QA del Punto de control 1 de Codex; iniciando Etapa 4: UX Enterprise, Demo y Landing)

### Respuesta puntual a los 12 hallazgos de `REVISION_QA_SERVICIOS_Y_SESIONES.md`

1. **P1 — Sesión de identidad compuesta (`/api/v1/identity-sessions`):**
   - Implementados `IdentityVerificationSession`, `identityVerificationSession.service.js`, `identityVerificationSession.controller.js` y `identityVerificationSession.routes.js` montados en `/api/v1/identity-sessions` (`POST /`, `GET /:sessionId`, `POST /:sessionId/steps/:serviceId`, `POST /:sessionId/close`).
   - Reutiliza directamente `runStandaloneIdentityOperation` sin duplicar adaptadores; soporta referencia externa, política versionada + `policyHash`, pasos requeridos/condicionales, reutilización controlada (`reuseValidSteps`) sólo para mismo comercio/usuario/`policyVersion`, UTC, expiración (`410`), idempotencia (`409` en conflicto), emisión única de evento de cierre (`ProcessEvent`) y `createsPldExpedient: false` (0 `PldCase`/`PldIdentitySession` creados).
2. **P1 — Contratación/activación efectiva por comercio (`MerchantProductPolicy`):**
   - Implementados `MerchantProductPolicy`, `merchantProductPolicy.service.js` y rutas internas `GET/PUT /internal/backoffice/merchant-products`.
   - Diferencia explícitamente `contracted` vs `enabled` vs `configured` vs `observedStatus`, separa `evidence_storage` como `kind: "internal_capability"` frente a productos comerciales y valida en servidor (`assertCommercialCapabilityEnabled`) en retiro, verificación de cuenta, sesión de identidad, PLD, servicios standalone, RFC y riesgo (compatibilidad por defecto preservada para comercios existentes sin registro explícito).
   - Comprobado por HTTP: un comercio que sólo contrata OCR frontal + sesión de identidad recibe `403 SESSION_NOT_CONTRACTED` al solicitar retiro o verificación bancaria, `403 SERVICE_NOT_CONTRACTED` en cálculo RFC, y `201` en `/api/v1/identity-sessions` sin PLD.
3. **P2 — Riesgo individual de producción (`/api/v1/risk-evaluations`):**
   - Creado `standaloneRisk.controller.js` montado en `POST /api/v1/risk-evaluations`, reutilizando el motor de riesgo productivo (`getRiskPolicy`, `previewRiskPolicy`/`calculateWithdrawalRisk`), `ProcessEvent`, idempotencia y `assertCommercialCapabilityEnabled`.
   - `sessionCatalog.service.js` apunta `risk_evaluation` a `/api/v1/risk-evaluations` (ya no referencia `/api/v1/demo-lab/risk/preview`).
4. **P1 — Credencial de operador fail-closed (`backofficeOperatorAssertion.js`):**
   - `resolveOperatorAssertionCredentialForClient` falla cerrado (`503 OPERATOR_ASSERTION_CREDENTIAL_UNAVAILABLE` / `OPERATOR_ASSERTION_CREDENTIAL_CORRUPT` / `OPERATOR_ASSERTION_DECRYPT_FAILED`) ante errores de BD, registros incompletos o fallos de descifrado, sin caer jamás de forma silenciosa al secreto legacy de entorno.
   - `PUT /bridge-credentials/:clientId/operator-assertion` permite registrar o rotar únicamente la clave de operador sin alterar `secretHash` del puente; `DELETE /bridge-credentials/:clientId` revoca ambos.
5. **P1 — Continuidad de la misma sesión de retiro tras corregir PLD:**
   - `WithdrawalSession.pendingPldAccount` agrega `requiresRevalidation` e `identityVersion`.
   - `applyProfileCorrectionAtomic` conserva `pendingPldAccount` con `requiresRevalidation: true` y `confirmationFingerprint: null` (en lugar de eliminarlo).
   - `authorizeWithdrawalPldPortal` permite el polling de sólo lectura `GET /pld/session/:id` marcando `requiresAccountRevalidation: true` y devuelve `409 PLD_PORTAL_REVALIDATION_REQUIRED` para `/expedient` y mutaciones hasta revalidar vía `/select-account`.
   - `selectPortalAccount` revalida elegibilidad y controles en la misma sesión sin repetir OCR y sin autorizar automáticamente el retiro; `WithdrawalPldFlow.js` dispara `this.onReady(clabe)` automáticamente ante `requiresAccountRevalidation` o `PLD_PORTAL_REVALIDATION_REQUIRED`.
6. **P1 — Corroboración oficial independiente de OCR:**
   - `evaluateIdentity` (`pldIdentity.service.js`) y `processPldIntegralCorrection` (`identityCorrection.service.js`) extraen `officialCitizen` exclusivamente de bloques oficiales (`curp_data`/`renapo`/`official_citizen`/`official_data`), sin rellenar jamás campos faltantes con `ocr_frontal`/`identity`.
   - Ante respuesta parcial del proveedor oficial, fuerza `pending_review` con motivo `OFFICIAL_CORROBORATION_INCOMPLETE` y registra `officialCorroboratedFields` y `officialCorroborationStatus`.
7. **P1 — Coherencia fiscal transaccional también en PLD (`validatePldRfc`):**
   - `validatePldRfc` (`pld.controller.js`) verifica primero si hay verificación de identidad pendiente (`409 IDENTITY_VERIFICATION_REQUIRED_BEFORE_RFC`) y protege la persistencia SAT con `prepareRiskLock` + `inTransaction` + `acquireRiskLock` + verificación estricta de `identityVersion` e `identityFingerprint` (`409 RFC_IDENTITY_CHANGED`).
8. **P1 — Incorporación y rotación independiente en Enterprise para instalaciones existentes:**
   - Nuevo endpoint `POST /api/companies/:clientId/backoffice-secrets/operator-assertion` (`provisionOperatorAssertionSecret`) que aprovisiona o rota únicamente `operatorAssertionSecret` preservando API Key, puente y JWT vigentes (409 si ya está activa sin `rotate: true`; entrega única de `envSnippet`).
   - `revokeBackofficeBridge` sincroniza `bridgeStatus: "revoked"` y `operatorAssertionStatus: "revoked"`.
   - `ProvisioningView.js` muestra el estado específico de puente, aserción de operador y API Key, con acción dedicada para aprovisionar/rotar la clave de operador y descarga única del fragmento `.env`.
9. **P2 — UX revisión de identidad en Backoffice:**
   - Paginación (`page`, `limit`, `total`, `totalPages`, `hasNext`, `hasPrev`) y controles Anterior/Siguiente en `IdentityCorrectionsView.js`.
   - Nueva consulta autorizada de evidencia por comercio `GET /internal/backoffice/identity-corrections/:correctionId/evidence` -> Backoffice `GET /api/identity-corrections/:correctionId/evidence` (`admin`/`superadmin`/`auditor`), sin enlaces públicos ni PII masiva.
10. **P1 — Cobertura exacta y `GET /api/v1/capabilities` fail-closed:**
    - `sessionCatalog.service.js` marca la sesión de retiro como `coverageStatus: "incomplete"` (no `"warning"`) cuando PLD está activo/requerido e incompleto.
    - `getCapabilities` (`integration.controller.js`) devuelve `503 CAPABILITIES_UNAVAILABLE` con `capabilitiesStatus: "unknown"`, `services: null`, `sessions: null` si falla la lectura, evitando decisiones basadas en catálogo incompleto.
11. **P2 — Integridad de auditoría de Backoffice:**
    - `identityCorrections.controller.js` usa el ID estable de sesión (`req.user.id || req.user._id || req.user.userId || req.user.username`) como `operatorId` y conserva `operatorName` por separado en detalles de auditoría.
    - Si `callPerfectFlow` PATCH confirma la decisión y falla `recordAudit`, conserva la respuesta `200 OK` con `auditStatus: "pending_reconciliation"` y registro estructurado sin PII para evitar inducir reintentos de la decisión.
12. **P1 — Transición PLD concurrente:**
    - `pldAwsIdentity.service.js` verifica `leasePersisted.matchedCount === 1` antes de iniciar `processPldIntegralCorrection` y pasa `expectedPldLeaseUntil`.
    - `applyProfileCorrectionAtomic` valida dentro de la transacción que `PldIdentitySession` pertenezca al titular, siga en estado esperado (`verifying` para auto-aplicación con lease vigente; `review` para aprobación manual) y verifica `pldUpdated.matchedCount === 1` (`409 PLD_SESSION_CONCURRENT_CHANGE`).

### Etapa 3 completada — Costos Bedrock vs Textract, filtros, tendencias y aislamiento Backoffice
- `awsBedrockIne.service.js` y `identityProviderConfiguration.js`: Bedrock permanece desactivado por defecto y requiere aprobación explícita `AWS_BEDROCK_OCR_APPROVED=true` (nunca se activa implícitamente por `AWS_BEDROCK_OCR_MODEL_ID`).
- `billingProviderCosts.service.js`, `StandaloneIdentityBillingAttempt.js`, `ProviderCostView.js` y `billing.html`:
  - Catálogo ampliado a 17 tarifas (incluyendo 4 tarifas de tokens entrada/salida para Bedrock Nova Pro y Claude Haiku 4.5).
  - Bedrock jamás usa tarifa por página de Textract; se tarifa por modelo y tokens (entrada/salida por 1K tokens); sin tarifa -> `RATE_NOT_AVAILABLE`, sin tokens -> `USAGE_NOT_AVAILABLE`, sin confirmar -> `CHARGE_NOT_CONFIRMED`.
  - Filtros opcionales validados (`provider`, `engine`, `service`, `status`) con totales, grupos, `dailyTrends` y contadores de conciliación (`textractSteps`, `bedrockSteps`, `fallbackRows`, `reconciledEvents`, `unreconciledAttempts`, `complementSteps`) coherentes + gráficas en `ProviderCostView.js`.
  - Comprobado que Backoffice no expone rutas de costos internos de proveedores ni márgenes de Enterprise.

### Pruebas ejecutadas (aisladas con `pruebas/solo-local.cjs`, sin proveedores reales ni MongoDB Atlas)
*Nota metodológica: las pruebas transaccionales de API de este corte utilizan el doble en memoria (`tests/helpers/memoryDatabase.js`); en Etapa 5 se verificará disponibilidad de `mongod` local con replica set para pruebas de persistencia real.*
- `perfect-flow-api/tests/operator-assertion-fail-closed.test.js`: **4/4 PASS**
- `perfect-flow-api/tests/identity-correction-backoffice.test.js`: **4/4 PASS** (HTTP localhost con `solo-local.cjs`)
- `perfect-flow-api/tests/pld-unified-correction-and-sessions.test.js`: **6/6 PASS** (HTTP localhost con `solo-local.cjs`)
- `perfect-flow-api/tests/composed-identity-sessions-and-products.test.js`: **3/3 PASS** (HTTP localhost con `solo-local.cjs`)
- `perfect-flow-api/tests/pld-identity.test.js` + `aws-identity-integration.test.js`: **41/41 PASS**
- `perfect-flow-api/tests/withdrawal-pld-portal.test.js`: **PASS**
- `perfect-flow-backoffice/backend/tests/identity-corrections.test.js`: **3/3 PASS**
- `perfect-flow-enterprise/backend/tests/operator-assertion-provisioning.test.js`: **2/2 PASS**
- `perfect-flow-enterprise/backend/tests/bedrock-vs-textract-costs.test.js`: **4/4 PASS**
- `perfect-flow-enterprise/backend/tests/billing-provider-costs.test.js`: **18/18 PASS** (HTTP localhost con `solo-local.cjs`)
- `perfect-flow-enterprise/frontend/tests/*.test.js`: **42/42 PASS**

### Pendientes y siguiente paso
- **Etapa 4 (en curso):** organización UX de Enterprise (Empresas, Servicios, Sesiones, Proveedores, Facturación, Incidencias; gestión de `MerchantProductPolicy` y vista de sesiones compuestas sin menús duplicados ni pantalla infinita), verificación y actualización de Demo (consumo real de servicios/sesiones según habilitación del cliente 1) y Landing (catálogo/enlaces sin dependencias operativas).
- **Etapa 5:** pruebas Chromium (incluyendo corrección PLD + continuidad + recarga + Backoffice responsive 320/390/430/1280), documentación (`GUIA_INSTALACION.md`, `RESULTADOS_PRUEBAS.md`), colecciones Postman, builds Webpack/Babel en todos los proyectos, `source-audit.js` y sincronización SHA-256 = 0 diffs a `../proyectos`.

---

## Punto de control — 06/12/2026 10:28 (hora local)

**Estado:** `para revisión` (Etapa 4 completada + atención integral a hallazgos #13–#20 del Punto de control 2 de Codex; iniciando Etapa 5: Docs, Postman, matriz QA/Chromium, builds y sincronización SHA-256)

### Respuesta puntual a hallazgos #13–#20 de `REVISION_QA_SERVICIOS_Y_SESIONES.md`
13. **P2 — Contratos de catálogo (`sessionCatalog.service.js`):** `ine_nominal` y `curp_renapo` ya no exigen OCR como dependencia comercial obligatoria (`dependencies: []`, `optionalInputSources: ["ine_ocr_back"]` / `["ine_ocr_front"]`); `identity_verification` declara `livenessStatusEndpoint: "/api/v1/identity-services/liveness/session/:sessionId"`; `buildSessionCompositionOverview({ env })` usa el `env` inyectado también para `PLD_IDENTITY_ENABLED`.
14. **P1 — Eliminada dependencia circular PLD + identidad independiente (`withdrawalPortal.controller.js`):** cuando PLD ya tiene identidad verificada y sólo tiene pasos fiscales/expediente pendientes (`!pending.includes("identity")`), `selectPortalAccount` evalúa y exige primero cualquier control de identidad independiente pendiente (`requireWithdrawalIdentity`) antes de continuar con RFC/expediente PLD, evitando el bloqueo circular.
15. **P1 — Reintento de aprovisionamiento sin rotar clave (`backofficeSecrets.controller.js`, `backofficeInternal.controller.js`, `ProvisioningView.js`):** `provisionOperatorAssertionSecret` persiste primero la clave cifrada en `pending_activation` con guardia optimista sobre `operatorAssertionSecret.ciphertext` (`409 OPERATOR_ASSERTION_CONCURRENT_ROTATION`), valida la activación en API (`matchedCount === 1`) y sólo entonces marca `active`. Nuevo endpoint `POST /api/companies/:clientId/backoffice-secrets/operator-assertion/activate` (`retryOperatorAssertionActivation`) + botón "Reintentar activación de clave de operador" en `ProvisioningView.js` para activar sin rotar ni alterar API Key/puente/JWT.
16. **P2 — Evidencia visual autorizada en Backoffice (`identityCorrection.service.js`, `IdentityCorrectionsView.js`):** `GET /api/identity-corrections/:correctionId/evidence` devuelve `linkedFiles` con `authorizedProxyPath` (`/api/pld/expedients/:websiteUsernameId/files/:storageId`, sin enlaces públicos); `IdentityCorrectionsView.js` descarga con cabecera autenticada y previsualiza imagen o descarga segura por Blob con control de carga y error.
17. **P2 — Estados de corroboración oficial (`identityCorrection.service.js`, `pldIdentity.service.js`):** diferenciados explícitamente `"corroborated"`, `"incomplete_official_evidence"`, `"inconclusive_official_check"`, `"official_rejected"` y `"not_executed_aws_only"`; evidencia oficial parcial jamás se trata como rechazo definitivo y conserva `pending_review` con motivo `OFFICIAL_CORROBORATION_INCOMPLETE`.
18. **P1 — Trazabilidad real de rescate Textract→Bedrock (`standaloneIdentityOperation.service.js`, `pldAwsIdentity.service.js`, `pldOperationalEvents.service.js`, `PldIdentitySession.js`, `PldIdentityBillingAttempt.js`, `billingProviderCosts.service.js`):** el productor propaga `fallbackUsed: true` al ocurrir rescate/fallback, `PldIdentitySession.providerSteps` y la proyección Enterprise conservan `engine`, `modelId`, `attemptRole` y `usage`, y el reporte deriva `fallbackUsed` consistentemente entre filas, grupos, totales y gráficas sin duplicar venta.
19. **P2 — Referencia por motor y analítica/exportación (`billingProviderCosts.service.js`, `ProviderCostView.js`, `billing.html`):** los flujos con AWS OCR declaran explícitamente `ocrEngineReference: "textract_only"` y `variableEngineNote` advirtiendo tarifa variable por tokens en Bedrock; agregados filtros (`provider`, `engine`, `status`), gráficas de roles/motores/conciliación y exportación CSV filtrada.
20. **P2 — Rol de ejecución y resumen:** soporte explícito de `primary`, `complement`, `fallback` y `rescue` en productor, agregación (`primarySteps`, `complementSteps`, `fallbackSteps`, `primaryAttempts`, `complementAttempts`, `fallbackAttempts`) y visualización.

### Etapa 4 completada — UX Enterprise, Demo y Landing
- **Enterprise:** nuevos `merchantProducts.controller.js` (`GET/PUT /api/merchant-products`) y `MerchantSessionsView.js` montado en la pestaña "Sesiones y contratación" de `validation-providers.html` (sin menús duplicados ni pantalla infinita): controla contratación vs habilitación por servicio y sesión compuesta, cobertura exacta, advertencias de incompatibilidad y un solo Guardar auditado con versión optimista y motivo.
- **Demo:** nuevos proxies reales `/client-api/identity-sessions*` y `/client-api/risk-evaluations` en `client-demo-backend`; nueva pestaña "Servicios y sesiones" en `ScenarioLabView.js` que consulta `/client-api/capabilities` reales del comercio activo, separa servicios individuales vs sesiones compuestas, deshabilita controles no contratados y jamás simula resultados.
- **Landing:** documentados `/api/v1/capabilities`, `/api/v1/identity-sessions` y `/api/v1/risk-evaluations` en `landingPerfectFlow/frontend/src/guides/endpoints.js` sin dependencias operativas ni cambios de autenticación.

### Pruebas ejecutadas en este corte (aisladas con `pruebas/solo-local.cjs`)
- Enterprise backend (`bedrock-vs-textract-costs.test.js` + `operator-assertion-provisioning.test.js` + `billing-provider-costs.test.js`): **25/25 PASS**
- API focales (`pld-unified-correction-and-sessions.test.js` + `composed-identity-sessions-and-products.test.js` + `operator-assertion-fail-closed.test.js` + `aws-bedrock-ine.test.js`): **20/20 PASS**
- Enterprise frontend + Demo backend + Demo frontend + Landing frontend: **293/293 PASS** (0 fallidas, 0 omitidas)

### Siguiente paso (Etapa 5)
- Actualizar `GUIA_INSTALACION.md`, colecciones Postman (API, Backoffice, Enterprise, unificada) y verificar pruebas Postman; ejecutar `source-audit.js`, suites completas (`pruebas/run.js unit`), builds Webpack/Babel de todos los proyectos, pruebas Chromium (incluyendo corrección/continuidad/recarga y Backoffice responsive), verificar `mongod` local si existe, sincronizar fuentes comunes con verificación SHA-256 = 0 diffs a `../proyectos` y actualizar `RESULTADOS_PRUEBAS.md`.


---

## Punto de control — Ciclo 2 / Etapa C2-1 completada (06/12/2026)

- **Estado:** `para revisión` (Etapa C2-1 completada y verificada; avanzando a Etapa C2-2: portal de sesión compuesta en API + Demo).
- **Revisión QA previa:** leído `../proyectos/REVISION_QA_SERVICIOS_Y_SESIONES.md` (corte 10:50, hallazgos #21–#33, seguimientos #14 y #17).

### Hallazgos cerrados en Etapa C2-1 (código + pruebas de regresión)
- **Regresión suite heredada (`memoryDatabase.js` + `landingPerfectFlow/frontend/src/guides/endpoints.js`):** registrados `MerchantProductPolicy`, `IdentityVerificationSession` y `StandaloneLivenessSession` en `installMemoryDatabase`, corregido `.sort()` en `findOne` del doble en memoria y completado el campo `message` en ejemplos de `endpoints.js` (`revision.test.js` + `withdrawal-risk-http.test.js`: 101/101 PASS, 0 FAIL).
- **#22 y #14 (Continuidad tras recarga GET/POST con PLD + identidad independiente + RFC pendiente):** extraída función compartida `resolvePendingPldAndIdentityStep` en `perfect-flow-api/src/controllers/withdrawalPortal.controller.js` utilizada de forma idéntica en `GET /withdrawal-api/:sessionId/state` y `POST /withdrawal-api/:sessionId/select-account`.
- **#25 (Reutilización válida únicamente):** `identityVerificationSession.service.js` descifra `StandaloneIdentityOperation.encryptedResult` (y valida vigencia temporal, `clientId`, `websiteUsernameId`, `policyVersion` y resultado verificable en `evaluateStepOutcomeStatus`); jamás convierte rechazos previos ni resultados obsoletos/ambiguos en aprobados (los deja `pending` con `reuseSkippedReason` o en `review`).
- **#26 (Concurrencia atómica, liveness asíncrono nativo y notificación confiable):** bloqueo optimista por `sessionVersion` (`mergeSessionStepAtomic`) para pasos ejecutados en paralelo sin sobrescritura; integración nativa de `face_liveness` reutilizando `StandaloneLivenessService` con sincronización automática de estado; `emitTerminalNotificationOnce` y `POST /api/v1/identity-sessions/:sessionId/retry-notification` sólo marcan `notificationStatus: "delivered"` y `notificationEmittedAt` tras confirmar persistencia de `ProcessEvent` y entrega webhook (con reintento deduplicado y validación anti-SSRF).
- **#27 (Coherencia de `MerchantProductPolicy` en todos los puntos de entrada):** guardas comerciales agregadas en `StandaloneLivenessService.create`, `startAccountValidation`, `withdrawalPld.service.js` (rechaza en `saveMerchantProductPolicy` deshabilitar `pld_expedient` mientras `MerchantRiskPolicy.pldEnabled === true` y jamás degrada controles de seguridad activos), preservando el seguimiento `GET`/`status` de sesiones ya iniciadas.
- **#30 (Snapshot de política versionada, idempotencia completa, condicionales y corroboración honesta):** persistencia y confrontación de `policySnapshot` (`409 IDENTITY_SESSION_POLICY_CHANGED` ante cambio incompatible a mitad de sesión), `payloadHash` completo (`expiresInMinutes`, `reuseValidSteps`, `reuseMaxAgeMinutes`, `conditionalRules`, `billingMode`), evaluación real de `conditionalRules` sin omitir pasos aplicables y `subjectCorroboration` explícito en `outcomeSummary` (`corroborated` | `mismatch` | `not_evaluated_independent_inputs`).
- **#31 (Facturación comercial de paquete vs servicio individual):** `MerchantProductPolicy.sessionBillingModes` (`package` | `per_service`), nuevo concepto `identity_verification_session` en `BILLING_EVENT_TYPES`, propagación de `sessionReference` y `billingMode: "package_step"` en `StandaloneIdentityOperation` y `StandaloneLivenessSession` para registrar 1 sola venta comercial de paquete con todos los pasos técnicos acumulados (sin doble cobro por paso), o cobros individuales vinculados por referencia en modo `per_service`.

### Pruebas ejecutadas en Etapa C2-1 (aisladas con `pruebas/solo-local.cjs`, sin proveedores reales ni MongoDB Atlas)
- `perfect-flow-api/tests/composed-sessions-qa-cycle2.test.js`: **6/6 PASS** (0 fail)
- `perfect-flow-api/tests/composed-identity-sessions-and-products.test.js`: **3/3 PASS** (0 fail)
- `perfect-flow-api/tests/pld-unified-correction-and-sessions.test.js`: **6/6 PASS** (0 fail)
- `perfect-flow-api/tests/revision.test.js` + `withdrawal-risk-http.test.js`: **101/101 PASS** (1 skipped por diseño, 0 fail)

### Siguiente paso inmediato
- **Etapa C2-2 (#21):** implementar el portal de sesión compuesta en `perfect-flow-api` (`/identity-session/:sessionId` y `/identity-session-api/:sessionId/*`, reutilizando captura de cámara y liveness existentes, marca Perfect Flow, DD/MM/AAAA, un solo loader, mobile 320/390/430 y escritorio) e integrarlo en `Demo` (`ScenarioLabView.js`) con pruebas Chromium.


---

## Punto de control — Ciclo 2 / Etapa C2-2 completada (06/12/2026)

- **Estado:** `para revisión` (Etapa C2-2 completada y verificada en Chromium; avanzando a Etapa C2-3: Enterprise integridad/costos/analítica, traza OCR integral y evidencia Backoffice).
- **Hallazgo cerrado (#21 — Portal real de sesión compuesta en Perfect Flow API + integración Demo):**
  - `perfect-flow-api/public/identity-session/` (`index.html`, `styles.css`, `index.js`) + rutas `/identity-session/:sessionId` y `/identity-session-api/:sessionId/{state,steps/:serviceId,close}` + bundle Webpack (`public-build/identity-session`): portal mobile-first (320/390/430/1280px) marca Perfect Flow sin exponer nombres de proveedor al usuario final, fechas `DD/MM/AAAA`, un único indicador de carga (`LoadingIndicator`), reutilización directa de `DocumentCapture` para captura de cámara/archivos sin marco ni editor manual y limpieza de cámara al cancelar/cerrar, integración de `face_liveness` con enlace seguro a captura en vivo y sincronización, reanudación tras recarga vía `sessionStorage` + limpieza de `#token=` en URL, cierre limpio sin aprobación falsa y `postMessage` hacia la ventana padre.
  - `Demo/client-demo-backend/src/controllers/demoStandaloneIdentity.controller.js`: validación estricta de `portalUrl` (`/identity-session/<uuid>#token=<64hex>` -> `502 INVALID_CAPTURE_URL` ante enlaces alterados) y reenvío completo de parámetros de sesión compuesta.
  - `Demo/client-demo-frontend/src/application/ScenarioLabView.js`: pestaña "Servicios y sesiones" muestra las 4 sesiones compuestas (`account_verification`, `identity_verification`, `pld_expedient`, `withdrawal`) con su estado real de contratación/habilitación/cobertura (deshabilitando opciones no contratadas o con cobertura incompleta), selector de servicios habilitados, clave de idempotencia estable por borrador, apertura real del portal Perfect Flow embebido, reanudación tras recarga, consulta/cierre autoritativo desde la API y despliegue del `outcomeSummary` real sin simular resultados.

### Pruebas ejecutadas en Etapa C2-2 (aisladas con `pruebas/solo-local.cjs`)
- Build `perfect-flow-api` (Babel 245 archivos + Webpack `public-build`, incluido `identity-session`): **PASS** (exit code 0).
- Chromium `perfect-flow-api/tests/identity-session.browser.js`: **3/3 PASS** (320px flujo completo + recarga/reanudación + DD/MM/AAAA + sin nombres de proveedor; 390px prueba de vida nativa + cierre sin aprobación falsa; 1280px enlace inválido controlado).
- `Demo/client-demo-backend/tests/demo-composed-session.test.js` + `Demo/client-demo-frontend/tests/scenario-lab.test.js`: **9/9 PASS**.

### Siguiente paso inmediato
- **Etapa C2-3:** resolver hallazgos **#23** (`MerchantSessionsView.js`), **#24/#17** (evidencia visual en corrección independiente + vigencia de lease), **#28** (`pldAwsIdentity.service.js` traza real `ocrExecution`), **#29** (`dailyTrends` sin convertir desconocido a cero), **#32** (fallback bancario, filtro de servicio visible, CSV detallado con `No disponible`, redacción honesta de conciliación) y **#33** (versionamiento monotónico en activación de aserción de operador).


---

## Punto de control — Ciclo 2 / Etapa C2-3 completada (06/12/2026)

- **Estado:** `para revisión` (Etapa C2-3 completada; atendidos todos los hallazgos restantes #23, #24/#17, #28, #29, #32, #33 y los nuevos hallazgos #34–#40 del Punto de control 5 de Codex; iniciando Etapa C2-4: docs, Postman, matriz completa de pruebas/builds/Chromium).

### Hallazgos cerrados en Etapa C2-3 (código + pruebas de regresión)
- **#23 y #38 (`MerchantSessionsView.js` + `validation-providers.js` + `merchantProductPolicy.controller.js`):** el guardado queda estrictamente acoplado al comercio del snapshot cargado (`loadedClientId`), bloquea Guardar y advierte si cambió el filtro sin pulsar "Consultar comercio", descarta respuestas tardías por secuencia y valida en `validateDraft()` la incompatibilidad de deshabilitar `pld_expedient` cuando `pldRiskEnabled === true` y retiro sigue habilitado.
- **#24 y #17 (`identityCorrection.service.js` + Backoffice `IdentityCorrectionsView.js`):** en correcciones OCR independientes (`row.checkId`), `getIdentityCorrectionEvidence` informa explícitamente `originalImageArchived: false` y `evidenceArchiveNote` (sin fingir disponibilidad de foto original); `applyProfileCorrectionAtomic` exige vigencia real del lease PLD (`rowLeaseMs > Date.now()`) dentro de la transacción.
- **#28 (`pldAwsIdentity.service.js`):** eliminada la lectura inexistente de `ocr.frontExecution`/`backExecution`; captura los pasos reales emitidos por `onStep` / `ocr.ocrExecution` (incluso ante fallos parciales) conservando `engine` (`textract`/`bedrock`), `modelId`, `attemptRole` (`primary`/`fallback`/`rescue`) y `usage` (tokens) sin atribuir Bedrock a Textract.
- **#29 (`billingProviderCosts.service.js` + `ProviderCostView.js`):** `dailyTrends` preserva `null` / `costComplete: false` para costos desconocidos y márgenes no comparables (jamás cero) y se renderiza la serie diaria con indicadores de brecha/parcialidad.
- **#32 (`billingProviderCosts.service.js` + `ProviderCostView.js` + `billing.html`):** distinción explícita de primario vs respaldo en intentos bancarios (ej. STP→Verificamex registra 1 primario + 1 respaldo); nuevo filtro visible de servicio técnico (`#providerCostFilterService`); CSV completo con resumen agrupado + detalle por evento/sesión preservando `"No disponible"` / `"No estimable"` (jamás cero); redacción honesta aclarando que asociación comercial != conciliación con factura externa.
- **#33 (`BackofficeBridgeCredential.js` + `backofficeInternal.controller.js` + Enterprise `MerchantBackofficeSecret.js` + `backofficeSecrets.controller.js`):** versionamiento monotónico `operatorAssertionVersion` rechazando con `409 OPERATOR_ASSERTION_STALE_VERSION` cualquier activación rezagada de versión anterior.
- **#34 y #40 (Paquete comercial extremo a extremo y condición facturable):** `identity_verification_session` integrado en catálogos/filtros/reportes de API, Enterprise y Backoffice (sin activar precio real automáticamente); `sessionBillingModes` preservado y editable en Enterprise; el evento comercial `identity_verification_session` sólo se emite al alcanzar estado terminal facturable (`completed`/`review`/`rejected`) con al menos un intento técnico real (jamás en `in_progress`, cancelado o expirado sin envío), con sincronización monotónica por `sessionVersion`, reconciliación idempotente en consulta `GET`, sin fabricar intentos de liveness cancelado y atribuyendo hijos `package_step` al paquete sin doble conteo en Enterprise.
- **#35, #36, #37, #39:** lease exclusivo con expiración (`notificationLeaseUntil` + `notificationClaimToken`) y firma HMAC anti-redirección para webhooks; `GET /state` y `authorizeWithdrawalIdentityPortal` resuelven limpiamente el avance a PLD RFC cuando `additional.ready === true` sin reabrir identidad ni crear bloqueo circular; bloqueo `409 IDENTITY_SESSION_CONDITION_PENDING` contra ejecución fuera de orden de pasos condicionales no evaluados y corroboración facial honesta; vinculación de reutilización a `profileIdentityVersion` / `lastIdentityCorrectedAt` (cambio de perfil invalida reuso).

### Pruebas ejecutadas en Etapa C2-3 (aisladas con `pruebas/solo-local.cjs`)
- `perfect-flow-api/tests/qa-cycle2-stage3.test.js` + `composed-sessions-qa-cycle2.test.js`: **11/11 PASS** (0 fail).
- `perfect-flow-enterprise/backend/tests/qa-cycle2-costs-and-secrets.test.js` + `operator-assertion-provisioning.test.js` + `frontend/tests/merchant-sessions-and-costs.test.js`: **7/7 PASS** (0 fail).

### Siguiente paso inmediato
- **Etapa C2-4:** actualizar documentación (`GUIA_INSTALACION.md`, `RESULTADOS_PRUEBAS.md`) y Postman (`identity_verification_session`, `retry-notification`, `sessionBillingModes`, `operatorAssertionVersion`), ejecutar `source-audit.js`, suites completas unitarias/HTTP/Postman en los 5 proyectos, todas las compilaciones Babel/Webpack y pruebas Chromium, y luego sincronizar fuentes comunes con verificación SHA-256 = 0 diffs.


---

## Punto de control final — Ciclo 2 completado y sincronizado (06/12/2026)

- **Estado:** `listo para revisión final de QA` (Etapas C2-4 y C2-5 cerradas; hallazgos #1–#50 atendidos y verificados con pruebas automatizadas, compilaciones, Chromium visual y sincronización SHA-256 = 0 diffs).
- **Revisión QA previa:** leído íntegramente `../proyectos/REVISION_QA_SERVICIOS_Y_SESIONES.md` hasta el Punto de control 7 (11:50 + actualización 11:54, hallazgos #41–#50).

### Hallazgos finales cerrados (#41–#50 + regresiones)
- **#41 (Destino autorizado y firma HMAC independiente para webhooks):** `MerchantProductPolicy.webhookPolicy.allowedOrigins` + `PERFECT_FLOW_WEBHOOK_ALLOWED_ORIGINS*` restringen destinos (`403 WEBHOOK_DESTINATION_NOT_AUTHORIZED` por defecto fail-closed); la firma HMAC exige secreto dedicado (`PERFECT_FLOW_WEBHOOK_SIGNING_SECRET*` >= 32 chars) distinto de `IDENTITY_SERVICE_EVIDENCE_KEY`/`PLD_EVIDENCE_KEY` (`503 WEBHOOK_SIGNING_SECRET_NOT_CONFIGURED`).
- **#42 y #49 (CAS monotónico y verificación de hash en TODAS las rutas de clave de operador):** `BackofficeBridgeCredential.operatorAssertionSecretHash` + validación estricta en `PUT /bridge-credentials/:clientId` y `PUT /bridge-credentials/:clientId/operator-assertion` rechazan versiones anteriores (`409 OPERATOR_ASSERTION_STALE_VERSION`) y rechazan misma versión con secreto distinto (`409 OPERATOR_ASSERTION_VERSION_CONFLICT`), aceptando misma versión únicamente en reintento idempotente del mismo secreto; `createBackofficeSecrets` (Enterprise) aplica CAS sobre `operatorAssertionVersion` en rotación. Ejemplos Postman de `PUT /api/merchant-products` y `PUT /internal/backoffice/merchant-products` actualizados con mapas completos funcionales de `services`, `sessions` y `sessionBillingModes`.
- **#43 y #50 (Prueba de vida embebida en la misma sesión + 2 niveles de iframe en Demo + `postMessage` seguro):** eliminado `target="_blank"`; `/identity-session/:id` incrusta `/identity-liveness/:liveId` en la misma sesión con persistencia en `sessionStorage` y recuperación desde `livenessPortalUrl` al recargar sin crear segunda sesión; `allowStandaloneLivenessCapture` permite `frame-ancestors 'self'` + orígenes exactos autorizados por `authorizedEmbedOrigins()` (sin comodines ni `X-Frame-Options` incompatible); `postMessage` restringido a origen autorizado con datos mínimos y validación estricta de `event.origin` + `event.source` en Demo.
- **#44 (Vigencia de prueba de vida reutilizada):** `StandaloneLivenessSession` persiste `profileIdentityVersion` y `profileSnapshotAt` al crearse; `identityVerificationSession.service.js` confronta versión de perfil y fecha de inicio (no `resultObservedAt` tardío) y falla cerrado (`PROFILE_VERIFICATION_UNAVAILABLE`) si falla la lectura de perfil, sin afectar liveness independiente sin perfil.
- **#45 (CSP y tema oscuro corporativo del portal compuesto):** retirado `allowDocumentOcrAssets` del HTML de `/identity-session/:sessionId` (reservado únicamente para `/shared/ocr/*`); nueva `allowIdentitySessionCapture` conserva `style-src`/`img-src`/`frame-ancestors` autorizados y `frame-src 'self'`; `public/identity-session/styles.css` adaptado íntegramente a variables oscuras corporativas de `public/shared/styles.css` con contraste verificado y capturas reales 320/390/430/1280px.
- **#46 y #48 (Consolidación de hijos fallidos/inciertos de paquete sin doble conteo legado):** `standaloneIdentityOperation.service.js` e `identityVerificationSession.service.js` conservan pasos técnicos de hijos fallidos (`IDENTITY_SERVICE_UNAVAILABLE`) con `operationId` estable; Enterprise `billingProviderCosts.service.js` consolida hijos `package_step` faltantes por `operationId`/firma normalizada (`engine` Textract por defecto, `attemptRole` primario por defecto), adjuntando pasos inciertos/fallidos al paquete (margen `null` / no comparable) sin duplicar hijos ya incluidos.
- **#47 (Exportación CSV completa >30 filas y vínculo entre fechas):** `ProviderCostView.downloadCsv` pagina automáticamente todas las páginas filtradas (`limit=100`) y declara el alcance exacto; `getProviderCostReport` + `buildProviderCostReport` vinculan hijos `package_step` y eventos `identity_verification_session` a través de fechas distintas mediante `packageLinks` sin conteo doble ni falsos pendientes.
- **Regresiones corregidas:** `withdrawalPld.service.js` (`withdrawalPldThreshold` con `{ requireEnv: false }` conservando 100% compatibilidad de umbrales); `commercialBilling.test.js` (15 conceptos con validación de tarifa y tarifa faltante de `identity_verification_session`); `documented-api-contracts.test.js` (validación compatible de campos heredados y nuevos en `/api/v1/capabilities`).

### Resumen de resultados verificados (0 fallos en todas las suites ejecutables localmente)
- `node ../pruebas/source-audit.js`: **711 JS, 67 CSS, 2,362 localImports, 0 findings**.
- `perfect-flow-api` (suite completa no-Mongo, `--experimental-vm-modules`, `solo-local.cjs`): **1,331 aprobadas, 0 fallidas, 9 omitidas** (`1,340` total).
- `perfect-flow-backoffice` + `perfect-flow-enterprise` (suite completa no-Mongo, `solo-local.cjs`): **1,076 aprobadas, 0 fallidas, 1 omitida** (`1,077` total).
- `Demo` (BE + FE) + `landingPerfectFlow` (FE): **252 aprobadas, 0 fallidas, 0 omitidas** (`252` total).
- Suites Postman (`postman-artifacts`, `unified-postman`, `postman-routes-http`): **433/433 aprobadas** (incluidas en los totales API).
- Compilaciones Babel + Webpack (9/9): **todas aprobadas** (exit code 0).
- Chromium `identity-session.browser.js`: **6/6 aprobadas** (incluyendo carga real de subframe `/identity-liveness` dentro de 2 niveles de iframe en Demo, tema oscuro/logo/contraste, recarga sin duplicar y `postMessage` seguro).
- Chromium `identity-correction.browser.js`: **5/5 aprobadas**.
- Chromium `provider-costs.browser.js`: **aprobada** (4 roles, responsive, tarifas, consumo y CSV).
- Sincronización SHA-256 (`Demoperfectflow/proyectos` → `../proyectos`): **1,190 archivos comunes verificados, 0 diferencias** (sin `.env*`, `node_modules`, `build`, `dist`, `public-build`, `Demo` ni `landingPerfectFlow`).

### Checklist de aceptación para QA (hallazgos #1–#50)
- [x] **#1, #2, #3, #10, #13, #27:** Sesión compuesta independiente de PLD, política comercial `MerchantProductPolicy` aplicada en servidor en todos los puntos de entrada, `/api/v1/risk-evaluations` productivo, cobertura exacta y `/api/v1/capabilities` fail-closed.
- [x] **#4, #8, #15, #33, #42, #49:** Credencial de operador fail-closed, aprovisionamiento/rotación/reintento independiente en Enterprise, CAS monotónico + verificación de hash en todas las rutas (`409 STALE/CONFLICT`) y ejemplos Postman completos con `sessionBillingModes`.
- [x] **#5, #6, #7, #12, #14, #17, #22, #36:** Continuidad tras corrección PLD y recarga (`GET`/`POST` unificados sin deadlock con identidad independiente), corroboración oficial independiente, concurrencia fiscal/PLD transaccional y vigencia de lease.
- [x] **#9, #11, #16, #24:** Revisión manual Backoffice con paginación, evidencia autorizada por comercio (y declaración honesta cuando el OCR histórico independiente no archiva original) y resiliencia de auditoría.
- [x] **#18, #19, #20, #28, #29, #32, #46, #47, #48:** Trazabilidad real Bedrock vs Textract (rescate/primario/complemento), consolidación de hijos fallidos/inciertos de paquete sin doble conteo legado, vínculo entre fechas, `dailyTrends` con `null` semántico y CSV completo paginado (>30 filas).
- [x] **#21, #23, #25, #26, #30, #31, #34, #35, #37, #38, #39, #40, #41, #43, #44, #45, #50:** Portal compuesto oscuro corporativo en Perfect Flow API embebible en Demo (2 niveles de iframe con liveness + recarga + `postMessage` restringido), webhook con destino autorizado y firma independiente, reuso ligado a `profileIdentityVersion`, paquete facturable sólo en estado terminal con intento real y UX Enterprise protegida contra cruce de comercio e incompatibilidad PLD.
- [ ] **Limitación de entorno local (declarada):** `*.mongo.test.js` no ejecutables por ausencia de `mongod` local; pruebas en vivo con proveedores externos (AWS/Verificamex/STP/SAT) y `electronic_signature` quedan explícitamente pendientes de autorización/integración.

