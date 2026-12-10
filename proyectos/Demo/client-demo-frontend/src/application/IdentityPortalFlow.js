import { describeProviderMessage } from "../utils/describeProviderMessage.js";
import SessionDialog from "../components/SessionDialog.js";

const LIVENESS_IN_FLIGHT = new Set(["opening", "capturing", "confirming"]);

const LIVENESS_TERMINAL = new Set([
    "verified",
    "rejected",
    "review",
    "reconciliation",
    "expired",
    "cancelled",
]);

const IDENTITY_SESSION_TERMINAL = new Set([
    "completed",
    "review",
    "rejected",
    "closed",
    "expired",
]);

const LIVENESS_STATUS_COPY = {
    verified: "Prueba de vida verificada por Perfect Flow.",
    rejected: "La prueba de vida no fue aprobada.",
    review: "La prueba de vida quedó en revisión manual.",
    reconciliation: "Resultado de prueba de vida pendiente de conciliación.",
    expired: "La sesión de prueba de vida expiró.",
    cancelled: "La captura de prueba de vida fue cancelada.",
};

const IDENTITY_STATUS_COPY = {
    completed: "Sesión KYC completada y confirmada por Perfect Flow.",
    review: "La sesión KYC quedó en revisión adicional.",
    rejected: "La verificación de identidad no fue aprobada.",
    closed: "La sesión KYC fue cerrada antes de finalizar.",
    expired: "La sesión KYC expiró.",
};

/**
 * Coordina sesiones reales de prueba de vida y KYC dentro del diálogo SessionDialog de Perfect Flow.
 * Nunca acepta postMessage como confirmación final: siempre consulta el resultado al backend del comercio.
 */
export default class IdentityPortalFlow {
    constructor({
        api,
        getSafeExternalUrl,
        createDialog = (title) => new SessionDialog(title),
        onResult = null,
        onVerified = null,
        statusElementId = "identityPortalStatus",
        storagePrefix = "perfectFlow.liveness",
        getCustomerId = () => "",
    }) {
        this.api = api;
        this.getSafeExternalUrl = getSafeExternalUrl;
        this.createDialog = createDialog;
        this.onResult = onResult;
        this.onVerified = onVerified;
        this.statusElementId = statusElementId;
        this.storagePrefix = storagePrefix;
        this.getCustomerId = getCustomerId;
        this.activeAttempt = null;
        this.opening = false;
        this.generation = 0;
        this.started = false;
    }

    livenessIntentStorageKey() {
        const customerId = String(this.getCustomerId?.() || "default").trim() || "default";
        const origin = globalThis.location?.origin || "local";
        return `${this.storagePrefix}:${origin}:${customerId}:intent`;
    }

    readLivenessIntentKey() {
        try {
            return window.sessionStorage?.getItem(this.livenessIntentStorageKey()) || null;
        } catch {
            return null;
        }
    }

    saveLivenessIntentKey(key) {
        try {
            if (key) window.sessionStorage?.setItem(this.livenessIntentStorageKey(), key);
            else window.sessionStorage?.removeItem(this.livenessIntentStorageKey());
        } catch {}
    }

    clearStoredIntents() {
        this.saveLivenessIntentKey(null);
    }

    get busy() {
        return this.opening || Boolean(this.activeAttempt);
    }

    setStatus(message) {
        const node = document.getElementById(this.statusElementId);
        if (node) node.textContent = describeProviderMessage(message || "");
    }

    stopPolling(attempt) {
        if (!attempt?.pollTimer) return;
        window.clearTimeout(attempt.pollTimer);
        attempt.pollTimer = null;
    }

    notifyClosure(attempt) {
        if (!attempt || attempt.closedNotified || attempt.kind !== "identity_session") return;
        const sessionId = attempt.session?.sessionId;
        const status = attempt.session?.status;
        if (!sessionId || !["open", "in_progress"].includes(status)) return;
        attempt.closedNotified = true;
        if (this.api?.closeIdentitySession) {
            void this.api.closeIdentitySession(sessionId).catch(() => {});
        }
    }

    releaseAttempt(attempt) {
        if (this.activeAttempt !== attempt) return;
        this.stopPolling(attempt);
        this.activeAttempt = null;
        if (!attempt.terminal) {
            this.notifyClosure(attempt);
        }
    }

    cancel = () => {
        this.generation += 1;
        this.opening = false;
        const attempt = this.activeAttempt;
        if (attempt) {
            this.releaseAttempt(attempt);
            if (!attempt.dialog.closed) attempt.dialog.close();
        }
        this.setStatus("");
    };

