# Perfect Flow — API Market

API Market es una alternativa de **servicios independientes**, administrada por comercio desde Enterprise. No modifica las políticas de reemplazo automático, PLD integral, autorización bancaria ni retiro.

## Configuración del despliegue

En el archivo privado `perfect-flow-api/.env` del despliegue correspondiente:

```dotenv
APIMARKET_ENABLED=false
APIMARKET_API_KEY=
```

1. Obtén una credencial API Market con los servicios contratados en su portal oficial: https://apimarket.mx/.
2. Guarda la clave únicamente en el backend/gestor de secretos (no en el frontend, Postman, logs ni Git).
3. Cambia APIMARKET_ENABLED a true y reinicia Perfect Flow API. Se requiere también la clave de cifrado de evidencia existente.
4. Enterprise → Proveedores → Servicios independientes. Selecciona el comercio y habilita el servicio; asigna API Market como principal o respaldo compatible. Registra el motivo y guarda.
5. Enterprise → Facturación → Costos internos por proveedor. Registra la tarifa contractual por servicio; la referencia queda pendiente hasta confirmarla. No se presume gratuita ni se aplica automáticamente.
6. Prueba con un titular que otorgó consentimiento. Verifica operación, resultado, proveedor ejecutado, evento comercial y costos. Un timeout ambiguo no activa respaldo ni repite la petición.

## Rutas comerciales existentes (sin cambios de contrato)

Usa POST, X-Client-Id, X-API-Key, Idempotency-Key y Content-Type: application/json. Mantén websiteUsernameId y consent:true. El consumidor no envía la clave de API Market ni selecciona el proveedor mediante el body.

| Servicio | Ruta | Datos específicos | Evento |
| --- | --- | --- | --- |
| CURP RENAPO | /api/v1/identity-services/curp_renapo | curp | identity_curp_renapo |
| Datos fiscales SAT | /api/v1/identity-services/fiscal_rfc_validation | rfc | identity_fiscal_rfc_validation |
| OCR INE frente | /api/v1/identity-services/ine_ocr_front | image: {mimeType, base64} | identity_ocr_front |
| OCR INE reverso | /api/v1/identity-services/ine_ocr_back | image: {mimeType, base64} | identity_ocr_back |

La colección Postman existente conserva las mismas rutas y bodies; la selección del conector es administrativa. Los resultados se consultan por el identificador de operación existente.

## Contratos externos contrastados

- POST https://apimarket.mx/api/renapo/grupo/valida-curp (parámetro curp).
- POST https://apimarket.mx/api/sat/grupo/obtener-datos (parámetro rfc).
- POST https://apimarket.mx/api/ai/v2/ocr-id (JSON files con una imagen por consulta).
- Autenticación Bearer exclusivamente desde el servidor.

Referencias: https://github.com/api-market-company/apimarket-sdk-python, https://apimarket.mx/docs/api-mexico?activeTab=valida-curp, https://apimarket.mx/docs/ocr-id?activeTab=peticion y https://apimarket.mx/docs/ocr-id?activeTab=campos-ocr.

El OCR no acredita identidad oficial ni vigencia en Lista Nominal; ésta, la biometría y la prueba de vida mantienen sus conectores existentes. La consulta fiscal del PLD integral no se cambia. Las autorizaciones de reemplazo OCR existentes no se amplían al nuevo proveedor. Una respuesta incompleta, discrepante, negativa no concluyente o incierta queda sin confirmar. El respaldo exige envío no realizado confirmado; no se activa por rechazo.

## Facturación y trazabilidad

Se mantienen los eventType y las tarifas comerciales existentes. La operación y el evento registran proveedor real, versión de política, referencia, pasos, fecha y respaldo. El resultado sensible conserva el cifrado existente. Enterprise permite registrar las cuatro tarifas internas, consultar costos y filtrar por API Market. Sin precio registrado, el costo permanece no estimable; una referencia no es una factura conciliada.

La integración se prueba con respuestas controladas, sin consumir saldo ni enviar datos personales. La conectividad real depende de credenciales y servicios contratados; no se considera validada hasta realizar una operación autorizada.
