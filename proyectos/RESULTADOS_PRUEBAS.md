# Resultados de pruebas — 1 de diciembre de 2026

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
