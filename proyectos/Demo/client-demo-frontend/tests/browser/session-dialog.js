/** Prueba aislada de la capa visual del diálogo, con los estilos reales de Demo.
 * No utiliza API bancaria, credenciales ni servicios externos. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "../../../../../../pruebas/runtime.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
const requests = [];
const checks = [];
const frontend = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    requests.push({ method: req.method, path: url.pathname });
    if (req.method !== "GET") return res.writeHead(405).end();
    if (url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
        <link rel="stylesheet" href="/styles.css"><main class="app"><h1>Perfect Flow</h1><p>Centro de operaciones</p><button id="open">Abrir sesión de retiro</button></main><script type="module" src="/test.js"></script></html>`);
        return;
    }
    if (url.pathname === "/test.js") {
        res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
        res.end(`import SessionDialog from "/components/SessionDialog.js";
        import LoadingIndicator from "/components/LoadingIndicator.js";
        LoadingIndicator.install(window);
        window.fixture = { dismissals: 0, results: 0 };
        document.getElementById("open").addEventListener("click", () => {
            const session = new SessionDialog("Sesión de retiro");
            window.fixture.session = session;
            session.onDismiss = () => window.fixture.dismissals++;
            session.onResult = () => window.fixture.results++;
            session.showState({ title: "Preparando sesión", message: "Consultando el portal", loading: true });
        });`);
        return;
    }
    if (url.pathname === "/withdrawal/fixture") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
        *{box-sizing:border-box}body{margin:0;background:#121b2d;color:#fff;font:16px/1.6 system-ui;padding:16px}main{max-width:560px;margin:auto}
        section{margin:20px 0;padding:18px;background:#243047;border-radius:16px}button{display:block;padding:12px;color:white;background:#532841;border:0;border-radius:10px}
        </style><main><h1>Portal de prueba</h1><section><h2>Identidad del retiro</h2><p>Comprobaciones de ejemplo sin datos personales.</p></section>
        <section style="min-height:1100px">Contenido desplazable de ejemplo</section><button id="result">Notificar resultado</button><button id="close">Cerrar desde el portal</button></main>
        <script>document.querySelector("#result").onclick=()=>parent.postMessage("perfectflow:session-result",location.origin);
        document.querySelector("#close").onclick=()=>parent.postMessage("perfectflow:close-session",location.origin);</script></html>`);
        return;
    }
    if (!/^\/(?:styles\.css|styles\/[\w-]+\.css|components\/[\w-]+\.js|utils\/[\w-]+\.js)$/.test(url.pathname)) return res.writeHead(404).end();
    const filename = path.join(root, url.pathname.slice(1));
    try {
        const contents = await readFile(filename);
        res.writeHead(200, { "Content-Type": filename.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8" });
        res.end(contents);
    } catch { res.writeHead(404).end(); }
});

frontend.listen(0, "127.0.0.1");
await once(frontend, "listening");
const address = "http://127.0.0.1:" + frontend.address().port;
const { chromium } = loadPlaywright();
let browser;
try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, headless: true, args: ["--no-sandbox"] });
    for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
        const context = await browser.newContext({ viewport, reducedMotion: "reduce", isMobile: viewport.width < 600 });
        const errors = [];
        await context.route("**/*", route => {
            const url = new URL(route.request().url());
            return url.origin === address ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(address);
        await page.getByRole("button", { name: "Abrir sesión de retiro" }).click();
        const dialog = page.getByRole("dialog", { name: "Sesión de retiro" });
        const header = dialog.locator("header");
        const close = dialog.getByRole("button", { name: "Cerrar", exact: true });
        const frame = dialog.locator("iframe");
        const portal = frame.contentFrame();
        await page.evaluate(() => window.fixture.session.showState({
            title: "Resultado pendiente", message: "Amazon Rekognition no confirmo la prueba de vida. Consulta el estado."
        }));
        assert.equal(await dialog.getByText("El proveedor no confirmo la prueba de vida. Consulta el estado.", { exact: true }).isVisible(), true);
        assert.doesNotMatch(await dialog.innerText(), /Amazon|Rekognition|AWS/i);
        await page.evaluate(() => window.fixture.session.showState({
            title: "Preparando sesi\u00f3n", message: "Consultando el portal", loading: true
        }));
        await dialog.locator(".session-progress--busy").waitFor();
        assert.equal(await dialog.locator(".session-progress[data-pf-loading-primary='true']").count(), 1);
        assert.equal(await close.isVisible(), true);
        await page.evaluate(url => window.fixture.session.navigate(url), address + "/withdrawal/fixture");
        await portal.getByRole("heading", { name: "Portal de prueba" }).waitFor();
        const geometry = await dialog.evaluate(element => {
            const box = element.getBoundingClientRect();
            const header = element.querySelector("header").getBoundingClientRect();
            const frame = element.querySelector("iframe").getBoundingClientRect();
            return {
                x: box.x, y: box.y, width: box.width, height: box.height, headerHeight: header.height,
                frameTop: frame.top, headerBottom: header.bottom, frameWidth: frame.width, frameHeight: frame.height,
                overflow: getComputedStyle(element).overflow, scroll: element.scrollHeight - element.clientHeight,
                viewportWidth: innerWidth, viewportHeight: innerHeight,
            };
        });
        assert.ok(geometry.x >= 0 && geometry.y >= 0);
        assert.ok(geometry.width + geometry.x <= geometry.viewportWidth + 1);
        assert.ok(geometry.height + geometry.y <= geometry.viewportHeight + 1);
        assert.ok(Math.abs(geometry.frameTop - geometry.headerBottom) <= 1);
        assert.ok(Math.abs(geometry.frameWidth - (geometry.width - (viewport.width < 600 ? 0 : 2))) <= 2);
        assert.ok(geometry.headerHeight <= 78 && geometry.frameHeight >= (viewport.width < 600 ? viewport.height - 80 : 600));
        assert.equal(geometry.overflow, "hidden");
        assert.ok(geometry.scroll <= 1);
        if (viewport.width < 600) {
            assert.equal(geometry.width, viewport.width);
            assert.equal(geometry.height, viewport.height);
        } else {
            assert.ok(Math.abs(geometry.x + geometry.width / 2 - viewport.width / 2) <= 2);
            assert.ok(Math.abs(geometry.y + geometry.height / 2 - viewport.height / 2) <= 2);
        }
        assert.equal(await dialog.locator(".bank-session__status").isVisible(), false);
        assert.equal(await dialog.getAttribute("data-pf-session-external"), "true");
        assert.equal(await frame.getAttribute("referrerpolicy"), "no-referrer");
        assert.match(await frame.getAttribute("allow"), /camera 'src' https:\/\/validacionidentidad\.com https:\/\/kyc\.verificamex\.com; microphone 'src'/);
        const before = await header.boundingBox();
        await portal.locator("#result").scrollIntoViewIfNeeded();
        assert.ok(await portal.locator("html").evaluate(html => html.scrollTop) > 100);
        const after = await header.boundingBox();
        assert.equal(after.y, before.y);
        assert.equal(await close.isVisible(), true);
        // Una notificación del iframe no equivale a autorización: sólo avisa al comercio.
        await page.evaluate(() => window.postMessage("perfectflow:session-result", location.origin));
        await portal.locator("#result").click();
        await page.waitForFunction(() => window.fixture.results === 1);
        assert.equal(await dialog.isVisible(), true);
        assert.equal(await dialog.locator(".session-complete").count(), 0);
        await close.click();
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(() => window.fixture.dismissals === 1);
        assert.deepEqual(errors, []);
        assert.ok(requests.every(req => req.method === "GET"));
        assert.equal(await page.evaluate(() => document.querySelectorAll("dialog[open]").length), 0);
        checks.push({ width: viewport.width, header: Math.round(geometry.headerHeight), portal: Math.round(geometry.frameHeight), result: "ok" });
        await context.close();
    }
    console.log(JSON.stringify({ checks }));
} finally {
    await browser?.close();
    await new Promise(resolve => frontend.close(resolve));
}
