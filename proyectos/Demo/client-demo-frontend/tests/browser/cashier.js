/** Comprueba la entrada de Live Server y la compilada con un cajero real y respuestas locales controladas. */
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    headless: true,
    args: ["--no-sandbox"],
});

/** Espera a que termine la entrada y comprueba los cuatro bordes del popup. */
async function assertCentered(dialog) {
    await dialog.evaluate(async node => {
        await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    });
    const viewport = await dialog.page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const box = await dialog.boundingBox();
    assert.ok(box && box.x >= 0 && box.y >= 0);
    assert.ok(box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
    assert.ok(Math.abs(box.x + box.width / 2 - viewport.width / 2) < 2);
    assert.ok(Math.abs(box.y + box.height / 2 - viewport.height / 2) < 2);
}

/** Sirve el demo igual que un servidor estático. Las llamadas del comercio se interceptan en el navegador. */
async function checkCashier(mode, width) {
    const folder = mode === "webpack" ? path.join(root, "dist") : root;
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, "http://localhost");
        const file = path.resolve(
            folder,
            "." + (url.pathname === "/" ? "/index.html" : url.pathname),
        );
        if (!file.startsWith(folder + path.sep)) {
            res.writeHead(404).end();
            return;
        }
        try {
            const content = await readFile(file);
            const types = {
                ".js": "text/javascript",
                ".css": "text/css",
                ".html": "text/html",
                ".png": "image/png",
            };
            res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
            res.end(content);
        } catch {
            res.writeHead(404).end();
        }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = "http://127.0.0.1:" + server.address().port;
    const context = await browser.newContext({ viewport: { width, height: 850 } });
    try {
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        const posts = [];
        let signedIn = false;
        let withdrawalApproved = false;
        let customized;
        let riskPolicyEnabled = true;
        let releaseWithdrawal;
        const withdrawalReady = new Promise(resolve => { releaseWithdrawal = resolve; });
        const disabledBank = width === 360;
        const uncertainBank = width === 390;
        const fromRisk = width === 1280;
        const withdrawalAmount = fromRisk ? 1750.25 : 300;
        const trackingCode = "deposit-validation-" + width;
        const bankMessage = disabledBank
            ? "La verificación bancaria no se inició porque el conector está deshabilitado. No se generó un código de seguimiento."
            : "PerfectFlow confirmó la cuenta de prueba.";
        const scenarios = [
            { id: "processor-confirmed", label: "El procesador confirma los datos bancarios", description: "Se conserva la prueba del procesador.", websiteUsernameId: "demo-confirmed", customerName: "CLIENTE DEMO", clabeLast4: "1234", confirmedData: true },
            { id: "bank-validation", label: "El procesador no confirma los datos bancarios", description: "PerfectFlow consulta la cuenta.", websiteUsernameId: "demo-confirmed", customerName: "CLIENTE DEMO", clabeLast4: "5270", confirmedData: false },
        ];
        page.on("pageerror", (error) => errors.push(error.message));
        await context.route(baseUrl + "/client-api/**", async (route) => {
            const request = route.request();
            const endpoint = new URL(request.url()).pathname;
            let body = { success: true };
            const headers = { "Cache-Control": "no-store" };
            if (endpoint.endsWith("/demo-lab/public/login")) {
                assert.equal(request.headers()["x-demo-portal"], "1");
                assert.deepEqual(request.postDataJSON(), { email: "demo@example.test", password: "test-password" });
                signedIn = true;
                return route.fulfill({ status: 200, headers, json: body });
            }
            if (!signedIn) return route.fulfill({ status: 401, headers, json: { success: false } });
            const scenarioId = request.headers()["x-demo-scenario"];
            const scenario = customized?.id === scenarioId && customized || scenarios.find(row => row.id === scenarioId) || scenarios[0];
            const scenarioContext = scenario.customScenario ? "c".repeat(64) : scenario.confirmedData ? "a".repeat(64) : "b".repeat(64);
            if (request.method() === "POST") posts.push({ endpoint, body: request.postDataJSON(), headers: request.headers() });
            if (endpoint.endsWith("/demo/config")) {
                if (request.method() === "POST") {
                    const input = request.postDataJSON();
                    customized = {
                        id: "custom-fixture", customScenario: true, scenarioPresetId: input.scenarioId, confirmedData: false,
                        websiteUsernameId: input.websiteUsernameId, customerName: input.customerName,
                        clabeLast4: input.clabe.slice(-4), paymentProcessor: input.paymentProcessor,
                    };
                    Object.assign(body, customized, {
                        scenarios, scenarioId: customized.id, apiConfigured: true, sessionContext: "c".repeat(64),
                    });
                    return route.fulfill({ status: 200, headers, json: body });
                }
                Object.assign(body, scenario, {
                    scenarios, scenarioId: scenario.id, paymentProcessor: scenario.paymentProcessor || "test",
                    apiConfigured: true, sessionContext: scenarioContext,
                    scenarioDefaults: scenario.customScenario ? null : {
                        websiteUsernameId: scenario.websiteUsernameId, customerName: scenario.customerName,
                        paymentProcessor: "test", clabe: "001234567890125270", beneficiaryName: scenario.customerName,
                        bankRfc: null, email: "jugador.demo@example.test", phone: "+12025550123",
                    },
                });
            }
            const customerReset = endpoint.endsWith("/demo-lab/public/customer/reset");
            if (customerReset || endpoint.endsWith("/demo-lab/public/reset")) {
                const scope = { database: "test-demo", clientId: "test-commerce", websiteUsernameIds: [scenario.websiteUsernameId],
                    scope: "registered_test_users", scopeToken: customerReset ? "customer-scope" : "lab-scope" };
                if (request.method() === "GET") {
                    Object.assign(body, { code: "DEMO_LAB_RESET_SCOPE", data: scope });
                } else if (customerReset) {
                    Object.assign(body, { code: "DEMO_CUSTOMER_RESET", data: { deletedCount: 1 } });
                } else {
                    customized = null;
                    Object.assign(body, { code: "DEMO_LAB_RESET", data: { scope: scope.scope, deletedCount: 3 } });
                }
            }
            if (endpoint.endsWith("/deposits/simulate")) {
                Object.assign(body, {
                    deposit: { status: "recorded" },
                    perfectFlowRequest: { confirmedData: scenario.confirmedData },
                    validation: disabledBank && !scenario.confirmedData
                        ? { status: "error", code: "STP_DISABLED", message: "La verificación bancaria mediante STP está deshabilitada." }
                        : { status: "verified", trackingCode, message: bankMessage },
                });
                if (uncertainBank && !scenario.confirmedData) {
                    body.success = false;
                    body.validation.status = "pending";
                    body.validation.message = "Buscando confirmación de la cuenta.";
                    return route.fulfill({ status: 502, headers, json: body });
                }
            }
            if (endpoint.endsWith("/accounts/validation/" + trackingCode)) {
                Object.assign(body, { status: "verified", trackingCode, message: bankMessage });
            }
            if (endpoint.endsWith("/demo-lab/risk/policy")) {
                body.data = {
                    policyVersion: 3, enabled: riskPolicyEnabled, engine: "rules", currency: "USD",
                    rules: [{
                        id: "firstWithdrawal", code: "first_withdrawal", label: "Primera autorización",
                        enabled: true, actionLabel: "Revisar", description: "Regla guardada en Backoffice.",
                        requires: "Se necesita el importe del retiro.",
                        conditions: [{ label: "Monto de la solicitud", operator: ">=", value: 1200 }],
                        sample: { withdrawalAmount: 1200 },
                    }, {
                        id: "largeWithdrawal", code: "large_withdrawal", label: "Retiro de importe alto",
                        enabled: false, actionLabel: "Revisar", description: "Regla desactivada en Backoffice.",
                        requires: "Se necesita el importe del retiro.",
                        conditions: [{ label: "Monto de la solicitud", operator: ">=", value: 3000 }],
                        sample: { withdrawalAmount: 3000 },
                    }]
                };
            }
            if (endpoint.endsWith("/demo-lab/risk/preview")) {
                body.data = {
                    policyVersion: 3,
                    evaluation: { action: "review", status: "evaluated", rules: [
                        { code: "first_withdrawal", state: "triggered", label: "Primera autorización" },
                    ] },
                };
            }
            if (endpoint.endsWith("/capabilities"))
                body.withdrawalMethods = [{ id: "bank_transfer", label: "Transferencia" }];
            if (endpoint.endsWith("/withdrawals/session")) {
                await withdrawalReady;
                Object.assign(body, { sessionId: "demo-proof", withdrawalUrl: "http://localhost:4000/withdrawal/demo-proof" });
            }
            if (endpoint.endsWith("/withdrawals/session/demo-proof")) Object.assign(body, {
                sessionId: "demo-proof", status: withdrawalApproved ? "approved" : "pending", canWithdraw: withdrawalApproved
            });
            if (endpoint.endsWith("/accounts/verification-session")) {
                Object.assign(body, {
                    sessionId: "test-bank-session",
                    verificationUrl: "http://localhost:4000/verify-session/test-bank-session",
                    trackingCode, readOnly: true, status: "verified",
                });
            }
            if (endpoint.endsWith("/accounts/verification-session/test-bank-session")) Object.assign(body, { status: "verified", trackingCode });
            if (endpoint.endsWith("/kyc/status")) Object.assign(body, { alreadyVerified: false, simulationEnabled: true });
            if (endpoint.endsWith("/kyc/simulation/complete")) body.status = "verified";
            if (endpoint.endsWith("/monitor/events")) body.data = { rows: [] };
            await route.fulfill({ status: 200, headers, json: body });
        });
        await context.route("http://localhost:4000/verify-session/test-bank-session", route =>
            route.fulfill({ contentType: "text/html; charset=utf-8", body: "<main>Portal de verificación de prueba</main>" }));
        await page.goto(baseUrl);
        await page.locator("#demoAccessEmail").fill("demo@example.test");
        await page.locator("#demoAccessPassword").fill("test-password");
        await page.getByRole("button", { name: "Entrar al Demo" }).click();
        assert.equal(await page.locator("dialog.process-console").count(), 0);
        await page.locator("#manualVerificationAccountButton:disabled").waitFor();
        // Escenario donde el procesador confirma: el recibo de depósito queda igual.
        await page.locator("#cashierButton").click();
        const confirmedForm = page.locator(".cashier form");
        await confirmedForm.getByText(/procesador confirma que los datos/).waitFor();
        await confirmedForm.getByRole("button", { name: "100", exact: true }).click();
        await confirmedForm.getByRole("button", { name: /Depositar.*100/ }).click();
        const confirmedReceipt = page.getByRole("dialog", { name: "Procesando tu operación" });
        await confirmedReceipt.getByText("El depósito se registró correctamente.", { exact: true }).waitFor();
        await confirmedReceipt.waitFor({ state: "hidden", timeout: 10000 });
        assert.equal(posts.filter(post => post.endpoint.endsWith("/deposits/simulate")).length, 1);
        const lab = page.getByRole("dialog", { name: "Laboratorio de escenarios" });
        const acceptResetConfirmation = async (previousDialog, message, resetButton) => {
            const success = page.getByRole("dialog", { name: "Borrado confirmado", exact: true });
            const accept = success.getByRole("button", { name: "Aceptar", exact: true });
            await previousDialog.waitFor({ state: "hidden" });
            await success.getByText(message, { exact: true }).waitFor();
            await assertCentered(success);
            await accept.and(page.locator(":focus")).waitFor();
            await accept.click();
            await success.waitFor({ state: "hidden" });
            await lab.waitFor();
            await resetButton.and(page.locator(":focus")).waitFor();
        };
        await page.locator("#openScenarioLab").click();
        await lab.waitFor();
        const effect = node => node.evaluate(element => getComputedStyle(element, "::after").backgroundImage);
        assert.match(await effect(lab.getByRole("tab", { name: "Escenario del cajero" })), /rgba\(255, 146, 201,/);
        assert.match(await effect(lab.getByRole("tab", { name: "Identidad" })), /rgba\(139, 161, 190,/);
        assert.equal(await lab.getByRole("button", { name: "Cerrar ventana" })
            .evaluate(node => getComputedStyle(node, "::after").content), "none");
        assert.equal(await lab.getByRole("tab", { name: "Banco y sesiones", exact: true }).count(), 0);
        assert.equal(await lab.getByRole("tab", { name: "Depósitos", exact: true }).count(), 0);
        const plan = lab.locator(".scenario-lab__plan");
        await plan.getByText(/el procesador confirma como aut.nticos/).waitFor();
        const labBox = await lab.boundingBox();
        assert.ok(labBox.width <= width && labBox.x >= 0 && labBox.height > 200);
        assert.ok(labBox.y >= 0 && labBox.y + labBox.height <= 851, JSON.stringify(labBox));
        assert.equal(await lab.locator("pre").count(), 0);
        await lab.locator('select[name="cashierScenario"]').selectOption("bank-validation");
        await lab.getByText("El escenario cambió. El cliente y su historial se conservan.").waitFor();
        await plan.getByText(/solicitar. la validaci.n bancaria/).waitFor();
        await lab.getByText(/CLABE terminada en 5270/).waitFor();
        const resetClientButton = lab.getByRole("button", { name: "Reiniciar datos del cliente demo" });
        await resetClientButton.click();
        const reset = page.getByRole("dialog", { name: "Reiniciar datos del cliente demo" });
        await reset.getByRole("button", { name: "Reiniciar datos", exact: true }).click();
        await acceptResetConfirmation(reset, "Perfect Flow eliminó 1 registro de prueba del cliente.", resetClientButton);
        await lab.getByText(/se reiniciaron/).waitFor();
        const resetRequest = posts.find(post => post.endpoint.endsWith("/customer/reset"));
        assert.deepEqual(resetRequest.body, { confirm: true, scopeToken: "customer-scope" });
        assert.equal(resetRequest.headers["x-demo-scenario"], "bank-validation");
        assert.equal(resetRequest.headers["x-demo-context"], "b".repeat(64));
        await lab.getByRole("button", { name: "Abrir cajero con estos datos" }).click();
        const form = page.locator(".cashier form");
        await form.getByText(/procesador no confirma sus datos/).waitFor();
        assert.equal(await form.locator("input").count(), 1);
        assert.equal(await form.getByText("Perfil del comercio", { exact: true }).count(), 0);
        await form.getByRole("button", { name: "100", exact: true }).click();
        const reconciliation = uncertainBank
            ? page.waitForRequest(request => request.url().endsWith("/accounts/validation/" + trackingCode))
            : Promise.resolve();
        await form.getByRole("button", { name: /Depositar.*100/ }).click();
        await reconciliation;
        const deposit = page.getByRole("dialog", { name: "Procesando tu operación" });
        await deposit.getByText("El depósito se registró correctamente.", { exact: true }).waitFor();
        await deposit.waitFor({ state: "hidden", timeout: 10000 });
        await page.getByRole("button", { name: "Ver seguimiento del depósito" }).click();
        await deposit.getByText("El depósito se registró correctamente.", { exact: true }).waitFor();
        assert.equal(posts.filter(post => post.endpoint.endsWith("/deposits/simulate")).length, 2);
        const depositRequest = posts.filter(post => post.endpoint.endsWith("/deposits/simulate")).at(-1);
        assert.deepEqual(depositRequest.body, { amount: 100 });
        assert.equal(depositRequest.headers["x-demo-scenario"], "bank-validation");
        assert.equal(depositRequest.headers["x-demo-context"], "b".repeat(64));
        assert.ok(depositRequest.headers["idempotency-key"]);
        const linked = deposit.getByRole("button", { name: "Ver validación en una sesión" });
        const continueWithdrawal = deposit.getByRole("button", { name: "Continuar al retiro", exact: true });
        if (disabledBank) {
            assert.equal(await continueWithdrawal.isVisible(), false);
            assert.equal(await linked.isVisible(), false);
            await deposit.getByRole("button", { name: "Ocultar seguimiento" }).click();
        } else {
            await continueWithdrawal.waitFor();
            const origin = page.url();
            const verification = page.getByRole("dialog", { name: "Verificación de cuenta bancaria", exact: true });
            if (uncertainBank) {
                await linked.click();
            } else {
                const withdrawalsBefore = posts.filter(post => post.endpoint.endsWith("/withdrawals/session")).length;
                await continueWithdrawal.click();
                const withdrawalCashier = page.getByRole("dialog", { name: "Cajero", exact: true });
                await withdrawalCashier.locator(".withdrawal-modal-form").waitFor();
                assert.equal(await withdrawalCashier.locator(".cashier-tabs").getByRole("button", { name: "Retirar", exact: true }).getAttribute("aria-pressed"), "true");
                assert.equal(posts.filter(post => post.endpoint.endsWith("/withdrawals/session")).length, withdrawalsBefore);
                const verificationAction = withdrawalCashier.getByRole("button", { name: "Verificar cuenta", exact: true });
                assert.equal(await verificationAction.isDisabled(), true);
                await withdrawalCashier.getByRole("button", { name: "Cerrar ventana" }).click();
                await page.getByRole("button", { name: "Ver seguimiento del depósito" }).click();
                await linked.click();
            }
            await verification.frameLocator("iframe").getByText("Portal de verificación de prueba").waitFor();
            await assertCentered(verification);
            assert.equal(context.pages().length, 1);
            assert.equal(page.url(), origin);
            const bankPosts = posts.filter(post => post.endpoint.endsWith("/accounts/verification-session"));
            assert.equal(bankPosts.length, 1);
            assert.equal(bankPosts[0].body.trackingCode, trackingCode);
            assert.equal(bankPosts[0].body.useRecentValidation, undefined);
            const closeRequest = page.waitForRequest(request => request.url().endsWith("/accounts/verification-session/test-bank-session/close"));
            await verification.getByRole("button", { name: "Cerrar", exact: true }).click();
            await closeRequest;
            await verification.waitFor({ state: "hidden" });

        }
        await page.locator("#openScenarioLab").click();
        await lab.getByRole("tab", { name: "Seguimiento", exact: true }).click();
        const track = lab.getByLabel("Código de seguimiento bancario");
        assert.equal(await track.inputValue(), disabledBank ? "" : trackingCode);
        assert.equal(await lab.locator("select").count(), 0);
        if (!disabledBank) {
            const statusRequest = page.waitForRequest(request => request.url().endsWith("/accounts/validation/" + trackingCode));
            await lab.getByRole("button", { name: "Consultar seguimiento", exact: true }).click();
            assert.equal((await statusRequest).method(), "GET");
            await lab.getByText(bankMessage, { exact: true }).waitFor();
        }
        await lab.getByRole("tab", { name: "Escenario del cajero", exact: true }).click();
        const captured = {
            scenarioId: "bank-validation", websiteUsernameId: "demo-confirmed",
            customerName: "ELENA PRUEBA RIVERA", paymentProcessor: "processor-captured",
            clabe: "001234567890125270", beneficiaryName: "ELENA PRUEBA RIVERA",
            bankRfc: "PREL910801P00", email: "demo-captured@example.test", phone: "+12025550123",
            registrationDeviceMac: "02:AA:BB:CC:DD:EE", deviceMac: "04:AA:BB:CC:DD:EE",
        };
        for (const field of ["registrationDeviceMac", "deviceMac"]) {
            assert.equal(await lab.locator('input[name="' + field + '"]').evaluate(input => input.required), false);
        }
        for (const [field, value] of Object.entries(captured)) {
            if (!["scenarioId", "websiteUsernameId"].includes(field)) await lab.locator(`input[name="${field}"]`).fill(value);
        }
        assert.equal(await lab.locator('input[name="websiteUsernameId"]').inputValue(), captured.websiteUsernameId);
        assert.ok(await lab.locator('input[name="websiteUsernameId"]').evaluate(input => input.readOnly));
        await lab.getByRole("button", { name: "Aplicar datos capturados" }).click();
        await lab.getByText(/Datos aplicados/).waitFor();
        assert.deepEqual(posts.find(post => post.endpoint.endsWith("/demo/config")).body, captured);
        if (!disabledBank) {
            await lab.getByRole("tab", { name: "Seguimiento", exact: true }).click();
            assert.equal(await lab.getByLabel("Código de seguimiento bancario").inputValue(), trackingCode);
        }
        await lab.getByRole("button", { name: "Cerrar ventana" }).click();
        await page.locator("#startKycSimulation").click();
        const kycDialog = page.locator("#kycSuccess");
        await lab.getByRole("tab", { name: "Identidad", exact: true }).waitFor();
        await lab.getByText(/Completa los campos obligatorios en Laboratorio/).waitFor();
        assert.equal(await kycDialog.isVisible(), false);
        const identity = {
            nombres: "ELENA", apellidoPaterno: "PRUEBA", apellidoMaterno: "RIVERA",
            fechaNacimiento: "1991-08-01", rfc: "PREL910801P00",
        };
        for (const [field, value] of Object.entries(identity)) {
            const input = lab.locator(`input[name="${field}"]`);
            if (field === "fechaNacimiento") {
                assert.equal(await input.getAttribute("type"), "text");
                assert.match(await input.inputValue(), /^\d{2}\/\d{2}\/\d{4}$/);
                await input.fill("");
            } else {
                assert.equal(await input.inputValue(), "");
                await input.fill(value);
            }
        }
        assert.equal(await lab.locator("select[name=identityAction]").count(), 0);
        const sendIdentity = lab.getByRole("button", { name: "Mandar a verificar", exact: true });
        const birthDate = lab.getByLabel("Fecha de nacimiento", { exact: true });
        assert.equal(await birthDate.inputValue(), "");
        await sendIdentity.click();
        await lab.getByText(/fecha de nacimiento válida/).waitFor();
        assert.equal(await kycDialog.isVisible(), false);
        await birthDate.fill("01/08/1991");
        assert.equal(await birthDate.inputValue(), "01/08/1991");
        await sendIdentity.click();
        await kycDialog.waitFor();
        assert.ok(await kycDialog.locator(".session-progress--vertical").count());
        assert.equal(await kycDialog.locator(".session-progress__steps").evaluate(el => getComputedStyle(el).gridAutoFlow), "row");
        assert.equal(await kycDialog.locator("input").count(), 0);
        assert.ok(await kycDialog.locator("ol").getByText("Verificando datos", { exact: true }).isVisible());
        assert.ok(await kycDialog.locator("ol").getByText("Verificando el frente de la INE", { exact: true }).isVisible());
        assert.ok(await kycDialog.getByText("Verificando el reverso de la INE", { exact: true }).isVisible());
        const kycBounds = await kycDialog.boundingBox();
        assert.ok(kycBounds.x >= 0 && kycBounds.x + kycBounds.width <= width + 1);
        await kycDialog.getByText("PerfectFlow confirmó la identidad de prueba.", { exact: true }).waitFor();
        assert.equal(await kycDialog.locator('.session-progress [data-state="done"]').count(), 5);
        assert.equal(await kycDialog.locator(".session-progress time[datetime]:visible").count(), 5);
        assert.equal(posts.at(-1).endpoint, "/client-api/kyc/simulation/complete");
        assert.deepEqual(posts.at(-1).body, { ...identity, simulationConfirmed: true });
        assert.equal(posts.at(-1).headers["x-demo-scenario"], "custom-fixture");
        assert.match(
            await page.locator("#kycSuccessTitle").innerText(),
            /Verificación completada/,
        );
        await page.locator("#kycSuccess").getByRole("button", { name: "Aceptar" }).click();
        await context.route("http://localhost:4000/withdrawal/demo-proof", route =>
            route.fulfill({ contentType: "text/html", body: "<main>Portal de retiro de prueba</main>" }));
        const home = page.url();
        await page.locator("#openScenarioLab").click();
        if (fromRisk) {
            assert.equal(await lab.getByRole("tab", { name: "Riesgo", exact: true }).count(), 0);
            const testsTab = lab.getByRole("tab", { name: "Pruebas de riesgo", exact: true });
            riskPolicyEnabled = false;
            await testsTab.click();
            await lab.getByText(/Análisis desactivado en Backoffice/).waitFor();
            assert.equal(await lab.getByLabel("Regla activa de Backoffice").count(), 0);
            riskPolicyEnabled = true;
            await lab.getByRole("tab", { name: "Escenario del cajero", exact: true }).click();
            await testsTab.click();
            await lab.getByText(/Análisis activo en Backoffice/).waitFor();
            await lab.getByLabel("Prueba de riesgo").selectOption("firstWithdrawal");
            assert.equal(await lab.locator('input[name="withdrawalAmount"]').inputValue(), "1200");
            await lab.getByRole("button", { name: "Evaluar con la API", exact: true }).click();
            await lab.getByText("Activada con estos datos", { exact: true }).waitFor();
            assert.equal(posts.find(post => post.endpoint.endsWith("/demo-lab/risk/preview")).body.sample.withdrawalAmount, 1200);
            const amount = lab.getByLabel("Retiro solicitado (USD)", { exact: true });
            await amount.fill(String(withdrawalAmount));
            await lab.getByRole("button", { name: "Abrir retiro en el cajero", exact: true }).click();
        } else {
            await lab.getByRole("tab", { name: "Retiro", exact: true }).click();
            await lab.getByLabel("Monto del retiro (MXN)", { exact: true }).fill("300");
            await lab.getByRole("button", { name: "Abrir cajero para retirar", exact: true }).click();
        }
        const withdrawalField = page.locator("#withdrawalAmount");
        await withdrawalField.waitFor();
        assert.equal(await withdrawalField.inputValue(), String(withdrawalAmount));
        assert.equal(posts.filter(post => post.endpoint.endsWith("/withdrawals/session")).length, 0);
        await page.locator(".withdrawal-modal-form button[type=submit]").click();
        const session = page.getByRole("dialog", { name: "Sesión de retiro" });
        assert.match(await effect(session.getByRole("button", { name: "Cerrar" })), /rgba\(255, 146, 201,/);
        try {
            await session.getByRole("heading", { name: "Preparando tu retiro" }).waitFor();
            assert.match(await session.locator("[aria-current=step]").innerText(), /Confirmar la sesión/);
        } finally {
            releaseWithdrawal();
        }
        await session.frameLocator("iframe").getByText("Portal de retiro de prueba").waitFor();
        assert.equal(page.url(), home);
        assert.equal(context.pages().length, 1);
        assert.equal(posts.at(-1).body.withdrawalAmount, withdrawalAmount);
        assert.equal(posts.at(-1).headers["x-demo-scenario"], "custom-fixture");
        await assertCentered(session);
        assert.equal(posts.at(-1).body.currency, fromRisk ? "USD" : undefined);
        const withdrawalClosed = page.waitForRequest(request => request.url().endsWith("/withdrawals/session/demo-proof/close"));
        withdrawalApproved = true;
        await session.getByText("Solicitud de retiro autorizada", { exact: true }).waitFor();
        await session.waitFor({ state: "hidden", timeout: 10000 });
        await withdrawalClosed;
        assert.equal(posts.filter(post => post.endpoint.endsWith("/withdrawals/session/demo-proof/close")).length, 1);
        await page.locator("#openScenarioLab").click();
        await lab.getByRole("tab", { name: "Escenario del cajero" }).click();
        const resetAllButton = lab.getByRole("button", { name: "Borrar todos los datos de prueba" });
        await resetAllButton.click();
        const resetAll = lab.locator("section.scenario-lab__reset--inline");
        const confirm = resetAll.getByRole("button", { name: "Confirmar borrado" });
        assert.equal(await confirm.isDisabled(), true);
        const confirmation = resetAll.getByLabel("Escribe REINICIAR PRUEBAS");
        assert.ok(await confirmation.evaluate((input) => input.classList.contains("scenario-field__input")));
        await confirmation.focus();
        await page.waitForFunction(() => {
            const field = document.activeElement;
            const style = getComputedStyle(field);
            return field.matches(".scenario-lab__reset .scenario-field__input") &&
                style.backgroundImage.includes("rgba(116, 145, 179,") && style.backgroundSize === "100% 100%";
        });
        await confirmation.fill("REINICIAR PRUEBAS");
        await confirm.click();
        await resetAll.getByText("PerfectFlow borró 3 registros de prueba.").waitFor();
        await resetAll.getByRole("button", { name: "Aceptar" }).click();
        await resetAll.waitFor({ state: "detached" });
        await lab.getByText(/se restauró el escenario inicial/).waitFor();
        const totalReset = posts.find(post => post.endpoint.endsWith("/demo-lab/public/reset"));
        assert.deepEqual(totalReset.body, { confirmation: "REINICIAR PRUEBAS", scopeToken: "lab-scope" });
        assert.equal(totalReset.headers["x-demo-scenario"], "custom-fixture");
        assert.deepEqual(errors, []);
        console.log("PASS cajero", mode, width);
    } finally {
        await context.close();
        await new Promise((resolve) => server.close(resolve));
    }
}

try {
    const modes = process.env.PF_TEST_MODE ? [process.env.PF_TEST_MODE] : ["estático", "webpack"];
    const widths = process.env.PF_TEST_WIDTHS ? process.env.PF_TEST_WIDTHS.split(",").map(Number) : [360, 390, 1280];
    for (const mode of modes) {
        for (const width of widths) await checkCashier(mode, width);
    }
} finally {
    await browser.close();
}
