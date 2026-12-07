/**
 * Pruebas integrales de:
 * 1) Validacion matematica 3 vias (CURP RENAPO + digitos ICAO-9303 MRZ + cruce frente/reverso)
 * 2) Extraccion ROI y contrato uniforme orientado a datos (ocrData)
 * 3) Microservicio HTTP independiente perfect-flow-ocr (auth + front/back)
 * 4) Enrutador perfect_flow_ocr -> respaldo transparente Amazon AWS con 2 eventType distintos en BillingEvent
 * 5) Reemplazo auditable post-OCR (evento, fecha DD/MM/AAAA, hora), recalculo RFC y pase automatico de retiro
 */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import {
    computeIcaoCheckDigit,
    validateIneMrzCheckDigits,
    crossValidateIneSides,
    buildStructuredOcrPayload
} from "../src/utils/ineOcrValidation.js";
import { extractIneRoiRects } from "../src/utils/ineRoiLayout.js";
import { createInternalOcrApp, processInternalIneOcr } from "../../perfect-flow-ocr/src/app.js";
import { runStandaloneIdentityOperation } from "../src/services/standaloneIdentityOperation.service.js";
import { standaloneIdentityConfiguration } from "../src/services/standaloneIdentityPolicy.service.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { generarRfc } from "../src/services/rfc.service.js";
import { submitWithdrawalIdentityDocument } from "../src/services/withdrawalIdentity.service.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalIdentityCheck from "../src/models/WithdrawalIdentityCheck.js";
import AccountVerification from "../src/models/AccountVerification.js";
import IdentityCorrection from "../src/models/IdentityCorrection.js";
import BillingEvent from "../src/models/BillingEvent.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import StandaloneIdentityOperation from "../src/models/StandaloneIdentityOperation.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

const VALID_PNG = {
    mimeType: "image/png",
    base64: Buffer.from("89504e470d0a1a0a0000000d494844520000057800000372080200000000000000", "hex").toString("base64")
};
const EVIDENCE_KEY = "a".repeat(64);
const OCR_SECRET = "ocr-internal-secret-test";

function buildValidTd1Mrz({ cic9 = "123456789", idTail = "1234987654321", dob6 = "900115", sex = "M", exp6 = "321231", line3 = "LOPEZ<PEREZ<<ANA<MARIA<<<<<<<<" } = {}) {
    const cicCheck = computeIcaoCheckDigit(cic9);
    const line1 = `IDMEX${cic9}${cicCheck}<<${idTail}`;
    const dobCheck = computeIcaoCheckDigit(dob6);
    const expCheck = computeIcaoCheckDigit(exp6);
    const opt2 = "01<<12345<<";
    const base2 = `${dob6}${dobCheck}${sex}${exp6}${expCheck}MEX${opt2}`;
    const compositeSource = line1.slice(5, 30) + base2.slice(0, 7) + base2.slice(8, 15) + base2.slice(18, 29);
    const compCheck = computeIcaoCheckDigit(compositeSource);
    const line2 = base2 + String(compCheck);
    return [line1, line2, line3];
}

