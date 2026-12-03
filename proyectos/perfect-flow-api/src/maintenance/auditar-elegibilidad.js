/*
 * Auditoría de cuentas bancarias: SOLO LECTURA.
 * No modifica AccountVerification, WithdrawalProfile ni billingEvents.
 *
 * Ejecución, desde perfect-flow-api:
 *   node --env-file=.env src/maintenance/auditar-elegibilidad.js
 *   AUDIT_CLIENT_ID=cliente-1 node --env-file=.env src/maintenance/auditar-elegibilidad.js
 */
import mongoose from "mongoose";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { assessAccount } from "../services/accountEligibility.service.js";
if (!process.env.MONGO_URI) {
    console.error("Falta MONGO_URI. No se hizo ninguna modificación.");
    process.exit(1);
}

/**
 * Oculta parte de la CLABE antes de mostrarla.
 */
const hideClabe = (value) => {
    const digits = String(value ?? "");
    return digits.length >= 4 ? `**************${digits.slice(-4)}` : "CLABE_INVALIDA";
};
const summary = {
    profiles: 0,
    accounts: 0,
    eligible: 0,
    blocked: 0,
    reasons: {},
};
const sample = [];
try {
    await mongoose.connect(process.env.MONGO_URI);
    const filters = process.env.AUDIT_CLIENT_ID
        ? {
              clientId: process.env.AUDIT_CLIENT_ID,
          }
        : {};

    // Hasta 500 perfiles por ejecución: evitar escanear toda una instalación grande
    // accidentalmente. No se hacen escrituras ni llamadas a proveedores.
    const profiles = await WithdrawalProfile.find(filters).limit(500).lean();
    for (const profile of profiles) {
        summary.profiles += 1;
        for (const account of profile.accounts || []) {
            summary.accounts += 1;
            const check = await assessAccount(profile, account);
            if (check.eligible) {
                summary.eligible += 1;
            } else {
                summary.blocked += 1;
                summary.reasons[check.code] = (summary.reasons[check.code] || 0) + 1;
                if (sample.length < 20) {
                    sample.push({
                        websiteUsernameId: profile.websiteUsernameId,
                        clabe: hideClabe(account.clabe),
                        storedCanWithdraw: account.canWithdraw === true,
                        reason: check.code,
                    });
                }
            }
        }
    }
    console.log(
        JSON.stringify(
            Object.assign(
                {},
                {
                    mode: "READ_ONLY",
                    source: "perfect-flow-api",
                },
                summary,
                {
                    blockedSample: sample,
                    scannedLimit: 500,
                    warning:
                        profiles.length >= 500 ? "Puede haber perfiles fuera de la muestra." : null,
                },
            ),
            null,
            2,
        ),
    );
} catch (error) {
    console.error("AUDIT_FAILED", {
        type: error.name,
    });
    process.exitCode = 1;
} finally {
    await mongoose.disconnect();
}
