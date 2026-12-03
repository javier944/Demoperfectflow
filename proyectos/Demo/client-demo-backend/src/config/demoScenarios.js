import { randomUUID } from "node:crypto";

// Un unico jugador para ambos modos de verificacion bancaria.
const demoProfile = {
    websiteUsernameId: "pf-lab-bank-validation",
    customerName: "DANIEL RIVERA MORALES",
    phone: "+12025550123", email: "jugador.demo@example.test", // Datos reservados para el perfil ficticio.
    fiscal: { nombres: "DANIEL", apellidoPaterno: "RIVERA", apellidoMaterno: "MORALES", fechaNacimiento: "1993-04-22", rfc: null },
    clabe: "002010000000002009"
};
const scenarios = [
    {
        ...demoProfile,
        id: "processor-confirmed",
        label: "Mi procesador confirma que los datos bancarios son auténticos",
        description: "PerfectFlow recibe los datos de una cuenta cuyo titular fue confirmado por el procesador.",
        confirmedData: true
    },
    {
        ...demoProfile,
        id: "bank-validation",
        label: "Mi procesador no puede confirmar los datos bancarios",
        description: "PerfectFlow recibe los datos declarados y confirma el estado mediante el flujo de validación bancaria.",
        confirmedData: false
    }
];

export const defaultScenarioId = scenarios[0].id;

const customScenarios = new Map();
const scenarioLifetime = 4 * 60 * 60 * 1000;
const maximumCustomScenarios = 100;

/** La captura se mantiene solo en la memoria del backend durante la sesión de pruebas. */
export function registerCustomScenario(preset, { profileScenarioId = null, ...fields }) {
    if (customScenarios.size >= maximumCustomScenarios) return null;
    const id = "custom-" + randomUUID();
    const scenario = {
        id,
        presetId: preset.id,
        profileScenarioId,
        custom: true,
        confirmedData: preset.confirmedData,
        ...fields
    };
    const timer = setTimeout(() => customScenarios.delete(id), scenarioLifetime);
    timer.unref();
    customScenarios.set(id, { scenario, timer });
    return scenario;
}

export function clearCustomScenarios() {
    for (const { timer } of customScenarios.values()) clearTimeout(timer);
    customScenarios.clear();
}

export function clearCustomScenariosForCustomer(websiteUsernameId) {
    for (const [id, { scenario, timer }] of customScenarios) {
        if (scenario.websiteUsernameId !== websiteUsernameId) continue;
        clearTimeout(timer);
        customScenarios.delete(id);
    }
}

export function isCustomScenarioId(id) {
    return /^custom-[0-9a-f-]{36}$/.test(id.split("~", 1)[0]);
}

function configuredDemoProfile() {
    const websiteUsernameId = (process.env.DEMO_WEBSITE_USERNAME_ID || process.env.DEMO_WEB_SITE_ID || "").trim();
    if (!websiteUsernameId) return null;
    const customerName = process.env.DEMO_CUSTOMER_NAME?.trim() || "";
    return {
        websiteUsernameId,
        customerName,
        phone: process.env.DEMO_CUSTOMER_PHONE?.trim() || "",
        email: process.env.DEMO_CUSTOMER_EMAIL?.trim() || "",
        beneficiaryName: process.env.DEMO_BANK_ACCOUNT_HOLDER?.trim() || customerName,
        clabe: process.env.DEMO_BANK_CLABE?.trim() || "",
        paymentProcessor: process.env.DEMO_PAYMENT_PROCESSOR?.trim() || "test",
        presetId: defaultScenarioId,
    };
}

/** Selecciona los datos ficticios predefinidos o la captura ya validada. */
export function selectDemoScenario(id = defaultScenarioId) {
    const [profileId, selectedMode, extra] = id.split("~");
    const custom = isCustomScenarioId(profileId);
    const profile = custom ? customScenarios.get(profileId)?.scenario
        : profileId === "configured" ? configuredDemoProfile() : scenarios.find(item => item.id === profileId);
    if (!profile || extra !== undefined || selectedMode === "") return null;
    const mode = scenarios.find(item => item.id === (selectedMode || profile.presetId || profileId));
    if (!mode) return null;
    return {
        paymentProcessor: process.env.DEMO_LAB_PAYMENT_PROCESSOR?.trim() || "test",
        beneficiaryName: profile.customerName,
        bankRfc: null,
        ...profile,
        id,
        presetId: mode.id,
        profileScenarioId: custom ? profile.profileScenarioId : profileId,
        confirmedData: mode.confirmedData,
    };
}

export function scenarioWithMode(profileId, mode) {
    if (profileId === mode) return profileId;
    return profileId + "~" + mode;
}

export function publicDemoScenarios(active) {
    const activeProfileId = active?.id.split("~", 1)[0] || (configuredDemoProfile() && "configured");
    return scenarios.map(({ id, label, description }) => {
        const selectionId = activeProfileId ? scenarioWithMode(activeProfileId, id) : id;
        const { websiteUsernameId, customerName, paymentProcessor, clabe, confirmedData } = selectDemoScenario(selectionId);
        return { id, selectionId, label, description, websiteUsernameId, customerName, paymentProcessor, clabeLast4: clabe.slice(-4), confirmedData };
    });
}
