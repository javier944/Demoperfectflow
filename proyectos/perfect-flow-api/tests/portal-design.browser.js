import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Verifica la presentación con estados sintéticos y los componentes reales.
// No inicia el API ni realiza consultas a proveedores.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const publicRoot = fileURLToPath(new URL("../public/", import.meta.url));
const screenshotDir = process.env.PF_PORTAL_SCREENSHOTS;
const types = { ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml" };

const fixture = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Portal de prueba</title><link rel="stylesheet" href="/withdrawal/styles.css"><link rel="stylesheet" href="/shared/styles.css"></head><body><main class="portal" data-pf-session="true"><header class="session-header"><img class="session-header__logo" src="/shared/perfect-flow-wordmark.png" alt="Perfect Flow" width="720" height="192"></header><h1>Verificación de retiro</h1><div id="sessionProgress"></div><p id="message">Aporta evidencia para que el comercio revise la diferencia. Esto no autoriza el retiro.</p><section id="content"></section><footer class="portal-brand">POWERED BY PERFECTFLOW</footer></main><script type="module" src="/fixture.js"></script></body></html>`;

const fixtureScript = `import WithdrawalIdentityCheckFlow from '/withdrawal/WithdrawalIdentityCheckFlow.js';
import { SessionProgress } from '/shared/SessionProgress.js';
if (parent !== window) document.documentElement.classList.add('portal-embedded');
const progress = new SessionProgress(['Abrir sesión', 'Confirmar cuenta', 'Resultado de la solicitud']);
progress.render(document.getElementById('sessionProgress'));
progress.update({title:'Sesión abierta',activeStep:0,state:'ready'});
const flow = new WithdrawalIdentityCheckFlow({sessionId:'00000000-0000-4000-8000-000000000000',container:document.getElementById('content'),progress,send:()=>{throw new Error('No network fixture');}});
flow.controller = new AbortController();
flow.container.classList.add('withdrawal-identity-check');
const review = {ready:false,status:'review',nextStep:'review',reviewReason:'DOCUMENT_BACK_REVIEW',completed:['ine_ocr_front'],pending:['ine_ocr_back'],serviceProgress:[{serviceId:'ine_ocr_front',state:'completed',provider:'aws'},{serviceId:'ine_ocr_back',state:'received',provider:'aws'}]};
if (new URLSearchParams(location.search).get('state') === 'loading') flow.showLoading('Comprobación en curso',{state:review,activeService:'ine_ocr_back'});
else await flow.renderState(review,flow.generation);`;

const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url, "http://localhost");
        if (url.pathname === "/host") {
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            return res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;background:#0b1220;overflow:hidden}iframe{display:block;width:100%;height:100dvh;border:0}</style></head><body><iframe title="Sesión" src="/fixture?state=${url.searchParams.get("state") === "loading" ? "loading" : "review"}"></iframe></body></html>`);
        }
        if (url.pathname === "/fixture") {
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            return res.end(fixture);
        }
        if (url.pathname === "/fixture.js") {
            res.setHeader("Content-Type", "text/javascript; charset=utf-8");
            return res.end(fixtureScript);
        }
        const file = path.resolve(publicRoot, "." + url.pathname);
        if (!file.startsWith(publicRoot) || !types[path.extname(file)]) {
            res.writeHead(404); return res.end();
        }
        res.setHeader("Content-Type", types[path.extname(file)]);
        return res.end(await readFile(file));
    } catch { res.writeHead(404); res.end(); }
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--disable-background-networking"] });
const results = [];
try {
    if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
    for (const width of [320, 360, 390, 430, 1024]) {
        for (const embedded of [true, false]) {
            const context = await browser.newContext({ viewport: { width, height: 820 }, reducedMotion: "reduce", serviceWorkers: "block" });
            const external = [], errors = [];
            await context.route("**/*", route => {
                if (route.request().url().startsWith(origin + "/")) return route.continue();
                external.push(route.request().url()); return route.abort();
            });
            const page = await context.newPage();
            page.on("pageerror", error => errors.push(error.message));
            await page.goto(`${origin}/${embedded ? "host" : "fixture"}`);
            const scope = embedded ? page.frameLocator("iframe") : page;
            await scope.getByRole("heading", { name: "Tu identidad requiere revisión", exact: true }).waitFor();
            assert.equal(await scope.getByText("No pudimos confirmar la lectura completa del reverso. Esto no significa que tu identidad sea distinta. El comercio debe revisar la evidencia.", { exact: true }).isVisible(), true);
            assert.equal(await scope.getByText("No hay una comprobación automática en curso. Consulta el estado si necesitas actualizar el resultado.", { exact: true }).isVisible(), true);
            assert.deepEqual(await scope.locator(".withdrawal-identity-check__step-label").allTextContents(), ["Registrada", "Resultado recibido · requiere revisión"]);
            assert.equal(await scope.locator(".withdrawal-identity-check__provider").count(), 0);
            assert.doesNotMatch(await scope.locator(".withdrawal-identity-check__steps").innerText(), /Amazon|AWS|Verificamex|STP|https?:\/\//i);
            const dimensions = await scope.locator(".portal").evaluate(portal => ({
                page: document.documentElement.scrollWidth, viewport: window.innerWidth,
                border: getComputedStyle(portal).borderTopWidth,
                shadow: getComputedStyle(portal).boxShadow,
                panel: portal.querySelector(".pld-flow__panel").getBoundingClientRect().width,
                button: portal.querySelector(".pld-flow__panel > button").getBoundingClientRect().height,
                list: portal.querySelector(".withdrawal-identity-check__steps").scrollWidth,
                listWidth: portal.querySelector(".withdrawal-identity-check__steps").clientWidth
            }));
            assert.ok(dimensions.page <= dimensions.viewport + 1, JSON.stringify(dimensions));
            assert.ok(dimensions.list <= dimensions.listWidth + 1, JSON.stringify(dimensions));
            assert.ok(dimensions.button >= 44, JSON.stringify(dimensions));
            if (embedded || width <= 640) {
                assert.equal(dimensions.border, "0px");
                assert.equal(dimensions.shadow, "none");
            }
            assert.deepEqual(external, []);
            assert.deepEqual(errors, []);
            if (screenshotDir && ((width === 320 || width === 390) && embedded || width === 1024 && !embedded)) {
                await page.screenshot({ path: path.join(screenshotDir, `portal-revision-${width}-${embedded ? "integrado" : "individual"}.png`), fullPage: !embedded });
            }
            results.push({ width, embedded, ...dimensions });
            await context.close();
        }
    }
    const page = await browser.newPage({ viewport: { width: 390, height: 820 }, reducedMotion: "reduce" });
    await page.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    await page.goto(origin + "/fixture?state=loading");
    await page.getByRole("heading", { name: "Comprobación en curso", exact: true }).last().waitFor();
    assert.equal(await page.locator(".withdrawal-identity-check__loader[aria-busy='true']").count(), 1);
    assert.equal(await page.locator(".session-progress [data-state='loading']").count(), 0);
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "portal-carga-390.png"), fullPage: true });
    console.log(JSON.stringify({ responsiveScenarios: results, singularLoading: true }, null, 2));
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
