# Perfect Flow · Guía de integración rápida

Esta guía resume en 5 pasos cómo integrar Perfect Flow desde tu backend (Node.js o cualquier cliente HTTP), sin depender de implementaciones internas de proveedores ni duplicar lógica de negocio en tu frontend.

## Reglas fundamentales

1. **Las credenciales viven únicamente en tu backend:** envía `X-Client-Id` y `X-API-Key` servidor a servidor. Nunca las expongas en navegador ni aplicaciones móviles.
2. **Usa `Idempotency-Key` en cada escritura:** evita cobros o registros duplicados ante reintentos de red.
3. **Conserva el código HTTP y el JSON de Perfect Flow:** tu backend resuelve autenticación de tu usuario y transporte; Perfect Flow decide elegibilidad, validaciones y facturación.
4. **No ejecutes pagos desde el evento del popup:** consulta siempre `GET` desde tu backend antes de autorizar o dispersar un retiro.

---

## Paso 1 · Cuándo crear el perfil del cliente e IP obligatoria

### ¿Cuándo conviene crear el perfil?
Llama a `POST /api/v1/accounts/profile` **en cuanto el cliente se registra en tu plataforma** (antes de su primer depósito, KYC o retiro).

- Perfect Flow exige `registrationIp` de forma **obligatoria e inmutable la primera vez**: un inicio de sesión posterior no sobrescribe la IP original del registro.
- Si esperas hasta el primer depósito, `POST /api/v1/deposits` creará un perfil básico pero perderás la IP original del registro.
- Si además traes KYC de un proveedor externo, envía posteriormente `POST /api/v1/rfc/profile` (si el perfil ya tenía `registrationIp`, se conserva; si es un perfil nuevo, `registrationIp` también es obligatoria).

### Matriz de IP obligatoria por operación (tipos y límites)

| Momento | Endpoint | Campos | Tipo | Requisito | Formato y limitaciones |
|---|---|---|---|---|---|
| **Registro** | `POST /api/v1/accounts/profile` (o `/rfc/profile`) | `phone`, `email` | `string` | Obligatorio | Teléfono 7–15 dígitos (máx. 40 chars); email válido (máx. 254 chars). |
| **Registro** | `POST /api/v1/accounts/profile` | `registrationIp` | `string` | Obligatorio | IPv4 o IPv6 pública del usuario al registrarse. Inmutable. Si falta responde `400 REGISTRATION_IP_REQUIRED`. |
| **Cada depósito** | `POST /api/v1/deposits` | `gameIp` (alias `clientIp`) | `string` | Obligatorio | IPv4 o IPv6 de juego al depositar. Si falta responde `400 GAME_IP_REQUIRED`; dos IPs distintas devuelven `400 IP_EVIDENCE_CONFLICT`. |
| **Cada retiro** | `POST /api/v1/withdrawals/session` | `gameIp` (alias `clientIp`) | `string` | Obligatorio | IPv4 o IPv6 de juego al solicitar el retiro. Se guarda oculto (`select: false`) y se cruza en el motor de riesgo (`sharedIp`) contra registros, depósitos y retiros del mismo comercio. |

```bash
# Crear perfil al registrarse el cliente (cURL)
curl -X POST "https://TU_API_PERFECTFLOW/api/v1/accounts/profile" \
  -H "Content-Type: application/json" \
  -H "X-Client-Id: TU_CLIENT_ID" \
  -H "X-API-Key: TU_API_KEY" \
  -d '{
    "websiteUsernameId": "usuario-1001",
    "customerName": "ANA MARIA GARCIA LOPEZ",
    "phone": "+525511223344",
    "email": "ana@example.test",
    "registrationIp": "189.203.10.15"
  }'
```

---

## Paso 1B · Consulta los métodos de retiro y sesiones habilitadas

```bash
curl -X GET "https://TU_API_PERFECTFLOW/api/v1/capabilities" \
  -H "X-Client-Id: TU_CLIENT_ID" \
  -H "X-API-Key: TU_API_KEY"
```

La respuesta entrega los métodos de retiro disponibles (`withdrawalMethods`) y las sesiones habilitadas para tu comercio en **3 bloques**:

