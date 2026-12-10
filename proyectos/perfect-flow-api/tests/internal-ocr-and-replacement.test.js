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
import { defaultStandaloneIdentityServices, saveStandaloneIdentityPolicy } from "../src/services/standaloneIdentityPolicy.service.js";
import { readWithdrawalIdentityAvailability, requireWithdrawalIdentityAvailability } from "../src/services/risk/withdrawalIdentityPolicy.js";
import { generarRfc } from "../src/services/rfc.service.js";
import { submitWithdrawalIdentityDocument, requireWithdrawalIdentity } from "../src/services/withdrawalIdentity.service.js";
import DepositTransaction from "../src/models/DepositTransaction.js";
import ProcessorAuthorization from "../src/models/ProcessorAuthorization.js";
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

    // Sexo ICAO F en linea 2 y truncamiento determinista TD1 a 30 caracteres en linea 3.
    const mrzLongFemale = buildValidTd1Mrz({
        dob6: "900115",
        sex: "F",
        exp6: "321231",
        line3: "GUTIERREZ<HERNANDEZ<<MARIA<FER"
    });
    const curpAlphabet = "0123456789ABCDEFGHIJKLMNÑOPQRSTUVWXYZ";
    const baseLong = "GUHM900115MDFRZN0";
    let sumLong = 0;
    for (let i = 0; i < 17; i++) sumLong += curpAlphabet.indexOf(baseLong[i]) * (18 - i);
    const curpLong = baseLong + String((10 - (sumLong % 10)) % 10);
    const crossLongOk = crossValidateIneSides({
        front: {
            nombres: "MARIA FERNANDA", primer_apellido: "GUTIERREZ", segundo_apellido: "HERNANDEZ",
            curp: curpLong, fecha_nacimiento: "1990-01-15", vigencia: 2032
        },
        back: { mrzLines: mrzLongFemale }
    });
    assert.equal(crossLongOk.mrzCheckDigits, true);
    assert.equal(crossLongOk.cruceFrenteReverso, true);
    assert.equal(crossLongOk.passed, true);
    const crossLongWrong = crossValidateIneSides({
        front: {
            nombres: "MARIA LUISA", primer_apellido: "GUTIERREZ", segundo_apellido: "HERNANDEZ",
            curp: curpLong, fecha_nacimiento: "1990-01-15", vigencia: 2032
        },
        back: { mrzLines: mrzLongFemale }
    });
    assert.equal(crossLongWrong.passed, false);
    assert.ok(crossLongWrong.discrepancies.includes("front_back_name_mismatch"));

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
        riskSettings.withdrawalIdentityAutoReplaceFromOcr = false;
        riskSettings.withdrawalIdentityServices.ine_ocr_front = true;
        await MerchantRiskPolicy.create({ clientId, version: 1, settings: riskSettings, updatedBy: "test-admin" });

        const services = defaultStandaloneIdentityServices();
        services.ine_ocr_front = { enabled: true, primaryProvider: "perfect_flow_ocr", fallbackProvider: null, timeoutSeconds: 15 };
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, allowTrustedOcrAutoReplace: true, changeId: randomUUID(), payloadHash: "hash-trusted",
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

