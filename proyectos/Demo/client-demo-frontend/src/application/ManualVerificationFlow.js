import { describeProviderMessage } from "../utils/describeProviderMessage.js";
import SessionDialog from "../components/SessionDialog.js";

/** Prepara la sesión y entrega su seguimiento a la página de PerfectFlow. */
export default class ManualVerificationFlow {
    constructor({ CLIENT_API_URL, WEBSITE_USERNAME_ID, getSafeExternalUrl, api, onResult, createDialog = () => new SessionDialog("Verificación de cuenta bancaria") }) {
        this.CLIENT_API_URL = CLIENT_API_URL;
        this.WEBSITE_USERNAME_ID = WEBSITE_USERNAME_ID;
        this.getSafeExternalUrl = getSafeExternalUrl;
        this.api = api;
        this.onResult = onResult;
        this.createDialog = createDialog;
        this.contextGeneration = 0;
        this.pageActive = true;
        this.opening = false;
        this.creationUncertain = false;
    }

    get busy() {
        return this.opening || Boolean(this.openAttempt);
    }

    setStatus(message) {
        const text = describeProviderMessage(message);
        const status = document.getElementById("manualVerificationStatus");
        if (status) status.textContent = text;
    }

    notifyClosure(session) {
        if (!session?.sessionId || !this.api.closePortalSession) return;
        void this.api.closePortalSession("accounts/verification-session", session.sessionId).catch(() => {});
    }

    cancel() {
        this.closeAttempt();
        this.contextGeneration += 1;
        this.creationUncertain = false;
        this.setStatus("");
    }

    releaseAttempt(attempt) {
        if (this.openAttempt !== attempt) return;
        this.openAttempt = null;
        window.clearTimeout(attempt.resultTimer);
        if (this.sessionContext === attempt.context) this.notifyClosure(attempt.session);
        if (!attempt.confirmed) this.setStatus("");
        else document.getElementById("cashierButton")?.focus();
    }

    closeAttempt() {
        const attempt = this.openAttempt;
        if (!attempt) return;
        this.releaseAttempt(attempt);
        attempt.dialog.close();
    }

    /** El servidor confirma el contexto antes de que pueda abrirse otra sesión. */
    refreshContext = () => {
        if (this.contextRequest) return this.contextRequest;
        this.contextRequest = (async () => {
            const response = await (this.api?.request || fetch)(this.CLIENT_API_URL + "/client-api/demo/config", {
                cache: "no-store",
                headers: this.api.demoHeaders?.({}, null),
                signal: AbortSignal.timeout(12000),
            });
            const data = await response.json();
            if (!response.ok || !/^[a-f0-9]{64}$/.test(data?.sessionContext || "")) {
                throw new Error("No se pudo confirmar el cliente activo. Vuelve a abrir el cajero.");
            }
            if (data.sessionContext === this.sessionContext) return;

            this.contextGeneration += 1;
            this.sessionContext = data.sessionContext;
            this.creationUncertain = false;
            this.clearLegacySession();
        })().finally(() => {
            this.contextRequest = null;
        });
        return this.contextRequest;
    };

    /** Retira las referencias que guardaba el cajero cuando abría un diálogo dentro de la página. */
    clearLegacySession() {
        try {
            window.sessionStorage.removeItem("perfect-flow-manual:" + this.WEBSITE_USERNAME_ID);
            const key = "perfect-flow-manual:v2:" + this.CLIENT_API_URL + ":" + this.sessionContext;
            const saved = JSON.parse(window.sessionStorage.getItem(key) || "null");
            window.sessionStorage.removeItem(key);
            this.notifyClosure(saved?.session);
        } catch {}
    }