| Bloque | Sesión | Endpoint principal | Cómo opera |
|---|---|---|---|
| **Bloque 1** | Sesión KYC (`identity_verification`) | `POST /api/v1/kyc-sessions` | Sesión guiada con la plantilla configurada en Enterprise (`KYC Básico`, `KYC Biométrico`, `KYC Oficial` o personalizada). No crea expediente PLD. |
| **Bloque 2** | Sesión KYC + PLD (`pld_expedient`) | `POST /api/v1/kyc/session` | Expediente regulatorio completo (identidad, comprobante de domicilio, perfil y declaraciones) con custodia cifrada. |
| **Bloque 3** | Validación de cuenta (`account_verification`) | `POST /api/v1/accounts/verification-session` y `POST /api/v1/accounts/validation` | Validación bancaria (automática o revisión manual) con cotejo automático de titularidad. |
| **Bloque 3** | Sesión de retiro (`withdrawal`) | `POST /api/v1/withdrawals/session` | Transaccional condicional. Evalúa KYC, cuenta bancaria, RFC y reglas de riesgo configuradas en Backoffice. |

---

## Paso 2 · Bloque 1 — Integrar Sesión KYC en 3 llamadas

### 2.1 Crear sesión KYC (heredando la configuración de Enterprise)

Perfect Flow aplica automáticamente la plantilla de verificación configurada para tu comercio en **Enterprise → Proveedores y servicios → Sesiones y contratación** y ejecuta internamente la captura, validación documental y biometría dentro del portal.

```javascript
const response = await fetch(`${PERFECT_FLOW_API_URL}/api/v1/kyc-sessions`, {
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        "X-Client-Id": process.env.PERFECT_FLOW_CLIENT_ID,
        "X-API-Key": process.env.PERFECT_FLOW_API_KEY,
        "Idempotency-Key": `kyc-${userId}-${operationRef}`
    },
    body: JSON.stringify({
        websiteUsernameId: userId,
        externalReference: operationRef,
        expiresInMinutes: 30
    })
});
const { data } = await response.json();
// Abre data.portalUrl en un popup o iframe autorizado para la captura guiada.
```

### 2.2 Consultar resultado oficial y cerrar sesión

```bash
# Consultar estado y resultado consolidado
curl -X GET "https://TU_API_PERFECTFLOW/api/v1/kyc-sessions/SESSION_ID" \
  -H "X-Client-Id: TU_CLIENT_ID" \
  -H "X-API-Key: TU_API_KEY"

# Cerrar si el usuario abandona la captura
curl -X POST "https://TU_API_PERFECTFLOW/api/v1/kyc-sessions/SESSION_ID/close" \
  -H "Content-Type: application/json" \
  -H "X-Client-Id: TU_CLIENT_ID" \
  -H "X-API-Key: TU_API_KEY" \
  -d '{}'
```

---

## Paso 3 · Bloque 2 — Integrar Sesión KYC + PLD

1. Obtener texto vigente de consentimiento: `GET /api/v1/pld/consent`.
2. Registrar/actualizar el perfil con contacto del usuario: `POST /api/v1/accounts/profile`.
3. Crear la sesión de expediente: `POST /api/v1/kyc/session` con `biometricConsent: true`, `consentVersion` e `Idempotency-Key`.
4. Abrir `data.verificationUrl` y consultar el resultado en `GET /api/v1/kyc/session/:sessionId?websiteUsernameId=...`.

---

## Paso 4 · Bloque 3 — Flujos bancarios y retiros

### 4.1 Depósitos, cuentas y retiros

1. **Registrar depósito:** `POST /api/v1/deposits` con `transactionId`, `paymentProcessor`, `amount` (>= 0.01), `confirmedData` (booleano estricto `true` o `false`) y `gameIp` obligatoria (guarda la referencia; no realiza consulta bancaria).
2. **Validar cuenta:**
   - Si tu procesador certifica al titular (`confirmedData: true`): `POST /api/v1/accounts/verified`.
   - Si no existe certeza (`confirmedData: false`): `POST /api/v1/accounts/validation` (asíncrona) o abre el portal bancario con `POST /api/v1/accounts/verification-session` (válido tanto en modo automático como en validación bancaria manual).
