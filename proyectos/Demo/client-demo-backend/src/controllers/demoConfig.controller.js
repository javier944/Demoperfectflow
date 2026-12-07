import { normalizeDemoMac } from "../services/demoDeviceEvidence.js";
import { demoSessionContext } from "../middlewares/demoContext.middleware.js";
import { publicDemoScenarios, registerCustomScenario, scenarioWithMode, selectDemoScenario } from "../config/demoScenarios.js";

const text = value => typeof value === "string" ? value.trim() : "";
const name = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .’'&-]{0,199}$/u;

/** Fija en el servidor los datos que utilizarán las solicitudes del cajero. */
export function saveDemoScenario(req, res) {
    res.set("Cache-Control", "no-store");
    const input = req.body || {};
    const preset = typeof input.scenarioId === "string" ? selectDemoScenario(input.scenarioId) : null;
    if (!preset || preset.custom || preset.id !== preset.presetId) {
        return res.status(400).json({ success: false, code: "DEMO_SCENARIO_INVALID", message: "Elige un escenario disponible del laboratorio." });
    }
    const fixedCustomerId = req.demoScenario?.websiteUsernameId ||
        (process.env.DEMO_WEBSITE_USERNAME_ID || process.env.DEMO_WEB_SITE_ID || "").trim();
    const websiteUsernameId = text(input.websiteUsernameId) || fixedCustomerId;
    const customerName = text(input.customerName).toUpperCase();
    const paymentProcessor = text(input.paymentProcessor);
    const beneficiaryName = text(input.beneficiaryName).toUpperCase();
    const clabe = text(input.clabe);
    const bankRfc = text(input.bankRfc).toUpperCase() || null;
    const email = text(input.email);
    const phone = text(input.phone);
    const registrationDeviceMac = normalizeDemoMac(input.registrationDeviceMac);
    const deviceMac = normalizeDemoMac(input.deviceMac);
    const issues = {};
    if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(websiteUsernameId) || (fixedCustomerId && websiteUsernameId !== fixedCustomerId)) {
        issues.websiteUsernameId = "Los datos deben corresponder al cliente activo para conservar su historial.";
    }
    if (!name.test(customerName)) issues.customerName = "Introduce un nombre de cliente válido.";
    if (!/^[a-zA-Z0-9._:-]{1,100}$/.test(paymentProcessor)) issues.paymentProcessor = "Introduce el identificador de tu procesador.";
    if (!name.test(beneficiaryName)) issues.beneficiaryName = "Introduce un nombre de titular válido.";
    if (!/^\d{18}$/.test(clabe)) issues.clabe = "Introduce una CLABE de 18 dígitos.";
    if ((input.bankRfc != null && typeof input.bankRfc !== "string") || (bankRfc && !/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(bankRfc))) {
        issues.bankRfc = "Introduce un RFC de 12 o 13 caracteres, o deja el campo vacío.";
    }
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) issues.email = "Introduce un correo válido del cliente.";
    if (!/^\+?[0-9]{7,15}$/.test(phone)) issues.phone = "Introduce un teléfono válido del cliente con clave de país.";
    for (const [key, value] of [["registrationDeviceMac", registrationDeviceMac], ["deviceMac", deviceMac]]) {
        if (input[key] != null && (typeof input[key] !== "string" || input[key].trim()) && !value) issues[key] = "Ingresa una MAC unicast válida, o déjala vacía."; 
    }
    if (Object.keys(issues).length) {
        return res.status(400).json({ success: false, code: "DEMO_SCENARIO_FIELDS_INVALID", message: Object.values(issues)[0], details: issues });
    }
    const scenario = registerCustomScenario(preset, { profileScenarioId: req.demoScenario?.profileScenarioId,
        websiteUsernameId, customerName, paymentProcessor, beneficiaryName, clabe, bankRfc, email, phone, registrationDeviceMac, deviceMac, operatorId: req.demoPortalOperatorId });
    if (!scenario) {
        return res.status(429).json({ success: false, code: "DEMO_SCENARIO_LIMIT", message: "El laboratorio alcanzó su capacidad de capturas temporales. Vuelve a usar un escenario disponible." });
    }
    req.demoScenario = scenario;
    return getDemoProcessorConfig(req, res);
}

/** Muestra la configuración efectiva del proceso, sin entregar las credenciales. */
export const getDemoProcessorConfig = (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const scenario = req.demoScenario;
    const clabe = scenario?.clabe || String(process.env.DEMO_BANK_CLABE || "").trim();
    const paymentProcessor = scenario?.paymentProcessor || process.env.DEMO_PAYMENT_PROCESSOR || null;
    let response = {
        success: true,
        scenarios: publicDemoScenarios(scenario),
        scenarioId: scenario?.id || null,
        scenarioPresetId: scenario?.presetId || scenario?.id || null,
        profileScenarioId: scenario?.profileScenarioId || null,
        restoreScenarioId: scenario?.profileScenarioId ? scenarioWithMode(scenario.profileScenarioId, scenario.presetId) : null,
        customScenario: scenario?.custom === true,
        scenarioDefaults: scenario && !scenario.custom ? {
            websiteUsernameId: scenario.websiteUsernameId,
            customerName: scenario.customerName,
            paymentProcessor,
            clabe,
            beneficiaryName: scenario.beneficiaryName,
            bankRfc: scenario.bankRfc,
            email: scenario.email || "", phone: scenario.phone || "", registrationDeviceMac: "", deviceMac: ""
        } : null,
        kycDefaults: scenario?.fiscal || null,
        confirmedData: scenario?.confirmedData ?? null,
        paymentProcessor,
        sessionContext: demoSessionContext(scenario),
        customerContext: demoSessionContext(scenario, false),
        websiteUsernameId: scenario?.websiteUsernameId || (process.env.DEMO_WEBSITE_USERNAME_ID || process.env.DEMO_WEB_SITE_ID || "").trim(),
        customerName: scenario?.customerName || process.env.DEMO_CUSTOMER_NAME || "",
        clabeLast4: /^\d{18}$/.test(clabe) ? clabe.slice(-4) : null,
        processorConfigured: /^\d{18}$/.test(clabe) && Boolean(scenario?.beneficiaryName || process.env.DEMO_BANK_ACCOUNT_HOLDER?.trim()) && Boolean(paymentProcessor),
        apiConfigured: Boolean(process.env.PERFECT_FLOW_API_URL && process.env.PERFECT_FLOW_CLIENT_ID && process.env.PERFECT_FLOW_API_KEY)
    };
    if (res.locals?.demoTrace) {
        res.setHeader("Cache-Control", "no-store");
        response = {
            ...response,
            demoTrace: {
                ...res.locals.demoTrace,
                redacted: false
            }
        };
    }
    return res.status(200).json(response);
};