test("6. Reemplazo automatico post-OCR con deposito payment_processor (test) en review, accounts vacio y frente+reverso habilita retiro", async () => {
    const models = Object.values(mongoose.models);
    const memory = installMemoryDatabase(models);
    const mrzLines = buildValidTd1Mrz({
        cic9: "184920374",
        idTail: "1234567890123",
        dob6: "870827",
        sex: "H",
        exp6: "321231",
        line3: "BENITEZ<ISLAS<<MARIO<ALBERTO<<"
    });
    const curpAlphabet = "0123456789ABCDEFGHIJKLMNÑOPQRSTUVWXYZ";
    const curpBase17 = "BEIM870827HDFSLR0";
    let curpSum = 0;
    for (let i = 0; i < 17; i++) curpSum += curpAlphabet.indexOf(curpBase17[i]) * (18 - i);
    const validCurp = curpBase17 + String((10 - (curpSum % 10)) % 10);

    const ocrApp = createInternalOcrApp({
        env: { PERFECT_FLOW_OCR_SECRET: OCR_SECRET },
        recognize: async ({ side }) => {
            const line = (Text, Top, Left = 0.28, Confidence = 99.5) => ({
                Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.45, Height: 0.03 } }
            });
            if (side === "back") {
                return {
                    engine: "paddleocr_onnx_es_v6",
                    lines: [
                        line(mrzLines[0], 0.72),
                        line(mrzLines[1], 0.78),
                        line(mrzLines[2], 0.84)
                    ]
                };
            }
            return {
                engine: "paddleocr_onnx_es_v6",
                lines: [
                    line("NOMBRE", 0.14),
                    line("BENITEZ", 0.18),
                    line("ISLAS", 0.22),
                    line("MARIO ALBERTO", 0.26),
                    line(`CURP ${validCurp}`, 0.56),
                    line("FECHA DE NACIMIENTO 27/08/1987", 0.50),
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
        const clientId = "merchant-proc-autoreplace";
        const websiteUsernameId = "player-proc-1";
        const clabe = "014180140430065410";
        const txId = "spei-custom-" + randomUUID();
        const initialRfc = generarRfc({
            nombres: "MARIO ALBERTO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1987-08-27"
        }).rfc;
        const expectedNewRfc = generarRfc({
            nombres: "MARIO ALBERTO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1987-08-27"
        }).rfc;

        await ProcessorAuthorization.create({
            clientId, paymentProcessor: "test", status: "active",
            reason: "Autorizado en Enterprise para pruebas", updatedBy: "enterprise-admin"
        });

        const riskSettings = defaultRiskPolicy();
        riskSettings.withdrawalIdentityEnabled = true;
        // Backoffice conserva false; solo Enterprise gobierna el reemplazo automatico con OCR confiable.
        riskSettings.withdrawalIdentityAutoReplaceFromOcr = false;
        riskSettings.withdrawalIdentityServices.ine_ocr_front = true;
        riskSettings.withdrawalIdentityServices.ine_ocr_back = true;
        await MerchantRiskPolicy.create({ clientId, version: 1, settings: riskSettings, updatedBy: "test-admin" });

        const services = defaultStandaloneIdentityServices();
        services.ine_ocr_front = { enabled: true, primaryProvider: "perfect_flow_ocr", fallbackProvider: null, timeoutSeconds: 15 };
        services.ine_ocr_back = { enabled: true, primaryProvider: "perfect_flow_ocr", fallbackProvider: null, timeoutSeconds: 15 };
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, allowTrustedOcrAutoReplace: true, changeId: randomUUID(), payloadHash: "hash-proc-ar",
            actor: { userId: "admin", username: "admin", role: "admin" }, reason: "OCR interno frente+reverso",
            changedAt: new Date()
        });

        const bankRow = await AccountVerification.create({
            clientId, websiteUsernameId, clabe,
            transactionId: txId, paymentProcessor: "test",
            status: "review", source: "payment_processor", decisionSource: "automatic",
            expectedBeneficiaryName: "MARIO ALBERTO BENITEZ ISAS",
            reportedBeneficiaryName: "MARIO ALBERTO BENITEZ ISLAS",
            verifiedBeneficiaryName: "MARIO ALBERTO BENITEZ ISLAS",
            nameMatch: false, nameMatchScore: 93, nameMatchStatus: "review", nameMatchReason: "possible_spelling_difference",
            taxId: null
        });
        await DepositTransaction.create({
            clientId, websiteUsernameId, transactionId: txId,
            amount: 500, currency: "MXN", clabe,
            beneficiaryName: "MARIO ALBERTO BENITEZ ISLAS",
            customerName: "MARIO ALBERTO BENITEZ ISLAS",
            paymentProcessor: "test", confirmedData: true, evidenceTrust: "merchant_attested",
            bankVerificationId: bankRow._id,
            createdDate: "2026-12-07", createdTime: "09:31:39",
            updatedDate: "2026-12-07", updatedTime: "09:32:44"
        });
        const profile = await WithdrawalProfile.create({
            clientId, websiteUsernameId,
            customerName: "MARIO ALBERTO BENITEZ ISAS",
            kycName: "MARIO ALBERTO BENITEZ ISAS",
            webSiteKycStatus: "verified", kycProvider: "merchant_kyc", kycReferenceId: "KYC-verified-proc-1",
            fiscalIdentity: {
                nombres: "MARIO ALBERTO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS",
                fechaNacimiento: "1987-08-27", rfc: initialRfc, rfcSource: "calculated", status: "generated"
            },
            accounts: []
        });
        const session = await WithdrawalSession.create({
            clientId, websiteUsernameId, sessionId: randomUUID(),
            customerName: "MARIO ALBERTO BENITEZ ISAS",
            status: "pending", withdrawalAmount: 500, currency: "MXN",
            pendingNameReview: { verificationId: String(bankRow._id), clabe, requestedAt: new Date(), profileFingerprint: "fixture-fp" },
            expiresAt: new Date(Date.now() + 3600 * 1000)
        });
        const candidateAccount = {
            clabe, beneficiaryName: "MARIO ALBERTO BENITEZ ISLAS",
            bankName: null, taxId: null, accountVerificationId: String(bankRow._id)
        };

        // 1) Frente del INE: captura discrepancia menor corregible y pide el reverso con datos estructurados.
        const frontRes = await submitWithdrawalIdentityDocument(
            session.toObject(), profile.toObject(), candidateAccount,
            { side: "front", image: VALID_PNG, consent: true },
            { env: process.env, nameReviewOnly: true, includeDocumentReadings: true }
        );
        assert.equal(frontRes.status, "pending", JSON.stringify(frontRes));
        assert.equal(frontRes.nextStep, "document");
        assert.deepEqual(frontRes.pending, ["ine_ocr_back"]);
        assert.equal(frontRes.documentReadings?.front?.nombres, "MARIO ALBERTO");
        assert.equal(frontRes.documentReadings?.front?.apellidoMaterno, "ISLAS");

        // 2) Reverso del INE: valida MRZ + cruce frente/reverso, reemplaza ISAS->ISLAS, recalcula RFC y habilita la cuenta.
        const backRes = await submitWithdrawalIdentityDocument(
            session.toObject(), profile.toObject(), candidateAccount,
            { side: "back", image: VALID_PNG, consent: true },
            { env: process.env, nameReviewOnly: true, includeDocumentReadings: true }
        );
        assert.equal(backRes.status, "verified", JSON.stringify(backRes));
        assert.equal(backRes.ready, true);
        assert.equal(backRes.profileCorrected, true);
        assert.equal(backRes.correctionStatus, "applied");
        assert.equal(backRes.clabe, clabe);
        assert.equal(backRes.rfcRecalculado, expectedNewRfc);

        const updatedProfile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).lean();
        assert.equal(updatedProfile.customerName, "MARIO ALBERTO BENITEZ ISLAS");
        assert.equal(updatedProfile.fiscalIdentity.apellidoMaterno, "ISLAS");
        assert.equal(updatedProfile.fiscalIdentity.rfc, expectedNewRfc);
        assert.equal(updatedProfile.accounts.length, 1);
        assert.equal(updatedProfile.accounts[0].clabe, clabe);
        assert.equal(updatedProfile.accounts[0].canWithdraw, true);
        assert.equal(updatedProfile.accounts[0].verificationStatus, "verified");

        const updatedBank = await AccountVerification.findById(bankRow._id).lean();
        assert.equal(updatedBank.status, "verified");
        assert.equal(updatedBank.nameMatch, true);

        // 3) Al continuar select-account en la misma sesion, reutiliza la verificacion sin repetir OCR.
        const updatedSession = await WithdrawalSession.findOne({ sessionId: session.sessionId }).lean();
        const reused = await requireWithdrawalIdentity(updatedSession, updatedProfile, updatedProfile.accounts[0], null, { env: process.env });
        assert.equal(reused.ready, true);
        assert.equal(reused.status, "verified");
        assert.equal(reused.reused, true);
    } finally {
        for (const k of envKeys) {
            if (prevEnv[k] === undefined) delete process.env[k];
            else process.env[k] = prevEnv[k];
        }
        memory.restore();
        await new Promise(r => ocrServer.close(r));
    }
});