3. **Abrir sesión de retiro:** `POST /api/v1/withdrawals/session` con `Idempotency-Key`, `gameIp` obligatoria y `withdrawalAmount` (opcional, positivo máx. 2 decimales). Devuelve `withdrawalUrl` y las cuentas elegibles (`accounts`) para que el cliente elija dentro del portal.
4. **Consultar cuenta seleccionada y notificar pago efectivo:**
   - Consultar: `GET /api/v1/withdrawals/session/:sessionId`. Cuando `status` es `"approved"` y `canWithdraw` es `true`, devuelve la **cuenta seleccionada por el cliente** dentro del objeto `account` (`clabe`, `beneficiaryName`, `bankName`, `rfc`, `matchRfc`).
   - Notificar dispersión real: `POST /api/v1/withdrawals/session/:sessionId/payment` (`status: "paid" | "failed" | "canceled" | "returned"`).

### 4.1B Configurar el Popup o Iframe de cualquier sesión (KYC, PLD, Cuenta o Retiro)

- **Popup (`window.open`):** abre `window.open("about:blank", ...)` **antes del `await`** dentro del evento `click` del usuario (evita bloqueo de popups), valida que la URL devuelta (`data.portalUrl`, `verificationUrl` o `withdrawalUrl`) pertenezca a tu origen HTTPS autorizado y redirige con `popup.location.replace(url)`.
- **Iframe embebido:** incluye `allow="camera; clipboard-write"` (obligatorio para INE y prueba de vida en cámara) y registra el dominio de tu sitio en **Enterprise → Orígenes autorizados (`allowedOrigins`)** para `frame-ancestors`.
- **Cierre y confirmación (`postMessage`):** valida siempre `event.origin === PERFECT_FLOW_ORIGIN` y nunca des por aprobada una sesión solo por el evento del navegador; confirma el resultado con `GET` desde tu backend.

> **Riesgo, CLABEs compartidas y actividad del cliente:** las reglas de riesgo (incluyendo IP compartida), alertas de CLABEs compartidas y el historial del cliente se configuran y consultan directamente desde **Backoffice**; no necesitas integrar endpoints adicionales para ello.

---

## Paso 5 · Facturación sin doble cobro y códigos de respuesta

### Modalidades de facturación en Sesión KYC
- **Paquete único (`package`):** genera **1 solo evento** `identity_verification_session` al llegar a un estado terminal con al menos un intento real. Los pasos hijos no se vuelven a cobrar.
- **Por servicio (`per_service`):** registra un evento por cada paso ejecutado.
- **Validaciones internas de Perfect Flow:** nunca generan doble cobro cuando corren automáticamente dentro de una sesión KYC, validación bancaria o retiro.

### Guía rápida de códigos HTTP

| HTTP | Significado | Qué debe hacer tu backend |
|---|---|---|
| `200` / `201` | Operación procesada o recuperada por idempotencia | Guardar `requestId` y `data`; si incluye `portalUrl` o `withdrawalUrl`, entregar sólo la URL al frontend. |
| `202` | Operación asíncrona en curso | Guardar `trackingCode` / `operationId` y consultar estado por `GET`; no repetir el `POST`. |
| `400` | Parámetros inválidos o campos faltantes | Corregir el body según `code` y `message`. |
| `401` | Credenciales inválidas | Revisar `X-Client-Id` y `X-API-Key` configurados en el servidor. |
| `403` | Servicio o sesión no contratado/habilitado, o requisito KYC/PLD pendiente | Revisar contratación en Enterprise o completar el requisito indicado en `code`. |
| `409` | Conflicto de idempotencia, estado cerrado o versión obsoleta | Consultar el recurso existente o generar una nueva `Idempotency-Key` si es una operación distinta. |
| `428` | Confirmación fiscal o identidad pendiente antes de retirar | Guiar al usuario dentro del portal de Perfect Flow. |
| `502` / `503` | Proveedor o transporte no confirmado | Registrar `requestId` y consultar estado antes de reintentar. |

Para levantar el entorno local completo, credenciales por comercio y microservicios ONNX, consulta [GUIA_INSTALACION.md](GUIA_INSTALACION.md).
