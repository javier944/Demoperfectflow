/**
 * Política de proveedores de identidad PLD (Amazon AWS y Verificamex).
 * Permite operar con un solo proveedor, en modo complementario (AWS + Verificamex oficial)
 * o con respaldo seguro, calculando explícitamente los servicios cubiertos y descubiertos.
 */
export const IDENTITY_PROVIDERS = ["aws", "verificamex"];
export const IDENTITY_COMPLEMENTS = ["verificamex", "none"];

export const IDENTITY_SERVICES = [
    { id: "ine_ocr_front", label: "OCR frontal del INE" },
    { id: "ine_ocr_back", label: "OCR reverso del INE" },
    { id: "face_comparison", label: "Comparación facial" },
    { id: "face_liveness", label: "Prueba de vida" },
    { id: "ine_nominal", label: "Validación oficial INE (Lista Nominal)", official: true },
    { id: "curp_renapo", label: "Validación oficial CURP (RENAPO)", official: true }
];

/** Las únicas rutas implementadas son Verificamex integral y AWS + complemento oficial. */
export const inferIdentityServiceAssignments = (primaryProvider, officialComplement) => Object.fromEntries(
    IDENTITY_SERVICES.map(({ id, official }) => [id, official
        ? (primaryProvider === "verificamex" || officialComplement === "verificamex" ? "verificamex" : "none")
        : primaryProvider])
);

const pickIdentityAssignments = (input, primary, complement) => {
    if (input === undefined || input === null) return inferIdentityServiceAssignments(primary, complement);
    return Object.fromEntries(IDENTITY_SERVICES.map(({ id }) => [id,
        ["aws", "verificamex", "none"].includes(input[id]) ? input[id] : "none"]));
};

const DEFAULT_TIMEOUTS = {
    aws: 20,
    verificamex: 25
};

const limits = {
    timeoutSeconds: [1, 45]
};

export const defaultIdentityProviderPolicy = () => ({
    version: 0,
    primaryProvider: "verificamex",
    officialComplement: "verificamex",
    fallbackEnabled: false,
    providers: {
        aws: { enabled: false, timeoutSeconds: DEFAULT_TIMEOUTS.aws },
        verificamex: { enabled: true, timeoutSeconds: DEFAULT_TIMEOUTS.verificamex }
    }
});

export const pickIdentityProviderPolicy = input => {
    const fallbackDefaults = defaultIdentityProviderPolicy();
    const aws = input?.providers?.aws || {};
    const verificamex = input?.providers?.verificamex || {};
    const primaryProvider = input?.primaryProvider || fallbackDefaults.primaryProvider;
    const officialComplement = input?.officialComplement ?? fallbackDefaults.officialComplement;
    return {
        primaryProvider,
        officialComplement,
        serviceAssignments: pickIdentityAssignments(input?.serviceAssignments, primaryProvider, officialComplement),
        fallbackEnabled: Boolean(input?.fallbackEnabled),
        providers: {
            aws: {
                enabled: Boolean(aws.enabled),
                timeoutSeconds: aws.timeoutSeconds ?? DEFAULT_TIMEOUTS.aws
            },
            verificamex: {
                enabled: Boolean(verificamex.enabled),
                timeoutSeconds: verificamex.timeoutSeconds ?? DEFAULT_TIMEOUTS.verificamex
            }
        }
    };
};

export const identityProviderMode = policy => {
    const clean = pickIdentityProviderPolicy(policy);
    if (clean.primaryProvider === "verificamex") return "verificamex_v3";
    return clean.officialComplement === "verificamex" ? "aws_verificamex_hybrid" : "aws_only";
};

export const identityFallbackProvider = policy => {
    const clean = pickIdentityProviderPolicy(policy);
    if (!clean.fallbackEnabled) return null;
    const secondary = clean.primaryProvider === "aws" ? "verificamex" : "aws";
    return clean.providers[secondary]?.enabled ? secondary : null;
};

