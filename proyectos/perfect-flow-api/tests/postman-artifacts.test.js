/** Valida la entrega Postman sin ejecutar sus operaciones contra ningún servidor. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
const root = new URL("../../", import.meta.url);
const read = (name) => JSON.parse(readFileSync(process.env.PF_POSTMAN_DIRECTORY
    ? path.join(process.env.PF_POSTMAN_DIRECTORY, path.basename(name))
    : new URL(name, root), "utf8"));
const collection = read("postman/Perfect_Flow.postman_collection.json");
const environment = read("postman/Perfect_Flow_Local.postman_environment.json");
// Las rutas se ejecutan en postman-routes-http.test.js; no se usan capturas históricas.
const flat = (items) => items.flatMap((item) => (item.item ? flat(item.item) : [item]));
const items = flat(collection.item);
const urlOf = item => typeof item.request.url === "string" ? item.request.url : item.request.url.raw;
const variables = Object.fromEntries([...(collection.variable || []), ...environment.values].map((row) => [row.key, row.value]));
const script = collection.event.find((event) => event.listen === "test").script.exec.join("\n");

/** Ejecuta los Tests de Postman con una respuesta capturada y registra fallos/variables. */
const run = (request, response, options = {}) => {
    const failed = [],
        saved = {},
        headers = Object.fromEntries(
            (response.header || []).map((h) => [h.key.toLowerCase(), h.value]),
        );
    const pm = {
        test(name, callback) {
            try {
                callback();
            } catch (error) {
                failed.push({
                    name,
                    message: error.message,
                });
            }
        },
        response: {
            code: response.code,
            headers: {
                get: (key) => headers[key.toLowerCase()],
            },
            json: () => JSON.parse(response.body),
        },
        request: {
            method: request.method,
            url: {
                toString: () => request.url,
            },
        },
        variables: {
            get: (key) => (Object.hasOwn(options, key) ? options[key] : variables[key]),
        },
        environment: {
            set: (key, value) => {
                saved[key] = value;
            },
        },
    };
    vm.runInNewContext(
        script,
        {
            pm,
        },
        {
            timeout: 1000,
        },
    );
    return {
        failed,
        saved,
    };
};
const fake = (data, code = 200) => ({
    code,
    header: [
        {
            key: "Content-Type",
            value: "application/json",
        },
        {
            key: "X-Request-Id",
            value: "request-test",
        },
    ],
    body: JSON.stringify(
        Object.assign(
            {},
            {
                success: code < 400,
                code: "OK",
                message: "Prueba",
                requestId: "request-test",
            },
            data,
        ),
    ),
});
const get = (url) => ({
    method: "GET",
    url,
});
test("Postman: solicitudes vigentes, variables definidas y cuerpos JSON válidos", () => {
    assert.ok(items.length >= 300);
    const references = Array.from(JSON.stringify(collection).matchAll(/\{\{(\w+)\}\}/g)).map(
        (match) => match[1],
    );
    // Los ejemplos incluyen marcadores descriptivos de datos; las solicitudes deben resolver todo.
    for (const item of items) {
        for (const [, key] of JSON.stringify(item.request).matchAll(/\{\{(\w+)\}\}/g))
            assert.ok(Object.hasOwn(variables, key), `${item.name}: ${key}`);
        if (item.request.body?.raw) {
            const raw = item.request.body.raw.replace(/\{\{(\w+)\}\}/g, (_, key) =>
                String(variables[key] ?? ""),
            );
            // Este cuerpo debe ser exactamente el firmado por el proveedor; no incluye firma ni payload real en el archivo exportado.
            if (urlOf(item).endsWith("/webhooks/verificamex") && item.request.body.raw === "{{verificamexWebhookBody}}" && raw === "") {
                assert.ok(item.request.header.some(h => h.key.toLowerCase() === "webhook-signature"));
            } else assert.doesNotThrow(() => JSON.parse(raw), item.name);
        }
    }
    assert.ok(references.length > 100);
    assert.ok(items.every(item => !/playground/i.test(urlOf(item))));
});
test("Postman: puertos locales explícitos y secretos sin valores", () => {
    for (const [key, port] of Object.entries({
        apiUrl: 4000,
        enterpriseUrl: 4010,
        backofficeUrl: 4001,
        demoUrl: 3000,
        landingUrl: 3001,
    }))
        { const url = new URL(variables[key]); assert.equal(url.protocol, "http:"); assert.ok(["localhost", "127.0.0.1"].includes(url.hostname)); assert.equal(Number(url.port), port); }
    for (const row of environment.values.filter((row) => row.type === "secret"))
        assert.equal(row.value, "", row.key);
});
test("Postman: detecta rechazo inesperado, JSON roto y éxito falso", () => {
    assert.ok(run(get("{{apiUrl}}/api/v1/customers/x/kyc-status"), fake({}, 401)).failed.length);
    const broken = fake({});
    broken.body = "no-json";
    assert.ok(
        run(get("{{apiUrl}}/api/v1/customers/x/kyc-status"), broken).failed.some(
            (row) => row.name === "JSON válido",
        ),
    );
    assert.ok(
        run(
            get("{{apiUrl}}/api/v1/customers/x/kyc-status"),
            fake({
                success: false,
            }),
        ).failed.some((row) => row.name.includes("success")),
    );
});
test("Postman: detecta identificador de petición ajeno y código de negocio diferente", () => {
    assert.ok(
        run(
            get("{{enterpriseUrl}}/api/health"),
            fake({
                requestId: "otro",
            }),
        ).failed.some((row) => row.name.includes("requestId")),
    );
    assert.ok(
        run(get("{{apiUrl}}/api/v1/customers/x/kyc-status"), fake({}), {
            expectedCode: "OTHER",
        }).failed.some((row) => row.name.includes("negocio")),
    );
});
test("Postman: detecta retiro contradictorio y formato anterior de CLABEs compartidas", () => {
    assert.ok(
        run(
            get("{{apiUrl}}/api/v1/accounts/verified"),
            fake({
                canWithdraw: true,
                requiresIdentityConfirmation: true,
                billable: false,
            }),
        ).failed.some((row) => row.name.includes("Autorización coherente")),
    );
});
test("Postman: conserva por separado los identificadores de banco y retiro", () => {
    for (const [path, variable] of [
        ["accounts/verification-session", "bankSessionId"],
        ["withdrawals/session", "withdrawalSessionId"],
    ]) {
        const result = run(
            {
                method: "POST",
                url: `{{apiUrl}}/api/v1/${path}`,
            },
            fake(
                {
                    sessionId: "session-test",
                },
                201,
            ),
        );
        assert.deepEqual(result.failed, []);
        const expected = { [variable]: "session-test" };
        if (variable === "withdrawalSessionId") {
            expected.withdrawalPortalId = "session-test";
            expected.withdrawalPortalKey = "";
        }
        assert.deepEqual(result.saved, expected);
    }
    for (const item of items) assert.ok(!urlOf(item).includes("{{sessionId}}"), item.name);
});
test("Postman: captura JWT de su campo data y no guarda un token de error", () => {
    for (const [service, variable] of [
        ["enterpriseUrl", "enterpriseToken"],
        ["backofficeUrl", "backofficeToken"],
    ]) {
        const result = run(
            {
                method: "POST",
                url: `{{${service}}}/api/auth/login`,
            },
            fake({
                data: {
                    token: "synthetic-test-token",
                },
            }),
        );
        assert.deepEqual(result.failed, []);
        assert.deepEqual(result.saved, {
            [variable]: "synthetic-test-token",
            mfaChallengeToken: "",
        });
    }
    const result = run(
        {
            method: "POST",
            url: "{{enterpriseUrl}}/api/auth/login",
        },
        fake(
            {
                data: {
                    token: "unexpected",
                },
            },
            401,
        ),
        {
            expectedStatus: "401",
        },
    );
    assert.deepEqual(result.saved, {});
    assert.ok(result.failed.some((row) => row.name.includes("Error sin token")));
});

