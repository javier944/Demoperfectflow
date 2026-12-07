import assert from "node:assert/strict";
import test from "node:test";
import { publicIdentityMessage } from "../src/utils/publicIdentityMessage.js";

test("El titular recibe mensajes neutros sin nombres de proveedor ni URLs", () => {
    for (const name of ["Amazon AWS", "Amazon Web Services", "AWS", "Textract", "Rekognition", "Face Liveness", "Verificamex", "STP", "AWS_PROVIDER_RESPONSE_INVALID", "textract.us-east-1.amazonaws.com"]) {
        assert.equal(publicIdentityMessage({ message: "Servicio no disponible: " + name }, "Consulta el estado."), "Consulta el estado.");
    }
    assert.equal(publicIdentityMessage({ message: "Visita https://provider.invalid/error" }, "Consulta el estado."), "Consulta el estado.");
    assert.equal(publicIdentityMessage({ code: "AWS_WITHDRAWAL_PORTAL_REQUIRED", message: "La identidad con AWS requiere el portal." }), "Completa la identidad dentro de la sesión de retiro de Perfect Flow.");
});
test("Mensaje de configuracion comprensible y otros errores conservados", () => {
    assert.match(publicIdentityMessage({ code: "AWS_NOT_CONFIGURED", message: "Falta configurar Amazon AWS" }), /Contacta al comercio/);
    assert.match(publicIdentityMessage({ code: "AWS_TIMEOUT", message: "Amazon AWS timeout" }), /Consulta el estado antes de repetir/);
    assert.match(publicIdentityMessage({ code: "AWS_CONNECTION_NOT_SENT", message: "AWS no disponible" }), /No fue posible iniciar la comunicación/);
    const msg = "Confirma tu autorización y captura el documento.";
    assert.equal(publicIdentityMessage({ code: "CONSENT_REQUIRED", message: msg }), msg);
    assert.equal(publicIdentityMessage({}, "No disponible"), "No disponible");
});