test("1. Validacion matematica 3 vias: ICAO-9303 MRZ, CURP RENAPO, cruce frente<->reverso y contrato ocrData", () => {
    const mrz = buildValidTd1Mrz();
    const validBack = validateIneMrzCheckDigits(mrz);
    assert.equal(validBack.detected, true);
    assert.equal(validBack.cicCheckValid, true);
    assert.equal(validBack.birthCheckValid, true);
    assert.equal(validBack.expiryCheckValid, true);
    assert.equal(validBack.compositeCheckValid, true);
    assert.equal(validBack.mrzCheckDigitsValid, true);
    assert.equal(validBack.cic, "123456789");
    assert.equal(validBack.idCiudadano, "987654321");
    assert.equal(validBack.mrzBirthIso, "1990-01-15");
    assert.equal(validBack.mrzExpiryYear, 2032);
    assert.equal(validBack.mrzNames.fullName, "ANA MARIA LOPEZ PEREZ");

    // Alterar 1 solo digito en el MRZ debe fallar el digito verificador ICAO sin adivinar.
    const tampered = [mrz[0].slice(0, 14) + String((Number(mrz[0][14]) + 1) % 10) + mrz[0].slice(15), mrz[1], mrz[2]];
    const invalidBack = validateIneMrzCheckDigits(tampered);
    assert.equal(invalidBack.cicCheckValid, false);
    assert.equal(invalidBack.mrzCheckDigitsValid, false);

    // Cruce 3 vias frente <-> reverso <-> CURP.
    const frontOk = {
        nombres: "ANA MARIA", primer_apellido: "LOPEZ", segundo_apellido: "PEREZ",
        curp: "LOPA900115MDFRZN09", fecha_nacimiento: "1990-01-15", vigencia: 2032
    };
    const crossOk = crossValidateIneSides({ front: frontOk, back: { mrzLines: mrz } });
    assert.equal(crossOk.curpCheckDigit, true);
    assert.equal(crossOk.mrzCheckDigits, true);
    assert.equal(crossOk.cruceFrenteReverso, true);
    assert.equal(crossOk.passed, true);
    assert.deepEqual(crossOk.discrepancies, []);

    // Discrepancia de 1 dia entre frente y MRZ es detectada de inmediato.
    const crossBad = crossValidateIneSides({
        front: { ...frontOk, fecha_nacimiento: "1990-01-16" },
        back: { mrzLines: mrz }
    });
    assert.equal(crossBad.passed, false);
    assert.ok(crossBad.discrepancies.includes("front_back_birth_date_mismatch"));

    // Contrato uniforme orientado a datos con RFC recalculado y campos con inconsistencia.
    const ocrData = buildStructuredOcrPayload({
        side: "front",
        fields: frontOk,
        confidenceByField: { nombres: 98, curp: 99, vigencia: 97 },
        validations: crossOk,
        profile: { customerName: "ANA MARIA LOPES PEREZ", fiscalIdentity: { fechaNacimiento: "1990-01-15" } }
    });
    assert.equal(ocrData.datos.curp, "LOPA900115MDFRZN09");
    assert.equal(ocrData.datos.nombres, "ANA MARIA");
    assert.equal(ocrData.confianzaPorCampo.curp, 0.99);
    assert.equal(ocrData.validaciones.curpCheckDigit, true);
    assert.equal(ocrData.validaciones.mrzCheckDigits, true);
    assert.equal(ocrData.validaciones.cruceFrenteReverso, true);
    assert.deepEqual(ocrData.camposConInconsistencia, ["nombre"]);
    assert.match(ocrData.rfcRecalculado, /^LOPA900115[A-Z0-9]{3}$/);

    // ROI rects acotados sobre imagen rectificada.
    const frontRois = extractIneRoiRects("front", 1400, 882);
    assert.ok(frontRois.NOMBRE && frontRois.CURP && frontRois.FECHA_NACIMIENTO && frontRois.VIGENCIA);
    assert.ok(frontRois.NOMBRE.left > 300 && frontRois.NOMBRE.left + frontRois.NOMBRE.width <= 1400);
    const backRois = extractIneRoiRects("back", 1400, 882);
    assert.ok(backRois.MRZ_BAND && backRois.CIC_ID_BAND);
});

