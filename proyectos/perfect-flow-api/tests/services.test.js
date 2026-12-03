import test from "node:test";
import assert from "node:assert/strict";
import { generarRfc } from "../src/services/rfc.service.js";
const persona = {
    nombres: "JAVIER ANTONIO",
    apellidoPaterno: "BENITEZ",
    apellidoMaterno: "ISLAS",
    fechaNacimiento: "1987-08-27",
};
test("RFC: genera estructura de 13 caracteres", () => {
    const resultado = generarRfc(persona);
    assert.match(resultado.rfc, /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/);
    assert.equal(resultado.rfcBase, "BEIJ870827");
});
test("RFC: rechaza fecha inexistente", () => {
    assert.throws(
        () =>
            generarRfc(
                Object.assign({}, persona, {
                    fechaNacimiento: "1987-02-30",
                }),
            ),
        (error) => error instanceof Error && error.status === 400 && error.code === "RFC_INVALID_DATA",
    );
});
test("RFC: rechaza nombres vacíos", () => {
    assert.throws(
        () =>
            generarRfc(
                Object.assign({}, persona, {
                    nombres: "",
                }),
            ),
        (error) => error instanceof Error && error.status === 400 && error.code === "RFC_INVALID_DATA",
    );
});
