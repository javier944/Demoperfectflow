import test from "node:test";
import assert from "node:assert/strict";
import { bindCashierSubmit } from "../src/components/CashierForm.js";

test("Solo el botón final envía un monto. Editarlo y tocar una cantidad rápida no crea sesiones", () => {
    const children = [];
    globalThis.document = { createElement: () => ({ append: (node) => children.push(node) }) };
    const amount = {
        value: "",
        closest: () => null,
        addEventListener: (_event, fn) => {
            amount.input = fn;
        },
    };
    const form = { dataset: { action: "Retirar" }, reportValidity: () => Number(amount.value) > 0 };
    const button = {};
    const sent = [];
    bindCashierSubmit(form, amount, button, () => sent.push(Number(amount.value)));
    const submit = () => form.onsubmit({ preventDefault() {} });
    submit();
    assert.deepEqual(sent, []);
    assert.deepEqual(
        children.map((item) => item.textContent),
        ["100", "200", "300", "400", "500"],
    );
    children[1].onclick();
    assert.equal(amount.value, "200");
    assert.equal(button.textContent, "Retirar 200.00");
    amount.value = "620";
    amount.input();
    assert.deepEqual(sent, []);
    assert.equal(button.textContent, "Retirar 620.00");
    submit();
    submit();
    assert.deepEqual(sent, [620]);
});
