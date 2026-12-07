import test from "node:test";
import assert from "node:assert/strict";
import { describeProviderMessage } from "../src/utils/describeProviderMessage.js";

test("los mensajes del jugador conservan la causa y no muestran nombres comerciales del proveedor", () => {
    const cases = [
        ["Amazon AWS no devolvi\u00f3 una autorizaci\u00f3n temporal v\u00e1lida.", "El proveedor no devolvi\u00f3 una autorizaci\u00f3n temporal v\u00e1lida."],
        ["Amazon Rekognition no confirm\u00f3 el resultado de la prueba de vida.", "El proveedor no confirm\u00f3 el resultado de la prueba de vida."],
        ["La prueba de vida de Amazon Web Services (AWS) todav\u00eda no est\u00e1 habilitada.", "La prueba de vida del proveedor todav\u00eda no est\u00e1 habilitada."],
        ["No fue posible completar OCR reverso con AWS Textract.", "No fue posible completar OCR reverso con el proveedor."],
        ["La sesi\u00f3n de Face Liveness venci\u00f3.", "La sesi\u00f3n de prueba de vida venci\u00f3."],
        ["Falta AWS_LIVENESS_STREAM_ROLE_ARN en el entorno.", "Falta la configuraci\u00f3n del servicio de identidad en el entorno."],
        ["Dep\u00f3sito registrado. La verificaci\u00f3n bancaria mediante STP est\u00e1 deshabilitada.", "El dep\u00f3sito se registr\u00f3. La verificaci\u00f3n bancaria no est\u00e1 disponible por el momento."],
        ["Verificamex no confirm\u00f3 la identidad. Consulta el estado.", "El proveedor no confirm\u00f3 la identidad. Consulta el estado."],
        ["Los documentos se registraron. El retiro sigue en revisi\u00f3n.", "Los documentos se registraron. El retiro sigue en revisi\u00f3n."],
    ];
    for (const [message, expected] of cases) {
        assert.equal(describeProviderMessage(message), expected);
        assert.equal(describeProviderMessage(expected), expected);
        assert.doesNotMatch(expected, /Amazon|AWS|Textract|Rekognition|Verificamex|\bSTP\b|Face Liveness/i);
    }
});