test("2. Microservicio HTTP perfect-flow-ocr + respaldo transparente a AWS con 2 eventType distintos en BillingEvent", async () => {
    let internalMode = "complete";
    const ocrApp = createInternalOcrApp({
        env: { PERFECT_FLOW_OCR_SECRET: OCR_SECRET },
        recognize: async ({ side }) => {
            if (side === "front") {
                if (internalMode === "incomplete") {
                    return { engine: "paddleocr_onnx", lines: [{ Text: "INSTITUTO NACIONAL ELECTORAL", Confidence: 92 }] };
                }
                const line = (Text, Top, Left = 0.28, Confidence = 98) => ({
                    Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.4, Height: 0.03 } }
                });
                return {
                    engine: "paddleocr_onnx",
                    lines: [
                        line("NOMBRE", 0.14),
                        line("LOPEZ", 0.18),
                        line("PEREZ", 0.22),
                        line("ANA MARIA", 0.26),
                        line("CURP LOPA900115MDFRZN09", 0.56),
                        line("FECHA DE NACIMIENTO 15/01/1990", 0.50),
                        line("VIGENCIA 2032", 0.72)
                    ]
                };
            }
            const mrz = buildValidTd1Mrz();
            return {
                engine: "paddleocr_onnx",
                lines: mrz.map((Text, idx) => ({
                    Text, Confidence: 97, Geometry: { BoundingBox: { Top: 0.65 + idx * 0.06, Left: 0.05, Width: 0.9, Height: 0.04 } }
                }))
            };
        }
    });
    const ocrServer = ocrApp.listen(0, "127.0.0.1");
    await new Promise(r => ocrServer.once("listening", r));
    const ocrUrl = `http://127.0.0.1:${ocrServer.address().port}`;

    const memory = installMemoryDatabase([StandaloneIdentityOperation, BillingEvent, WithdrawalProfile]);
    try {
        // Rechaza llamada sin secreto interno.
        const unauth = await fetch(`${ocrUrl}/internal/ocr/ine/front`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ image: VALID_PNG })
        });
        assert.equal(unauth.status, 401);

        const env = {
            IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
            PERFECT_FLOW_OCR_URL: ocrUrl,
            PERFECT_FLOW_OCR_SECRET: OCR_SECRET,
            AWS_PROFILE: "synthetic-test",
            AWS_REGION: "us-east-2"
        };
        const cfg = standaloneIdentityConfiguration(env);
        assert.equal(cfg.ine_ocr_front.perfect_flow_ocr, true);
        assert.equal(cfg.ine_ocr_front.aws, true);

        const policyResolver = async (_c, serviceId) => ({
            version: 1, serviceId, primaryProvider: "perfect_flow_ocr", fallbackProvider: "aws", timeoutSeconds: 15
        });

        let awsCalls = 0;
        const textractClient = {
            async send() {
                awsCalls++;
                const line = (Text, Top, Left = 0.24, Confidence = 99) => ({
                    BlockType: "LINE", Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.3, Height: 0.03 } }
                });
                return {
                    Blocks: [
                        line("NOMBRE", 0.14), line("LOPEZ", 0.18), line("PEREZ", 0.22), line("ANA MARIA", 0.26),
                        line("CURP LOPA900115MDFRZN09", 0.56), line("VIGENCIA 2032", 0.72)
                    ]
                };
            }
        };

        // Caso A: OCR interno completo -> 0 llamadas a Amazon, 1 BillingEvent con eventType=identity_ocr_front_internal.
        internalMode = "complete";
        const opInternal = await runStandaloneIdentityOperation({
            clientId: "merchant-ocr-1",
            serviceId: "ine_ocr_front",
            idempotencyKey: "idem-internal-" + randomUUID(),
            body: { websiteUsernameId: "user-1", consent: true, image: VALID_PNG }
        }, { env, resolve: policyResolver, providerDeps: { textractClient } });
        assert.equal(opInternal.status, "completed");
        assert.equal(opInternal.provider, "perfect_flow_ocr");
        assert.equal(opInternal.fallbackUsed, false);
        assert.equal(opInternal.billingEventType, "identity_ocr_front_internal");
        assert.equal(opInternal.result.ocrData.datos.curp, "LOPA900115MDFRZN09");
        assert.equal(opInternal.result.ocrData.validaciones.curpCheckDigit, true);
        assert.equal(awsCalls, 0, "No debe invocar Amazon cuando el OCR interno resuelve correctamente");

        const eventsA = await BillingEvent.find({ referenceId: opInternal.operationId }).lean();
        assert.equal(eventsA.length, 1);
        assert.equal(eventsA[0].eventType, "identity_ocr_front_internal");
        assert.equal(eventsA[0].status, "billable");
        assert.equal(eventsA[0].verificationSource, "perfect_flow_ocr");

        // Caso B: OCR interno incompleto -> respaldo transparente a Amazon AWS -> 2 BillingEvents con eventType distintos.
        internalMode = "incomplete";
        const opFallback = await runStandaloneIdentityOperation({
            clientId: "merchant-ocr-1",
            serviceId: "ine_ocr_front",
            idempotencyKey: "idem-fallback-" + randomUUID(),
            body: { websiteUsernameId: "user-1", consent: true, image: VALID_PNG }
        }, { env, resolve: policyResolver, providerDeps: { textractClient } });
        assert.equal(opFallback.status, "completed");
        assert.equal(opFallback.provider, "aws");
        assert.equal(opFallback.fallbackUsed, true);
        assert.equal(opFallback.billingEventType, "identity_ocr_front_aws");
        assert.equal(opFallback.result.ocrData.datos.curp, "LOPA900115MDFRZN09");
        assert.equal(awsCalls, 1, "Amazon entra exactamente una vez como respaldo ante fallo del OCR interno");

        const eventsB = await BillingEvent.find({ referenceId: opFallback.operationId }).lean();
        assert.equal(eventsB.length, 2, "Debe registrar trazabilidad separada: evento interno y evento Amazon");
        const evInternal = eventsB.find(e => e.eventType === "identity_ocr_front_internal");
        const evAws = eventsB.find(e => e.eventType === "identity_ocr_front_aws");
        assert.ok(evInternal, "Debe existir eventType identity_ocr_front_internal");
        assert.equal(evInternal.status, "fallback_triggered");
        assert.equal(evInternal.verificationSource, "perfect_flow_ocr");
        assert.equal(evInternal.providerStatus, "FALLBACK_TO_AWS");
        assert.ok(evAws, "Debe existir eventType identity_ocr_front_aws");
        assert.equal(evAws.status, "billable");
        assert.equal(evAws.verificationSource, "aws");
        assert.equal(evAws.providerStatus, "FINISHED");
    } finally {
        memory.restore();
        await new Promise(r => ocrServer.close(r));
    }
});