    applyPolledSession(attempt, session) {
        if (this.activeAttempt !== attempt || attempt.generation !== this.generation) return true;
        if (!session || session.sessionId !== attempt.session?.sessionId) return false;
        attempt.session = { ...attempt.session, ...session };
        const status = String(session.status || "").toLowerCase();

        if (attempt.kind === "liveness") {
            if (!LIVENESS_TERMINAL.has(status)) return false;
            attempt.terminal = true;
            this.stopPolling(attempt);
            this.saveLivenessIntentKey(null);
            const message = LIVENESS_STATUS_COPY[status] || "Sesión de prueba de vida finalizada.";
            this.setStatus(message);
            this.onResult?.("identity-services/liveness/session", { success: status === "verified", data: session });
            if (status === "verified" && session.verified === true) {
                attempt.dialog.confirmResult({
                    title: "Prueba de vida completada",
                    message,
                });
                this.onVerified?.(session);
            }
            return true;
        }

        if (!IDENTITY_SESSION_TERMINAL.has(status)) return false;
        attempt.terminal = true;
        this.stopPolling(attempt);
        const message = IDENTITY_STATUS_COPY[status] || "Sesión KYC finalizada.";
        this.setStatus(message);
        this.onResult?.("identity-sessions", { success: status === "completed", data: session });
        if (status === "completed") {
            attempt.dialog.confirmResult({
                title: "Verificación KYC completada",
                message,
            });
            this.onVerified?.(session);
        }
        return true;
    }

    watchAttempt(attempt) {
        const startedAt = Date.now();
        let failures = 0;

        const poll = async () => {
            if (
                this.activeAttempt !== attempt ||
                attempt.generation !== this.generation ||
                attempt.terminal ||
                attempt.dialog.closed ||
                !attempt.session?.sessionId
            ) {
                return;
            }
            if (attempt.inFlight) return;
            attempt.inFlight = true;
            try {
                const fetched =
                    attempt.kind === "liveness"
                        ? await this.api.getLivenessSession(attempt.session.sessionId)
                        : await this.api.getIdentitySession(attempt.session.sessionId);
                failures = 0;
                if (this.applyPolledSession(attempt, fetched)) return;
            } catch (error) {
                if (this.activeAttempt !== attempt || attempt.generation !== this.generation) return;
                failures += 1;
                if ([401, 403, 404, 410].includes(error?.httpStatus)) {
                    attempt.terminal = true;
                    this.stopPolling(attempt);
                    this.setStatus(error.message || "La sesión ya no está disponible.");
                    return;
                }
            } finally {
                attempt.inFlight = false;
            }

            if (
                this.activeAttempt === attempt &&
                attempt.generation === this.generation &&
                !attempt.terminal &&
                !attempt.dialog.closed
            ) {
                if (Date.now() - startedAt >= 20 * 60_000) {
                    this.stopPolling(attempt);
                    return;
                }
                const delay = Math.min(1800 * 2 ** Math.min(failures, 3), 10_000);
                attempt.pollTimer = window.setTimeout(poll, delay);
            }
        };

        attempt.triggerPoll = () => {
            this.stopPolling(attempt);
            return poll();
        };
        attempt.dialog.onResult = () => attempt.triggerPoll();
        attempt.pollTimer = window.setTimeout(poll, 2200);
    }