/** Cobertura de servicios prevista y disponibilidad local; nunca equivale a conectividad remota. */
export const evaluateIdentityCoverage = (policy, readiness = null) => {
    const clean = pickIdentityProviderPolicy(policy);
    const primary = clean.primaryProvider;
    const fallback = identityFallbackProvider(clean);
    const expected = inferIdentityServiceAssignments(primary, clean.officialComplement);
    const providerReadiness = provider => {
        const value = readiness?.[provider];
        if (!readiness) return { configured: null, activatable: null };
        return typeof value === "object" && value !== null
            ? { configured: value.configured === true, activatable: value.activatable === true }
            : { configured: value === true, activatable: value === true };
    };
    const services = IDENTITY_SERVICES.map(({ id, label, official }) => {
        const assignedProvider = clean.serviceAssignments[id];
        const compatible = assignedProvider === expected[id] && assignedProvider !== "none" && (!official || assignedProvider === "verificamex");
        const planned = compatible && clean.providers[assignedProvider]?.enabled === true;
        const { configured, activatable } = providerReadiness(assignedProvider);
        return { id, label, assignedProvider, provider: assignedProvider === "none" ? null : assignedProvider,
            covered: planned && activatable !== false, planned, compatible, configured, activatable: planned && activatable === true };
    });
    const fullVideo = primary === "verificamex" && clean.providers.verificamex.enabled;
    const vmexReadiness = providerReadiness("verificamex");
    services.push({ id: "liveness_full_video", label: "Video completo de prueba de vida", assignedProvider: fullVideo ? "verificamex" : "none",
        covered: fullVideo && vmexReadiness.activatable !== false, planned: fullVideo, provider: fullVideo ? "verificamex" : null,
        configured: readiness ? fullVideo && vmexReadiness.configured === true : null, advisoryOnly: true });
    const required = services.filter(item => !item.advisoryOnly);
    const uncoveredServices = required.filter(item => !item.covered).map(({ id, label }) => ({ id, label }));
    const plannedComplete = required.every(item => item.planned);
    const requiredConfigured = readiness !== null && required.every(item => item.configured && item.planned);
    const requiredActivatable = readiness !== null && required.every(item => item.activatable);
    // AWS no puede sustituir una sesión integral Verificamex porque no cubre las fuentes oficiales.
    const fallbackComplete = !clean.fallbackEnabled || (fallback === "verificamex" && clean.providers.verificamex.enabled);
    const fallbackConfigured = !clean.fallbackEnabled || (fallbackComplete && vmexReadiness.activatable === true);
    const evidenceComplete = fullVideo && vmexReadiness.activatable !== false;
    const notices = [];
    if (primary === "aws" && (!clean.serviceAssignments.ine_nominal || clean.serviceAssignments.ine_nominal !== "verificamex" || clean.serviceAssignments.curp_renapo !== "verificamex")) {
        notices.push("Sin complemento oficial completo quedan comprobaciones INE (Lista Nominal) o CURP (RENAPO) pendientes.");
    }
    if (primary === "aws") notices.push("AWS conserva referencia y fotogramas de auditoría; no entrega video completo de prueba de vida.");
    if (!clean.fallbackEnabled) notices.push("Sin respaldo automático ante indisponibilidad del proveedor principal.");
    else if (!fallbackComplete) notices.push("El respaldo seleccionado no cubre los controles oficiales; no sustituye el flujo integral.");
    if (!plannedComplete) notices.push("Falta cobertura requerida o la combinación de servicios no está implementada.");
    return {
        mode: identityProviderMode(clean), primaryProvider: primary,
        officialComplement: primary === "verificamex" ? "verificamex" : clean.officialComplement,
        fallbackProvider: fallback, fallbackComplete, fallbackConfigured: readiness ? fallbackConfigured : null,
        singleProvider: !fallback && primary === "verificamex" || !fallback && primary === "aws" && clean.officialComplement === "none",
        completeCoverage: uncoveredServices.length === 0, plannedComplete, evidenceComplete,
        configured: readiness ? requiredConfigured : null,
        activatable: readiness ? plannedComplete && requiredActivatable && fallbackConfigured : false,
        uncoveredServices, services, notices
    };
};

/** Instantánea consumida exclusivamente por la sesión iniciada; no incluye credenciales ni datos del titular. */
export const snapshotIdentityProviderPolicy = policy => ({
    version: Number.isInteger(policy?.version) && policy.version >= 0 ? policy.version : null,
    ...pickIdentityProviderPolicy(policy)
});

