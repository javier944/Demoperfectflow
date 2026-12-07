import { withProfileContactFixture } from "./helpers/profileFixtures.js";
/** Integración HTTP local con modelos en memoria y proveedor simulado.
 * Verifica contratos y reglas, NO durabilidad ni aislamiento de MongoDB real. */
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import {
    MerchantApiCredential,
    ProcessorAuthorization,
    seedMerchant,
    authorizeProcessor,
} from "./helpers/authFixtures.js";
import Deposit from "../src/models/DepositTransaction.js";
import Profile from "../src/models/WithdrawalProfile.js";
import Verification from "../src/models/AccountVerification.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import BankSession from "../src/models/AccountVerificationSession.js";
import Billing from "../src/models/BillingEvent.js";
import ProviderAttempt from "../src/models/ProviderBillingAttempt.js";
import Retry from "../src/models/AccountValidationRetry.js";
const models = [
    MerchantApiCredential,
    ProcessorAuthorization,
    Deposit,
    Profile,
    Verification,
    WithdrawalSession,
    BankSession,
    Billing,
    ProviderAttempt,
    Retry,
];
const customer = {
    websiteUsernameId: "player-1",
    customerName: "ANA MARIA GARCIA LOPEZ",
};
const fiscal = Object.assign({}, customer, {
    nombres: "ANA MARIA",
    apellidoPaterno: "GARCIA",
    apellidoMaterno: "LOPEZ",
    fechaNacimiento: "1990-05-15",
    rfc: "GALA900515ABC",
    webSiteKycStatus: "verified",
    kycProvider: "verified-provider-fixture",
    kycReferenceId: "provider-reference-fixture",
});
const deposit = Object.assign({}, customer, {
    transactionId: "deposit-1",
    paymentProcessor: "configured-processor",
    amount: 100,
    currency: "MXN",
    beneficiaryName: customer.customerName,
    clabe: "721180100045293748",
    rfc: "GALA900515ABC",
    email: null,
    confirmedData: true,
});
const headers = {
    "Content-Type": "application/json",
    "X-Client-Id": "test-a",
    "X-API-Key": "key-test-a",
};
let memory, server, base;
process.env.NODE_ENV = "test";
process.env.PERFECT_FLOW_ENABLE_POLLING = "false";
process.env.STP_DISABLED_TEST_MARKER = "test-webhook-secret";
process.env.PERFECT_FLOW_BACKOFFICE_TOKEN = "test-operator";
process.env.PERFECT_FLOW_BACKOFFICE_OPERATOR_ID = "operator-fixture";
const request = async (
    path,
    { body, method = body === undefined ? "GET" : "POST", extra = {}, raw } = {},
) => {
    const response = await fetch(
        base + path,
        Object.assign(
            {},
            {
                method,
                headers: Object.assign({}, headers, extra),
            },
            raw !== undefined
                ? {
                      body: raw,
                  }
                : body !== undefined
                  ? {
                        body: JSON.stringify(withProfileContactFixture(path, body)),
                    }
                  : {},
        ),
    );
    return {
        status: response.status,
        data: await response.json(),
        headers: response.headers,
    };
};
before(async () => {
    memory = installMemoryDatabase(models);
    const app = (await import("../src/app.js")).default;
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
});
beforeEach(async () => {
    memory.clear();
    await seedMerchant("test-a", "key-test-a");
    await seedMerchant("test-b", "key-test-b");
});
after(async () => {
    await new Promise((resolve) => server.close(resolve));
    memory.restore();
});
const prepare = async () => {
    await authorizeProcessor("test-a", "configured-processor");
    const kyc = await request("/api/v1/rfc/profile", {
        body: fiscal,
    });
    assert.equal(kyc.status, 200, JSON.stringify(kyc.data));
    assert.equal(
        (
            await request("/api/v1/deposits", {
                body: deposit,
            })
        ).status,
        201,
    );
    const verified = await request("/api/v1/accounts/verified", {
        body: deposit,
    });
    assert.equal(verified.status, 201, JSON.stringify(verified.data));
    const session = await request("/api/v1/withdrawals/session", {
        body: customer,
    });
    assert.equal(session.status, 201, JSON.stringify(session.data));
    return session.data.sessionId;
};
test("clave revocada no accede; variable de entorno no reemplaza el hash persistido", async () => {
    process.env.PERFECT_FLOW_API_KEY = "key-test-a";
    process.env.PERFECT_FLOW_CLIENT_ID = "test-a";
    await MerchantApiCredential.updateOne(
        {
            clientId: "test-a",
        },
        {
            $set: {
                active: false,
            },
        },
    );
    const response = await request("/api/v1/deposits", {
        body: Object.assign({}, deposit, {
            confirmedData: false,
        }),
    });
    assert.equal(response.status, 401);
    assert.equal(await Deposit.countDocuments({}), 0);
});
test("falla de consulta de credenciales cierra acceso con 503", async () => {
    memory.failNext(MerchantApiCredential, "findOne");
    const response = await request("/api/v1/customers/player-1/kyc-status");
    assert.equal(response.status, 503);
    assert.equal(response.data.code, "AUTH_SERVICE_UNAVAILABLE");
});
test("permiso de otro comercio no permite certificar depósitos", async () => {
    await authorizeProcessor("test-b", "configured-processor");
    const response = await request("/api/v1/deposits", {
        body: deposit,
    });
    assert.equal(response.status, 403);
    assert.equal(await Deposit.countDocuments({}), 0);
});
test("permiso revocado prevalece sobre las antiguas opciones de sandbox", async () => {
    await authorizeProcessor("test-a", "configured-processor");
    await ProcessorAuthorization.updateOne(
        {
            clientId: "test-a",
        },
        {
            $set: {
                status: "revoked",
            },
        },
    );
    process.env.DEMO_TRUST_NORMALIZED_DEPOSITS = "true";
    process.env.PERFECT_FLOW_TRUSTED_ACCOUNT_CLIENTS = "test-a";
    assert.equal(
        (
            await request("/api/v1/deposits", {
                body: deposit,
            })
        ).status,
        403,
    );
});
for (const field of ["webSiteKycStatus", "fiscalIdentity", "kycProvider", "kycReferenceId"]) {
    test(`depósito no puede inyectar la identidad ${field}`, async () => {
        const response = await request("/api/v1/deposits", {
            body: Object.assign({}, deposit, {
                confirmedData: false,
                [field]: "verified",
            }),
        });
        assert.equal(response.status, 400);
        assert.equal(await Deposit.countDocuments({}), 0);
    });
}
for (const value of ["100", -1, 0, null, {}, []]) {
    test(`depósito rechaza amount ${JSON.stringify(value)}`, async () => {
        const response = await request("/api/v1/deposits", {
            body: Object.assign({}, deposit, {
                confirmedData: false,
                amount: value,
            }),
        });
        assert.equal(response.status, 400);
        assert.equal(await Deposit.countDocuments({}), 0);
    });
}
test("duplicados concurrentes con misma evidencia guardan un depósito; cambiar monto da conflicto", async () => {
    const body = Object.assign({}, deposit, {
        confirmedData: false,
    });
    const results = await Promise.all(
        Array.from(
            {
                length: 6,
            },
            () =>
                request("/api/v1/deposits", {
                    body,
                }),
        ),
    );
    assert.equal(results.filter((x) => x.status === 201).length, 1);
    assert.equal(results.filter((x) => x.status === 200).length, 5);
    assert.equal(await Deposit.countDocuments({}), 1);
    assert.equal(
        (
            await request("/api/v1/deposits", {
                body: Object.assign({}, body, {
                    amount: 200,
                }),
            })
        ).status,
        409,
    );
});
test("retiro completo con evidencia externa: selección repetida no duplica gestión facturable", async () => {
    const id = await prepare();
    const results = await Promise.all(
        [1, 2, 3].map(() =>
            request(`/withdrawal-api/${id}/select-account`, {
                body: {
                    clabe: deposit.clabe,
                },
            }),
        ),
    );
    for (const result of results) assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(
        await Billing.countDocuments({
            eventType: "withdrawal_management",
        }),
        1,
    );
    const state = await request(`/api/v1/withdrawals/session/${id}`);
    assert.equal(state.data.status, "approved");
    assert.equal(state.data.canWithdraw, true);
});
test("fallo al aprobar revierte el evento contable dentro de la transacción simulada", async () => {
    const id = await prepare();
    memory.failNext(WithdrawalSession, "findOneAndUpdate");
    const result = await request(`/withdrawal-api/${id}/select-account`, {
        body: {
            clabe: deposit.clabe,
        },
    });
    assert.ok(result.status >= 500);
    assert.equal(
        await Billing.countDocuments({
            eventType: "withdrawal_management",
        }),
        0,
    );
    assert.equal(
        (
            await WithdrawalSession.findOne({
                sessionId: id,
            })
        ).status,
        "pending",
    );
});
test("otro comercio no consulta ni modifica una sesión ajena", async () => {
    const id = await prepare();
    const result = await request(`/api/v1/withdrawals/session/${id}`, {
        extra: {
            "X-Client-Id": "test-b",
            "X-API-Key": "key-test-b",
        },
    });
    assert.equal(result.status, 404);
    assert.equal(result.data.account, undefined);
});
test("revocar el procesador después de abrir sesión impide la selección", async () => {
    const id = await prepare();
    await ProcessorAuthorization.updateOne(
        {
            clientId: "test-a",
        },
        {
            $set: {
                status: "revoked",
            },
        },
    );
    const response = await request(`/withdrawal-api/${id}/select-account`, {
        body: {
            clabe: deposit.clabe,
        },
    });
    assert.equal(response.status, 422);
    assert.equal(
        await Billing.countDocuments({
            eventType: "withdrawal_management",
        }),
        0,
    );
});
test("webhook retirado no procesa resultados ni crea consumo", async () => {
    const result = await request("/api/v1/accounts/validation/webhook", {
        body: {
            uuid: "forged",
            status: "FINISHED",
        },
    });
    assert.equal(result.status, 404);
    assert.equal(await Billing.countDocuments({}), 0);
});
test("reportes sensibles requieren también autenticación del operador", async () => {
    const result = await request("/api/v1/accounts/shared-deposit-clabes");
    assert.equal(result.status, 403);
});
test("JSON inválido y cuerpo excesivo devuelven contrato uniforme sin trazas internas", async () => {
    const invalid = await request("/api/v1/deposits", {
        method: "POST",
        raw: "{",
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.data.code, "INVALID_JSON");
    const large = await request("/api/v1/deposits", {
        body: {
            data: "x".repeat(110000),
        },
    });
    assert.equal(large.status, 413);
    assert.equal(large.data.code, "REQUEST_TOO_LARGE");
    assert.equal(large.data.requestId, large.headers.get("X-Request-Id"));
    assert.equal(large.data.stack, undefined);
});
for (const path of ["/api/v1/withdrawals/session", "/api/v1/accounts/verification-session"]) {
    for (const configured of [
        "",
        "http://portal.test",
        "https://user:password@portal.test",
        "https://portal.test/another-path",
    ]) {
        test(`${path}: producción rechaza URL pública insegura antes de guardar sesión (${configured.split("@").pop()})`, async () => {
            const previous = process.env.PERFECT_FLOW_PUBLIC_URL;
            process.env.NODE_ENV = "production";
            process.env.PERFECT_FLOW_PUBLIC_URL = configured;
            try {
                const result = await request(path, {
                    body: customer,
                    extra: {
                        Host: "attacker.test",
                    },
                });
                assert.equal(result.status, 503, JSON.stringify(result.data));
                assert.match(result.data.code, /^PUBLIC_URL_/);
                assert.equal(await WithdrawalSession.countDocuments({}), 0);
                assert.equal(await BankSession.countDocuments({}), 0);
                assert.equal(
                    await Profile.countDocuments({
                        webSiteKycStatus: "verified",
                    }),
                    0,
                );
            } finally {
                process.env.NODE_ENV = "test";
                process.env.PERFECT_FLOW_PUBLIC_URL = previous;
            }
        });
    }
}
