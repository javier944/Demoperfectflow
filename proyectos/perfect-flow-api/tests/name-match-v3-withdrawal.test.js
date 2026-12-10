import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import ProviderBillingAttempt from "../src/models/ProviderBillingAttempt.js";
import AccountValidationRetry from "../src/models/AccountValidationRetry.js";
import {
    MerchantApiCredential,
    ProcessorAuthorization,
    seedMerchant,
    authorizeProcessor,
} from "./helpers/authFixtures.js";
import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { compareNames, NAME_MATCH_VERSION } from "../src/utils/nameComparison.js";
import { areTaxIdsCompatible } from "../src/services/accountEligibility.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import Profile from "../src/models/WithdrawalProfile.js";
import Verification from "../src/models/AccountVerification.js";
import Deposit from "../src/models/DepositTransaction.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import BankSession from "../src/models/AccountVerificationSession.js";
import Billing from "../src/models/BillingEvent.js";
const cases = [
    ["JAVIER ANTONIO BENITEZ ISLAS", "JAVIER ANTONIO BENITEZ ISLAS", "match"],
    ["JAVIER ANTONIO BENITEZ ISLAS", "ISLAS BENITEZ JAVIER ANTONIO", "match"],
    ["Javier Antonio Benítez Islas", "JAVIER ANTONIO BENITEZ ISLAS", "match"],
    ["MARÍA DE LA CRUZ", "MARIA CRUZ", "match"],
    ["O’CONNOR MARIA", "OCONNOR MARIA", "match"],
    ["JUAN JOSÉ NUÑEZ O’NEILL", "Juan Jose Nunez Oneill", "match"],
    ["MARÍA DE LOS ÁNGELES GARCÍA LÓPEZ", "MARIA ANGELES GARCIA LOPEZ", "match"],
    ["Mª ELENA LÓPEZ", "MARIA ELENA LOPEZ", "match"],
    ["MARIA ELENA LOPEZ", "MA. ELENA LOPEZ", "review"],
    ["MARIA ELENA LOPEZ", "MARIAELENA LOPEZ", "review"],
    ["MARIA ELENA LOPEZ", "MARIAELENA DIAZ", "no_match"],
    ["MARÍA-LUISA GARCÍA", "MARIA LUISA GARCIA", "match"],
    ["JUAN PEREZ LOPEZ", "JUAN/PEREZ\\LOPEZ", "match"],
    ["ALEXANDER PEÑA PÉREZ", "ALEXANDER PENA PEREZ", "match"],
    ["JUAN PEREZ LOPEZ", "JUAN PEREZ LOPEZ💳", "no_match"],
    ["JAVIER ANTONIO BENITEZ ISLAS", "JAVIER A BENITEZ ISLAS", "review"],
    ["JAVIER ANTONIO BENITEZ ISLAS", "JAVIER ANTONIO BENITES ISLAS", "review"],
    ["JAVIER ANTONIO BENITEZ ISLAS", "JAVIER ANTONIO BENITEZ", "review"],
    ["JUAN PEREZ LOPEZ", "JUAN PEREZ LOPES", "review"],
    ["JAVIER ANTONIO BENITEZ ISLAS", "ROSA MARIA ISLAS MELCHOR", "no_match"],
    ["JUAN CARLOS PEREZ LOPEZ", "JUAN CARLOS HERNANDEZ FLORES", "no_match"],
    ["ANA ANA ANA", "ANA PEDRO", "no_match"],
    ["JUAN PEREZ LOPEZ", "JОAN PEREZ LOPEZ", "no_match"],
    // О cirílica
    ["JUAN PEREZ LOPEZ", "JUAN\u200DPEREZ LOPEZ", "no_match"],
    ["JUAN PEREZ LOPEZ", "JUAN PEREZ LOPEZ 2019", "no_match"],
    [null, "JUAN PEREZ LOPEZ", "no_match"],
];
for (const [expected, received, decision] of cases) {
    test(`nameMatch ${NAME_MATCH_VERSION}: ${String(received)} → ${decision}`, () => {
        const result = compareNames(expected, received);
        assert.equal(result.decision, decision, JSON.stringify(result));
        assert.equal(result.match, decision === "match");
        if (decision === "match") assert.equal(result.score, 100);
    });
}
test("El RFC calculado no utiliza CURP como evidencia bancaria", () => {
    assert.equal(areTaxIdsCompatible("BEIJ870827PMA", "BEIJ870827HMCNSV16"), true);
    assert.equal(areTaxIdsCompatible("BEIJ870827PMA", "OTRO870827HMCNSV16"), true);
});
process.env.PERFECT_FLOW_API_KEY = "test-api-key";
process.env.PERFECT_FLOW_CLIENT_ID = "1";
let memory;
let server;
let root;
let request;
const models = [
    MerchantRiskPolicy,
    FiscalRfcValidation,
    ProviderBillingAttempt,
    AccountValidationRetry,
    MerchantApiCredential,
    ProcessorAuthorization,
    Profile,
    Verification,
    Deposit,
    WithdrawalSession,
    BankSession,
    Billing,
];
const clabe = "014180140430065410";
const name = "JAVIER ANTONIO BENITEZ ISLAS";
const head = {
    "Content-Type": "application/json",
    "X-Client-Id": "1",
    "X-API-Key": "test-api-key",
};
const fiscal = {
    nombres: "JAVIER ANTONIO",
    apellidoPaterno: "BENITEZ",
    apellidoMaterno: "ISLAS",
    fechaNacimiento: "1987-08-27",
    rfc: "BEIJ870827PMA",
    status: "generated",
    rfcSource: "calculated",
    suppliedRfc: null,
};
const makeProfile = (overrides) =>
    Profile.create(
        Object.assign(
            {},
            {
                clientId: "1",
                websiteUsernameId: "1001",
                customerName: name,
                webSiteKycStatus: "verified",
                kycProvider: "verified-provider-fixture",
                kycReferenceId: "provider-reference-1001",
                fiscalIdentity: fiscal,
                accounts: [],
            },
            overrides,
        ),
    );
