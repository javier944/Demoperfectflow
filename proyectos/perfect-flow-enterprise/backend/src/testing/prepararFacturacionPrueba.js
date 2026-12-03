/**
 * Prepara cuatro eventos sintéticos del mes anterior, sin consultar ningún banco.
 * Solo funciona con NODE_ENV=test, --confirmar y bases cuyo nombre comienza con pf_test_.
 * No borra datos ni reemplaza tarifas existentes. Repetir la semilla no duplica eventos.
 */
import { adminConnection } from "../database/connections.js";
import MerchantCompany from "../models/MerchantCompany.js";
import BillingClosing from "../models/BillingClosing.js";
import LegacyBillingClosing from "../models/LegacyBillingClosing.js";
import BillingRate from "../models/BillingRate.js";
import { seedConnection, BillingEventSeed } from "./BillingEventSeed.js";
import { getBillingDateTime, previousMonth, getMonthPeriod } from "../utils/billingDateTime.js";
import { BILLING_EVENT_TYPES } from "../config/billing.js";

/** Verifica que la URI apunta a una base de pruebas explícita, sin imprimir credenciales. */
const validateTestUri = (value, variable) => {
    if (!value || !/^mongodb(\+srv)?:\/\//.test(value)) {
        throw new Error(`Configura ${variable} con una URI MongoDB de pruebas.`);
    }
    const database = value.split("?")[0].split("/").at(-1);
    if (!/^pf_test_[a-zA-Z0-9_]+$/.test(database)) {
        throw new Error(`${variable} debe utilizar una base con prefijo pf_test_.`);
    }
    return value;
};

/** Siembra los eventos y las tarifas ausentes de un comercio ya dado de alta. */
const prepareBillingDemo = async () => {
    if (process.env.NODE_ENV !== "test" || !process.argv.includes("--confirmar")) {
        throw new Error(
            "Esta semilla requiere NODE_ENV=test y el argumento --confirmar. No se escribió nada.",
        );
    }
    const adminUri = validateTestUri(
        process.env.BILLING_TEST_ENTERPRISE_URI,
        "BILLING_TEST_ENTERPRISE_URI",
    );
    const sourceUri = validateTestUri(process.env.BILLING_TEST_API_URI, "BILLING_TEST_API_URI");
    const clientId = process.env.BILLING_TEST_CLIENT_ID || "1";
    const period = process.env.BILLING_TEST_MONTH
        ? getMonthPeriod(process.env.BILLING_TEST_MONTH)
        : previousMonth();
    const now = getBillingDateTime();
    if (period.endDate >= now.date) {
        throw new Error("La semilla utiliza únicamente un mes terminado.");
    }
    try {
        await adminConnection.openUri(adminUri);
        await seedConnection.openUri(sourceUri);
        await Promise.all([BillingRate.init(), BillingEventSeed.init()]);
        const company = await MerchantCompany.findOne({
            clientId,
        });
        if (!company) {
            throw new Error(
                "Registra primero el comercio en Enterprise con su flujo habitual de alta.",
            );
        }
        const existingClosing = await BillingClosing.findOne({
            clientId,
            month: period.month,
        });
        const legacy = await LegacyBillingClosing.findOne({
            clientId,
            startDate: {
                $lte: period.endDate,
            },
            endDate: {
                $gte: period.startDate,
            },
        });
        if (existingClosing || legacy) {
            throw new Error(
                "El período ya tiene un cierre. La semilla no añade eventos a meses cerrados.",
            );
        }
        for (const eventType of BILLING_EVENT_TYPES) {
            const reference = `billing-demo:${period.month}:${eventType}`;
            await BillingEventSeed.updateOne(
                {
                    clientId,
                    billingKey: reference,
                },
                {
                    $setOnInsert: {
                        clientId,
                        websiteUsernameId: "billing-demo",
                        eventType,
                        referenceType: "synthetic_billing_test",
                        referenceId: reference,
                        billingKey: reference,
                        quantity: 1,
                        status: "billable",
                        date: period.startDate,
                        time: "12:00:00",
                        createdDate: period.startDate,
                        createdTime: "12:00:00",
                        billedDate: null,
                        billedTime: null,
                        commercialStatementId: null,
                        commercialClosingId: null,
                        createdAt: new Date(),
                        updatedAt: new Date(),
                    },
                },
                {
                    upsert: true,
                },
            );
            await BillingRate.updateOne(
                {
                    clientId,
                    eventType,
                },
                {
                    $setOnInsert: {
                        clientId,
                        eventType,
                        unitPrice: 1.25,
                        currency: "USD",
                        active: true,
                        date: now.date,
                        time: now.time,
                        updatedBy: "billing-demo-seed",
                        createdAt: new Date(),
                        updatedAt: new Date(),
                    },
                },
                {
                    upsert: true,
                },
            );
        }
        console.log(
            JSON.stringify(
                Object.assign(
                    {},
                    {
                        clientId,
                    },
                    period,
                    {
                        eventCount: 4,
                        currency: "USD",
                        message:
                            "Datos sintéticos preparados. Con cuatro tarifas nuevas de 1.25 USD, el total será 5 USD. No se ejecutaron validaciones bancarias.",
                    },
                ),
                null,
                4,
            ),
        );
    } finally {
        await Promise.all([adminConnection.close(), seedConnection.close()]);
    }
};
prepareBillingDemo().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
