import { demoRegistrationEvidence } from "../services/demoDeviceEvidence.js";
import { callPerfectFlow, demoCustomer, demoProfileContact, applyResponseHeaders } from "../services/perfectFlowClient.js";

const fiscalFields = ["nombres", "apellidoPaterno", "apellidoMaterno", "fechaNacimiento", "rfc"];

function readFiscalCapture(body) {
    const clean = key => typeof body[key] === "string" ? body[key].trim() : "";
    const fiscal = {
        nombres: clean("nombres"),
        apellidoPaterno: clean("apellidoPaterno"),
        apellidoMaterno: clean("apellidoMaterno"),
        fechaNacimiento: clean("fechaNacimiento"),
        rfc: clean("rfc").toUpperCase() || null
    };
    const issues = {};
    const validName = value => /^(?=.*\p{L})[\p{L}\p{M} .’'&-]{1,150}$/u.test(value);
    if (!validName(fiscal.nombres)) issues.nombres = "Introduce los nombres.";
    if (!validName(fiscal.apellidoPaterno)) issues.apellidoPaterno = "Introduce el apellido paterno.";
    if ((body.apellidoMaterno != null && typeof body.apellidoMaterno !== "string") ||
        (fiscal.apellidoMaterno && !validName(fiscal.apellidoMaterno))) {
        issues.apellidoMaterno = "Introduce un apellido materno válido, o deja el campo vacío.";
    }
    const date = new Date(fiscal.fechaNacimiento + "T00:00:00.000Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fiscal.fechaNacimiento) ||
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== fiscal.fechaNacimiento ||
        date.getUTCFullYear() < 1800 || date.getTime() > Date.now()) {
        issues.fechaNacimiento = "Introduce una fecha de nacimiento válida.";
    }
    if ((body.rfc != null && typeof body.rfc !== "string") ||
        (fiscal.rfc && !/^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(fiscal.rfc))) {
        issues.rfc = "Introduce un RFC personal de 13 caracteres, o deja el campo vacío.";
    }
    return { fiscal, issues };
}

/** Registra el perfil KYC del escenario llamando la API real /api/v1/rfc/profile. */
export async function confirmSimulatedIdentity(req, res) {
    res.set("Cache-Control", "no-store");
    if (!req.demoScenario && process.env.DEMO_SANDBOX_KYC !== "true") {
        let response = {
            success: false,
            code: "SANDBOX_DISABLED",
            message: "Verificación de demostración deshabilitada."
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
        return res.status(403).json(response);
    }
    if (req.body?.simulationConfirmed !== true) {
        let response = {
            success: false,
            code: "CONFIRMATION_REQUIRED",
            message: "Vuelve a iniciar la verificación desde el demo."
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
        return res.status(400).json(response);
    }
    const useCapture = req.demoScenario?.custom ||
        (req.path === "/kyc/simulation/complete" && fiscalFields.some(key => Object.hasOwn(req.body, key)));
    let capturedFiscal;
    if (useCapture) {
        const { fiscal, issues } = readFiscalCapture(req.body);
        if (Object.keys(issues).length) {
            return res.status(400).json({ success: false, code: "DEMO_KYC_FIELDS_INVALID", message: Object.values(issues)[0], details: issues });
        }
        capturedFiscal = fiscal;
    }
    try {
        const body = { ...demoCustomer(req), ...demoProfileContact(req), ...demoRegistrationEvidence(req) };
        const fiscal = capturedFiscal || req.demoScenario?.fiscal || {
            nombres: process.env.DEMO_FISCAL_NOMBRES,
            apellidoPaterno: process.env.DEMO_FISCAL_APELLIDO_PATERNO,
            apellidoMaterno: process.env.DEMO_FISCAL_APELLIDO_MATERNO,
            fechaNacimiento: process.env.DEMO_FISCAL_FECHA_NACIMIENTO,
            rfc: process.env.DEMO_FISCAL_RFC?.trim() || null
        };
        const provider = process.env.DEMO_KYC_PROVIDER?.trim() || "merchant_kyc";
        Object.assign(body, fiscal, {
            webSiteKycStatus: "verified",
            kycProvider: provider,
            kycReferenceId: "KYC-verified-" + body.websiteUsernameId
        });
        const result = await callPerfectFlow("/api/v1/rfc/profile", {
            method: "POST",
            body
        });
        applyResponseHeaders(res, result);
        let response = result.data;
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
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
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
        return res.status(status).json(response);
    }
}

/** El comercio comunica exclusivamente el perfil de su cliente de demostración; no registra pagos ni acredita KYC. */
export async function getPaymentProfile(req, res) {
    // El cajero incluye el monto elegido. Solo la identidad se envía a PerfectFlow.
    const amount = req.body?.amount;
    if (amount !== undefined && (!Number.isFinite(amount) || amount < 0.01)) {
        let response = {
            success: false,
            code: "INVALID_AMOUNT",
            message: "Ingresa un monto válido en MXN."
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
        return res.status(400).json(response);
    }
    try {
        const result = await callPerfectFlow("/api/v1/accounts/profile", {
            method: "POST",
            body: { ...demoCustomer(req), ...demoProfileContact(req), ...demoRegistrationEvidence(req) }
        });
        if (result.status < 200 || result.status >= 300) {
            applyResponseHeaders(res, result);
            let response8 = result.data;
            if (res.locals?.demoTrace) {
                res.setHeader("Cache-Control", "no-store");
                response8 = {
                    ...response8,
                    demoTrace: {
                        ...res.locals.demoTrace,
                        redacted: false
                    }
                };
            }
            return res.status(result.status).json(response8);
        }
        const profile = result.data.profile;
        if (!profile?.websiteUsernameId) {
            let response9 = {
                success: false,
                code: "PROFILE_RESPONSE_INVALID",
                message: "No se pudo confirmar el perfil del cliente."
            };
            if (res.locals?.demoTrace) {
                res.setHeader("Cache-Control", "no-store");
                response9 = {
                    ...response9,
                    demoTrace: {
                        ...res.locals.demoTrace,
                        redacted: false
                    }
                };
            }
            let response0 = response9;
            if (res.locals?.demoTrace) {
                res.setHeader("Cache-Control", "no-store");
                response0 = {
                    ...response0,
                    demoTrace: {
                        ...res.locals.demoTrace,
                        redacted: false
                    }
                };
            }
            return res.status(502).json(response0);
        }
        result.data = {
            success: true,
            code: result.data.code,
            message: result.data.message,
            requestId: result.data.requestId,
            source: result.data.source,
            profile: {
                websiteUsernameId: profile.websiteUsernameId,
                customerName: profile.customerName
            }
        };
        applyResponseHeaders(res, result);
        let response = result.data;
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
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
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
        return res.status(status).json(response);
    }
}

/** Registra sólo el contexto del jugador activo resuelto por el backend del Demo. */
export async function registerDemoProfile(req, res) {
    if (req.demoScenario && (!req.demoScenario.websiteUsernameId || !req.demoScenario.customerName)) return res.status(428).json({ success: false, code: "REAL_CUSTOMER_REQUIRED", message: "Captura los datos del cliente." });
    try {
        const result = await callPerfectFlow("/api/v1/accounts/profile", {
            method: "POST", body: { ...demoCustomer(req), ...demoProfileContact(req), ...demoRegistrationEvidence(req) }
        });
        return res.status(result.status).json({ success: result.status < 400 && result.data?.success === true, code: result.data?.code });
    } catch {
        return res.status(503).json({ success: false, code: "DEMO_PROFILE_UNAVAILABLE" });
    }
}