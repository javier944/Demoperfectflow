import test from "node:test";
import assert from "node:assert/strict";
import {
    commercialRequest,
    getAccountStatement,
} from "../src/services/enterpriseCommercial.service.js";

const old = {};
for (const key of [
    "BACKOFFICE_CLIENT_ID",
    "ENTERPRISE_REPORTING_URL",
    "ENTERPRISE_REPORTING_SECRET",
])
    old[key] = process.env[key];
const restore = () => {
    for (const [key, value] of Object.entries(old)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
};

test("un Backoffice solo consulta el clientId configurado en su backend", async () => {
    process.env.BACKOFFICE_CLIENT_ID = "comercio_1";
    process.env.ENTERPRISE_REPORTING_URL = "http://127.0.0.1:4010";
    process.env.ENTERPRISE_REPORTING_SECRET = "clave-de-pruebas-de-32-caracteres-123456";
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url, options });
        return new Response(
            JSON.stringify({
                success: true,
                data: { clientId: "comercio_1", outstandingUsd: 700 },
            }),
            {
                status: 200,
                headers: { "content-type": "application/json" },
            },
        );
    };
    try {
        const statement = await getAccountStatement();
        assert.equal(statement.clientId, "comercio_1");
        assert.equal(calls.length, 1);
        assert.equal(
            calls[0].url,
            "http://127.0.0.1:4010/internal/commercial/clients/comercio_1/account",
        );
        assert.equal(
            calls[0].options.headers["X-Enterprise-Reporting-Secret"],
            process.env.ENTERPRISE_REPORTING_SECRET,
        );
        assert.equal(calls[0].options.headers.Authorization, undefined);
    } finally {
        globalThis.fetch = original;
        restore();
    }
});

test("sin secreto comercial no se filtran estados de cuenta", async () => {
    process.env.BACKOFFICE_CLIENT_ID = "comercio_1";
    process.env.ENTERPRISE_REPORTING_SECRET = "corto";
    try {
        await assert.rejects(
            getAccountStatement(),
            (error) => error.code === "COMMERCIAL_CHANNEL_NOT_CONFIGURED",
        );
    } finally {
        restore();
    }
});

test("una empresa no configurada no puede elegir otro comercio por query", async () => {
    process.env.BACKOFFICE_CLIENT_ID = "";
    process.env.ENTERPRISE_REPORTING_SECRET = "clave-de-pruebas-de-32-caracteres-123456";
    try {
        await assert.rejects(
            commercialRequest("account", { clientId: "otro_comercio" }),
            (error) => error.code === "TENANT_NOT_CONFIGURED",
        );
    } finally {
        restore();
    }
});