test("3. Reemplazo auditable post-OCR confiable (evento, fecha y hora), recalculo RFC y pase automatico del retiro", async () => {
    const models = Object.values(mongoose.models);
    const memory = installMemoryDatabase(models);
    const ocrApp = createInternalOcrApp({
        env: { PERFECT_FLOW_OCR_SECRET: OCR_SECRET },
        recognize: async () => {
            const line = (Text, Top, Left = 0.28, Confidence = 99) => ({
                Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.45, Height: 0.03 } }
            });
            return {
                engine: "paddleocr_onnx",
                lines: [
                    line("NOMBRE", 0.14),
                    line("BENITEZ", 0.18),
                    line("ISLAS", 0.22),
                    line("CARLOS ANTONIO", 0.26),
                    line("CURP BEIC900115HDFSLR04", 0.56),
                    line("FECHA DE NACIMIENTO 15/01/1990", 0.50),
                    line("VIGENCIA 2032", 0.72)
                ]
            };
        }
    });
    const ocrServer = ocrApp.listen(0, "127.0.0.1");
    await new Promise(r => ocrServer.once("listening", r));
    const ocrUrl = `http://127.0.0.1:${ocrServer.address().port}`;

    const envKeys = ["IDENTITY_SERVICE_EVIDENCE_KEY", "PERFECT_FLOW_OCR_URL", "PERFECT_FLOW_OCR_SECRET", "PLD_IDENTITY_ENABLED"];
    const prevEnv = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    process.env.IDENTITY_SERVICE_EVIDENCE_KEY = EVIDENCE_KEY;
    process.env.PERFECT_FLOW_OCR_URL = ocrUrl;
    process.env.PERFECT_FLOW_OCR_SECRET = OCR_SECRET;
    process.env.PLD_IDENTITY_ENABLED = "false";

    try {
        const clientId = "merchant-trusted-ocr";
        const websiteUsernameId = "player-trusted-1";
        const clabe = "721180100045293748";
        const initialRfc = generarRfc({
            nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-01-15"
        }).rfc;
        const expectedNewRfc = generarRfc({
            nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1990-01-15"
        }).rfc;

        const riskSettings = defaultRiskPolicy();
        riskSettings.withdrawalIdentityEnabled = true;
        riskSettings.withdrawalIdentityAutoReplaceFromOcr = true;
        riskSettings.withdrawalIdentityServices.ine_ocr_front = true;
        await MerchantRiskPolicy.create({ clientId, version: 1, settings: riskSettings, updatedBy: "test-admin" });

        const services = defaultStandaloneIdentityServices();
        services.ine_ocr_front = { enabled: true, primaryProvider: "perfect_flow_ocr", fallbackProvider: null, timeoutSeconds: 15 };
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "hash-trusted",
            actor: { userId: "admin", username: "admin", role: "admin" }, reason: "Habilitar OCR interno propio",
            changedAt: new Date()
        });

        const bankRow = await AccountVerification.create({
            clientId, websiteUsernameId, clabe,
            status: "review", source: "withdrawal",
            bankProvider: "verificamex", bankEvidenceConfirmed: true, bankDataMatchesClabe: true,
            expectedBeneficiaryName: "CARLOS ANTONIO BENITEZ ISAS",
            verifiedBeneficiaryName: "CARLOS ANTONIO BENITEZ ISLAS",
            taxId: expectedNewRfc
        });

        const profile = await WithdrawalProfile.create({
            clientId, websiteUsernameId,
            customerName: "CARLOS ANTONIO BENITEZ ISAS",
            kycName: "CARLOS ANTONIO BENITEZ ISAS",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-trusted-1",
            fiscalIdentity: {
                nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS",
                fechaNacimiento: "1990-01-15", rfc: initialRfc, rfcSource: "calculated", status: "generated"
            },
            accounts: [{
                clabe, beneficiaryName: "CARLOS ANTONIO BENITEZ ISLAS", taxId: expectedNewRfc,
                accountVerificationId: String(bankRow._id), source: "withdrawal",
                verificationStatus: "verified", canWithdraw: false, withdrawalBlocked: true, withdrawalBlockReason: "NAME_REVIEW"
            }]
        });

        const session = await WithdrawalSession.create({
            clientId, websiteUsernameId, sessionId: randomUUID(),
            customerName: "CARLOS ANTONIO BENITEZ ISAS",
            status: "pending", withdrawalAmount: 500, currency: "MXN",
            pendingNameReview: { verificationId: String(bankRow._id), clabe, requestedAt: new Date(), profileFingerprint: "fixture-fp" },
            expiresAt: new Date(Date.now() + 3600 * 1000)
        });

        const response = await submitWithdrawalIdentityDocument(
            session.toObject(),
            profile.toObject(),
            profile.accounts[0].toObject(),
            { side: "front", image: VALID_PNG, consent: true },
            { env: process.env, nameReviewOnly: true }
        );

        // El retiro pasa inmediatamente tras reemplazar el campo inconsistente y recalcular el RFC.
        assert.equal(response.status, "verified", JSON.stringify(response));
        assert.equal(response.ready, true);
        assert.equal(response.profileCorrected, true);
        assert.equal(response.correctionStatus, "applied");
        assert.equal(response.rfcRecalculado, expectedNewRfc);
        assert.ok(response.replacementAudit);
        assert.match(response.replacementAudit.replacedDate, /^\d{4}-\d{2}-\d{2}$/);
        assert.match(response.replacementAudit.replacedTime, /^\d{2}:\d{2}:\d{2}$/);
        // El cliente nunca se entera del proveedor/motor usado.
        assert.doesNotMatch(JSON.stringify(response), /perfect_flow_ocr|paddleocr|amazon|aws|textract|bedrock/i);

        // Verificar persistencia y auditoria exacta en WithdrawalProfile e IdentityCorrection.
        const updatedProfile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).lean();
        assert.equal(updatedProfile.customerName, "CARLOS ANTONIO BENITEZ ISLAS");
        assert.equal(updatedProfile.fiscalIdentity.apellidoMaterno, "ISLAS");
        assert.equal(updatedProfile.fiscalIdentity.rfc, expectedNewRfc);
        assert.equal(updatedProfile.lastIdentityReplacement.triggerEventType, "identity_ocr_front_internal");
        assert.equal(updatedProfile.lastIdentityReplacement.rfcAfter, expectedNewRfc);
        assert.match(updatedProfile.lastIdentityReplacement.replacedDate, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(updatedProfile.identityReplacementHistory.length, 1);
        assert.equal(updatedProfile.accounts[0].canWithdraw, true);
        assert.equal(updatedProfile.accounts[0].withdrawalBlocked, false);

        const correction = await IdentityCorrection.findOne({ clientId, websiteUsernameId }).lean();
        assert.equal(correction.status, "applied");
        assert.equal(correction.authorizationType, "trusted_ine_ocr");
        assert.equal(correction.replacementAudit.triggerEventType, "identity_ocr_front_internal");
        assert.equal(correction.replacementAudit.rfcBefore, initialRfc);
        assert.equal(correction.replacementAudit.rfcAfter, expectedNewRfc);
        assert.ok(correction.replacementAudit.replacedAtUtc);

        // Verificar que se registro el BillingEvent interno separado (y 0 eventos AWS).
        const billingRows = await BillingEvent.find({ clientId }).lean();
        assert.equal(billingRows.length, 1);
        assert.equal(billingRows[0].eventType, "identity_ocr_front_internal");
        assert.equal(billingRows[0].verificationSource, "perfect_flow_ocr");
    } finally {
        for (const k of envKeys) {
            if (prevEnv[k] === undefined) delete process.env[k];
            else process.env[k] = prevEnv[k];
        }
        memory.restore();
        await new Promise(r => ocrServer.close(r));
    }
});

