/** Contrato visible: los filtros conservan IDs y tabla/Excel presentan el mismo origen. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { moduleLoader } from "./helpers/module-loader.js";
import { formatField } from "../src/utils/ReportFields.js";
import { excelValue } from "../../backend/src/utils/ReportPresentation.js";
const origins = {
    manual: "Verificación manual",
    external_validation: "Automática (validate)",
    payment_processor: "Datos con certeza del procesador",
    withdrawal: "Automática desde retiro",
};
for (const [source, label] of Object.entries(origins)) {
    test(`origen ${source}: tabla y Excel coinciden sin modificar el ID`, () => {
        for (const field of ["source", "verificationSource"]) {
            assert.equal(formatField(source, field), label);
            assert.equal(excelValue(source, field), label);
        }
    });
}
test("selector muestra todos los orígenes y envía sus IDs persistidos", () => {
    const document = {
        createElement: (tag) => ({
            tag,
            children: [],
            appendChild(child) {
                this.children.push(child);
            },
            append(...children) {
                for (const _item of children) {
                    this.children.push(_item);
                }
            },
        }),
    };
    const load = moduleLoader({
        document,
    });
    const { VerificationSourceSelect } = load(
        fileURLToPath(new URL("../src/utils/VerificationSourceSelect.js", import.meta.url)),
    );
    const control = new VerificationSourceSelect();
    assert.equal(control.input.name, "source");
    assert.deepEqual(
        Array.from(control.input.children, (option) => [option.value, option.textContent]),
        [
            ["", "Todos los orígenes"],
            ["external_validation", origins.external_validation],
            ["payment_processor", origins.payment_processor],
            ["manual", origins.manual],
            ["withdrawal", origins.withdrawal],
        ],
    );
});
test("origen histórico desconocido permanece visible sin inventar una clasificación", () => {
    assert.equal(formatField("legacy_unknown", "source"), "legacy_unknown");
    assert.equal(excelValue("legacy_unknown", "source"), "legacy_unknown");
});