test("Postman: el cliente 1 usa su propio entorno y las sesiones PLD no sustituyen las bancarias", () => {
    const demoEnvironment = read("postman/Perfect_Flow_Cliente1_Demo.postman_environment.json");
    const values = Object.fromEntries(demoEnvironment.values.map(row => [row.key,row.value]));
    assert.equal(values.clientId, "1");
    assert.equal(new URL(values.apiUrl).port, "4100");
    assert.equal(new URL(values.backofficeUrl).port, "4101");
    assert.equal(values.apiKey, "");
    const result = run({ method: "POST", url: "{{apiUrl}}/api/v1/kyc/session" }, fake({ data: { sessionId: "pld-test" } }, 201));
    assert.deepEqual(result.failed, []);
    assert.deepEqual(result.saved, { pldSessionId: "pld-test" });
});

test("Postman: alta KYC real separada de la captura PLD del retiro; no existen llamadas de simulación", () => {
    const enrollment = items.filter(item => urlOf(item).includes("/client-api/kyc/real/"));
    assert.equal(enrollment.length, 3);
    assert.ok(enrollment.some(item => urlOf(item).endsWith("/consent") && item.request.method === "GET"));
    assert.deepEqual(JSON.parse(enrollment.find(item => item.request.method === "POST").request.body.raw),
        { biometricConsent: true, consentVersion: "{{pldConsentVersion}}" });
    assert.ok(items.every(item => !/\/client-api\/(?:kyc\/(?:simulation\/complete|sandbox\/approve)|deposits\/simulate)$/.test(urlOf(item))));
    const portal = items.filter(item => urlOf(item).startsWith("{{apiUrl}}/withdrawal-api/{{withdrawalPortalId}}/pld/"));
    assert.equal(portal.length, 12);
    const credentials = portal.find(item => urlOf(item).endsWith("/aws-credentials"));
    assert.equal(credentials?.request.method, "POST");
    assert.deepEqual(JSON.parse(credentials.request.body.raw), {});
    assert.equal(credentials.event, undefined);
    assert.ok(portal.some(item => urlOf(item).endsWith("/aws-complete")));
    assert.equal(items.filter(item => urlOf(item).includes("/api/provider-costs")).length, 0);
    const domicile = portal.filter(item => urlOf(item).endsWith("/pld/domicile")).map(item => JSON.parse(item.request.body.raw));
    assert.ok(domicile.some(body => body.matchesIne === true && body.contentBase64 === undefined));
    assert.ok(domicile.some(body => body.matchesIne === false && body.address.city && body.contentBase64 === "{{pldDocumentBase64}}"));
    assert.ok(portal.every(item => !/\/pld\/documents$/.test(urlOf(item))));
    assert.ok(portal.some(item => urlOf(item).endsWith("/pld/rfc") && item.request.body?.raw === "{}"));
    const profile = portal.find(item => urlOf(item).endsWith("/pld/profile"));
    assert.deepEqual(JSON.parse(profile.request.body.raw), { occupation: "INGENIERA" });
    const declaration = portal.find(item => urlOf(item).endsWith("/pld/declarations"));
    assert.equal(JSON.parse(declaration.request.body.raw).fundsOwnAndOnOwnBehalf, true);
    assert.equal(JSON.parse(declaration.request.body.raw).declarationConsentVersion, "{{pldDeclarationConsentVersion}}");
    assert.equal(JSON.parse(declaration.request.body.raw).signatureReference, undefined);
    for (const type of ["profile", "declarations", "documents"]) {
        assert.ok(items.some(item => item.request.method === "POST" && urlOf(item) === "{{backofficeUrl}}/api/pld/expedients/{{websiteUsernameId}}/" + type));
        assert.ok(items.some(item => item.request.method === "POST" && urlOf(item).startsWith("{{apiUrl}}/internal/backoffice/pld/expedients/{{websiteUsernameId}}/" + type + "?")));
    }
    assert.ok(portal.every(item => !item.request.header.some(h => /^(Cookie|X-Demo-|X-Client-Id|X-Api-Key)/i.test(h.key))));
    const result = run({ method: "POST", url: "{{apiUrl}}/withdrawal-api/{{withdrawalPortalId}}/pld/session" },
        fake({ data: { sessionId: "pld-portal-test" } }, 201));
    assert.deepEqual(result.failed, []);
    assert.deepEqual(result.saved, { pldSessionId: "pld-portal-test" });
});