const makeDeposit = (processor = "belvo", holder = name, site = "1001") =>
    Deposit.create({
        clientId: "1",
        websiteUsernameId: site,
        transactionId: "deposit-1",
        paymentProcessor: processor,
        amount: 1,
        currency: "MXN",
        clabe,
        beneficiaryName: holder,
        customerName: name,
        createdDate: "2026-10-16",
        createdTime: "15:47:46",
        updatedDate: "2026-10-16",
        updatedTime: "15:47:46",
        paymentData:
            processor === "belvo"
                ? {
                      id: "deposit-1",
                      status: "successful",
                      paymentMethod: {
                          type: "bank_account",
                          details: {
                              accountNumber: clabe,
                              accountHolderName: holder,
                          },
                      },
                  }
                : {
                      data: {
                          object: {
                              payment_method: {
                                  type: "spei",
                                  issuing_account_number: clabe,
                                  issuing_account_holder_name: holder,
                              },
                          },
                      },
                  },
    });
const makeVerification = (overrides) =>
    Verification.create(
        Object.assign(
            {},
            {
                clientId: "1",
                websiteUsernameId: "1001",
                source: "payment_processor",
                clabe,
                expectedBeneficiaryName: name,
                reportedBeneficiaryName: name,
                verifiedBeneficiaryName: name,
                taxId: "BEIJ870827HMCNSV16",
                transactionId: "deposit-1",
                paymentProcessor: "belvo",
                nameMatch: false,
                nameMatchScore: 0,
                nameMatchStatus: "no_match",
                nameMatchReason: "missing_name",
                status: "review",
            },
            overrides,
        ),
    );
