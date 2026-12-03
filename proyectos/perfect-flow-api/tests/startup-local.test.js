import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import dotenv from "dotenv";
import { prepareLocal } from "../src/installation/prepare-local.js";

const demoDirectory = "Demo/client-demo-backend";

test("Preparación local: claves compartidas correctas, campos de Enterprise vacíos, reanudación y conflictos", async (t) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pf-install-"));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const paths = [
        "perfect-flow-api",
        "perfect-flow-enterprise/backend",
        "perfect-flow-backoffice/backend",
        demoDirectory,
    ];
    for (const directory of paths) fs.mkdirSync(path.join(base, directory), { recursive: true });
    const fixtures = {
        environment: {
            MONGO_URI: "mongodb://127.0.0.1/operativa",
            ENTERPRISE_INSTALL_URI: "mongodb://127.0.0.1/empresa",
            BACKOFFICE_INSTALL_URI: "mongodb://127.0.0.1/backoffice",
        },
        hasEncryptedData: async () => false,
        provisionEnterprise: async () => ({ status: "existente" }),
    };
    const files = paths.map((dir) => path.join(base, dir, ".env"));
    const read = (file) => fs.readFileSync(file, "utf8");
    fs.writeFileSync(files[0], "PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET=" + "1".repeat(64) + "\n");
    const pending = await prepareLocal(base, undefined, fixtures);
    assert.equal(pending.report.projects.enterprise.fields.ENTERPRISE_JWT_SECRET, "crear_en_enterprise");
    assert.deepEqual(pending.delivery, {});
    const supplied = {
        PERFECT_FLOW_COMMERCIAL_BILLING_SECRET: "2".repeat(64),
        ENTERPRISE_REPORTING_SECRET: "3".repeat(64),
        ENTERPRISE_JWT_SECRET: "4".repeat(64),
        ENTERPRISE_SECRETS_MASTER_KEY: "5".repeat(64),
        MFA_ENCRYPTION_KEY: "6".repeat(64),
    };
    fs.appendFileSync(files[0], "PERFECT_FLOW_COMMERCIAL_BILLING_SECRET=" + supplied.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET + "\n");
    for (const key of Object.keys(supplied).filter(key => key !== "PERFECT_FLOW_COMMERCIAL_BILLING_SECRET")) {
        fs.appendFileSync(files[1], key + "=" + supplied[key] + "\n");
    }
    fs.appendFileSync(files[2], "MFA_ENCRYPTION_KEY=" + "7".repeat(64) + "\n");
    await prepareLocal(base, undefined, fixtures);
    const originals = files.map(read);
    const [api, enterprise, backoffice] = originals.slice(0, 3).map((s) => dotenv.parse(s));
    const demo = dotenv.parse(originals[3]);
    assert.equal(api.PERFECT_FLOW_INFRASTRUCTURE_SECRET, "1".repeat(64));
    assert.equal(
        enterprise.PERFECT_FLOW_INFRASTRUCTURE_SECRET,
        api.PERFECT_FLOW_INFRASTRUCTURE_SECRET,
    );
    assert.equal(backoffice.ENTERPRISE_REPORTING_SECRET, "");
    assert.match(enterprise.MFA_ENCRYPTION_KEY, /^[a-f0-9]{64}$/);
    assert.notEqual(enterprise.MFA_ENCRYPTION_KEY, backoffice.MFA_ENCRYPTION_KEY);
    assert.equal(backoffice.BACKOFFICE_CLIENT_BRIDGE_SECRET, "");
    assert.equal(demo.PERFECT_FLOW_API_KEY, "");
    assert.equal(demo.PERFECT_FLOW_API_URL, "http://127.0.0.1:4000");
    assert.equal(demo.DEMO_LAB_PAYMENT_PROCESSOR, "test");
    assert.ok(!fs.existsSync(path.join(base, demoDirectory, ".demo-connection.json")));
    await prepareLocal(base, undefined, fixtures);
    assert.deepEqual(files.map(read), originals);
    fs.appendFileSync(files[1], "PERFECT_FLOW_INFRASTRUCTURE_SECRET=" + "2".repeat(64) + "\n");
    await assert.rejects(prepareLocal(base), /Valores distintos/);
    assert.equal(read(files[0]), originals[0]);
});

test("Diagnóstico HTTP: acepta un contrato saludable y rechaza un JSON de error con 200", async () => {
    const { checkService, listServiceChecks } = await import("../src/installation/service-health.js");
    const service = listServiceChecks().api;
    const response = (data) => async () => Response.json(data);
    await checkService("api", service, response({ success: true, code: "API_READY" }));
    await assert.rejects(
        checkService("api", service, response({ success: false, code: "API_READY" })),
    );
    await assert.rejects(
        checkService("api", service, async () => new Response("", { status: 503 })),
        /503/,
    );
    const { landing } = listServiceChecks({ PF_CHECK_LANDING_URL: "http://127.0.0.1:3101" });
    await checkService("landing", landing, async (url, options) => {
        assert.equal(url.href, "http://127.0.0.1:3101/api/health");
        assert.equal(options.method, "GET");
        return Response.json({ success: true, code: "LANDING_API" });
    });
    await assert.rejects(
        checkService("landing", landing, response({ success: true, code: "HEALTH_OK" })),
        /respuesta de salud inesperada/,
    );
});

