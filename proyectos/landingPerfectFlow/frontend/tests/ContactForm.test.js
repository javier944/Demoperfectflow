/** La Landing conserva el formulario cuando no hay confirmación válida. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { moduleLoader } from "./helpers/module-loader.js";
const fields = {
    name: { value: " Ana García " },
    email: { value: " ana@example.test " },
    mobile: { value: "5512345678" },
    message: { value: " Quiero conocer el servicio " },
};
const setup = (body) => {
    let call;
    const context = {
        AbortSignal,
        fetch: async (url, options) => {
            call = { url, options };
            return { ok: true, json: async () => body };
        },
    };
    const Form = moduleLoader(context)(
        fileURLToPath(new URL("../src/application/ContactForm.js", import.meta.url)),
    ).default;
    return { form: new Form({ LEADS_URL: "http://localhost:3001/leads" }), call: () => call };
};
for (const body of [null, [], {}, { success: false }])
    test(`contacto rechaza confirmación inválida ${JSON.stringify(body)}`, async () => {
        await assert.rejects(setup(body).form.sendLead(fields), /confirmación/);
    });
test("contacto normaliza campos y confirma una respuesta válida", async () => {
    const s = setup({ success: true, message: "Recibido" });
    const result = await s.form.sendLead(fields);
    assert.equal(result.success, true);
    assert.equal(s.call().url, "http://localhost:3001/leads");
    assert.equal(JSON.parse(s.call().options.body).name, "Ana García");
    assert.ok(s.call().options.signal);
});
test("validación devuelve todos los errores antes de enviar", () => {
    const s = setup({});
    const invalid = Object.fromEntries(Object.keys(fields).map((key) => [key, { value: "" }]));
    assert.equal(s.form.validateLead(invalid).length, 4);
    assert.equal(s.call(), undefined);
    assert.equal(s.form.validateLead(fields).length, 0);
});
