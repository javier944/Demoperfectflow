import test from "node:test";
import assert from "node:assert/strict";
import {
    hasNonProductionKyc, isNonProductionEvidenceSource, isNonProductionKycReference, isHistoricalNonProductionBank
} from "../src/config/realEvidence.js";
import { saveFiscalIdentity } from "../src/controllers/identity.controller.js";
import { assessAccount, getKycName } from "../src/services/accountEligibility.service.js";
import { prepareDepositEvidence } from "../src/services/depositEvidence.service.js";
import { getTrustedDepositEvidence, classifyDepositEvidence } from "../src/utils/depositEvidence.js";
import { isProcessorAuthorized } from "../src/backoffice/processorPermission.service.js";
import ProcessorAuthorization from "../src/models/ProcessorAuthorization.js";
import { assertStpSubmissionEnvironment, stpEnvironmentSupported } from "../src/utils/bankProviderConfiguration.js";
import * as historicalBank from "../src/services/demoBankValidation.service.js";

const response = () => ({
    locals: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});
const labels = ["demo_simulation", "  DEMO-SIMULATION ", "sandbox", "test", "TEST-provider",
    "demo_validation", "mock", "Simulación", "isolated-test", "processor-simulated"];

test("las fuentes históricas reservadas nunca se interpretan como evidencia real", () => {
    for (const label of labels) {
        assert.equal(isNonProductionEvidenceSource(label), true, label);
        assert.equal(hasNonProductionKyc({ kycProvider: label }), true, label);
    }
    for (const label of ["Verificamex", "conekta", "belvo", "perfect_flow_identity", "verificamex_v3", "sumsub", "merchant_provider"]) {
        assert.equal(isNonProductionEvidenceSource(label), false, label);
    }
});

test("KYC simulado devuelve 403 antes de cualquier persistencia incluso con banderas antiguas habilitadas", async () => {
    process.env.DEMO_KYC_SIMULATION_USER_IDS = "pf-lab-1";
    for (const mode of ["development", "production"]) {
        process.env.NODE_ENV = mode;
        for (const label of labels) {
            const req = { body: { kycProvider: label }, perfectFlowClientId: "1",
                perfectFlowCustomer: { websiteUsernameId: "pf-lab-1", customerName: "EJEMPLO" } };
            const res = response();
            await saveFiscalIdentity(req, res);
            assert.equal(res.statusCode, 403);
            assert.equal(res.body.code, "DEMO_KYC_DISABLED");
        }
    }
});

test("referencias KYC reservadas de pruebas nunca pueden aprobarse con nombre de proveedor real", async () => {
    for (const ref of ["KYC-DEMO-1001","demo_simulation-pf-lab","SANDBOX-23","Mock:23","test-reference"," KYC MOCK 1 "]) {
        // Los formatos de identificadores con separadores reservados indican historial de prueba.
        const kycReferenceId = ref;
        assert.equal(isNonProductionKycReference(kycReferenceId), true);
        const req = { body: { kycProvider: "sumsub", kycReferenceId }, perfectFlowClientId: "1",
            perfectFlowCustomer: { websiteUsernameId: "pf-lab-1", customerName: "EJEMPLO" } };
        const res = response(); await saveFiscalIdentity(req, res);
        assert.equal(res.statusCode, 403);
        assert.equal(hasNonProductionKyc({kycProvider:"sumsub",kycReferenceId}),true);
    }
    for (const ref of ["2e3a1594-3e00-42cf-a222-72d35fc3e1f0","verification_123","KYC-verified-123","abc0123"])
        assert.equal(isNonProductionKycReference(ref), false);
});

test("el perfil histórico conserva nombre consultable para reparación, no elegibilidad de retiro", async () => {
    for (const label of labels) {
        const profile = { webSiteKycStatus: "verified", kycProvider: label, kycReferenceId: "legacy",
            fiscalIdentity: { nombres: "LUIS", apellidoPaterno: "PEREZ" } };
        assert.equal(getKycName(profile), "LUIS PEREZ");
        assert.equal((await assessAccount(profile, { clabe: "1".repeat(18), canWithdraw: true,
            verificationStatus: "verified" })).code, "KYC_EVIDENCE_REQUIRED");
    }
});