test("Postman documenta asignaciones compatibles de identidad y los costos internos dentro de Facturación", () => {
    const assignments = { ine_ocr_front: "verificamex", ine_ocr_back: "verificamex", face_comparison: "verificamex", face_liveness: "verificamex", ine_nominal: "verificamex", curp_renapo: "verificamex" };
    const identityPuts = items.filter(item => item.request.method === "PUT" && /\/identity-providers(?:\?|$)/.test(urlOf(item)));
    assert.equal(identityPuts.length, 2);
    for (const item of identityPuts) {
        const body = JSON.parse(item.request.body.raw.replace("{{identityProviderVersion}}", "0"));
        const policy = body.settings || body;
        assert.equal(policy.primaryProvider, "verificamex");
        assert.equal(policy.officialComplement, "verificamex");
        assert.equal(policy.providers.aws.enabled, false);
        assert.deepEqual(policy.serviceAssignments, assignments);
    }
    const costs = items.find(item => item.request.method === "GET" && urlOf(item).startsWith("{{enterpriseUrl}}/api/billing/provider-costs?"));
    assert.ok(costs);
    assert.match(urlOf(costs), /clientId=\{\{clientId\}\}/);
    assert.ok(costs.request.header.some(header => header.key === "Authorization" && header.value === "Bearer {{enterpriseToken}}"));
    const put = items.find(item => item.request.method === "PUT" && urlOf(item) === "{{enterpriseUrl}}/api/billing/provider-rates");
    assert.ok(put);
    assert.deepEqual(JSON.parse(put.request.body.raw), { clientId: "{{clientId}}", provider: "aws", service: "face_comparison", unitCostUsd: 0.001, active: true, expectedVersion: 0, reason: "Tarifa de referencia revisada para ensayo" });
    const applyReferences = items.find(item => item.request.method === "POST" && urlOf(item) === "{{enterpriseUrl}}/api/billing/provider-rates/apply-references");
    assert.ok(applyReferences);
    assert.deepEqual(JSON.parse(applyReferences.request.body.raw), { clientId: "{{clientId}}", reason: "Aplicar referencias revisadas a servicios sin tarifa" });
    assert.ok(applyReferences.request.header.some(header => header.key === "Authorization" && header.value === "Bearer {{enterpriseToken}}"));
    assert.equal(items.filter(item => urlOf(item).startsWith("{{backofficeUrl}}/api/billing/provider-costs")).length, 0);
});