before(async () => {
    memory = installMemoryDatabase(models);
    const { default: app } = await import("../src/app.js");
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    root = `http://127.0.0.1:${server.address().port}`;
    request = async (path, method = "GET", body) => {
        const response = await fetch(
            root + path,
            Object.assign(
                {},
                {
                    method,
                    headers: head,
                },
                body
                    ? {
                          body: JSON.stringify(withProfileContactFixture(path, body)),
                      }
                    : {},
            ),
        );
        return {
            status: response.status,
            body: await response.json(),
        };
    };
});
after(async () => {
    await new Promise((resolve) => server.close(resolve));
    memory.restore();
});
beforeEach(async () => {
    memory.clear();
    await seedMerchant("1", "test-api-key");
});
test("sesión recalcula missing_name histórico, actualiza colecciones sin facturar y devuelve RFC", async () => {
    await makeProfile();
    await makeDeposit();
    const old = await makeVerification({
        trackingCode: "seguimiento-bancario-1",
    });
    const bankSession = await BankSession.create({
        sessionId: "sesion-bancaria-historica",
        clientId: "1",
        websiteUsernameId: "1001",
        customerName: name,
        clabe,
        trackingCode: "seguimiento-bancario-1",
        status: "review",
        expiresAt: new Date(Date.now() + 60_000),
    });
    const started = await request("/api/v1/withdrawals/session", "POST", {
        websiteUsernameId: "1001",
        customerName: name,
    });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.equal(started.body.matchEvaluation.checked, 1);
    assert.equal(started.body.accounts.length, 1);
    assert.equal(started.body.accounts[0].rfc, fiscal.rfc);
    assert.equal((await Verification.findById(old._id)).status, "verified");
    assert.equal((await Verification.findById(old._id)).nameMatchScore, 100);
    const synchronized = await BankSession.findById(bankSession._id);
    assert.equal(synchronized.status, "verified");
    assert.ok(synchronized.completedDate);
    assert.ok(synchronized.completedTime);
    const profile = await Profile.findOne({
        clientId: "1",
        websiteUsernameId: "1001",
    });
    assert.equal(profile.accounts.length, 1);
    assert.equal(profile.accounts[0].canWithdraw, true);
    assert.equal(
        await Billing.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
    const portal = await request(`/withdrawal-api/${started.body.sessionId}/state`);
    assert.equal(portal.body.scenario, "select_account");
    const needsConfirmation = await request(
        `/withdrawal-api/${started.body.sessionId}/select-account`,
        "POST",
        {
            clabe,
        },
    );
    assert.equal(needsConfirmation.status, 428);
    assert.equal(needsConfirmation.body.code, "KYC_IDENTITY_CONFIRMATION_REQUIRED");
    const confirmation = await request(
        `/withdrawal-api/${started.body.sessionId}/confirm-identity`,
        "POST",
        {
            clabe,
            rfc: fiscal.rfc,
            confirmed: true,
        },
    );
    assert.equal(confirmation.status, 200, JSON.stringify(confirmation.body));
    assert.equal(confirmation.body.satVerified, false);
    const selected = await request(
        `/withdrawal-api/${started.body.sessionId}/select-account`,
        "POST",
        {
            clabe,
        },
    );
    assert.equal(selected.status, 200, JSON.stringify(selected.body));
    assert.equal(selected.body.account.clabe, clabe);
    assert.equal(selected.body.account.name, name);
    assert.equal(selected.body.account.rfc, fiscal.rfc);
    const lookup = await request(`/api/v1/withdrawals/session/${started.body.sessionId}`);
    assert.equal(lookup.body.status, "approved");
    assert.equal(lookup.body.account.rfc, fiscal.rfc);
    assert.equal(lookup.body.account.name, name);
    const repeated = await request("/api/v1/withdrawals/session", "POST", {
        websiteUsernameId: "1001",
        customerName: name,
    });
    assert.equal(repeated.status, 201);
    assert.equal(
        (
            await Profile.findOne({
                clientId: "1",
                websiteUsernameId: "1001",
            })
        ).accounts.length,
        1,
    );
    assert.equal((await Verification.findById(old._id)).matchEvaluationHistory.length, 1);
    assert.equal(
        await Billing.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
});
test("titular incompatible no se convierte en aprobado y se informa en popup", async () => {
    await makeProfile();
    await makeDeposit("belvo", "ROSA MARIA ISLAS MELCHOR");
    const verification = await makeVerification({
        verifiedBeneficiaryName: "ROSA MARIA ISLAS MELCHOR",
        status: "rejected",
        nameMatchReason: "conflicting_name_parts",
    });
    const started = await request("/api/v1/withdrawals/session", "POST", {
        websiteUsernameId: "1001",
        customerName: name,
    });
    assert.equal(started.status, 201);
    assert.equal(started.body.accounts.length, 0);
    assert.equal((await Verification.findById(verification._id)).status, "rejected");
    const popup = await request(`/withdrawal-api/${started.body.sessionId}/state`);
    assert.equal(popup.body.scenario, "identity_review");
    assert.equal(popup.body.reviews[0].status, "rejected");
    assert.equal(await Billing.countDocuments({}), 0);
});
test("ISAS/ISLAS presenta sólo la revisión actual y no el rechazo anterior de la misma CLABE", async () => {
    const registered = "JAVIER ANTONIO BENITEZ ISAS";
    await makeProfile({ customerName: registered, fiscalIdentity: { ...fiscal, apellidoMaterno: "ISAS" } });
    await makeDeposit();
    await makeVerification({ transactionId: "historical-reject", status: "rejected",
        nameMatchReason: "conflicting_name_parts", createdAt: new Date(Date.now() - 60000) });
    await makeVerification({ status: "review", nameMatchStatus: "review", nameMatchReason: "possible_spelling_difference", taxId: null });
    const started = await request("/api/v1/withdrawals/session", "POST", {
        websiteUsernameId: "1001", customerName: registered
    });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const popup = await request(`/withdrawal-api/${started.body.sessionId}/state`);
    assert.equal(popup.body.scenario, "identity_review");
    assert.equal(popup.body.canWithdraw, false);
    assert.equal(popup.body.reviews.length, 1);
    assert.equal(popup.body.reviews[0].status, "review");
    assert.equal(popup.body.reviews[0].reason, "possible_spelling_difference");
    assert.equal(await Billing.countDocuments({}), 0);
});

for (const contradiction of [
    { fields: { decisionSource: "backoffice" }, reason: "ACCOUNT_REJECTED_BY_REVIEW" },
    { fields: { taxId: "SOPR900101ABC" }, reason: "BANK_RFC_KYC_MISMATCH" },
    { fields: { bankDataMatchesClabe: false }, reason: "BANK_ACCOUNT_DATA_CONFLICT" }
]) {
    test("la diferencia ortográfica no oculta la causa real: " + contradiction.reason, async () => {
        const registered = "JAVIER ANTONIO BENITEZ ISAS";
        await makeProfile({ customerName: registered, fiscalIdentity: { ...fiscal, apellidoMaterno: "ISAS" } });
        await makeDeposit();
        await makeVerification({ status: "rejected", nameMatchStatus: "review", nameMatchReason: "possible_spelling_difference",
            taxId: null, ...contradiction.fields });
        const started = await request("/api/v1/withdrawals/session", "POST", {
            websiteUsernameId: "1001", customerName: registered
        });
        assert.equal(started.status, 201);
        const popup = await request(`/withdrawal-api/${started.body.sessionId}/state`);
        assert.equal(popup.body.scenario, "identity_review");
        assert.equal(popup.body.canWithdraw, false);
        assert.equal(popup.body.reviews[0].status, "rejected");
        assert.equal(popup.body.reviews[0].reason, contradiction.reason);
    });
}
test("se conserva bloqueo explícito de cuenta aunque nombre coincida", async () => {
    await makeProfile({
        accounts: [
            {
                clabe,
                beneficiaryName: name,
                canWithdraw: false,
                withdrawalBlocked: true,
                withdrawalBlockReason: "SUSPENDED_BY_COMPLIANCE",
                verificationStatus: "review",
            },
        ],
    });
    await makeDeposit();
    await makeVerification();
    const started = await request("/api/v1/withdrawals/session", "POST", {
        websiteUsernameId: "1001",
        customerName: name,
    });
    assert.equal(started.status, 201);
    assert.equal(started.body.accounts.length, 0);
    const profile = await Profile.findOne({
        clientId: "1",
        websiteUsernameId: "1001",
    });
    assert.equal(profile.accounts[0].canWithdraw, false);
});

test("No es mi RFC: valida la captura ante SAT, conserva evidencia y exige seleccionar la cuenta", async () => {
    await makeProfile();
    await makeDeposit();
    await makeVerification({ trackingCode: "seguimiento-fiscal-1" });
    const started = await request("/api/v1/withdrawals/session", "POST", { websiteUsernameId: "1001", customerName: name });
    assert.equal(started.status, 201);
    const rfc = fiscal.rfc.slice(0, 10) + "ABC";
    const differentRfc = fiscal.rfc.slice(0, 10) + "DEF";
    const original = globalThis.fetch;
    const previous = process.env.VERIFICAMEX_API_KEY;
    let providerCalls = 0;
    try {
        process.env.VERIFICAMEX_API_KEY = "fixture-only-key";
        globalThis.fetch = async (url, options) => {
            if (String(url).startsWith("https://api.verificamex.com/")) {
                providerCalls++;
                assert.equal(options.method, "GET");
                if (String(url).endsWith("/" + differentRfc)) {
                    return Response.json({ rfc: { valor: differentRfc, es_valido: true, razon_social: "PERSONA DIFERENTE DE PRUEBA" } });
                }
                assert.ok(String(url).endsWith("/" + rfc));
                return Response.json({ valor: rfc, rfc: { valor: rfc, es_valido: true, razon_social: name } });
            }
            return original(url, options);
        };
        const mismatch = await request(`/withdrawal-api/${started.body.sessionId}/validate-rfc`, "POST", { clabe, rfc: differentRfc });
        assert.equal(mismatch.status, 422);
        assert.equal(mismatch.body.code, "RFC_VALIDATION_REVIEW");
        const declaration = await request(`/withdrawal-api/${started.body.sessionId}/confirm-identity`, "POST", { clabe, rfc: fiscal.rfc, confirmed: true });
        assert.equal(declaration.body.code, "RFC_CORRECTION_REQUIRED");
        const repeat = await request(`/withdrawal-api/${started.body.sessionId}/validate-rfc`, "POST", { clabe, rfc: differentRfc });
        assert.equal(repeat.body.code, "RFC_VALIDATION_REVIEW");
        assert.equal(providerCalls, 1);
        const validated = await request(`/withdrawal-api/${started.body.sessionId}/validate-rfc`, "POST", { clabe, rfc });
        assert.equal(validated.status, 200, JSON.stringify(validated.body));
        assert.equal(validated.body.code, "RFC_SAT_VERIFIED");
        assert.equal(validated.body.satVerified, true);
        assert.equal(validated.body.matchRfc, null);
        const updated = await Profile.findOne({ clientId: "1", websiteUsernameId: "1001" });
        assert.equal(updated.fiscalIdentity.rfc, rfc);
        assert.equal(updated.fiscalIdentity.rfcSource, "sat_provider");
        assert.ok(updated.fiscalIdentity.satValidationId);
        assert.equal(await FiscalRfcValidation.countDocuments({ clientId: "1", status: "verified" }), 1);
        const pending = await request(`/api/v1/withdrawals/session/${started.body.sessionId}`);
        assert.notEqual(pending.body.status, "approved");
        const selected = await request(`/withdrawal-api/${started.body.sessionId}/select-account`, "POST", { clabe });
        assert.equal(selected.status, 200, JSON.stringify(selected.body));
        assert.equal(selected.body.account.rfc, rfc);
        assert.equal(selected.body.account.identityConfirmationMethod, "verificamex_sat");
        assert.equal(providerCalls, 2);
    } finally {
        globalThis.fetch = original;
        if (previous === undefined) delete process.env.VERIFICAMEX_API_KEY; else process.env.VERIFICAMEX_API_KEY = previous;
    }
});

test("Una caída SAT no sustituye una confirmación bancaria; recupera el RFC en un retiro nuevo", async () => {
    await makeProfile();
    await makeDeposit();
    await makeVerification({ trackingCode: "seguimiento-fiscal-diferido" });
    const payload = { websiteUsernameId: "1001", customerName: name };
    const started = await request("/api/v1/withdrawals/session", "POST", payload);
    assert.equal(started.status, 201);
    const rfc = fiscal.rfc.slice(0, 10) + "ABC";
    const original = globalThis.fetch;
    const previous = process.env.VERIFICAMEX_API_KEY;
    let calls = 0;
    try {
        process.env.VERIFICAMEX_API_KEY = "fixture-only-key";
        globalThis.fetch = async (url, options) => {
            if (!String(url).startsWith("https://api.verificamex.com/")) return original(url, options);
            assert.ok(String(url).endsWith("/" + rfc));
            if (++calls === 1) return Response.json({}, { status: 500 });
            return Response.json({ rfc: { valor: rfc, es_valido: true, razon_social: name } });
        };
        const failed = await request(`/withdrawal-api/${started.body.sessionId}/validate-rfc`, "POST", { clabe, rfc });
        assert.equal(failed.body.code, "RFC_PROVIDER_DEFERRED");
        const selected = await request(`/withdrawal-api/${started.body.sessionId}/select-account`, "POST", { clabe });
        assert.equal(selected.status, 428);
        assert.equal(selected.body.code, "RFC_PROVIDER_DEFERRED");
        assert.equal((await request(`/withdrawal-api/${started.body.sessionId}/validate-rfc`, "POST", { clabe, rfc, retry:true })).body.code, "RFC_PROVIDER_DEFERRED");
        assert.equal(calls, 1);
        await request(`/withdrawal-api/${started.body.sessionId}/close`, "POST", {});
        const next = await request("/api/v1/withdrawals/session", "POST", payload);
        assert.equal(next.status, 201, JSON.stringify(next.body));
        assert.notEqual(next.body.sessionId, started.body.sessionId);
        const entry = await request(`/withdrawal-api/${next.body.sessionId}/select-account`, "POST", { clabe });
        assert.equal(entry.body.deferredRfc, true);
        const verified = await request(`/withdrawal-api/${next.body.sessionId}/validate-rfc`, "POST", { clabe });
        assert.equal(verified.status, 200, JSON.stringify(verified.body));
        assert.equal(verified.body.satVerified, true);
        assert.equal(calls, 2);
    } finally {
        globalThis.fetch = original;
        if (previous === undefined) delete process.env.VERIFICAMEX_API_KEY; else process.env.VERIFICAMEX_API_KEY = previous;
    }
});