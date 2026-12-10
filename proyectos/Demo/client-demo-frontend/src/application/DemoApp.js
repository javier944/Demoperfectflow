import { describeProviderMessage } from "../utils/describeProviderMessage.js";
import ProfileIndicator from "../components/ProfileIndicator.js";
import VerifiedCustomerProfile from "../components/VerifiedCustomerProfile.js";
import Cashier from "../components/Cashier.js";
import KycFlow from "./KycFlow.js";
import IdentityPortalFlow from "./IdentityPortalFlow.js";
import { AlertPopup } from "../components/AlertPopup.js";
import DemoApi from "./DemoApi.js";
import ManualVerificationFlow from "./ManualVerificationFlow.js";
import WithdrawalFlow from "./WithdrawalFlow.js";
import DepositFlow from "./DepositFlow.js";
import ScenarioLabView from "./ScenarioLabView.js";
import DemoPortalAccess from "../components/DemoPortalAccess.js";



const LOCAL_PORTAL_PATHS = /^\/(?:identity-liveness|identity-session|kyc-session|withdrawal|account-verification)\//;
const PRIVATE_LAN_HOST = /^(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Coordina la demostración y aplica el contexto devuelto por el backend. */
export default class DemoApp {
    constructor({ logo = null } = {}) {
        this.logo = logo;
        this.CLIENT_API_URL = globalThis.location?.origin || "";
    }

    getSafeExternalUrl = (value) => {
        try {
            const url = new URL(value);
            if (!["http:", "https:"].includes(url.protocol)) return null;
            const current = globalThis.location;
            if (
                current &&
                LOOPBACK_HOSTS.has(current.hostname) &&
                PRIVATE_LAN_HOST.test(url.hostname) &&
                LOCAL_PORTAL_PATHS.test(url.pathname)
            ) {
                return `${current.origin}${url.pathname}${url.search}${url.hash}`;
            }
            return url.href;
        } catch {
            return null;
        }
    };

    showAlert = (title, message, type = "warning") => {
        new AlertPopup({ title, message: describeProviderMessage(message), type }).open();
    };

    setOperationText = (id, value) => {
        const element = document.getElementById(id);
        if (element) element.textContent = describeProviderMessage(value);
    };

    setOperationButtons = (disabled) => {
        for (const button of document.querySelectorAll(
            "#cashierButton, #manualVerificationAccountButton, #startKycSimulation, #openLivenessSessionButton, #openIdentitySessionButton",
        )) button.disabled = disabled || (button.id === "manualVerificationAccountButton" && this.identityVerified !== true);
        this.operationsDisabled = disabled;
        this.cashier?.updateVerificationAccess();
    };

    setManualVerificationAllowed(allowed, state = "ready") {
        this.identityVerified = allowed === true;
        const button = document.getElementById("manualVerificationAccountButton");
        if (button) {
            button.disabled = this.operationsDisabled || !this.identityVerified;
            button.title = this.identityVerified ? "" : state === "loading" ? "Consultando identidad…" :
                state === "error" ? "No se pudo comprobar la identidad." : "Disponible para clientes con identidad verificada.";
        }
        this.cashier?.updateVerificationAccess();
    }

    applyDemoConfig(config) {
        this.setManualVerificationAllowed(false, "loading");
        this.demoConfig = config;
        this.api.setDemoConfig(config);
        void this.api.registerProfileEvidence?.().catch(() => {});
        this.processor.update(config.paymentProcessor ? "Configurado" : null);
        this.bank.update(config.clabeLast4 ? "CLABE •••• " + config.clabeLast4 : null);
        this.verifiedProfile.render(null, config.websiteUsernameId, config.apiConfigured === false ? "error" : "loading");
        if (this.withdrawal) {
            this.withdrawal.WEBSITE_USERNAME_ID = config.websiteUsernameId;
            const prefix = "perfectFlow.withdrawal:" + this.CLIENT_API_URL + ":" + config.websiteUsernameId + ":";
            const storageKey = prefix + (config.customerContext || config.sessionContext);
            this.withdrawal.withdrawalStorageKey = storageKey;
            try {
                const storage = window.sessionStorage;
                const intentKey = storageKey + ":intent";
                const legacyKey = prefix + config.sessionContext + ":intent";
                let intent = storage.getItem(intentKey);
                if (!intent && legacyKey !== intentKey) {
                    intent = storage.getItem(legacyKey);
                    if (intent) {
                        storage.setItem(intentKey, intent);
                        storage.removeItem(legacyKey);
                    }
                }
                this.withdrawal.lastIntentKey = intent;
            } catch {}
        }
        if (this.manual) this.manual.WEBSITE_USERNAME_ID = config.websiteUsernameId;
    }

    rememberDemoScenario(config) {
        try {
            if (config.scenarioId) window.sessionStorage.setItem("perfectFlow.demo.scenario", config.scenarioId);
            if (config.profileScenarioId) window.sessionStorage.setItem("perfectFlow.demo.profile", config.profileScenarioId);
            else window.sessionStorage.removeItem("perfectFlow.demo.profile");
        } catch {}
    }

    clearOperationState = ({ reset = false } = {}) => {
        this.deposits.stopDepositValidationWatch();
        this.deposits.clearProgress();
        this.deposits.retryRequestBody = null;
        this.deposits.retryDeposit = null;
        this.manual.cancel();
        if (reset) {
            this.deposits.progressPopup = null;
            this.deposits.progressParts = null;
            this.withdrawal.stopWithdrawalPolling();
            this.withdrawal.withdrawalSession = null;
            this.withdrawal.clearWithdrawalEvidence();
            const popup = this.withdrawal.withdrawalPopup;
            this.withdrawal.withdrawalPopup = null;
            popup?.close();
            document.querySelector("#modalRoot .alert-modal")?.closest(".overlay")?.remove();
        } else {
            this.withdrawal.dismissWithdrawal();
        }
        this.setOperationText("manualVerificationStatus", "");
        this.setOperationText("withdrawalStatusMessage", "");
        this.setOperationText("operationNotice", "");
        this.setOperationText("identityPortalStatus", "");
        this.identityPortal?.cancel();
        this.kyc.cancel();
    };

    rememberScenarioResult = (operation, data) => {
        this.scenarioLab?.rememberOperation({
            path: "/client-api/" + operation,
            original: data,
            ok: data.success !== false,
        });
    };

    isOperating = () => Boolean(
        this.deposits?.depositInFlight ||
        this.manual?.busy ||
        this.withdrawal?.opening || this.withdrawal?.withdrawalPopup || this.identityPortal?.busy || this.kyc?.isBusy,
    );

    selectScenario = async (scenarioId) => {
        if (scenarioId === this.demoConfig.scenarioId) return this.demoConfig;
        if (this.isOperating()) {
            throw new Error("Espera a que termine la operación abierta antes de cambiar de escenario.");
        }
        return this.loadScenario(() => this.api.getDemoConfig(scenarioId));
    };

    saveScenario = async (values) => {
        if (this.isOperating()) {
            throw new Error("Espera a que termine la operación abierta antes de aplicar otros datos.");
        }
        return this.loadScenario(() => this.api.saveDemoConfig(values));
    };

    async loadScenario(getConfig) {
        const config = await getConfig();
        if (this.isOperating()) {
            throw new Error("Espera a que termine la operación abierta antes de cambiar de escenario.");
        }
        if ((config.customerContext || config.websiteUsernameId) !==
            (this.demoConfig.customerContext || this.demoConfig.websiteUsernameId)) {
            this.clearOperationState();
        }
        this.activateScenario(config);
        return config;
    }

    activateScenario(config) {
        this.applyDemoConfig(config);
        this.rememberDemoScenario(config);
        void this.manual.refreshContext().catch(error => this.setOperationText("manualVerificationStatus", error.message));
        this.setOperationButtons(config.apiConfigured === false);
        if (config.apiConfigured !== false) void this.kyc.prepare();
    }

    resetScenario = ({ refreshIdentity = true } = {}) => {
        this.clearOperationState({ reset: true });
        const { websiteUsernameId, sessionContext } = this.demoConfig;
        try {
            const storage = window.sessionStorage;
            const prefix = "perfectFlow.withdrawal:" + this.CLIENT_API_URL + ":";
            storage.removeItem(this.withdrawal.withdrawalStorageKey);
            storage.removeItem(this.withdrawal.withdrawalStorageKey + ":intent");
            storage.removeItem("perfect-flow-manual:" + websiteUsernameId);
            storage.removeItem("perfect-flow-manual:v2:" + this.CLIENT_API_URL + ":" + sessionContext);
            storage.removeItem("perfectFlow.liveness:" + this.CLIENT_API_URL + ":" + websiteUsernameId + ":intent");
            for (let index = storage.length - 1; index >= 0; index--) {
                const key = storage.key(index);
                if (!key?.startsWith(prefix)) continue;
                const match = /^(.*):[a-f0-9]{64}(?::intent)?$/.exec(key.slice(prefix.length));
                if (match?.[1] === websiteUsernameId) storage.removeItem(key);
            }
        } catch {}
        this.withdrawal.lastIntentKey = null;
        if (refreshIdentity) void this.kyc.prepare();
    };

    resetCustomerScenario = async ({ scenarioCleared }) => {
        this.resetScenario({ refreshIdentity: !scenarioCleared });
        if (scenarioCleared) return this.restoreDefaultScenario();
    };

    resetAllScenarios = async () => {
        this.resetScenario({ refreshIdentity: false });
        try {
            const storage = window.sessionStorage;
            const withdrawalPrefix = "perfectFlow.withdrawal:" + this.CLIENT_API_URL + ":";
            const livenessPrefix = "perfectFlow.liveness:" + this.CLIENT_API_URL + ":";
            const manualPrefix = "perfect-flow-manual:v2:" + this.CLIENT_API_URL + ":";
            for (const { websiteUsernameId } of this.demoConfig.scenarios || []) {
                if (websiteUsernameId) storage.removeItem("perfect-flow-manual:" + websiteUsernameId);
            }
            for (let index = storage.length - 1; index >= 0; index--) {
                const key = storage.key(index);
                if (key?.startsWith(withdrawalPrefix) || key?.startsWith(livenessPrefix) || key?.startsWith(manualPrefix)) {
                    storage.removeItem(key);
                }
            }
        } catch {}
        return this.restoreDefaultScenario();
    };

    async restoreDefaultScenario() {
        this.setOperationButtons(true);
        const labButton = document.getElementById("openScenarioLab");
        labButton.disabled = true;
        try { window.sessionStorage.removeItem("perfectFlow.demo.scenario"); } catch {}
        const config = await this.api.getDemoConfig(this.demoConfig.profileScenarioId || null);
        this.activateScenario(config);
        labButton.disabled = false;
        return config;
    }

    async start() {
        if (this.started) return;
        this.started = true;
        if (this.logo) document.getElementById("demoBrand").src = this.logo;
        this.setOperationButtons(true);
        const labButton = document.getElementById("openScenarioLab");
        labButton.disabled = true;
        const access = document.getElementById("demoAccess");
        const workspace = document.getElementById("demoWorkspace");
        const portal = new DemoPortalAccess(this.CLIENT_API_URL);
        if (access) {
            if (this.logo) document.getElementById("demoAccessBrand").src = this.logo;
            await portal.render(access);
            const signOut = document.getElementById("demoSignOut");
            signOut.hidden = false;
            signOut.addEventListener("click", async () => {
                signOut.disabled = true;
                try {
                    await portal.request("logout", {});
                    window.location.reload();
                } catch (error) {
                    this.showAlert("No se pudo cerrar la sesión", error.message);
                    signOut.disabled = false;
                }
            });
        }
        this.portal = portal;
        if (access) access.hidden = true;
        if (workspace) workspace.hidden = false;
        this.verifiedProfile = new VerifiedCustomerProfile(document.querySelector(".hero-card"));
        this.verifiedProfile.render(null, null, "loading");
        this.processor = new ProfileIndicator();
        this.processor.render(document.getElementById("processorSummary"));
        this.bank = new ProfileIndicator();
        this.bank.render(document.getElementById("bankClabeSummary"));
        this.api = new DemoApi({
            CLIENT_API_URL: this.CLIENT_API_URL,
            getSafeExternalUrl: this.getSafeExternalUrl,
            request: this.portal.send,
        });

        let config;
        try {
            let savedScenario;
            let savedProfile;
            try {
                savedScenario = window.sessionStorage.getItem("perfectFlow.demo.scenario");
                savedProfile = window.sessionStorage.getItem("perfectFlow.demo.profile");
            } catch {}
            try {
                config = await this.api.getDemoConfig(savedScenario || undefined);
            } catch (error) {
                if (!savedScenario) throw error;
                try { config = await this.api.getDemoConfig(savedProfile || undefined); } catch { config = await this.api.getDemoConfig(null); }
            }
        } catch (error) {
            this.processor.update(null, "error");
            this.bank.update(null, "error");
            this.setOperationText("kycStatusSummary", "No disponible");
            this.verifiedProfile.render(null, null, "error");
            this.showAlert("Conexión pendiente", error.message);
            document.getElementById("openScenarioLab").disabled = true;
            return;
        }

        this.kyc = new KycFlow(this.CLIENT_API_URL, this.api);
        this.kyc.onProfileStatus = (data, state) => {
            this.verifiedProfile.render(data, this.demoConfig?.websiteUsernameId, state);
            this.setManualVerificationAllowed(state === "ready" && data?.alreadyVerified === true, state);
        };
        this.kyc.onProfileRefresh = () => void this.kyc.prepare();
        this.kyc.onResult = (data) => this.rememberScenarioResult("kyc/simulation/complete", data);
        this.identityPortal = new IdentityPortalFlow({
            api: this.api,
            getSafeExternalUrl: this.getSafeExternalUrl,
            getCustomerId: () => this.demoConfig?.websiteUsernameId || "",
            onResult: (operation, data) => this.rememberScenarioResult(operation, data),
            onVerified: () => void this.kyc.prepare(),
        });
        this.withdrawal = new WithdrawalFlow({
            CLIENT_API_URL: this.CLIENT_API_URL,
            api: this.api,
            getSafeExternalUrl: this.getSafeExternalUrl,
            showAlert: this.showAlert,
            onResult: (data) => {
                this.rememberScenarioResult("withdrawals/session", data);
                if (["approved", "completed"].includes(data.status)) void this.kyc.prepare();
            },
        });
        this.deposits = new DepositFlow({
            CLIENT_API_URL: this.CLIENT_API_URL,
            api: this.api,
            setOperationText: this.setOperationText,
            showAlert: this.showAlert,
            getScenario: () => this.demoConfig,
            onVerification: (trackingCode) => this.cashier.open({ operation: "verification", trackingCode }),
            onWithdrawal: () => this.cashier.open({ operation: "withdrawal" }),
            onResult: (data) => this.rememberScenarioResult("deposits/simulate", data),
        });
        this.manual = new ManualVerificationFlow({
            CLIENT_API_URL: this.CLIENT_API_URL,
            api: this.api,
            getSafeExternalUrl: this.getSafeExternalUrl,
            onResult: (data) => {
                this.rememberScenarioResult("accounts/verification-session", data);
                if (data.success === true && data.status === "verified" && data.websiteUsernameId === this.demoConfig?.websiteUsernameId) {
                    void this.kyc.prepare();
                }
            },
        });
        this.applyDemoConfig(config);
        this.rememberDemoScenario(config);
        this.cashier = new Cashier(this.deposits, this.withdrawal, this.manual,
            () => this.identityVerified === true && this.operationsDisabled !== true);
        this.scenarioLab = new ScenarioLabView({
            CLIENT_API_URL: this.CLIENT_API_URL,
            sessionContext: config.sessionContext,
            demoConfig: config,
            request: this.api.request,
            selectScenario: this.selectScenario,
            saveScenario: this.saveScenario,
            isOperating: this.isOperating,
            afterReset: this.resetCustomerScenario,
            afterResetAll: this.resetAllScenarios,
            onCashier: this.cashier.open,
            onKyc: this.kyc.openKyc,
            onOpenLivenessSession: this.identityPortal.openLivenessSession,
            onOpenIdentitySession: this.identityPortal.openExistingIdentitySession,
        });

        this.kyc.getIdentity = () => this.scenarioLab.readIdentity();
        this.kyc.openIdentityLab = this.scenarioLab.openIdentity;

        labButton.addEventListener("click", this.scenarioLab.render);
        labButton.disabled = false;
        document.getElementById("cashierButton").addEventListener("click", () => this.cashier.open());
        document.getElementById("manualVerificationAccountButton")
            .addEventListener("click", () => this.cashier.openVerification());
        document.getElementById("openLivenessSessionButton")
            ?.addEventListener("click", () => void this.identityPortal.openLivenessSession());
        document.getElementById("openIdentitySessionButton")
            ?.addEventListener("click", () => void this.identityPortal.openIdentitySession());

        window.addEventListener("perfectflow:context-changed", () => {
            this.clearOperationState();
            this.scenarioLab.stop();
            this.showAlert(
                "Cambió el cliente",
                "El seguimiento anterior se detuvo. Recarga antes de iniciar otra operación.",
            );
            this.setOperationButtons(true);
            document.getElementById("openScenarioLab").disabled = true;
        }, { once: true });

        this.manual.start();
        this.withdrawal.start();
        this.identityPortal.start();
        this.setOperationButtons(config.apiConfigured === false);
        if (config.apiConfigured !== false) this.kyc.start();
        else this.setOperationText("kycStatusSummary", "No disponible");
    }
}