test("4. OCR interno: zonas ROI no duplican ancla NOMBRE y rescatan campos faltantes por separado", async () => {
    const line = (Text, Top, Left = 0.28, Confidence = 99.4) => ({
        Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.42, Height: 0.03 } }
    });
    const out = await processInternalIneOcr({
        side: "front",
        image: VALID_PNG,
        recognize: async () => ({
            engine: "paddleocr_onnx_es_v6",
            lines: [
                line("NOMBRE", 0.14),
                line("LOPEZ", 0.18),
                line("PEREZ", 0.22),
                line("ANA MARIA", 0.26),
                line("CURP LOPA900115MDFRZN09", 0.56),
                line("FECHA DE NACIMIENTO 15/01/1990", 0.50)
            ],
            roiLines: {
                NOMBRE: [
                    line("NOMBRE", 0.14),
                    line("LOPEZ", 0.18),
                    line("PEREZ", 0.22),
                    line("ANA MARIA", 0.26)
                ],
                VIGENCIA: [
                    line("VIGENCIA", 0.70),
                    line("2032", 0.74)
                ]
            }
        })
    });
    assert.equal(out.complete, true);
    assert.equal(out.fields.nombres, "ANA MARIA");
    assert.equal(out.fields.primer_apellido, "LOPEZ");
    assert.equal(out.fields.segundo_apellido, "PEREZ");
    assert.equal(out.fields.curp, "LOPA900115MDFRZN09");
    assert.equal(out.fields.fecha_nacimiento, "1990-01-15");
    assert.equal(out.fields.vigencia, "2032");
    assert.equal(out.ocrData.validaciones.curpCheckDigit, true);
});