export const validateIdentityProviderPolicy = input => {
    const errors = [];
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        return ["Envía una configuración de identidad válida."];
    }
    if (!IDENTITY_PROVIDERS.includes(input.primaryProvider)) {
        errors.push("El proveedor principal de identidad debe ser Amazon AWS o Verificamex.");
    }
    if (input.officialComplement !== undefined && !IDENTITY_COMPLEMENTS.includes(input.officialComplement)) {
        errors.push("El complemento oficial de INE/CURP debe ser Verificamex o ninguno.");
    }
    if (typeof input.fallbackEnabled !== "boolean") {
        errors.push("Indica si el respaldo automático de identidad está activo.");
    }
    if (!input.providers || typeof input.providers !== "object" || Array.isArray(input.providers)) {
        errors.push("Falta la configuración de los conectores de identidad.");
        return errors;
    }

    const enabled = [];
    for (const provider of IDENTITY_PROVIDERS) {
        const config = input.providers[provider];
        if (!config || typeof config !== "object" || Array.isArray(config)) {
            errors.push(`Falta la configuración de ${provider}.`);
            continue;
        }
        if (typeof config.enabled !== "boolean") {
            errors.push(`El estado activo de ${provider} debe ser booleano.`);
        } else if (config.enabled) {
            enabled.push(provider);
        }
        const [min, max] = limits.timeoutSeconds;
        if (!Number.isInteger(config.timeoutSeconds) || config.timeoutSeconds < min || config.timeoutSeconds > max) {
            errors.push(`La espera de comunicación de ${provider} debe ser un entero entre ${min} y ${max} segundos.`);
        }
    }

    if (!enabled.length) {
        errors.push("Debe permanecer activo al menos un proveedor de identidad.");
    }
    if (IDENTITY_PROVIDERS.includes(input.primaryProvider) && !input.providers[input.primaryProvider]?.enabled) {
        errors.push("El proveedor principal de identidad debe estar activo.");
    }
    if (input.fallbackEnabled && enabled.length < 2) {
        errors.push("El respaldo automático requiere tener activos Amazon AWS y Verificamex.");
    }
    if (input.primaryProvider === "aws" && input.officialComplement === "verificamex" && !input.providers.verificamex?.enabled) {
        errors.push("El complemento oficial requiere mantener activo Verificamex.");
    }
    if (input.primaryProvider === "verificamex" && input.officialComplement === "none") {
        errors.push("Verificamex integral siempre incluye validación oficial INE y CURP.");
    }
    if (input.serviceAssignments !== undefined) {
        const assignments = input.serviceAssignments;
        if (!assignments || typeof assignments !== "object" || Array.isArray(assignments) ||
            Object.keys(assignments).length !== IDENTITY_SERVICES.length ||
            !IDENTITY_SERVICES.every(({ id }) => Object.hasOwn(assignments, id) && ["aws", "verificamex", "none"].includes(assignments[id]))) {
            errors.push("Indica exactamente una asignación válida para los seis servicios de identidad.");
        }
    }
    const coverage = evaluateIdentityCoverage(input);
    for (const service of coverage.services.filter(item => !item.advisoryOnly && !item.planned)) {
        errors.push(service.assignedProvider === "none"
            ? "La configuración no cubre el servicio requerido: " + service.label + "."
            : "La combinación o el proveedor de " + service.label + " no está habilitado o implementado en este flujo.");
    }
    if (input.fallbackEnabled && input.primaryProvider === "verificamex") {
        errors.push("Amazon AWS no es un respaldo integral de Verificamex: faltan las validaciones oficiales INE y CURP.");
    }
    return errors;
};

export const describeIdentityPolicyChanges = (before, after) => {
    const changes = [];
    const compare = (field, previousValue, nextValue) => {
        if (previousValue !== nextValue) {
            changes.push({ field, before: previousValue, after: nextValue });
        }
    };
    compare("primaryProvider", before.primaryProvider, after.primaryProvider);
    compare("officialComplement", before.officialComplement, after.officialComplement);
    compare("fallbackEnabled", before.fallbackEnabled, after.fallbackEnabled);
    const beforeAssignments = pickIdentityProviderPolicy(before).serviceAssignments;
    const afterAssignments = pickIdentityProviderPolicy(after).serviceAssignments;
    for (const { id } of IDENTITY_SERVICES) {
        compare(`serviceAssignments.${id}`, beforeAssignments[id], afterAssignments[id]);
    }
    for (const provider of IDENTITY_PROVIDERS) {
        for (const field of ["enabled", "timeoutSeconds"]) {
            compare(
                `providers.${provider}.${field}`,
                before.providers[provider][field],
                after.providers[provider][field]
            );
        }
    }
    return changes;
};
