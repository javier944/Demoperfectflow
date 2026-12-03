import { describeProviderMessage } from "../utils/describeProviderMessage.js";
import DemoApi from "./DemoApi.js";
import SessionProgress from "../components/SessionProgress.js";

const steps = [
    "Verificando datos",
    "Verificando el frente de la INE",
    "Verificando el reverso de la INE",
    "Enviando los datos",
    "Verificación completada",
];
const simulationUnavailableMessage = "La simulación de identidad no está disponible para este escenario.";

const previewDelay = (signal) => new Promise((resolve) => {
    const finish = () => {
        window.clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
    };
    const timer = window.setTimeout(finish, 500);
    signal.addEventListener("abort", finish, { once: true });
});

/** Coordina la simulación de identidad del escenario seleccionado. */
export default class KycFlow {
    constructor(base = globalThis.location?.origin || "", api = new DemoApi({ CLIENT_API_URL: base })) {
        this.api = api;
        this.generation = 0;
        this.statusRequest = 0;
        this.button = document.getElementById("startKycSimulation");
        this.notice = document.getElementById("kycSimulationNotice");
        this.summary = document.getElementById("kycStatusSummary");
        this.dialog = document.getElementById("kycSuccess");
        this.title = document.getElementById("kycSuccessTitle");
        this.check = document.getElementById("kycSimulationCheck");
        this.close = document.getElementById("kycSimulationClose");
        this.progressContainer = document.getElementById("kycSimulationProgress");
        this.progress = new SessionProgress({ steps, heading: "Pasos de la verificación", vertical: true });
        this.wait = previewDelay;
    }

    get isBusy() {
        return Boolean(this.controller);
    }

    updateStatus(data) {
        this.onProfileStatus?.(data, "ready");
        this.summary.textContent = data.alreadyVerified ? "Verificada" : "Pendiente";
        const unavailable = !data.alreadyVerified &&
            (data.simulationEnabled === false || data.sandboxEnabled === false);
        if (unavailable) {
            this.notice.textContent = simulationUnavailableMessage;
        } else if (this.notice.textContent === simulationUnavailableMessage) {
            this.notice.textContent = "";
        }
        return unavailable;
    }

    async prepare() {
        const generation = this.generation;
        const statusRequest = ++this.statusRequest;
        this.onProfileStatus?.(null, "loading");
        this.button.disabled = true;
        let unavailable = false;
        try {
            const data = await this.api.getDemoKycStatus();
            if (generation !== this.generation || statusRequest !== this.statusRequest) return;
            unavailable = this.updateStatus(data);
        } catch {
            if (generation === this.generation && statusRequest === this.statusRequest) {
                this.summary.textContent = "No disponible";
                this.onProfileStatus?.(null, "error");
            }
        } finally {
            if (generation === this.generation && statusRequest === this.statusRequest) this.button.disabled = unavailable;
        }
    }

    openKyc = async () => {
        if (this.button.disabled || this.dialog.open) return;
        const generation = ++this.generation;
        this.notice.textContent = "";
        this.button.disabled = true;
        let unavailable = false;

        try {
            const data = await this.api.getDemoKycStatus();
            if (generation !== this.generation) return;
            unavailable = this.updateStatus(data);
            if (unavailable) return;
            if (data.alreadyVerified) {
                this.showSuccess(true);
                this.onResult?.(data, "kyc/status");
                return;
            }
            const identity = this.getIdentity?.();
            if (!identity?.nombres || !identity.apellidoPaterno || !identity.fechaNacimiento) {
                this.notice.textContent = "Completa los datos en Laboratorio → Identidad antes de verificar.";
                this.openIdentityLab?.();
                return;
            }
            await this.runSimulation(identity, generation);
        } catch (error) {
            if (generation === this.generation) this.notice.textContent = describeProviderMessage(error.message);
        } finally {
            if (generation === this.generation) this.button.disabled = unavailable;
        }
    };

    async runSimulation(identity, generation) {
        this.check.hidden = true;
        this.close.textContent = "Cerrar";
        this.title.textContent = "Verificación de identidad simulada";
        this.progressContainer.hidden = false;
        this.progress.reset();
        this.progress.update(0);
        this.progress.setBusy(true);
        this.dialog.showModal();
        this.close.focus();
        this.controller = new AbortController();
        const { signal } = this.controller;
        try {
            await this.wait(signal);
            if (generation !== this.generation) return;
            this.progress.update(1);
            await this.wait(signal);
            if (generation !== this.generation) return;
            this.progress.update(2);
            await this.wait(signal);
            if (generation !== this.generation) return;
            this.progress.update(3, "Esperando confirmación de PerfectFlow");
            const result = await this.api.completeKycSimulation(signal, identity);
            if (generation !== this.generation) return;
            if (result.status !== "verified") {
                throw new Error(result.message || "PerfectFlow todavía no confirmó la identidad.");
            }
            this.showSuccess(false);
            this.onResult?.(result);
            this.onProfileRefresh?.();
        } catch (error) {
            if (generation !== this.generation) return;
            const message = describeProviderMessage(error.message) || "No se pudo completar la simulación.";
            this.notice.textContent = message;
            this.onResult?.({ success: false, message });
            if (this.dialog.open) {
                this.title.textContent = "Verificación pendiente";
                this.progress.update(3, message, { showCurrent: false });
            }
        } finally {
            if (generation === this.generation) {
                this.controller = null;
                this.progress.setBusy(false);
            }
        }
    }

    stop = () => {
        this.generation++;
        this.controller?.abort();
        this.controller = null;
        this.progress.setBusy(false);
        this.button.disabled = false;
    };

    cancel = () => {
        this.stop();
        if (this.dialog.open) this.dialog.close();
        this.notice.textContent = "";
        this.summary.textContent = "Pendiente";
        this.onProfileStatus?.(null, "pending");
    };

    showSuccess(alreadyVerified) {
        this.summary.textContent = "Verificada";
        this.title.textContent = alreadyVerified
            ? "Tu identidad ya está verificada."
            : "Verificación completada";
        this.check.hidden = false;
        this.close.textContent = "Aceptar";
        this.progressContainer.hidden = alreadyVerified;
        if (!alreadyVerified) this.progress.update(steps.length, "PerfectFlow confirmó la identidad de prueba.");
        if (!this.dialog.open) this.dialog.showModal();
        this.close.focus();
    }

    start() {
        if (this.started) return;
        this.started = true;
        this.progress.render(this.progressContainer);
        this.button.addEventListener("click", this.openKyc);
        this.dialog.addEventListener("close", () => {
            this.stop();
            this.button.focus();
        });
        window.addEventListener("pagehide", this.cancel);
        window.addEventListener("perfectflow:context-changed", this.cancel);
        void this.prepare();
    }
}