    async openSession({ kind, title, loadingTitle, loadingMessage, createSession, existingSession = null }) {
        if (this.activeAttempt && !this.activeAttempt.dialog.closed) {
            this.activeAttempt.dialog.focus();
            return;
        }
        if (this.opening) return;

        const generation = this.generation;
        const dialog = this.createDialog(title);
        const attempt = {
            kind,
            dialog,
            generation,
            session: existingSession,
            pollTimer: null,
            terminal: false,
            inFlight: false,
            closedNotified: false,
            triggerPoll: null,
        };
        this.activeAttempt = attempt;
        this.opening = true;
        dialog.onDismiss = () => this.releaseAttempt(attempt);
        dialog.showState({ title: loadingTitle, message: loadingMessage, loading: true });
        this.setStatus(loadingMessage);

        try {
            const session = existingSession || (await createSession());
            if (this.activeAttempt !== attempt || generation !== this.generation || dialog.closed) {
                if (!existingSession && kind === "identity_session" && session?.sessionId) {
                    attempt.session = session;
                    this.notifyClosure(attempt);
                }
                return;
            }
            attempt.session = session;
            if (
                kind === "liveness" &&
                session?.sessionId &&
                LIVENESS_IN_FLIGHT.has(String(session?.status || "").toLowerCase())
            ) {
                const inFlightMessage =
                    "Ya iniciaste la prueba de vida en tu celular o en otra pestaña. Complétala ahí y esta pantalla confirmará el resultado automáticamente.";
                this.setStatus(inFlightMessage);
                dialog.showState({
                    title: "Captura en curso en otro dispositivo",
                    message: inFlightMessage,
                    loading: true,
                });
                this.watchAttempt(attempt);
                return;
            }
            const safeUrl = this.getSafeExternalUrl(session?.portalUrl);
            if (!safeUrl) {
                throw new Error("Perfect Flow no devolvió una dirección válida para abrir la sesión.");
            }
            this.setStatus("");
            this.watchAttempt(attempt);
            dialog.navigate(safeUrl);
        } catch (error) {
            if (this.activeAttempt !== attempt || generation !== this.generation || dialog.closed) return;
            const message = describeProviderMessage(error?.message || "No se pudo abrir la sesión de Perfect Flow.");
            this.setStatus(message);
            dialog.showState({
                title: "No se pudo abrir la sesión",
                message,
            });
            this.onResult?.(
                kind === "liveness" ? "identity-services/liveness/session" : "identity-sessions",
                { success: false, message },
            );
        } finally {
            this.opening = false;
        }
    }

    /** Abre la captura en vivo de prueba de vida dentro del diálogo SessionDialog de Perfect Flow. */
    openLivenessSession = () => {
        return this.openSession({
            kind: "liveness",
            title: "Prueba de vida",
            loadingTitle: "Preparando prueba de vida",
            loadingMessage: "Perfect Flow está preparando la sesión de cámara en vivo.",
            createSession: async () => {
                const storedKey = this.readLivenessIntentKey();
                const intentKey = storedKey || globalThis.crypto.randomUUID();
                this.saveLivenessIntentKey(intentKey);
                let session;
                try {
                    session = await this.api.createLivenessSession(intentKey);
                } catch (error) {
                    if (error?.code === "IDEMPOTENCY_CONFLICT") {
                        const freshKey = globalThis.crypto.randomUUID();
                        this.saveLivenessIntentKey(freshKey);
                        session = await this.api.createLivenessSession(freshKey);
                    } else if (
                        error?.code === "LIVENESS_SESSION_ACTIVE" &&
                        error?.data?.sessionId &&
                        LIVENESS_IN_FLIGHT.has(String(error.data.status || "").toLowerCase())
                    ) {
                        if (!storedKey) this.saveLivenessIntentKey(null);
                        return error.data;
                    } else {
                        if (!storedKey && [400, 403, 409, 429].includes(error?.httpStatus)) {
                            this.saveLivenessIntentKey(null);
                        }
                        throw error;
                    }
                }
                const status = String(session?.status || "").toLowerCase();
                if (LIVENESS_IN_FLIGHT.has(status)) {
                    return session;
                }
                // Si la clave reutilizada pertenecía a una sesión que ya terminó o expiró, abrir una nueva.
                if (storedKey && (LIVENESS_TERMINAL.has(status) || !session?.portalUrl)) {
                    const freshKey = globalThis.crypto.randomUUID();
                    this.saveLivenessIntentKey(freshKey);
                    session = await this.api.createLivenessSession(freshKey);
                }
                return session;
            },
        });
    };

    /** Abre la sesión KYC compuesta configurada para el comercio dentro de SessionDialog. */
    openIdentitySession = (options = {}) => {
        const intentKey = globalThis.crypto.randomUUID();
        return this.openSession({
            kind: "identity_session",
            title: "Sesión KYC",
            loadingTitle: "Preparando sesión KYC",
            loadingMessage: "Perfect Flow está preparando los controles de verificación de identidad.",
            createSession: () => this.api.createIdentitySession(options, intentKey),
        });
    };

    /** Abre una sesión KYC ya creada (por ejemplo desde el laboratorio) dentro de SessionDialog. */
    openExistingIdentitySession = (session) => {
        return this.openSession({
            kind: "identity_session",
            title: "Sesión KYC",
            loadingTitle: "Abriendo sesión KYC",
            loadingMessage: "Cargando el portal de verificación de identidad de Perfect Flow.",
            existingSession: session,
            createSession: async () => session,
        });
    };

    start() {
        if (this.started) return;
        this.started = true;
        window.addEventListener("pagehide", this.cancel);
    }
}