    /** El mensaje del portal solo avisa; el resultado se consulta al servidor. */
    confirmSessionResult = async (attempt) => {
        if (this.openAttempt !== attempt || attempt.dialog.closed || !attempt.session ||
            attempt.context !== this.sessionContext || attempt.confirmed || attempt.confirming) return;
        attempt.confirming = true;
        const sessionId = attempt.session.sessionId;
        try {
            const result = await this.api.getAccountVerificationSession(sessionId, attempt.context);
            if (this.openAttempt !== attempt || attempt.dialog.closed || attempt.context !== this.sessionContext) return;
            if (result.success === true && result.status === "verified" && result.sessionId === sessionId &&
                result.websiteUsernameId === this.WEBSITE_USERNAME_ID && !result.reconciliationRequired) {
                attempt.confirmed = true;
                this.onResult?.(result);
                this.setStatus("Datos enviados correctamente.");
                attempt.dialog.confirmResult({
                    title: "Datos enviados correctamente",
                    message: "Perfect Flow confirmó la verificación bancaria.",
                });
            } else if (["pending", "processing", "initiating", "verified"].includes(result.status)) {
                this.scheduleResultRead(attempt);
            }
        } catch (error) {
            if (this.openAttempt === attempt && attempt.context === this.sessionContext) {
                this.setStatus("No se pudo confirmar la recepción del resultado. Se conserva la sesión.");
                this.scheduleResultRead(attempt);
            }
        } finally {
            attempt.confirming = false;
        }
    };

    scheduleResultRead(attempt) {
        // Solo lecturas acotadas del mismo resultado; no repetir el POST ni cerrar por tiempo agotado.
        attempt.resultReads = (attempt.resultReads || 0) + 1;
        if (attempt.resultReads > 3 || this.openAttempt !== attempt) return;
        window.clearTimeout(attempt.resultTimer);
        attempt.resultTimer = window.setTimeout(() => this.confirmSessionResult(attempt), 2000);
    }

    openManualVerificationFlow = async ({ trackingCode = null } = {}) => {
        if (this.openAttempt) {
            this.openAttempt.dialog.focus();
            return;
        }
        if (this.opening || !this.pageActive) return;

        const normalizedTracking = typeof trackingCode === "string" && trackingCode.trim() ? trackingCode.trim() : null;
        const dialog = this.createDialog();
        const attempt = { dialog };
        this.openAttempt = attempt;
        this.opening = true;
        dialog.onDismiss = () => this.releaseAttempt(attempt);
        const title = "Preparando verificación bancaria";
        const message = "PerfectFlow está preparando la sesión de tu cuenta.";
        dialog.showState({ title, message, loading: true });
        this.setStatus(message);
        let generation;
        let session;
        try {
            await this.refreshContext();
            if (!this.pageActive || this.openAttempt !== attempt || dialog.closed) return;
            generation = this.contextGeneration;
            attempt.context = this.sessionContext;
            if (this.creationUncertain) {
                throw new Error("La apertura anterior quedó sin confirmar. Recarga el cajero para continuar.");
            }

            // El backend Demo revalida el KYC persistido antes de abrir una sesión nueva.
            this.creationUncertain = true;
            session = await this.api.createAccountVerificationSession(attempt.context, normalizedTracking);
            if (this.sessionContext === attempt.context) this.creationUncertain = false;
            if (!this.pageActive || this.openAttempt !== attempt || generation !== this.contextGeneration || dialog.closed) {
                if (this.sessionContext === attempt.context) this.notifyClosure(session);
                return;
            }

            attempt.session = session;
            const safeUrl = this.getSafeExternalUrl(session.verificationUrl);
            if (!safeUrl) throw new Error("La sesión no devolvió una dirección válida.");
            this.onResult?.(session);
            this.setStatus("");
            dialog.onResult = () => this.confirmSessionResult(attempt);
            dialog.navigate(safeUrl);
        } catch (error) {
            if (attempt.session && this.sessionContext === attempt.context) {
                this.notifyClosure(attempt.session);
                attempt.session = null;
            }
            if (!this.pageActive || this.openAttempt !== attempt || dialog.closed ||
                (attempt.context && generation !== this.contextGeneration)) return;
            if (error.definitiveRejection === true) this.creationUncertain = false;
            const text = describeProviderMessage(error.message || "No se pudo abrir la sesión de verificación.");
            this.setStatus(text);
            dialog.showState({ title: "No se pudo abrir la sesión", message: text });
        } finally {
            this.opening = false;
        }
    };

    start() {
        if (this.ready) return this.ready;
        window.addEventListener("pagehide", () => {
            this.pageActive = false;
            this.closeAttempt();
            this.contextGeneration += 1;
        });
        window.addEventListener("pageshow", (event) => {
            if (!event.persisted) return;
            this.pageActive = true;
            this.setStatus("");
            void this.refreshContext().catch((error) => this.setStatus(error.message));
        });
        this.ready = this.refreshContext().catch((error) => this.setStatus(error.message));
        return this.ready;
    }
}
