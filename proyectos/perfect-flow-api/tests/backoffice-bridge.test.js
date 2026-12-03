import test from "node:test";
import assert from "node:assert/strict";
import { requireInternalBackoffice } from "../src/backoffice/internalAuth.js";
import { isProcessorAuthorized } from "../src/backoffice/processorPermission.service.js";
import ProcessorAuthorization from "../src/models/ProcessorAuthorization.js";
const env = Object.assign({}, process.env);
test("puente deshabilitado sin secreto", () => {
    const old = process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
    delete process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
    let output;
    requireInternalBackoffice(
        {
            get: () => "x",
        },
        {
            status(code) {
                output = code;
                return this;
            },
            json: () => {},
        },
        () => {},
    );
    assert.equal(output, 503);
    if (old) process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = old;
});
test("se rechaza un secreto incorrecto", () => {
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = "a".repeat(64);
    let output;
    requireInternalBackoffice(
        {
            get: () => "otro",
        },
        {
            status(code) {
                output = code;
                return this;
            },
            json: () => {},
        },
        () => {},
    );
    assert.equal(output, 403);
    delete process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
});
test("el permiso revocado en la base prevalece sobre .env", async () => {
    const before = ProcessorAuthorization.findOne;
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = "b".repeat(64);
    process.env.NODE_ENV = "production";
    process.env.CONFIRMED_DATA_AUTHORIZED_CLIENT_IDS = "1";
    process.env.CONFIRMED_DATA_AUTHORIZED_PROCESSORS = "conekta";
    ProcessorAuthorization.findOne = () => ({
        lean: async () => ({
            status: "revoked",
        }),
    });
    try {
        assert.equal(
            await isProcessorAuthorized({
                clientId: "1",
                paymentProcessor: "conekta",
            }),
            false,
        );
    } finally {
        ProcessorAuthorization.findOne = before;
        for (const key of [
            "PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET",
            "NODE_ENV",
            "CONFIRMED_DATA_AUTHORIZED_CLIENT_IDS",
            "CONFIRMED_DATA_AUTHORIZED_PROCESSORS",
        ]) {
            if (env[key] === undefined) delete process.env[key];
            else process.env[key] = env[key];
        }
    }
});