test("5. OCR interno parcial sin respaldo (o respaldo caido) conserva datos estructurados y manda a review sin 503", async () => {
    const models = Object.values(mongoose.models);
    const memory = installMemoryDatabase(models);
    const ocrApp = createInternalOcrApp({
        env: { PERFECT_FLOW_OCR_SECRET: OCR_SECRET },
        recognize: async () => {
            const line = (Text, Top, Left = 0.28, Confidence = 98.5) => ({
                Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.45, Height: 0.03 } }
            });
            return {
                engine: "paddleocr_onnx_es_v6",
                lines: [
                    line("NOMBRE", 0.14),
                    line("BENITEZ", 0.18),
                    line("ISLAS", 0.22),
                    line("CARLOS ANTONIO", 0.26),
                    line("CURP BEIC900115HDFSLR04", 0.56),
                    line("FECHA DE NACIMIENTO 15/01/1990", 0.50)
                    // Sin VIGENCIA -> lectura parcial
                ]
            };
        }
    });
    const ocrServer = ocrApp.listen(0, "127.0.0.1");
    await new Promise(r => ocrServer.once("listening", r));
    const ocrUrl = `http://127.0.0.1:${ocrServer.address().port}`;

    const envKeys = ["IDENTITY_SERVICE_EVIDENCE_KEY", "PERFECT_FLOW_OCR_URL", "PERFECT_FLOW_OCR_SECRET", "PLD_IDENTITY_ENABLED"];
    const prevEnv = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
    process.env.IDENTITY_SERVICE_EVIDENCE_KEY = EVIDENCE_KEY;
    process.env.PERFECT_FLOW_OCR_URL = ocrUrl;
    process.env.PERFECT_FLOW_OCR_SECRET = OCR_SECRET;
    process.env.PLD_IDENTITY_ENABLED = "false";

    try {
        // Caso A: sin proveedor de respaldo -> conserva lectura parcial en lugar de fallar 503.
        const opNoFallback = await runStandaloneIdentityOperation({
            clientId: "merchant-partial-1",
            serviceId: "ine_ocr_front",
            idempotencyKey: "idem-partial-nofb-" + randomUUID(),
            body: { websiteUsernameId: "user-partial-1", consent: true, image: VALID_PNG }
        }, {
            env: {
                IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
                PERFECT_FLOW_OCR_URL: ocrUrl,
                PERFECT_FLOW_OCR_SECRET: OCR_SECRET
            },
            resolve: async (_c, serviceId) => ({
                version: 1, serviceId, primaryProvider: "perfect_flow_ocr", fallbackProvider: null, timeoutSeconds: 15
            })
        });
        assert.equal(opNoFallback.status, "completed");
        assert.equal(opNoFallback.provider, "perfect_flow_ocr");
        assert.equal(opNoFallback.fallbackUsed, false);
        assert.equal(opNoFallback.result.incomplete, true);
        assert.equal(opNoFallback.result.fields.nombres, "CARLOS ANTONIO");
        assert.equal(opNoFallback.result.fields.primer_apellido, "BENITEZ");
        assert.equal(opNoFallback.result.fields.curp, "BEIC900115HDFSLR04");
        assert.equal(opNoFallback.result.ocrData.datos.nombres, "CARLOS ANTONIO");

        // Caso B: respaldo AWS configurado pero falla -> aun conserva los datos leidos por el motor interno.
        const opFailedFallback = await runStandaloneIdentityOperation({
            clientId: "merchant-partial-1",
            serviceId: "ine_ocr_front",
            idempotencyKey: "idem-partial-failfb-" + randomUUID(),
            body: { websiteUsernameId: "user-partial-1", consent: true, image: VALID_PNG }
        }, {
            env: {
                IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
                PERFECT_FLOW_OCR_URL: ocrUrl,
                PERFECT_FLOW_OCR_SECRET: OCR_SECRET,
                AWS_PROFILE: "synthetic-test",
                AWS_REGION: "us-east-2"
            },
            resolve: async (_c, serviceId) => ({
                version: 1, serviceId, primaryProvider: "perfect_flow_ocr", fallbackProvider: "aws", timeoutSeconds: 15
            }),
            providerDeps: {
                textractClient: {
                    async send() {
                        throw Object.assign(new Error("Synthetic AWS outage"), { name: "ServiceUnavailableException" });
                    }
                }
            }
        });
        assert.equal(opFailedFallback.status, "completed");
        assert.equal(opFailedFallback.provider, "perfect_flow_ocr");
        assert.equal(opFailedFallback.result.incomplete, true);
        assert.equal(opFailedFallback.result.fields.nombres, "CARLOS ANTONIO");

        // Caso C: flujo de retiro completo devuelve review con documentReadings + ocrData (nunca unavailable vacio ni auto-aprobacion).
        const clientId = "merchant-partial-wd";
        const websiteUsernameId = "player-partial-1";
        const clabe = "721180100045293748";
        const rfc = generarRfc({
            nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1990-01-15"
        }).rfc;

        const riskSettings = defaultRiskPolicy();
        riskSettings.withdrawalIdentityEnabled = true;
        riskSettings.withdrawalIdentityServices.ine_ocr_front = true;
        await MerchantRiskPolicy.create({ clientId, version: 1, settings: riskSettings, updatedBy: "test-admin" });

        const services = defaultStandaloneIdentityServices();
        services.ine_ocr_front = { enabled: true, primaryProvider: "perfect_flow_ocr", fallbackProvider: null, timeoutSeconds: 15 };
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "hash-partial-wd",
            actor: { userId: "admin", username: "admin", role: "admin" }, reason: "OCR interno sin respaldo",
            changedAt: new Date()
        });

        const bankRow = await AccountVerification.create({
            clientId, websiteUsernameId, clabe,
            status: "verified", source: "withdrawal",
            bankProvider: "verificamex", bankEvidenceConfirmed: true, bankDataMatchesClabe: true,
            expectedBeneficiaryName: "CARLOS ANTONIO BENITEZ ISLAS",
            verifiedBeneficiaryName: "CARLOS ANTONIO BENITEZ ISLAS",
            taxId: rfc
        });
        const profile = await WithdrawalProfile.create({
            clientId, websiteUsernameId,
            customerName: "CARLOS ANTONIO BENITEZ ISLAS",
            kycName: "CARLOS ANTONIO BENITEZ ISLAS",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-partial-1",
            fiscalIdentity: {
                nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS",
                fechaNacimiento: "1990-01-15", rfc, rfcSource: "calculated", status: "generated"
            },
            accounts: [{
                clabe, beneficiaryName: "CARLOS ANTONIO BENITEZ ISLAS", taxId: rfc,
                accountVerificationId: String(bankRow._id), source: "withdrawal",
                verificationStatus: "verified", canWithdraw: true, withdrawalBlocked: false
            }]
        });
        const session = await WithdrawalSession.create({
            clientId, websiteUsernameId, sessionId: randomUUID(),
            customerName: "CARLOS ANTONIO BENITEZ ISLAS",
            status: "pending", withdrawalAmount: 500, currency: "MXN",
            expiresAt: new Date(Date.now() + 3600 * 1000)
        });

        const response = await submitWithdrawalIdentityDocument(
            session.toObject(),
            profile.toObject(),
            profile.accounts[0].toObject(),
            { side: "front", image: VALID_PNG, consent: true },
            { env: process.env, includeDocumentReadings: true }
        );
        assert.equal(response.status, "review", JSON.stringify(response));
        assert.equal(response.ready, false);
        assert.equal(response.reviewReason, "DOCUMENT_EXPIRY_REVIEW");
        assert.equal(response.documentReadings?.status, "read_not_confirmed");
        assert.equal(response.documentReadings?.front?.nombres, "CARLOS ANTONIO");
        assert.equal(response.documentReadings?.front?.apellidoPaterno, "BENITEZ");
        assert.equal(response.documentReadings?.front?.apellidoMaterno, "ISLAS");
        assert.equal(response.documentReadings?.front?.fechaNacimiento, "1990-01-15");
        assert.equal(response.documentReadings?.front?.curp, "•••• LR04");
        assert.equal(response.documentReadings?.front?.vigencia, null);
        assert.equal(response.ocrData?.rfcRecalculado, rfc);
    } finally {
        for (const k of envKeys) {
            if (prevEnv[k] === undefined) delete process.env[k];
            else process.env[k] = prevEnv[k];
        }
        memory.restore();
        await new Promise(r => ocrServer.close(r));
    }
});