test("7. Gobernanza Enterprise: sin autorizacion en Enterprise no se puede activar ni ejecutar reemplazo automatico con OCR", async () => {
    const models = Object.values(mongoose.models);
    const memory = installMemoryDatabase(models);
    const ocrApp = createInternalOcrApp({
        env: { PERFECT_FLOW_OCR_SECRET: OCR_SECRET },
        recognize: async () => {
            const line = (Text, Top, Left = 0.28, Confidence = 99) => ({
                Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.45, Height: 0.03 } }
            });
            return {
                engine: "paddleocr_onnx_es_v6",
                lines: [
                    line("NOMBRE", 0.14), line("BENITEZ", 0.18), line("ISLAS", 0.22), line("CARLOS ANTONIO", 0.26),
                    line("CURP BEIC900115HDFSLR04", 0.56), line("FECHA DE NACIMIENTO 15/01/1990", 0.50), line("VIGENCIA 2032", 0.72)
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
        const clientId = "merchant-ent-gov";
        const actor = { userId: "ent-1", username: "ent-admin", role: "admin" };
        const baseServices = defaultStandaloneIdentityServices();

        // 1) Enterprise no permite autorizar reemplazo OCR si ine_ocr_front esta apagado.
        await assert.rejects(
            saveStandaloneIdentityPolicy(clientId, {
                expectedVersion: 0, changeId: randomUUID(), reason: "Intento sin OCR frontal",
                services: baseServices, allowTrustedOcrAutoReplace: true
            }, actor, {}, process.env),
            err => err.status === 400 && err.code === "INVALID_IDENTITY_SERVICE_POLICY"
        );

        // 2) Enterprise habilita OCR frontal pero SIN allowTrustedOcrAutoReplace -> Backoffice no puede activarlo.
        const enabledOcr = {
            ...baseServices,
            ine_ocr_front: { enabled: true, primaryProvider: "perfect_flow_ocr", fallbackProvider: null, timeoutSeconds: 15 }
        };
        await saveStandaloneIdentityPolicy(clientId, {
            expectedVersion: 0, changeId: randomUUID(), reason: "Habilitar solo OCR sin reemplazo automatico",
            services: enabledOcr, allowTrustedOcrAutoReplace: false
        }, actor, {}, process.env);

        const availOff = await readWithdrawalIdentityAvailability(clientId);
        assert.equal(availOff.ine_ocr_front.available, true);
        assert.equal(availOff.trusted_ocr_auto_replace.contracted, false);
        assert.equal(availOff.trusted_ocr_auto_replace.available, false);

        const wantedSettings = defaultRiskPolicy();
        wantedSettings.withdrawalIdentityEnabled = true;
        wantedSettings.withdrawalIdentityServices.ine_ocr_front = true;
        wantedSettings.withdrawalIdentityAutoReplaceFromOcr = true;
        // Guardar reglas en Backoffice nunca se bloquea; Enterprise es la unica fuente que activa o bloquea el reemplazo.
        await requireWithdrawalIdentityAvailability(clientId, wantedSettings);

        // 3) Aunque Backoffice tuviera guardado true antes de una revocacion en Enterprise, en runtime no reemplaza.
        await MerchantRiskPolicy.create({ clientId, version: 1, settings: wantedSettings, updatedBy: "bo-admin" });
        const clabe = "721180100045293748";
        const websiteUsernameId = "player-gov-1";
        const initialRfc = generarRfc({ nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-01-15" }).rfc;
        const expectedNewRfc = generarRfc({ nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1990-01-15" }).rfc;
        const bankRow = await AccountVerification.create({
            clientId, websiteUsernameId, clabe, status: "review", source: "withdrawal",
            bankProvider: "verificamex", bankEvidenceConfirmed: true, bankDataMatchesClabe: true,
            expectedBeneficiaryName: "CARLOS ANTONIO BENITEZ ISAS",
            verifiedBeneficiaryName: "CARLOS ANTONIO BENITEZ ISLAS", taxId: expectedNewRfc
        });
        const profile = await WithdrawalProfile.create({
            clientId, websiteUsernameId, customerName: "CARLOS ANTONIO BENITEZ ISAS", kycName: "CARLOS ANTONIO BENITEZ ISAS",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-gov-1",
            fiscalIdentity: { nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-01-15", rfc: initialRfc, rfcSource: "calculated", status: "generated" },
            accounts: [{ clabe, beneficiaryName: "CARLOS ANTONIO BENITEZ ISLAS", taxId: expectedNewRfc, accountVerificationId: String(bankRow._id), source: "withdrawal", verificationStatus: "verified", canWithdraw: false, withdrawalBlocked: true }]
        });
        const session = await WithdrawalSession.create({
            clientId, websiteUsernameId, sessionId: randomUUID(), customerName: "CARLOS ANTONIO BENITEZ ISAS",
            status: "pending", withdrawalAmount: 500, currency: "MXN",
            pendingNameReview: { verificationId: String(bankRow._id), clabe, requestedAt: new Date(), profileFingerprint: "fp-gov" },
            expiresAt: new Date(Date.now() + 3600 * 1000)
        });
        const blocked = await submitWithdrawalIdentityDocument(
            session.toObject(), profile.toObject(), profile.accounts[0].toObject(),
            { side: "front", image: VALID_PNG, consent: true },
            { env: process.env, nameReviewOnly: true }
        );
        assert.equal(blocked.status, "review");
        assert.equal(blocked.ready, false);
        assert.equal(blocked.reviewReason, "OFFICIAL_VALIDATION_REQUIRED");
        const unchanged = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).lean();
        assert.equal(unchanged.fiscalIdentity.apellidoMaterno, "ISAS");

        // 4) Al habilitarlo Enterprise (aunque Backoffice tenga false), se activa directamente en runtime sin segundo switch.
        await saveStandaloneIdentityPolicy(clientId, {
            expectedVersion: 1, changeId: randomUUID(), reason: "Enterprise autoriza reemplazo automatico OCR",
            services: enabledOcr, allowTrustedOcrAutoReplace: true
        }, actor, {}, process.env);
        const availOn = await readWithdrawalIdentityAvailability(clientId);
        assert.equal(availOn.trusted_ocr_auto_replace.contracted, true);
        assert.equal(availOn.trusted_ocr_auto_replace.available, true);
        await MerchantRiskPolicy.updateOne({ clientId }, { $set: { "settings.withdrawalIdentityAutoReplaceFromOcr": false } });
        const session2 = await WithdrawalSession.create({
            clientId, websiteUsernameId, sessionId: randomUUID(), customerName: "CARLOS ANTONIO BENITEZ ISAS",
            status: "pending", withdrawalAmount: 500, currency: "MXN",
            pendingNameReview: { verificationId: String(bankRow._id), clabe, requestedAt: new Date(), profileFingerprint: "fp-gov-2" },
            expiresAt: new Date(Date.now() + 3600 * 1000)
        });
        const approved = await submitWithdrawalIdentityDocument(
            session2.toObject(), profile.toObject(), profile.accounts[0].toObject(),
            { side: "front", image: VALID_PNG, consent: true },
            { env: process.env, nameReviewOnly: true }
        );
        assert.equal(approved.status, "verified", JSON.stringify(approved));
        assert.equal(approved.ready, true);
        assert.equal(approved.profileCorrected, true);
        assert.equal(approved.rfcRecalculado, expectedNewRfc);
    } finally {
        for (const k of envKeys) {
            if (prevEnv[k] === undefined) delete process.env[k];
            else process.env[k] = prevEnv[k];
        }
        memory.restore();
        await new Promise(r => ocrServer.close(r));
    }
});
