import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { moduleLoader } from "./helpers/module-loader.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(path.join(root, "src/index.html"), "utf8");
const js =
    readFileSync(path.join(root, "src/index.js"), "utf8") +
    readdirSync(path.join(root, "src/application"))
        .filter((name) => name.endsWith(".js"))
        .map((name) => readFileSync(path.join(root, "src/application", name), "utf8"))
        .join("\n");
const styleEntry = readFileSync(path.join(root, "src/styles.css"), "utf8");
const css = Array.from(styleEntry.matchAll(/@import "(.+?)";/g), (match) =>
    readFileSync(path.join(root, "src", match[1]), "utf8"),
).join("\n");
const packageData = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

for (const id of [
    "cashierButton",
    "manualVerificationAccountButton",
    "openLivenessSessionButton",
    "openIdentitySessionButton",
    "startKycSimulation",
    "modalRoot",
    "openScenarioLab",
    "kycSuccess",
    "operationNotice",
    "bankClabeSummary",
    "processorSummary",
    "kycStatusSummary",
]) {
    test(`existe el componente ${id} una sola vez`, () => {
        assert.equal((html.match(new RegExp(`id="${id}"`, "g")) || []).length, 1);
    });
}

test("el frontend no conoce las credenciales comerciales", () => {
    assert.doesNotMatch(html + js, /openProcessConsole|ProcessConsole/);
    assert.doesNotMatch(js, /process\.env\.PERFECT_FLOW_API_KEY|X-API-Key\s*:/);
    assert.match(js, /\/client-api\/deposits\//);
});

test("un resultado HTTP incierto conserva los datos de conciliación", async () => {
    const result = {
        success: false,
        code: "VALIDATION_RECONCILIATION_REQUIRED",
        message: "La validación necesita conciliación.",
        requestId: "solicitud-de-prueba",
        deposit: { transactionId: "deposito-de-prueba", status: "recorded" },
    };
    let requests = 0;
    const Api = moduleLoader({
        AbortController,
        crypto: globalThis.crypto,
        window: {
            setTimeout() { return 1; },
            clearTimeout() {},
        },
        async fetch() {
            requests += 1;
            return { ok: false, status: 502, json: async () => result };
        },
    })(path.join(root, "src/application/DemoApi.js")).default;

    const api = new Api({ CLIENT_API_URL: "http://localhost:3000" });
    await assert.rejects(
        api.simulateDeposit({ amount: 100, confirmedData: true }),
        (error) => error.result === result && error.result.deposit.transactionId === "deposito-de-prueba",
    );
    assert.equal(requests, 1);
    assert.doesNotMatch(html, /id="depositActivity"/);
});

test("los eventos del DOM usan la misma fuente compilada", () => {
    assert.match(js, /import "\.\/styles\.css"/);
    assert.doesNotMatch(html, /<script src="\.\/index\.js"/);
    assert.match(packageData.scripts.build, /webpack/);
    assert.match(packageData.scripts.dev, /webpack serve/);
});

test("la interfaz contiene adaptación móvil y accesibilidad", () => {
    assert.match(css, /max-width:\s*670px/);
    assert.match(css, /prefers-reduced-motion/);
    assert.match(html, /aria-live="polite"/);
});

test("la comprobación de identidad real pertenece al portal de retiro, no a un panel independiente del Demo", () => {
    assert.doesNotMatch(html + js, /standaloneIdentityPanel|StandaloneIdentityFlow/);
    assert.match(html, /dentro de la sesión de retiro cuando la política del comercio lo requiere/);
});