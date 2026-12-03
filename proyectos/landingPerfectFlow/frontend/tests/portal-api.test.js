/** Mantiene cookies, contratos y errores del portal en las funciones explícitas. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { moduleLoader } from "./helpers/module-loader.js";

const setup = ({ ok = true, status = 200, body = { success: true }, error } = {}) => {
    const calls = [];
    const api = moduleLoader({
        window: { LEADS_API_URL: "" },
        AbortSignal,
        async fetch(url, options) {
            calls.push({ url, options });
            if (error) throw error;
            return {
                ok,
                status,
                headers: { get: () => "correlacion-de-prueba" },
                json: async () => body,
            };
        },
    })(fileURLToPath(new URL("../src/portalApi.js", import.meta.url)));

    return { api, calls };
};

test("login conserva body, cookie HttpOnly y origen del portal", async () => {
    const state = setup();
    await state.api.loginToPortal({ email: "persona@example.test", password: "clave-sintetica-de-prueba" });
    assert.equal(state.calls[0].url, "/portal-api/login");
    assert.equal(state.calls[0].options.method, "POST");
    assert.equal(state.calls[0].options.credentials, "include");
    assert.deepEqual(JSON.parse(state.calls[0].options.body), {
        email: "persona@example.test",
        password: "clave-sintetica-de-prueba",
    });
});

test("cada operación conserva su endpoint y no reutiliza una solicitud de otra operación", async () => {
    const state = setup();
    await state.api.requestPortalAccount({ companyName: "Empresa de prueba", email: "persona@example.test", password: "clave-sintetica" });
    await state.api.getPortalSession();
    await state.api.closePortalSession();
    assert.deepEqual(state.calls.map((call) => [call.url, call.options.method]), [
        ["/portal-api/register", "POST"],
        ["/portal-api/me", "GET"],
        ["/portal-api/logout", "POST"],
    ]);
});

test("un rechazo conserva HTTP, código y correlación", async () => {
    const state = setup({ ok: false, status: 403, body: { success: false, code: "PENDING_APPROVAL", message: "Pendiente", requestId: "id-negocio" } });
    await assert.rejects(state.api.getPortalSession(), (error) =>
        error.status === 403 && error.code === "PENDING_APPROVAL" && error.requestId === "id-negocio",
    );
});

test("un HTTP exitoso con cuerpo inválido no acredita acceso", async () => {
    const state = setup({ body: null });
    await assert.rejects(state.api.getPortalSession(), (error) =>
        error.status === 502 && error.code === "PORTAL_INVALID_RESPONSE",
    );
});

