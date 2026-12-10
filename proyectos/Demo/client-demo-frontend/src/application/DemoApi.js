/**
 * Consultas del cajero al backend del comercio.
 *
 * Cada operación conserva aquí su URL, body, validaciones y manejo de errores.
 * Los importes, la autorización bancaria y la idempotencia se deciden en el servidor.
 */
export default class DemoApi {
    constructor({ CLIENT_API_URL, WEBSITE_USERNAME_ID, getSafeExternalUrl, request = (...args) => fetch(...args) }) {
        this.request = request;
        this.CLIENT_API_URL = CLIENT_API_URL;
        this.WEBSITE_USERNAME_ID = WEBSITE_USERNAME_ID;
        this.getSafeExternalUrl = getSafeExternalUrl;

    }

    setDemoConfig(config) {
        this.scenarioId = config.scenarioId;
        this.sessionContext = config.sessionContext;
        this.WEBSITE_USERNAME_ID = config.websiteUsernameId || "";
    }

    /** Cada solicitud queda asociada al escenario confirmado por el servidor. */
    demoHeaders = (headers = {}, context = this.sessionContext) => ({
        ...headers,
        ...(this.scenarioId ? { "X-Demo-Scenario": this.scenarioId } : {}),
        ...(context ? { "X-Demo-Context": context } : {}),
    });

    async registerProfileEvidence() {
        const response = await this.request(this.CLIENT_API_URL + "/client-api/profile/register", {
            method: "POST", cache: "no-store", headers: this.demoHeaders({ "Content-Type": "application/json" }),
            body: "{}", signal: AbortSignal.timeout(12000)
        });
        return response.ok;
    }
    /** Permite consultar otro escenario sin enviar el contexto del escenario anterior. */
    async getDemoConfig(scenarioId = this.scenarioId) {
        const response = await this.request(this.CLIENT_API_URL + "/client-api/demo/config", {
            cache: "no-store",
            headers: scenarioId ? { "X-Demo-Scenario": scenarioId } : {},
            signal: AbortSignal.timeout(12000),
        });
        const data = await response.json();
        if (!response.ok || data.success === false || !data.sessionContext) {
            throw new Error(data.message || "No se pudo confirmar el cliente activo.");
        }
        return data;
    }

    /** El servidor valida y aplica los datos capturados al escenario activo. */
    async saveDemoConfig(values) {
        const response = await this.request(this.CLIENT_API_URL + "/client-api/demo/config", {
            method: "POST",
            cache: "no-store",
            headers: this.demoHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify(values),
            signal: AbortSignal.timeout(12000),
        });
        const data = await response.json();
        if (!response.ok || data?.success !== true || !data.sessionContext) {
            throw new Error(data?.message || "No se pudieron aplicar los datos del laboratorio.");
        }
        return data;
    }