test("la autorización de procesadores depende de Enterprise/Backoffice (fail closed sin regla activa)", async () => {
    const originalFindOne = ProcessorAuthorization.findOne;
    try {
        ProcessorAuthorization.findOne = () => ({ lean: async () => null });
        assert.equal(await isProcessorAuthorized({ clientId: "1", paymentProcessor: "test" }), false);
        await assert.rejects(prepareDepositEvidence("1", { websiteUsernameId: "legacy", customerName: "EJEMPLO" },
            { paymentProcessor: "test", confirmedData: true }), { code: "CONFIRMED_DATA_NOT_AUTHORIZED" });
        assert.equal(getTrustedDepositEvidence({ paymentProcessor: "test", confirmedData: true,
            evidenceTrust: "merchant_attested", clabe: "1".repeat(18), beneficiaryName: "EJEMPLO" }), null);
        assert.equal(classifyDepositEvidence({ processor: "test", confirmedData: true, clabe: "1".repeat(18),
            beneficiaryName: "EJEMPLO" }, {}), "unverified");

        ProcessorAuthorization.findOne = () => ({ lean: async () => ({ status: "active" }) });
        assert.equal(await isProcessorAuthorized({ clientId: "1", paymentProcessor: "test" }), true);
        assert.deepEqual(getTrustedDepositEvidence({ paymentProcessor: "test", confirmedData: true,
            evidenceTrust: "merchant_attested", clabe: "1".repeat(18), beneficiaryName: "LUIS PEREZ" }, true), {
            clabe: "1".repeat(18), holder: "LUIS PEREZ", taxId: null, provenance: "merchant_attested"
        });
        assert.equal(classifyDepositEvidence({ processor: "test", confirmedData: true, clabe: "1".repeat(18),
            beneficiaryName: "LUIS PEREZ" }, {}, true), "merchant_attested");
    } finally {
        ProcessorAuthorization.findOne = originalFindOne;
    }
});

test("STP sandbox no acepta nuevas órdenes en ningún entorno y sus registros históricos no son evidencia real", () => {
    for (const NODE_ENV of ["production", "development", "test"]) {
        assert.equal(stpEnvironmentSupported({ NODE_ENV, STP_ENABLED: "true" }), false);
        assert.throws(() => assertStpSubmissionEnvironment({ NODE_ENV }), { code: "STP_PRODUCTION_UNSUPPORTED" });
    }
    assert.equal(isHistoricalNonProductionBank({ bankProvider: "stp", source: "external_validation",
        bankEvidenceConfirmed: true }), true);
    assert.equal(isHistoricalNonProductionBank({ bankProvider: "verificamex", source: "external_validation",
        bankEvidenceConfirmed: true }), false);
    assert.equal(isHistoricalNonProductionBank({ source: "demo_validation", bankProvider: "verificamex" }), true);
    assert.equal(isHistoricalNonProductionBank({ source: "payment_processor", paymentProcessor: "test" }), false);
});

test("la antigua simulación bancaria sólo se presenta como historial y no tiene escritor", () => {
    process.env.DEMO_BANK_VALIDATION_SIMULATION = "true";
    process.env.DEMO_BANK_VALIDATION_PROVIDER = "verificamex";
    assert.equal(historicalBank.demoBankValidationMode("1", "pf-lab-1"), null);
    assert.equal(historicalBank.recordDemoBankValidation, undefined);
    const review = historicalBank.presentDemoBankValidation({ _id: "legacy", status: "verified" });
    assert.equal(review.canWithdraw, false);
    assert.equal(review.bankEvidenceConfirmed, false);
    assert.equal(review.status, "review");
});