import {
    installationTarget,
    ensureInitialAdministrator,
} from "../src/installation/installation-databases.js";
import bcrypt from "bcryptjs";

test("Cada base de instalación usa su URI propia y conserva los parámetros de conexión", () => {
    const operating = "mongodb://127.0.0.1:27017/operativa?replicaSet=rs0";
    const backoffice = "mongodb://127.0.0.1:27017/backoffice?replicaSet=rs0";
    const enterprise = "mongodb://127.0.0.1:27018/empresa";
    assert.equal(installationTarget("enterprise", { MONGO_URI: operating }), null);
    assert.equal(installationTarget("backoffice", { MONGO_URI: operating }), null);
    assert.throws(() => installationTarget("backoffice", { MONGO_URI: operating, BACKOFFICE_INSTALL_URI: operating }),
        /URI de base propia/);
    assert.deepEqual(installationTarget("backoffice", { BACKOFFICE_INSTALL_URI: backoffice }),
        { uri: backoffice, dbName: "backoffice" });
    assert.deepEqual(installationTarget("enterprise", { MONGO_URI: operating }, { ENTERPRISE_MONGO_URI: enterprise }),
        { uri: enterprise, dbName: "empresa" });
    assert.throws(() => installationTarget("enterprise", { ENTERPRISE_INSTALL_URI: "mongodb://127.0.0.1/local" }));
});

test("Sin URI se aplaza el cifrado; con datos anteriores no se reemplaza la llave; el segundo arranque no entrega secretos otra vez", async (t) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pf-initial-"));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    for (const name of [
        "perfect-flow-api",
        "perfect-flow-enterprise/backend",
        "perfect-flow-backoffice/backend",
        demoDirectory,
    ])
        fs.mkdirSync(path.join(base, name), { recursive: true });
    const first = await prepareLocal(base);
    assert.equal(first.report.projects.enterprise.fields.MFA_ENCRYPTION_KEY, "pendiente_uri");
    const file = path.join(base, "perfect-flow-enterprise/backend/.env");
    const before = fs.readFileSync(file, "utf8");
    const options = {
        environment: { ENTERPRISE_INSTALL_URI: "mongodb://localhost/empresa" },
        hasEncryptedData: async () => true,
        provisionEnterprise: async () => ({ status: "existente" }),
    };
    await assert.rejects(prepareLocal(base, undefined, options), /Recupera/);
    assert.equal(fs.readFileSync(file, "utf8"), before);
    options.hasEncryptedData = async () => false;
    const recovery = await prepareLocal(base, undefined, options);
    assert.equal(recovery.report.projects.enterprise.fields.MFA_ENCRYPTION_KEY, "crear_en_enterprise");
    assert.deepEqual(recovery.delivery, {});
    const suppliedKey = "8".repeat(64);
    fs.appendFileSync(file, "MFA_ENCRYPTION_KEY=" + suppliedKey + "\n");
    const repeat = await prepareLocal(base, undefined, options);
    assert.deepEqual(repeat.delivery, {});
    assert.equal(dotenv.parse(fs.readFileSync(file, "utf8")).MFA_ENCRYPTION_KEY, suppliedKey);
    assert.equal(JSON.stringify(repeat.report).includes(suppliedKey), false);
});

test("Crear por rol conserva usuarios pendientes, usa bcrypt y devuelve contraseña solo al primer alta", async () => {
    let admin;
    const model = {
        findOne(filter) {
            assert.deepEqual(filter, { role: "admin" });
            return { select: () => ({ lean: async () => admin }) };
        },
        exists: async ({ username }) => username === "admin",
        create: async (row) => {
            admin = row;
        },
    };
    const first = await ensureInitialAdministrator(model);
    assert.equal(first.credentials.Usuario, "admin.1");
    assert.equal(first.credentials.Rol, "admin");
    assert.equal(admin.registrationStatus, "approved");
    assert.ok(await bcrypt.compare(first.credentials.Contraseña, admin.passwordHash));
    assert.deepEqual(await ensureInitialAdministrator(model), {
        status: "existente",
    });
    admin.active = false;
    assert.deepEqual(await ensureInitialAdministrator(model), {
        status: "inactivo",
    });
});

test("La URI temporal no puede ocultar datos cifrados de otra base configurada para Enterprise", () => {
    assert.throws(
        () =>
            installationTarget(
                "enterprise",
                { ENTERPRISE_INSTALL_URI: "mongodb://localhost/nueva" },
                { ENTERPRISE_MONGO_URI: "mongodb://localhost/actual" },
            ),
        /difiere/,
    );
});
