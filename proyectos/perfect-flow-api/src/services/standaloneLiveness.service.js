import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import StandaloneLivenessSession from "../models/StandaloneLivenessSession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import BillingEvent from "../models/BillingEvent.js";
import { resolveStandaloneIdentityService } from "./standaloneIdentityPolicy.service.js";
import { assertCommercialCapabilityEnabled } from "./merchantProductPolicy.service.js";
import { requestAwsLivenessCredentials, createAwsFaceLivenessSession, getAwsFaceLivenessResults } from "./awsIdentity.service.js";
import { evidenceKey, sealEvidence, openEvidence, validateEvidenceBytes } from "./pldEvidence.service.js";
import { buildRandomLivenessChallenge, executeInternalFaceLiveness } from "./internalFaceLiveness.service.js";
import { decodeStandaloneIdentityImage } from "./standaloneIdentityProvider.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { inTransaction } from "../utils/mongoTransaction.js";

const activeStatuses = ["prepared", "opening", "capturing", "confirming"];
const terminalProviderStatuses = ["SUCCEEDED", "FAILED"];
const supportedLivenessProviders = ["aws", "perfect_flow_liveness"];
const problem = (status, code, message) => Object.assign(new Error(message), { status, code });
const activeConflict = row => Object.assign(
    problem(409, "LIVENESS_SESSION_ACTIVE", "Ya existe una prueba de vida activa para este usuario."),
    {
        data: {
            sessionId: row.sessionId,
            status: row.status,
            expiresAt: row.expiresAt,
            captureExpiresAt: row.captureExpiresAt || null
        }
    }
);
const hash = value => createHash("sha256").update(value).digest("hex");
const context = (row, purpose) => JSON.stringify([row.clientId, row.websiteUsernameId, row.sessionId, purpose]);
const secrets = "+tokenHash +sealedToken +providerSessionId +challengeTokenHash";
const validSessionId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const validProviderSessionId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const sameToken = (row, token) => {
    if (!row || !/^[a-f0-9]{64}$/.test(row.tokenHash || "") || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return false;
    return timingSafeEqual(Buffer.from(row.tokenHash, "hex"), Buffer.from(hash(token), "hex"));
};
const sameChallengeToken = (row, token) => {
    if (!row || !/^[a-f0-9]{64}$/.test(row.challengeTokenHash || "") || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return false;
    return timingSafeEqual(Buffer.from(row.challengeTokenHash, "hex"), Buffer.from(hash(token), "hex"));
};
const unauthorized = () => problem(404, "LIVENESS_SESSION_NOT_FOUND", "No se encontró una sesión vigente.");

export const standaloneLivenessState = row => ({
    sessionId: row.sessionId,
    status: row.status,
    provider: row.provider,
    expiresAt: row.expiresAt,
    captureExpiresAt: row.captureExpiresAt || null,
    verified: row.status === "verified",
    evidenceCount: row.evidenceCount || 0,
    ...(row.billingEventType ? { billingEventType: row.billingEventType } : {})
});

export class StandaloneLivenessService {
    constructor({
        model = StandaloneLivenessSession, billing = BillingEvent,
        policy = resolveStandaloneIdentityService, credentials = requestAwsLivenessCredentials,
        createSession = createAwsFaceLivenessSession, getResult = getAwsFaceLivenessResults,
        verifyInternal = executeInternalFaceLiveness,
        buildChallenge = buildRandomLivenessChallenge,
        transaction = inTransaction, now = () => new Date(), env = process.env,
        productPolicyStore = undefined, profileStore = WithdrawalProfile
    } = {}) {
        Object.assign(this, {
            model, billing, policy, credentials, createSession, getResult,
            verifyInternal, buildChallenge, transaction, now, env, productPolicyStore, profileStore
        });
    }

    key() {
        return evidenceKey(this.env.IDENTITY_SERVICE_EVIDENCE_KEY || this.env.PLD_EVIDENCE_KEY);
    }

    async find(filter) {
        return this.model.findOne(filter).select(secrets).lean();
    }

    async expire(row) {
        if (!activeStatuses.includes(row.status)) return row;
        const now = this.now();
        const deadline = row.captureExpiresAt || row.expiresAt;
        if (row.status === "confirming" && row.lastQueryAt) {
            // No cerrar una consulta que aún puede devolver una respuesta definitiva.
            const queryDeadline = new Date(row.lastQueryAt).getTime() + (row.timeoutSeconds + 5) * 1000;
            if (queryDeadline > now.getTime()) return row;
            if (new Date(deadline) > now) {
                const recovered = await this.model.findOneAndUpdate({ sessionId: row.sessionId, status: "confirming", lastQueryAt: row.lastQueryAt }, {
                    $set: { status: "capturing" }
                }, { new: true }).select(secrets).lean();
                return recovered || this.find({ sessionId: row.sessionId });
            }
        }
        if (new Date(deadline) > now) return row;
        const status = row.providerAttemptedAt ? "reconciliation" : "expired";
        const updated = await this.model.findOneAndUpdate({ sessionId: row.sessionId, status: row.status }, {
            $set: { status }, $unset: { activeKey: "" }
        }, { new: true }).select(secrets).lean();
        return updated || this.find({ sessionId: row.sessionId });
    }

    async create({ clientId, body, idempotencyKey, baseUrl, sessionReference = null, billingMode = "per_service" }) {
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 ||
            typeof body.websiteUsernameId !== "string" || !body.websiteUsernameId.trim() || body.websiteUsernameId.length > 128)
            throw problem(400, "LIVENESS_INVALID_BODY", "Envía únicamente websiteUsernameId.");
        if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_.:-]{8,120}$/.test(idempotencyKey))
            throw problem(400, "IDEMPOTENCY_KEY_REQUIRED", "Envía Idempotency-Key válido.");
        const websiteUsernameId = body.websiteUsernameId.trim();
        const requestHash = hash(websiteUsernameId);
        const replay = async row => {
            if (row.requestHash !== requestHash) throw problem(409, "IDEMPOTENCY_CONFLICT", "La clave ya pertenece a otra solicitud.");
            row = await this.expire(row);
            return this.merchantResponse(row, baseUrl);
        };
        const existing = await this.find({ clientId, idempotencyKey });
        if (existing) return replay(existing);
        await assertCommercialCapabilityEnabled(clientId, { serviceId: "face_liveness" }, { store: this.productPolicyStore });
        const policy = await this.policy(clientId, "face_liveness", this.env);
        if (!supportedLivenessProviders.includes(policy.primaryProvider)) {
            throw problem(503, "LIVENESS_PROVIDER_UNAVAILABLE", "No hay un proveedor independiente disponible.");
        }
        const key = this.key();
        const activeKey = hash(websiteUsernameId);
        const previous = await this.find({ clientId, activeKey });
        const activePrevious = previous ? await this.expire(previous) : null;
        if (activePrevious && activeStatuses.includes(activePrevious.status))
            throw activeConflict(activePrevious);
        // Una ventana por usuario evita que una misma persona abra sesiones costosas indefinidamente.
        // Los borradores cancelados antes de abrir cámara no agotan el límite de capturas por hora.
        const now = this.now();
        const hourAgo = new Date(now.getTime() - 3600000);
        if (await this.model.countDocuments({
            clientId,
            websiteUsernameId,
            createdAt: { $gte: hourAgo },
            $or: [
                { status: { $ne: "cancelled" } },
                { providerAttemptedAt: { $exists: true, $ne: null } }
            ]
        }) >= 5)
            throw problem(429, "LIVENESS_LIMIT_REACHED", "Se alcanzó el límite de sesiones para este usuario.");
        if (await this.model.countDocuments({ clientId, websiteUsernameId, createdAt: { $gte: hourAgo } }) >= 20)
            throw problem(429, "LIVENESS_LIMIT_REACHED", "Se alcanzó el límite de sesiones para este usuario.");
        const token = randomBytes(32).toString("hex");
        let profileIdentityVersion = null;
        if (this.profileStore?.findOne) {
            try {
                const profile = await this.profileStore.findOne({ clientId, websiteUsernameId }).select("identityVersion").lean();
                if (profile) profileIdentityVersion = Number(profile.identityVersion || 0);
            } catch {
                profileIdentityVersion = null;
            }
        }
        const row = { clientId, websiteUsernameId, sessionId: randomUUID(), idempotencyKey, requestHash, activeKey,
            policyVersion: policy.version, timeoutSeconds: policy.timeoutSeconds, provider: policy.primaryProvider,
            status: "prepared", tokenHash: hash(token), expiresAt: new Date(now.getTime() + 600000),
            sessionReference: typeof sessionReference === "string" && sessionReference.trim() ? sessionReference.trim().slice(0, 140) : null,
            billingMode: billingMode === "package_step" ? "package_step" : "per_service",
            profileIdentityVersion,
            profileSnapshotAt: now };
        row.sealedToken = sealEvidence(Buffer.from(token), context(row, "portal"), key).toString("base64");
        try {
            await this.model.create(row);
            return this.merchantResponse(row, baseUrl, token);
        } catch (error) {
            if (error.code !== 11000) throw error;
            const winner = await this.find({ clientId, idempotencyKey });
            if (winner) return replay(winner);
            const activeWinner = await this.find({ clientId, activeKey });
            const resolvedActive = activeWinner ? await this.expire(activeWinner) : null;
            if (resolvedActive && activeStatuses.includes(resolvedActive.status)) {
                throw activeConflict(resolvedActive);
            }
            throw problem(409, "LIVENESS_SESSION_ACTIVE", "Ya existe una prueba de vida activa para este usuario.");
        }
    }

    merchantResponse(row, baseUrl, token) {
        const data = { ...standaloneLivenessState(row), websiteUsernameId: row.websiteUsernameId };
        if (row.status === "prepared" && new Date(row.expiresAt) > this.now()) {
            const secret = token || openEvidence(Buffer.from(row.sealedToken, "base64"), context(row, "portal"), this.key()).toString("utf8");
            data.portalUrl = baseUrl + "/identity-liveness/" + row.sessionId + "#token=" + secret;
        } else data.portalUrl = null;
        return data;
    }

    async portalUrlForSession(clientId, id, baseUrl = "") {
        if (!validSessionId(id)) return null;
        const row = await this.find({ clientId, sessionId: id });
        if (!row) return null;
        const current = await this.expire(row);
        if (!activeStatuses.includes(current.status) || !current.sealedToken) return null;
        if (new Date(current.expiresAt) <= this.now()) return null;
        try {
            const secret = openEvidence(Buffer.from(current.sealedToken, "base64"), context(current, "portal"), this.key()).toString("utf8");
            return `${String(baseUrl || "").replace(/\/+$/, "")}/identity-liveness/${current.sessionId}#token=${secret}`;
        } catch {
            return null;
        }
    }

    async status(clientId, id) {
        const row = validSessionId(id) && await this.find({ clientId, sessionId: id });
        if (!row) throw unauthorized();
        return { ...await this.confirm(await this.expire(row)), websiteUsernameId: row.websiteUsernameId };
    }

    /** Cancela un borrador prepared sin captura iniciada y libera activeKey; conserva capturas en curso. */
    async close(clientId, id, { websiteUsernameId = null } = {}) {
        const row = validSessionId(id) && await this.find({ clientId, sessionId: id });
        if (!row) throw unauthorized();
        if (typeof websiteUsernameId === "string" && websiteUsernameId.trim() && row.websiteUsernameId !== websiteUsernameId.trim()) {
            throw unauthorized();
        }
        const current = await this.expire(row);
        if (current.status === "prepared") {
            const cancelled = await this.model.findOneAndUpdate(
                { clientId, sessionId: id, status: "prepared" },
                { $set: { status: "cancelled" }, $unset: { activeKey: "" } },
                { new: true }
            ).select(secrets).lean();
            if (cancelled) {
                return { ...standaloneLivenessState(cancelled), websiteUsernameId: cancelled.websiteUsernameId, closed: true };
            }
            const latest = await this.find({ clientId, sessionId: id });
            const resolved = latest ? await this.expire(latest) : current;
            return {
                ...standaloneLivenessState(resolved),
                websiteUsernameId: resolved.websiteUsernameId,
                closed: !activeStatuses.includes(resolved.status)
            };
        }
        return {
            ...standaloneLivenessState(current),
            websiteUsernameId: current.websiteUsernameId,
            closed: !activeStatuses.includes(current.status)
        };
    }

    async authorize(id, token) {
        if (!validSessionId(id)) throw unauthorized();
        const row = await this.find({ sessionId: id });
        if (!sameToken(row, token) || new Date(row.expiresAt) <= this.now() ||
            (this.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID && row.clientId !== this.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID))
            throw unauthorized();
        return this.expire(row);
    }

    async state(id, token, { baseUrl = null } = {}) {
        const state = standaloneLivenessState(await this.authorize(id, token));
        return baseUrl ? { ...state, mobileOrigin: baseUrl } : state;
    }

    async start(id, token, body) {
        if (!body || Array.isArray(body) || typeof body !== "object" || Object.keys(body).length !== 1 || body.consent !== true)
            throw problem(400, "LIVENESS_CONSENT_REQUIRED", "Confirma tu consentimiento para la captura biométrica.");
        const row = await this.authorize(id, token);
        if (row.status !== "prepared") throw problem(409, "LIVENESS_ALREADY_STARTED", "Consulta el estado de la sesión existente.");
        const policy = await this.policy(row.clientId, "face_liveness", this.env);
        if (!supportedLivenessProviders.includes(policy.primaryProvider)) {
            throw problem(503, "LIVENESS_PROVIDER_UNAVAILABLE", "El servicio independiente no está habilitado.");
        }
        const effectiveProvider = row.provider === "perfect_flow_liveness"
            ? (policy.primaryProvider === "perfect_flow_liveness" || policy.fallbackProvider === "perfect_flow_liveness" ? "perfect_flow_liveness" : null)
            : (policy.primaryProvider === "aws" ? "aws" : null);
        if (!effectiveProvider) {
            throw problem(503, "LIVENESS_PROVIDER_UNAVAILABLE", "El servicio independiente no está habilitado.");
        }
        const now = this.now();
        const claimed = await this.model.findOneAndUpdate({ sessionId: id, status: "prepared", expiresAt: { $gt: now } }, {
            $set: { status: "opening", consentAt: now, consentVersion: "standalone-liveness-v1", policyVersion: policy.version, timeoutSeconds: policy.timeoutSeconds }
        }, { new: true }).lean();
        if (!claimed) throw problem(409, "LIVENESS_ALREADY_STARTED", "Consulta el estado de la sesión existente.");
        if (effectiveProvider === "perfect_flow_liveness") {
            const challenge = this.buildChallenge();
            const challengeToken = randomBytes(32).toString("hex");
            const captureExpiresAt = new Date(Math.min(new Date(row.expiresAt).getTime(), now.getTime() + 180000));
            const saved = await this.model.findOneAndUpdate({ sessionId: id, status: "opening", expiresAt: { $gt: this.now() } }, {
                $set: {
                    status: "capturing",
                    provider: "perfect_flow_liveness",
                    providerAttemptedAt: now,
                    captureExpiresAt,
                    challengeSteps: challenge.stepIds,
                    challengeTokenHash: hash(challengeToken)
                }
            }, { new: true }).lean();
            if (!saved) {
                await this.model.updateOne({ sessionId: id, status: "opening" }, { $set: { status: "cancelled" }, $unset: { activeKey: "" } });
                throw problem(503, "LIVENESS_CAPTURE_UNAVAILABLE", "No se confirmó la captura.");
            }
            return {
                ...standaloneLivenessState(saved),
                internalLiveness: {
                    sessionId: saved.sessionId,
                    expiresAt: captureExpiresAt,
                    challengeToken,
                    steps: challenge.steps
                }
            };
        }
        const region = this.env.AWS_REKOGNITION_LIVENESS_REGION?.trim();
        try {
            const temporary = await this.credentials({ sessionId: id, region, timeoutSeconds: policy.timeoutSeconds });
            const attemptedAt = this.now();
            // Antes de transmitir la creación, deja constancia para no repetir un resultado ambiguo.
            const recorded = await this.model.updateOne({ sessionId: id, status: "opening", expiresAt: { $gt: attemptedAt } }, {
                $set: { providerAttemptedAt: attemptedAt, region }
            });
            if (!recorded.matchedCount) throw problem(409, "LIVENESS_EXPIRED", "La sesión ya no está vigente.");
            const capture = await this.createSession({ clientRequestToken: id, timeoutSeconds: policy.timeoutSeconds, auditImagesLimit: 4 });
            const captureExpiresAt = new Date(Math.min(new Date(row.expiresAt).getTime(), attemptedAt.getTime() + 180000));
            if (!validProviderSessionId(capture?.livenessSessionId) || capture.region !== region ||
                !["accessKeyId", "secretAccessKey", "sessionToken"].every(field => typeof temporary?.[field] === "string" && temporary[field]) ||
                !Number.isFinite(Date.parse(temporary.expiration)) || new Date(temporary.expiration) <= captureExpiresAt || captureExpiresAt <= this.now())
                throw problem(503, "LIVENESS_CAPTURE_UNAVAILABLE", "El proveedor no confirmó la captura.");
            const saved = await this.model.findOneAndUpdate({ sessionId: id, status: "opening", expiresAt: { $gt: this.now() } }, {
                $set: { status: "capturing", providerSessionId: capture.livenessSessionId, captureExpiresAt }
            }, { new: true }).lean();
            if (!saved) throw problem(503, "LIVENESS_CAPTURE_UNAVAILABLE", "No se confirmó la captura.");
            return { ...standaloneLivenessState(saved), awsLiveness: { sessionId: capture.livenessSessionId, region, expiresAt: captureExpiresAt },
                credentials: temporary };
        } catch {
            // Un resultado de red incierto no habilita otro proveedor ni un segundo POST de creación.
            const latest = await this.find({ sessionId: id });
            await this.model.updateOne({ sessionId: id, status: "opening" }, {
                $set: { status: latest?.providerAttemptedAt ? "reconciliation" : "cancelled" }, $unset: { activeKey: "" }
            });
            throw problem(503, "LIVENESS_CAPTURE_UNAVAILABLE", "No fue posible confirmar la captura. Consulta el estado antes de repetirla.");
        }
    }

    evidence(row, result) {
        const images = [result.referenceImageBytes, ...(result.auditImages || [])].filter(Boolean);
        if (images.length > 5 || images.reduce((sum, bytes) => sum + (Buffer.isBuffer(bytes) ? bytes.length : 0), 0) > 8 * 1024 * 1024)
            throw new Error("Evidencia fuera del tamaño permitido.");
        for (const bytes of images) validateEvidenceBytes({
            mime_type: bytes[0] === 255 ? "image/jpeg" : "image/png", size: bytes.length
        }, bytes);
        if (result.passed && !result.referenceImageBytes) throw new Error("Falta evidencia de referencia.");
        const payload = { confidence: result.confidence, referenceImage: result.referenceImageBytes?.toString("base64") || null,
            auditImages: (result.auditImages || []).map(bytes => bytes.toString("base64")) };
        return { evidenceCount: images.length, sealedEvidence: sealEvidence(Buffer.from(JSON.stringify(payload)), context(row, "capture"), this.key()).toString("base64") };
    }

    async result(id, token, body) {
        const row = await this.authorize(id, token);
        if (row.provider === "perfect_flow_liveness") {
            if (!body || Array.isArray(body) || typeof body !== "object") {
                throw problem(400, "LIVENESS_INVALID_BODY", "Envía una solicitud válida para la prueba de vida.");
            }
            if (Object.keys(body).length === 0) return standaloneLivenessState(row);
            return this.submitInternal(row, body);
        }
        if (!body || Array.isArray(body) || typeof body !== "object" || Object.keys(body).length !== 0) {
            throw problem(400, "LIVENESS_INVALID_BODY", "El resultado se consulta sin datos de verificación.");
        }
        return this.confirm(row);
    }

    async submitForClient(clientId, id, body) {
        const row = validSessionId(id) && await this.find({ clientId, sessionId: id });
        if (!row) throw unauthorized();
        const current = await this.expire(row);
        if (current.provider !== "perfect_flow_liveness") {
            throw problem(400, "LIVENESS_INVALID_BODY", "El resultado se consulta sin datos de verificación.");
        }
        const state = await this.submitInternal(current, body);
        return { ...state, websiteUsernameId: row.websiteUsernameId };
    }

    async submitInternal(row, body) {
        const id = row.sessionId;
        if (row.status !== "capturing") return standaloneLivenessState(row);
        const allowedKeys = ["challengeToken", "frames", "mirrored"];
        if (!body || Array.isArray(body) || typeof body !== "object" ||
            Object.keys(body).some(k => !allowedKeys.includes(k)) ||
            !sameChallengeToken(row, body.challengeToken) ||
            !Array.isArray(body.frames) ||
            !Array.isArray(row.challengeSteps) ||
            body.frames.length !== row.challengeSteps.length) {
            throw problem(400, "LIVENESS_INVALID_CHALLENGE_PAYLOAD", "Los fotogramas del reto de prueba de vida no son válidos.");
        }
        const decodedFrames = body.frames.map((item, idx) => {
            const decoded = decodeStandaloneIdentityImage(item);
            return {
                step: typeof item?.step === "string" ? item.step : row.challengeSteps[idx],
                mimeType: decoded.mimeType,
                bytes: decoded.bytes,
                ...(typeof item?.capturedAt === "string" ? { capturedAt: item.capturedAt } : {})
            };
        });
        const now = this.now();
        const claimed = await this.model.findOneAndUpdate({
            sessionId: id, status: "capturing", captureExpiresAt: { $gt: now }
        }, {
            $set: { status: "confirming", lastQueryAt: now }
        }, { new: true }).select(secrets).lean();
        if (!claimed) return standaloneLivenessState(await this.expire(await this.find({ sessionId: id })));
        let result;
        try {
            result = await this.verifyInternal({
                challengeSteps: claimed.challengeSteps,
                frames: decodedFrames,
                mirrored: body.mirrored === true,
                timeoutSeconds: claimed.timeoutSeconds
            }, { env: this.env });
        } catch {
            await this.model.updateOne({ sessionId: id, status: "confirming", lastQueryAt: now }, { $set: { status: "capturing" } });
            throw problem(503, "LIVENESS_RESULT_UNAVAILABLE", "No se pudo consultar el resultado. Consulta el estado de la misma sesión.");
        }
        const observedAt = this.now();
        const passed = result.status === "SUCCEEDED" && result.passed === true &&
            Number.isFinite(result.confidence) && result.confidence >= 80 && result.confidence <= 100;
        let status = passed ? "verified" : "rejected";
        let evidence = {};
        try { evidence = this.evidence(claimed, { ...result, passed }); }
        catch { status = "review"; }
        const billingEventType = "identity_face_liveness_internal";
        const { date, time } = getDateTimeParts(observedAt);
        try {
            await this.transaction(async mongoSession => {
                const updated = await this.model.updateOne({ sessionId: id, status: "confirming", lastQueryAt: now }, {
                    $set: {
                        status,
                        providerStatus: result.status,
                        billingEventType,
                        resultObservedAt: observedAt,
                        billingRecordedAt: observedAt,
                        ...evidence
                    },
                    $unset: { activeKey: "", challengeTokenHash: "" }
                }, { session: mongoSession });
                if (!updated.matchedCount) return;
                if (claimed.billingMode !== "package_step") {
                    await this.billing.updateOne({ clientId: row.clientId, eventType: billingEventType, referenceId: id }, {
                        $setOnInsert: {
                            clientId: row.clientId,
                            websiteUsernameId: row.websiteUsernameId,
                            eventType: billingEventType,
                            referenceType: "standalone_identity_session",
                            referenceId: id,
                            billingKey: billingEventType + ":" + id,
                            quantity: 1,
                            status: "billable",
                            verificationSource: "perfect_flow_liveness",
                            providerStatus: result.status,
                            providerExecution: {
                                providerMode: "standalone",
                                fallbackUsed: false,
                                policyVersion: row.policyVersion,
                                ...(claimed.sessionReference ? { sessionReference: claimed.sessionReference } : {}),
                                steps: [{
                                    provider: "perfect_flow_liveness",
                                    service: "face_liveness",
                                    engine: "perfect_flow_liveness",
                                    attemptRole: "primary",
                                    status: result.status === "SUCCEEDED" ? "accepted" : "failed",
                                    quantity: 1,
                                    occurredAt: observedAt
                                }]
                            },
                            date,
                            time,
                            createdDate: date,
                            createdTime: time
                        }
                    }, { upsert: true, session: mongoSession });
                }
            });
        } catch (error) {
            await this.model.updateOne({ sessionId: id, status: "confirming", lastQueryAt: now }, { $set: { status: "capturing" } });
            throw error;
        }
        return standaloneLivenessState(await this.find({ sessionId: id }));
    }

    async confirm(row) {
        const id = row.sessionId;
        if (row.status !== "capturing" || row.provider === "perfect_flow_liveness") return standaloneLivenessState(row);
        const now = this.now();
        const claimed = await this.model.findOneAndUpdate({ sessionId: id, status: "capturing", captureExpiresAt: { $gt: now },
            $or: [{ lastQueryAt: { $exists: false } }, { lastQueryAt: { $lte: new Date(now.getTime() - 3000) } }] }, {
            $set: { status: "confirming", lastQueryAt: now }
        }, { new: true }).select(secrets).lean();
        if (!claimed) return standaloneLivenessState(await this.expire(await this.find({ sessionId: id })));
        let result;
        try {
            result = await this.getResult({ livenessSessionId: claimed.providerSessionId, region: claimed.region, timeoutSeconds: claimed.timeoutSeconds });
        } catch {
            await this.model.updateOne({ sessionId: id, status: "confirming", lastQueryAt: now }, { $set: { status: "capturing" } });
            throw problem(503, "LIVENESS_RESULT_UNAVAILABLE", "No se pudo consultar el resultado. Consulta el estado de la misma sesión.");
        }
        if (!terminalProviderStatuses.includes(result?.status)) {
            const terminal = !["CREATED", "IN_PROGRESS"].includes(result?.status);
            const providerStatus = ["CREATED", "IN_PROGRESS", "EXPIRED"].includes(result?.status) ? result.status : "INVALID_RESPONSE";
            const update = terminal ? { $set: { status: "reconciliation", providerStatus }, $unset: { activeKey: "" } } :
                { $set: { status: "capturing", providerStatus } };
            await this.model.updateOne({ sessionId: id, status: "confirming", lastQueryAt: now }, update);
            return standaloneLivenessState(await this.find({ sessionId: id }));
        }
        const observedAt = this.now();
        const passed = result.status === "SUCCEEDED" && result.passed === true &&
            Number.isFinite(result.confidence) && result.confidence >= 80 && result.confidence <= 100;
        let status = passed ? "verified" : result.status === "SUCCEEDED" && (!Number.isFinite(result.confidence) || result.confidence < 0 || result.confidence > 100) ? "review" : "rejected";
        let evidence = {};
        try { evidence = this.evidence(claimed, { ...result, passed }); }
        catch { status = "review"; }
        // La decisión evaluada por AWS y el evento comercial se confirman en una sola transacción.
        // La llamada externa no se repite dentro de la transacción.
        const { date, time } = getDateTimeParts(observedAt);
        try {
            await this.transaction(async mongoSession => {
            const updated = await this.model.updateOne({ sessionId: id, status: "confirming", lastQueryAt: now }, {
                $set: { status, providerStatus: result.status, resultObservedAt: observedAt, billingRecordedAt: observedAt, ...evidence },
                $unset: { activeKey: "" }
            }, { session: mongoSession });
            if (!updated.matchedCount) return;
            if (claimed.billingMode !== "package_step") {
                await this.billing.updateOne({ clientId: row.clientId, eventType: "identity_face_liveness", referenceId: id }, {
                    $setOnInsert: { clientId: row.clientId, websiteUsernameId: row.websiteUsernameId,
                        eventType: "identity_face_liveness", referenceType: "standalone_identity_session", referenceId: id,
                        billingKey: "identity_face_liveness:" + id, quantity: 1, status: "billable", providerStatus: result.status,
                        providerExecution: { providerMode: "standalone", fallbackUsed: false, policyVersion: row.policyVersion,
                            ...(claimed.sessionReference ? { sessionReference: claimed.sessionReference } : {}),
                            steps: [{ provider: "aws", service: "face_liveness", status: result.status === "SUCCEEDED" ? "accepted" : "failed",
                                quantity: 1, occurredAt: observedAt }] },
                        date, time, createdDate: date, createdTime: time }
                }, { upsert: true, session: mongoSession });
            }
        });
        } catch (error) {
            // Una consulta de resultados no crea otra captura; si falla la persistencia, se puede volver a consultar la misma referencia.
            await this.model.updateOne({ sessionId: id, status: "confirming", lastQueryAt: now }, { $set: { status: "capturing" } });
            throw error;
        }
        return standaloneLivenessState(await this.find({ sessionId: id }));
    }
}
