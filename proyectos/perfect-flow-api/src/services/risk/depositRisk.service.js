import { sharedDepositSignal, registrationSignalFields, registrationSignalDateField } from "./sharedDepositSignals.service.js";
import { createHash } from "node:crypto";
import DepositTransaction from "../../models/DepositTransaction.js";
import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import RiskAlert from "../../models/RiskAlert.js";
import { getRiskPolicy } from "./withdrawalRisk.service.js";
import "./riskRuleCatalog.js";
import { compareRiskValues, ruleOperator, combineRiskConditions, describeRiskComparison } from "./riskOperators.js";

/**
 * Evalúa señales observables al registrar un depósito. El dinero ya comunicado no se devuelve ni cancela.
 * RFC declarado se etiqueta como tal: una coincidencia puede ser un perfil duplicado, nunca prueba fraude.
 * Las acciones de sesión se vuelven a evaluar al solicitar y autorizar un retiro.
 */
export const evaluateDepositRisk = async deposit => {
    if (deposit.riskEvaluatedAt) return;
    const record = await getRiskPolicy(deposit.clientId);
    const policy = record.settings;
    if (policy.enabled && policy.engine === "rules") {
        const rules = [];
        const related = new Set();
        let action = "allow";
        let score = 0;
        const rank = {
            allow: 0,
            notify: 1,
            review: 2,
            reject: 3
        };
        const rfc = String(deposit.rfc || "").trim().toUpperCase();
        if (policy.rules.sharedRfc.enabled && /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(rfc) && !["XAXX010101000", "XEXX010101000"].includes(rfc)) {
            const profiles = await WithdrawalProfile.find({
                clientId: deposit.clientId,
                websiteUsernameId: {
                    $ne: deposit.websiteUsernameId
                },
                "fiscalIdentity.rfcSource": { $in: ["kyc_provider", "sat_provider"] },
                "fiscalIdentity.suppliedRfc": rfc
            }).select("websiteUsernameId").lean();
            const deposits = await DepositTransaction.find({
                clientId: deposit.clientId,
                websiteUsernameId: {
                    $ne: deposit.websiteUsernameId
                },
                rfc
            }).select("websiteUsernameId").lean();
            for (const profile of profiles) related.add(profile.websiteUsernameId);
            for (const previous of deposits) related.add(previous.websiteUsernameId);
            if (compareRiskValues(related.size, ruleOperator(policy, "sharedRfc", "sharedRfcMinimum"), policy.sharedRfcMinimum ?? 1, policy.rules.sharedRfc.upperBounds?.sharedRfcMinimum)) rules.push({
                code: "SHARED_RFC",
                label: "RFC coincidente",
                state: "triggered",
                points: 35,
                action: policy.rules.sharedRfc.action,
                explanation: `El RFC recibido de ${deposit.paymentProcessor} coincide con ${related.size} perfiles adicionales. Condición: ${describeRiskComparison(policy, "sharedRfc", "sharedRfcMinimum")}. Revisa si son duplicados o una inconsistencia de identidad; la coincidencia no prueba fraude.`
            });
        }
        const signalStart = new Date(Date.now() - policy.periodDays * 86400000);
        const registered = policy.rules?.sharedDevice?.enabled || policy.rules?.sharedIp?.enabled || policy.rules?.sharedMac?.enabled ? await WithdrawalProfile.findOne({ clientId: deposit.clientId, websiteUsernameId: deposit.websiteUsernameId }).select("+registrationIp +registrationDeviceId +registrationDeviceMac +registrationDeviceMacEvidenceAt +registrationEvidenceAt").lean() : null;
        for (const [ruleId, field, threshold, code, label, points] of [
            ["sharedDevice", "deviceId", "sharedDeviceMinimum", "SHARED_DEVICE", "Dispositivo coincidente", 20],
            ["sharedIp", "clientIp", "sharedIpMinimum", "SHARED_IP", "IP coincidente", 10],
            ["sharedMac", "deviceMac", "sharedMacMinimum", "SHARED_MAC", "MAC coincidente", 20]
        ]) {
            const selected = policy.rules?.[ruleId];
            if (!selected?.enabled) continue;
            const registration = registered?.[registrationSignalDateField(field)] >= signalStart ? registered[registrationSignalFields[field]] : null;
            const signal = await sharedDepositSignal({ clientId: deposit.clientId, websiteUsernameId: deposit.websiteUsernameId,
                field, values: [deposit[field], registration], start: signalStart });
            if (!signal.available || !compareRiskValues(signal.count, ruleOperator(policy, ruleId, threshold), policy[threshold] ?? (ruleId === "sharedIp" ? 2 : 1), selected.upperBounds?.[threshold])) continue;
            for (const id of signal.profiles) related.add(id);
            rules.push({ code, label, state: "triggered", points, action: selected.action,
                explanation: signal.count + " perfiles adicionales del comercio coinciden en una señal de registro o juego declarada por el backend del comercio. Requiere revisión de contexto; no prueba fraude." });
        }
        if (policy.rules.depositFrequency.enabled && deposit.currency === policy.currency) {
            const since = new Date(Date.now() - policy.depositWindowMinutes * 60000);
            const recent = await DepositTransaction.find({
                clientId: deposit.clientId,
                websiteUsernameId: deposit.websiteUsernameId,
                currency: policy.currency,
                recordedAt: {
                    $gte: since
                }
            }).select("amount").lean();
            const cents = recent.reduce((sum, item) => sum + Math.round(item.amount * 100), 0);
            const selected = policy.rules.depositFrequency;
            const upperTotal = selected.upperBounds?.depositTotalMinimum;
            const countMatches = compareRiskValues(recent.length, ruleOperator(policy, "depositFrequency", "depositCount"), policy.depositCount, selected.upperBounds?.depositCount);
            const amountMatches = compareRiskValues(cents, ruleOperator(policy, "depositFrequency", "depositTotalMinimum"), Math.round(policy.depositTotalMinimum * 100), upperTotal === undefined ? undefined : Math.round(upperTotal * 100));
            if (combineRiskConditions([countMatches, amountMatches], selected.combination || "and")) rules.push({
                code: "DEPOSIT_FREQUENCY",
                label: "Depósitos frecuentes",
                state: "triggered",
                points: 15,
                action: policy.rules.depositFrequency.action,
                explanation: `Se registraron ${recent.length} depósitos por ${cents / 100} en ${policy.depositWindowMinutes} minutos. Condición: ${describeRiskComparison(policy, "depositFrequency", "depositCount")} ${selected.combination === "or" ? "O" : "Y"} ${describeRiskComparison(policy, "depositFrequency", "depositTotalMinimum")}.`
            });
        }
        for (const rule of rules) {
            score += rule.points;
            if (rank[rule.action] > rank[action]) action = rule.action;
        }
        if (rules.length && action !== "allow") {
            const fingerprint = createHash("sha256").update(JSON.stringify([deposit.id, record.version, rules])).digest("hex");
            await RiskAlert.updateOne({
                clientId: deposit.clientId,
                sessionId: null,
                fingerprint
            }, {
                $setOnInsert: {
                    clientId: deposit.clientId,
                    websiteUsernameId: deposit.websiteUsernameId,
                    sessionId: null,
                    customerName: deposit.customerName,
                    operationType: "deposit",
                    relatedDepositId: deposit.transactionId,
                    isFirstDeposit: deposit.isFirstDeposit,
                    depositContext: deposit.isFirstDeposit === true ? "first_recorded" : deposit.isFirstDeposit === false ? "subsequent" : "history_unavailable",
                    evidenceSource: `merchant:${deposit.paymentProcessor}`,
                    relatedProfiles: Array.from(related),
                    fingerprint,
                    evaluation: {
                        evaluatedAt: new Date(),
                        policyVersion: record.version,
                        policy,
                        score,
                        action,
                        status: "partial",
                        rules,
                        customerMessage: "El depósito quedó registrado. Las acciones de riesgo se aplicarán al evaluar la sesión de retiro.",
                        evaluatedRules: rules.length,
                        totalRules: ["sharedRfc", "depositFrequency", "sharedDevice", "sharedIp", "sharedMac"].filter(rule => policy.rules?.[rule]?.enabled).length,
                        range: null
                    }
                }
            }, {
                upsert: true,
                runValidators: true
            });
        }
    }
    await DepositTransaction.updateOne({
        _id: deposit._id
    }, {
        $set: {
            riskEvaluatedAt: new Date()
        }
    });
};

/** Recupera evaluaciones interrumpidas después de registrar el depósito, sin repetir registros ni cargos. */
export const startDepositRiskRecovery = () => {
    let running = false;
    const timer = setInterval(async () => {
        if (running) return;
        running = true;
        try {
            const rows = await DepositTransaction.find({
                riskEvaluatedAt: null,
                recordedAt: {
                    $gte: new Date(Date.now() - 86400_000)
                }
            }).select("+deviceId +clientIp +deviceMac").limit(100);
            for (const row of rows) await evaluateDepositRisk(row);
        } catch (error) {
            console.error("DEPOSIT_RISK_RECOVERY_ERROR", {
                code: error.code || error.name
            });
        } finally {
            running = false;
        }
    }, 30000);
    timer.unref();
    return () => clearInterval(timer);
};
