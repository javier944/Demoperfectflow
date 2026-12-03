import assert from "node:assert/strict";
import test from "node:test";
import ProfileIndicator from "../src/components/ProfileIndicator.js";

test("el indicador distingue carga, cero, ausencia y error", () => {
    const value = { dataset: {} };
    const indicator = new ProfileIndicator();
    indicator.render(value);
    assert.equal(value.dataset.state, "loading");
    assert.equal(value.dataset.pfLoading, "true");
    indicator.update(0);
    assert.equal(value.textContent, "0");
    assert.equal(value.dataset.pfLoading, undefined);
    indicator.update(null, "loading");
    indicator.update("Configurado");
    assert.equal(value.dataset.pfLoading, undefined);
    indicator.update(null);
    assert.equal(value.dataset.state, "empty");
    indicator.update(null, "error");
    assert.equal(value.dataset.state, "error");
    assert.equal(value.dataset.pfLoading, undefined);
});
