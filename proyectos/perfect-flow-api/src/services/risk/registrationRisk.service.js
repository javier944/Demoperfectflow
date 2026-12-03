import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import RiskAlert from "../../models/RiskAlert.js";
import { createHash } from "node:crypto";
import { getRiskPolicy } from "./withdrawalRisk.service.js";
import { sharedDepositSignal, registrationSignalDateField } from "./sharedDepositSignals.service.js";
import { compareRiskValues, ruleOperator } from "./riskOperators.js";

/** El primer dato informado se conserva; un nuevo inicio de sesión no reescribe el registro. */
export async function recordRegistrationEvidence(profile, evidence) {
    if (!Object.keys(evidence).length) return;
    const owner = { clientId: profile.clientId, websiteUsernameId: profile.websiteUsernameId };
    for (const [field, value] of Object.entries(evidence)) {
        await WithdrawalProfile.updateOne({ ...owner, [field]: null }, { $set: { [field]: value, ...(field === "registrationDeviceMac" ? { registrationDeviceMacEvidenceAt: new Date() } : {}) } });
    }
    await WithdrawalProfile.updateOne({ ...owner, registrationEvidenceAt: null }, { $set: { registrationEvidenceAt: new Date() } });
    const stored = await WithdrawalProfile.findOne(owner).select("+registrationIp +registrationDeviceId +registrationDeviceMac +registrationDeviceMacEvidenceAt +registrationEvidenceAt").lean();
    const record = await getRiskPolicy(owner.clientId);
    const policy = record.settings;
    if (!stored || !policy.enabled || policy.engine !== "rules") return;
    const start = new Date(Date.now() - policy.periodDays * 86400000);
    const rules = [], related = new Set();
    let activeRules = 0;
    let action = "allow", score = 0;
    const rank = { allow: 0, notify: 1, review: 2, reject: 3 };
    for (const [rule, field, registrationField, threshold, code, label, points] of [
        ["sharedDevice", "deviceId", "registrationDeviceId", "sharedDeviceMinimum", "SHARED_DEVICE", "Dispositivo de registro coincidente", 20],
        ["sharedIp", "clientIp", "registrationIp", "sharedIpMinimum", "SHARED_IP", "IP de registro coincidente", 10],
        ["sharedMac", "deviceMac", "registrationDeviceMac", "sharedMacMinimum", "SHARED_MAC", "MAC de registro coincidente", 20]
    ]) {
        const selected = policy.rules?.[rule];
        if (!selected?.enabled) continue;
        activeRules += 1;
        const recordedAt = stored[registrationSignalDateField(field)];
        if (!stored[registrationField] || !recordedAt || recordedAt < start) continue;
        const signal = await sharedDepositSignal({ ...owner, field, values: [stored[registrationField]], start });
        if (!signal.available || !compareRiskValues(signal.count, ruleOperator(policy, rule, threshold), policy[threshold] ?? (rule === "sharedIp" ? 2 : 1), selected.upperBounds?.[threshold])) continue;
        for (const id of signal.profiles) related.add(id);
        rules.push({ code, label, state: "triggered", points, action: selected.action,
            explanation: signal.count + " perfiles adicionales coinciden en señales de registro o juego. Revisa el contexto; no prueba fraude." });
        score += points;
        if (rank[selected.action] > rank[action]) action = selected.action;
    }
    if (!rules.length || action === "allow") return;
    const fingerprint = createHash("sha256").update(JSON.stringify([owner.websiteUsernameId, record.version, "registration", rules, [...related].sort()])).digest("hex");
    await RiskAlert.updateOne({ clientId: owner.clientId, sessionId: null, fingerprint }, { $setOnInsert: {
        ...owner, customerName: stored.customerName, sessionId: null, fingerprint, operationType: "registration",
        noticeType: "registration_signals", relatedProfiles: [...related].sort(), evidenceSource: "merchant_registration",
        evaluation: { evaluatedAt: new Date(), policyVersion: record.version, policy, score, action, status: "partial", rules,
            customerMessage: "Coincidencia en señales de registro. Revisar contexto antes de decidir.", evaluatedRules: rules.length, totalRules: activeRules, range: null }
    } }, { upsert: true, runValidators: true });
}