    /** Envía los campos de identidad capturados junto con la confirmación de verificación. */
    async completeKycSimulation(signal, identity) {
        const response = await this.request(this.CLIENT_API_URL + "/client-api/kyc/simulation/complete", {
            method: "POST",
            headers: this.demoHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ ...identity, simulationConfirmed: true }),
            signal,
        });
        const data = await response.json();
        if (!response.ok || data?.success === false) {
            throw new Error(data?.message || "PerfectFlow no confirmó la verificación.");
        }
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            throw new Error("PerfectFlow no devolvió el resultado de la verificación.");
        }
        return data;
    }

    /** Consulta ilustrativa del cajero: no inicia depósitos ni validaciones reales. */
    async previewDeposit(amount) {
        const response = await this.request(this.CLIENT_API_URL + "/client-api/demo-lab/deposit/preview", {
            method: "POST", cache: "no-store",
            headers: this.demoHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ amount }), signal: AbortSignal.timeout(12000)
        });
        const data = await response.json();
        if (!response.ok || data?.success !== true || data.preview !== true ||
            data.depositRecorded !== false || data.bankVerified !== false || data.canWithdraw !== false) {
            throw new Error(data?.message || "No se pudo consultar el ejemplo.");
        }
        return data;
    }

    /** Consentimiento vigente y sesión real; nunca declara KYC aprobado desde el navegador. */
    async realKycRequest(path, { body, intent, signal } = {}) {
        const timeout = AbortSignal.timeout(95000);
        const response = await this.request(this.CLIENT_API_URL + "/client-api/kyc/real/" + path, {
            method: body === undefined ? "GET" : "POST",
            cache: "no-store",
            headers: this.demoHeaders({ "Content-Type": "application/json", ...(intent ? { "Idempotency-Key": intent } : {}) }),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout
        });
        const payload = await response.json();
        if (!response.ok || payload?.success !== true || !payload.data) {
            throw new Error(payload?.message || "No se confirmó la verificación real.");
        }
        return payload.data;
    }
    getRealKycConsent(signal) { return this.realKycRequest("consent", { signal }); }
    createRealKycSession(consentVersion, intent, signal) {
        return this.realKycRequest("session", { body: { biometricConsent: true, consentVersion }, intent, signal });
    }
    getRealKycSession(id, signal) { return this.realKycRequest("session/" + encodeURIComponent(id), { signal }); }


    /* ========================================================
       CONSULTAR IDENTIDAD DEL CLIENTE
    ======================================================== */

    /** Devuelve la identidad confirmada por el backend y libera siempre el temporizador. */
    getDemoKycStatus = async () => {
        const controller = new AbortController();
        const timer = window.setTimeout ? window : globalThis;
        const timeout = timer.setTimeout(() => controller.abort(), 12000);

        try {
            const response = await this.request(this.CLIENT_API_URL + "/client-api/kyc/status", {
                method: "GET",
                cache: "no-store",
                headers: this.demoHeaders(),
                signal: controller.signal,
            });

            const data = await response.json();

            if (!data || typeof data !== "object" || Array.isArray(data) || !Object.keys(data).length) {
                throw new Error("Respuesta KYC no válida.");
            }

            if (!response.ok || data.success === false) {
                throw new Error(data.message || "No se pudo consultar el estado KYC.");
            }

            if (data.success !== true || typeof data.alreadyVerified !== "boolean") {
                throw new Error("Respuesta KYC no válida.");
            }

            return data;
        } catch (error) {
            if (error.name === "AbortError") {
                const timeoutError = new Error("La consulta de identidad está tardando en responder.");
                timeoutError.name = "AbortError";
                throw timeoutError;
            }

            throw error;
        } finally {
            timer.clearTimeout(timeout);
        }
    };

    /* ========================================================
       CREAR SESIÓN DE RETIRO
    ======================================================== */

    /**
     * Envía una sola intención de retiro.
     * Un timeout no demuestra que el servidor haya rechazado la operación:
     * el flujo conserva la intención para consultar su resultado.
     */
    createWithdrawalSession = async (
        withdrawalAmount,
        currency,
        paymentMethod = "bank_transfer",
        intentKey = globalThis.crypto.randomUUID(),
        previousIntentKey = null,
    ) => {
        const body = {
            websiteUsernameId: this.WEBSITE_USERNAME_ID,
            paymentMethod,
        };

        if (previousIntentKey) {
            body.previousIntentKey = previousIntentKey;
        }

        if (withdrawalAmount !== undefined) {
            body.withdrawalAmount = withdrawalAmount;
            body.currency = currency;
        }

        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 30000);

        try {
            const response = await this.request(this.CLIENT_API_URL + "/client-api/withdrawals/session", {
                method: "POST",
                cache: "no-store",
                signal: controller.signal,
                headers: this.demoHeaders({
                    "Content-Type": "application/json",
                    "Idempotency-Key": intentKey,
                }),
                body: JSON.stringify(body),
            });

            const data = await response.json();

            if (!data || typeof data !== "object" || Array.isArray(data) || !Object.keys(data).length) {
                const error = new Error("Respuesta no válida. Consulta la sesión existente; no crees otra.");
                error.code = "INVALID_SERVER_RESPONSE";
                throw error;
            }

            if (!response.ok || data.success === false) {
                const error = new Error(data.message || "No se pudo crear el retiro.");
                error.httpStatus = response.status;
                error.code = data.code || null;
                error.requestId = data.requestId || null;
                throw error;
            }

            return data;
        } catch (error) {
            if (error.name === "AbortError") {
                throw new Error("Perfect Flow está tardando en responder. La sesión no se ha cancelado.");
            }

            throw error;
        } finally {
            window.clearTimeout(timeout);
        }
    };

    /* ========================================================
       CONSULTAR UNA SESIÓN DE RETIRO EXISTENTE
    ======================================================== */

    /** Conserva los estados review y expired comunicados expresamente por la API. */
    getWithdrawalSession = async (sessionId) => {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 12000);

        try {
            const response = await this.request(
                this.CLIENT_API_URL + "/client-api/withdrawals/session/" + encodeURIComponent(sessionId),
                {
                    method: "GET",
                    cache: "no-store",
                    headers: this.demoHeaders(),
                    signal: controller.signal,
                },
            );

            const data = await response.json();

            if (!data || typeof data !== "object" || Array.isArray(data) || !Object.keys(data).length) {
                const error = new Error("Respuesta no válida. Consulta la sesión existente; no crees otra.");
                error.code = "INVALID_SERVER_RESPONSE";
                throw error;
            }

            const expired = response.status === 410 && data.status === "expired";
            const review = response.status === 409 && data.status === "review";

            if ((!response.ok || data.success === false) && !expired && !review) {
                const error = new Error(data.message || "No se pudo consultar el retiro.");
                error.httpStatus = response.status;
                error.code = data.code || null;
                error.requestId = data.requestId || null;
                throw error;
            }

            return data;
        } catch (error) {
            if (error.name === "AbortError") {
                throw new Error("Perfect Flow está tardando en responder. La sesión no se ha cancelado.");
            }

            throw error;
        } finally {
            window.clearTimeout(timeout);
        }
    };

    /* ========================================================
       CERRAR EL PORTAL DE LA OPERACIÓN
    ======================================================== */

    /** Notifica el cierre de una sesión conocida sin crear otra operación ni repetir un pago. */
    closePortalSession = async (path, sessionId, portalKey = null) => {
        try {
            const response = await this.request(
                this.CLIENT_API_URL + "/client-api/" + path + "/" + encodeURIComponent(sessionId) + "/close",
                {
                    method: "POST",
                    keepalive: true,
                    headers: this.demoHeaders({ "Content-Type": "application/json" }),
                    body: JSON.stringify({ portalKey }),
                    signal: AbortSignal.timeout(8000),
                },
            );

            if (!response.ok && response.status !== 404 && response.status !== 410) {
                throw new Error("No se recibió el acuse de cierre de la sesión.");
            }
        } catch (error) {
            if (error.name === "AbortError" || error.name === "TimeoutError") {
                throw new Error("El cierre no fue confirmado a tiempo. Conserva la referencia de la sesión.");
            }

            throw error;
        }
    };

    /** Obtiene el resultado desde el backend del comercio, limitado al contexto activo. */
    getAccountVerificationSession = async (sessionId, sessionContext) => {
        const response = await this.request(
            this.CLIENT_API_URL + "/client-api/accounts/verification-session/" + encodeURIComponent(sessionId),
            {
                method: "GET",
                cache: "no-store",
                headers: this.demoHeaders({}, sessionContext),
                signal: AbortSignal.timeout(12000),
            },
        );
        const data = await response.json();
        if (!response.ok || data?.success !== true || data.sessionId !== sessionId ||
            data.websiteUsernameId !== this.WEBSITE_USERNAME_ID || typeof data.status !== "string") {
            throw new Error(data?.message || "No se confirmó el resultado de la verificación.");
        }
        return data;
    };

    /* ========================================================
       CREAR SESIÓN DE VERIFICACIÓN BANCARIA
    ======================================================== */

    /** Crea la sesión manual con el contexto vigente del cliente y valida la dirección del portal. */
    createAccountVerificationSession = async (sessionContext, trackingCode = null, { useRecentValidation = false } = {}) => {
        const normalizedTracking = typeof trackingCode === "string" && trackingCode.trim() ? trackingCode.trim() : null;
        try {
            const response = await this.request(
                this.CLIENT_API_URL + "/client-api/accounts/verification-session",
                {
                    method: "POST",
                    signal: AbortSignal.timeout(30000),
                    headers: this.demoHeaders({ "Content-Type": "application/json" }, sessionContext),
                    body: JSON.stringify({
                        websiteUsernameId: this.WEBSITE_USERNAME_ID,
                        ...(normalizedTracking ? { trackingCode: normalizedTracking } : {}),
                        ...(useRecentValidation === true && !normalizedTracking ? { useRecentValidation: true } : {}),
                    }),
                },
            );

            const data = await response.json();

            if (!response.ok) {
                const error = new Error(data.message || "No fue posible completar la solicitud.");
                error.definitiveRejection = response.status >= 400 && response.status < 500;
                error.code = data.code;
                throw error;
            }

            if (!data?.sessionId || !this.getSafeExternalUrl(data.verificationUrl)) {
                throw new Error("No se confirmó la creación de la sesión. No repitas la solicitud automáticamente.");
            }

            return data;
        } catch (error) {
            if (error.name === "AbortError" || error.name === "TimeoutError") {
                throw new Error("No se confirmó la creación de la sesión a tiempo. Conserva la intención y consulta su estado.");
            }

            throw error;
        }
    };

    /* ========================================================
       REINTENTAR VALIDACIÓN SIN CREAR OTRO DEPÓSITO
    ======================================================== */

    /** Solicitud explícita e idempotente del cliente, utilizando la evidencia original del depósito. */
    retryBankValidation = async (originalBody, retryRequestId, scenarioHeaders = this.demoHeaders()) => {
        if (!originalBody?.transactionId || originalBody.confirmedData !== false || !retryRequestId) {
            throw new Error("No existe un depósito sin certeza válido para iniciar otra validación.");
        }
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 45000);
        try {
            const response = await this.request(this.CLIENT_API_URL + "/client-api/accounts/validation", {
                method: "POST", cache: "no-store", signal: controller.signal,
                headers: { ...scenarioHeaders, "Content-Type": "application/json", "Idempotency-Key": retryRequestId },
                body: JSON.stringify({ ...originalBody, retryValidation: true, retryRequestId }),
            });
            const data = await response.json();
            if (!data || typeof data !== "object" || Array.isArray(data)) {
                throw new Error("Respuesta de validación no válida. Revisa el intento antes de volver a enviarlo.");
            }
            if (!response.ok || data.success === false) {
                const error = new Error(data.message || `HTTP ${response.status}`);
                error.code = data.code;
                error.result = data;
                throw error;
            }
            return data;
        } catch (error) {
            if (error.name === "AbortError") {
                const uncertain = new Error("No se confirmó el resultado del nuevo intento. No vuelvas a enviarlo hasta consultar su referencia.");
                uncertain.code = "VALIDATION_RECONCILIATION_REQUIRED";
                throw uncertain;
            }
            throw error;
        } finally {
            window.clearTimeout(timeout);
        }
    };

    /* ========================================================
       REGISTRAR DEPÓSITO Y CONSERVAR SU EVALUACIÓN
    ======================================================== */

    /** Envía el monto. El backend toma la evidencia del escenario activo. */
    simulateDeposit = async ({ amount, confirmedData, operationId }) => {
        const body = !this.scenarioId && confirmedData ? { amount, confirmedData: true } : { amount };
        const headers = this.demoHeaders({ "Content-Type": "application/json" });
        const key = operationId || globalThis.crypto?.randomUUID?.();
        if (key && (this.scenarioId || !confirmedData)) headers["Idempotency-Key"] = key;

        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 45000);
        const path = this.scenarioId || confirmedData ? "simulate" : "unconfirmed";

        try {
            const response = await this.request(this.CLIENT_API_URL + "/client-api/deposits/" + path, {
                method: "POST",
                signal: controller.signal,
                headers,
                body: JSON.stringify(body),
            });

            let data;

            try {
                data = await response.json();

                if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.success !== "boolean") {
                    throw new Error("Respuesta sin contrato de operación.");
                }
            } catch {
                const error = new Error("La respuesta no es válida. Conserva la operación y no repitas el depósito hasta revisarla.");
                error.result = {
                    success: false,
                    code: "VALIDATION_RECONCILIATION_REQUIRED",
                    operationStage: "operation_uncertain",
                    requestId: response.headers?.get("X-Request-Id") || null,
                    message: error.message,
                };
                throw error;
            }

            if (!response.ok || data.success === false) {
                const error = new Error(data.message || "Error HTTP " + response.status);
                error.result = data;
                throw error;
            }

            return data;
        } catch (error) {
            if (!error.result) {
                error.result = {
                    success: false,
                    code: "DEPOSIT_RECONCILIATION_REQUIRED",
                    operationStage: "operation_uncertain",
                    message: "No se confirmó la respuesta del depósito. Revisa la operación antes de crear otra.",
                };
            }

            throw error;
        } finally {
            window.clearTimeout(timeout);
        }
    };

    /* ========================================================
       SESIONES DE PRUEBA DE VIDA Y KYC EN PORTAL PERFECT FLOW
    ======================================================== */

    /** Crea una sesión de prueba de vida en vivo para abrirla dentro de SessionDialog. */
    createLivenessSession = async (intentKey = globalThis.crypto.randomUUID()) => {
        const controller = new AbortController();
        const timer = window.setTimeout ? window : globalThis;
        const timeout = timer.setTimeout(() => controller.abort(), 30000);
        try {
            const response = await this.request(
                this.CLIENT_API_URL + "/client-api/identity-services/liveness/session",
                {
                    method: "POST",
                    cache: "no-store",
                    signal: controller.signal,
                    headers: this.demoHeaders({
                        "Content-Type": "application/json",
                        "Idempotency-Key": intentKey,
                    }),
                    body: "{}",
                },
            );
            const payload = await response.json();
            if (!response.ok || payload?.success !== true || !payload.data?.sessionId) {
                const error = new Error(payload?.message || "No se pudo iniciar la sesión de prueba de vida.");
                error.httpStatus = response.status;
                error.code = payload?.code || null;
                error.data = payload?.data || null;
                throw error;
            }
            return payload.data;
        } catch (error) {
            if (error.name === "AbortError") {
                throw new Error("Perfect Flow está tardando en responder. Consulta el estado antes de crear otra sesión.");
            }
            throw error;
        } finally {
            timer.clearTimeout(timeout);
        }
    };

    /** Consulta el estado confirmado por el servidor de una sesión de prueba de vida. */
    getLivenessSession = async (sessionId) => {
        const controller = new AbortController();
        const timer = window.setTimeout ? window : globalThis;
        const timeout = timer.setTimeout(() => controller.abort(), 15000);
        try {
            const response = await this.request(
                this.CLIENT_API_URL + "/client-api/identity-services/liveness/session/" + encodeURIComponent(sessionId),
                {
                    method: "GET",
                    cache: "no-store",
                    signal: controller.signal,
                    headers: this.demoHeaders(),
                },
            );
            const payload = await response.json();
            if (!response.ok || payload?.success !== true || !payload.data?.sessionId) {
                const error = new Error(payload?.message || "No se pudo consultar la prueba de vida.");
                error.httpStatus = response.status;
                error.code = payload?.code || null;
                throw error;
            }
            return payload.data;
        } catch (error) {
            if (error.name === "AbortError") {
                throw new Error("La consulta de la prueba de vida tardó demasiado.");
            }
            throw error;
        } finally {
            timer.clearTimeout(timeout);
        }
    };

    /** Cancela un borrador prepared de prueba de vida sin afectar capturas ya iniciadas. */
    closeLivenessSession = async (sessionId) => {
        const response = await this.request(
            this.CLIENT_API_URL + "/client-api/identity-services/liveness/session/" + encodeURIComponent(sessionId) + "/close",
            {
                method: "POST",
                keepalive: true,
                cache: "no-store",
                headers: this.demoHeaders({ "Content-Type": "application/json" }),
                body: "{}",
                signal: AbortSignal.timeout(8000),
            },
        );
        if (!response.ok && response.status !== 404 && response.status !== 409 && response.status !== 410) {
            throw new Error("No se recibió el acuse de cierre de la prueba de vida.");
        }
    };

    /** Crea una sesión KYC compuesta usando la composición activa del comercio en Enterprise. */
    createIdentitySession = async (options = {}, intentKey = globalThis.crypto.randomUUID()) => {
        const body = {};
        if (Array.isArray(options.requiredServices) && options.requiredServices.length > 0) {
            body.requiredServices = options.requiredServices;
        }
        if (typeof options.reuseValidSteps === "boolean") body.reuseValidSteps = options.reuseValidSteps;
        if (Number.isInteger(options.expiresInMinutes)) body.expiresInMinutes = options.expiresInMinutes;
        if (options.externalReference) body.externalReference = String(options.externalReference).slice(0, 120);

        const controller = new AbortController();
        const timer = window.setTimeout ? window : globalThis;
        const timeout = timer.setTimeout(() => controller.abort(), 30000);
        try {
            const response = await this.request(
                this.CLIENT_API_URL + "/client-api/identity-sessions",
                {
                    method: "POST",
                    cache: "no-store",
                    signal: controller.signal,
                    headers: this.demoHeaders({
                        "Content-Type": "application/json",
                        "Idempotency-Key": intentKey,
                    }),
                    body: JSON.stringify(body),
                },
            );
            const payload = await response.json();
            if (!response.ok || payload?.success !== true || !payload.data?.sessionId) {
                const error = new Error(payload?.message || "No se pudo iniciar la sesión KYC.");
                error.httpStatus = response.status;
                error.code = payload?.code || null;
                throw error;
            }
            return payload.data;
        } catch (error) {
            if (error.name === "AbortError") {
                throw new Error("Perfect Flow está tardando en responder. Consulta el estado antes de crear otra sesión.");
            }
            throw error;
        } finally {
            timer.clearTimeout(timeout);
        }
    };

    /** Consulta el estado confirmado por el servidor de una sesión KYC compuesta. */
    getIdentitySession = async (sessionId) => {
        const controller = new AbortController();
        const timer = window.setTimeout ? window : globalThis;
        const timeout = timer.setTimeout(() => controller.abort(), 15000);
        try {
            const response = await this.request(
                this.CLIENT_API_URL + "/client-api/identity-sessions/" + encodeURIComponent(sessionId),
                {
                    method: "GET",
                    cache: "no-store",
                    signal: controller.signal,
                    headers: this.demoHeaders(),
                },
            );
            const payload = await response.json();
            if (!response.ok || payload?.success !== true || !payload.data?.sessionId) {
                const error = new Error(payload?.message || "No se pudo consultar la sesión KYC.");
                error.httpStatus = response.status;
                error.code = payload?.code || null;
                throw error;
            }
            return payload.data;
        } catch (error) {
            if (error.name === "AbortError") {
                throw new Error("La consulta de la sesión KYC tardó demasiado.");
            }
            throw error;
        } finally {
            timer.clearTimeout(timeout);
        }
    };

    /** Notifica el cierre explícito de una sesión KYC abierta. */
    closeIdentitySession = async (sessionId) => {
        const response = await this.request(
            this.CLIENT_API_URL + "/client-api/identity-sessions/" + encodeURIComponent(sessionId) + "/close",
            {
                method: "POST",
                keepalive: true,
                cache: "no-store",
                headers: this.demoHeaders({ "Content-Type": "application/json" }),
                body: "{}",
                signal: AbortSignal.timeout(8000),
            },
        );
        if (!response.ok && response.status !== 404 && response.status !== 409 && response.status !== 410) {
            throw new Error("No se recibió el acuse de cierre de la sesión KYC.");
        }
    };
}
