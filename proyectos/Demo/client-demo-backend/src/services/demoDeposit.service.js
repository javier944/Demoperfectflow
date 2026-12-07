import { demoDeviceEvidence } from "./demoDeviceEvidence.js";
import { randomUUID } from "node:crypto";
import { callPerfectFlow, demoCustomer } from "./perfectFlowClient.js";
import { buildUnconfirmedDeposit, normalizeProcessorDeposit, simulateProcessorResponse } from "./perfectFlow.service.js";

/**
 * 1) El procesador devuelve los datos bancarios (simulados exclusivamente aquí).
 * 2) El comercio registra el depósito con esa evidencia.
 * 3) Sin certeza, el comercio envía el MISMO body a /accounts/validation.
 *    Con certeza, solicita /accounts/verified.
 *
 * Nunca se repite un POST por un timeout. El proveedor pudo haberlo recibido.
 */
export const processDeposit = async (input, fromCashier, operationId, req) => {
    const scenario = req?.demoScenario;
    const confirmedData = fromCashier ? false : (scenario?.confirmedData ?? input?.confirmedData);
    const amount = scenario || fromCashier ? input?.amount : Number(input?.amount);
    const email = typeof input?.email === "string" ? input.email.trim() : null;
    if (typeof confirmedData !== "boolean" || !Number.isFinite(amount) || amount < 0.01) {
        return {
            status: 400,
            data: {
                success: false,
                code: "DEMO_INVALID_INPUT",
                message: "Indica un monto válido y el tipo de certeza del procesador."
            }
        };
    }
    if (scenario && operationId && !/^[a-zA-Z0-9_-]{8,80}$/.test(operationId)) {
        return {
            status: 400,
            data: { success: false, code: "INVALID_OPERATION_ID", message: "La referencia del depósito no es válida." }
        };
    }
    let providerResponse = null;
    let body = null;
    let deposit = null;
    let stage = "processor";
    try {
        const customer = demoCustomer(req);
        if (scenario) {
            const transactionId = "spei-" + scenario.id + "-" + (operationId || randomUUID());
            body = scenarioDeposit(scenario, { amount, transactionId });
            body.confirmedData = confirmedData;
            if (confirmedData) {
                providerResponse = {
                    reference: transactionId,
                    paymentProcessor: body.paymentProcessor,
                    amount,
                    currency: body.currency,
                    beneficiaryName: body.beneficiaryName,
                    clabe: body.clabe,
                    email: body.email,
                    rfc: body.rfc,
                    confirmedData
                };
            }
        } else if (confirmedData) {
            providerResponse = simulateProcessorResponse({
                customer,
                amount,
                email,
                confirmedData: true
            });
            body = normalizeProcessorDeposit(customer, providerResponse);
        } else if (fromCashier) {
            body = buildUnconfirmedDeposit(customer, amount, operationId);
        } else {
            // Información declarada por el comercio. No inventamos referencia ni respuesta de un procesador.
            body = Object.assign({}, customer, {
                transactionId: input?.transactionId,
                paymentProcessor: input?.paymentProcessor,
                amount,
                currency: input?.currency || "MXN",
                clabe: input?.clabe,
                beneficiaryName: input?.beneficiaryName,
                rfc: input?.rfc || null,
                email,
                confirmedData: false
            });
        }
        const signals = demoDeviceEvidence(req);
        Object.assign(body, signals);
        stage = "deposit";
        deposit = await callPerfectFlow("/api/v1/deposits", {
            method: "POST",
            body
        });
        if (deposit.status < 200 || deposit.status >= 300) {
            return {
                status: deposit.status,
                headers: deposit.headers,
                data: Object.assign({}, deposit.data, {
                    providerResponse,
                    perfectFlowRequest: body,
                    route: "/api/v1/deposits",
                    operationStage: "deposit_rejected"
                })
            };
        }
        const route = confirmedData ? "/api/v1/accounts/verified" : "/api/v1/accounts/validation";
        stage = "validation";
        const validation = await callPerfectFlow(route, {
            method: "POST",
            body
        });
        // Conciliación y fallos técnicos no equivalen a rechazo bancario de identidad.
        let operationStage = "validation_responded";
        if (validation.data?.reconciliationRequired === true || validation.data?.code === "VALIDATION_RECONCILIATION_REQUIRED") {
            operationStage = "validation_reconciliation_required";
        } else if (validation.data?.status === "rejected") {
            operationStage = "validation_rejected";
        } else if (validation.status >= 200 && validation.status < 300 && validation.data?.status === "review" && validation.data?.success === true && validation.data?.canWithdraw === false && (validation.data?.code === "ACCOUNT_IDENTITY_REVIEW" || validation.data?.bankEvidenceConfirmed === true) && validation.data?.simulation !== true) {
            operationStage = "validation_review";
        } else if (validation.status < 200 || validation.status >= 300) {
            operationStage = "validation_error";
        }
        return {
            status: validation.status,
            headers: validation.headers,
            data: Object.assign({}, validation.data, {
                deposit: deposit.data,
                providerResponse,
                perfectFlowRequest: body,
                validation: validation.data,
                processorDataSource: confirmedData ? "demo_certainty" : "merchant_reported",
                route,
                operationStage
            })
        };
    } catch (error) {
        // Nunca imprimir la CLABE, la API key ni el body bancario en los logs.
        console.error("SIMULATED_DEPOSIT_ERROR", {
            stage,
            code: error.code || null,
            type: error.name
        });
        if (stage === "processor" && error.code === "DEMO_PROCESSOR_NOT_CONFIGURED") {
            return {
                status: 422,
                data: {
                    success: false,
                    code: error.code,
                    message: error.message,
                    operationStage: "processor_configuration"
                }
            };
        }
        if (deposit && stage === "validation") {
            return {
                status: 502,
                data: {
                    success: false,
                    source: "client-demo-transport",
                    code: "VALIDATION_RECONCILIATION_REQUIRED",
                    message: "El depósito se registró, pero no se pudo confirmar la respuesta de validación. No repitas la operación hasta reconciliarla.",
                    deposit: deposit.data,
                    providerResponse,
                    perfectFlowRequest: body,
                    route: confirmedData ? "/api/v1/accounts/verified" : "/api/v1/accounts/validation",
                    operationStage: "validation_uncertain"
                }
            };
        }

        // El servidor pudo guardar el depósito antes de perderse la respuesta.
        // Conservar su referencia permite conciliarlo sin generar otro depósito.
        if (stage === "deposit" && body) {
            return {
                status: 502,
                data: {
                    success: false,
                    source: "client-demo-transport",
                    code: "DEPOSIT_RECONCILIATION_REQUIRED",
                    message: "No se pudo confirmar el registro del depósito. Conserva esta referencia y concilia la operación antes de crear otra.",
                    providerResponse,
                    perfectFlowRequest: body,
                    route: "/api/v1/deposits",
                    operationStage: "deposit_uncertain"
                }
            };
        }
        throw error;
    }
};

/** Aplica al depósito una sola selección de cliente, cuenta y procesador desde el laboratorio. */
export function scenarioDeposit(scenario, { amount, transactionId }) {
    return {
        websiteUsernameId: scenario.websiteUsernameId,
        customerName: scenario.customerName,
        transactionId,
        paymentProcessor: scenario.paymentProcessor,
        amount,
        currency: "MXN",
        beneficiaryName: scenario.beneficiaryName,
        clabe: scenario.clabe,
        email: scenario.email ?? null,
        rfc: scenario.bankRfc,
        confirmedData: scenario.confirmedData
    };
}
