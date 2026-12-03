import MerchantCompany from "../models/MerchantCompany.js";
import BillingMonthlyJob from "../models/BillingMonthlyJob.js";
import { createClosing } from "./commercialBilling.service.js";
import { getBillingDateTime, previousMonth } from "../utils/billingDateTime.js";

/** Procesa el último mes completo por comercio. Los cierres existentes se reutilizan, no se duplican. */
export const runMonthlyBilling = async ({
    operator = "automatic",
    today = getBillingDateTime().date
} = {}) => {
    const period = previousMonth(today);
    const companies = await MerchantCompany.find(
        {
            active: {
                $ne: false
            }
        },
        {
            clientId: 1,
            _id: 0
        },
        {},
    ).lean().exec();
    const results = [];
    for (const {
        clientId
    } of companies) {
        const now = getBillingDateTime();
        let job;
        let result;
        try {
            const closing = await createClosing({
                clientId,
                month: period.month,
                operator
            });
            job = {
                status: "closed",
                code: null,
                message: "Cierre mensual registrado."
            };
            result = {
                clientId,
                status: closing.alreadyRegistered ? "already_closed" : "closed",
                closingId: closing.id
            };
        } catch (error) {
            job = {
                status: "error",
                code: error.code || "CLOSING_FAILED",
                message: String(error.message).slice(0, 300)
            };
            result = {
                clientId,
                status: "error",
                code: job.code
            };
        }

        // El registro de seguimiento no debe deshacer un cierre ya confirmado ni bloquear otro comercio.
        try {
            await BillingMonthlyJob.updateOne(
                {
                    clientId,
                    month: period.month
                },
                {
                    $set: {
                        ...job,
                        date: now.date,
                        time: now.time
                    }
                },
                {
                    upsert: true,
                    runValidators: true
                },
            );
            result.jobRecorded = true;
        } catch (error) {
            result.jobRecorded = false;
            console.error(
                "MONTHLY_JOB_RECORD_FAILED",
                {
                    clientId,
                    month: period.month,
                    code: error.code || error.name
                },
            );
        }
        results.push(result);
    }
    return {
        ...period,
        results
    };
};

/** Inicia el cierre mensual cuando la instalación lo habilita explícitamente. Nunca registra pagos automáticos. */
export const startMonthlyBilling = () => {
    if (process.env.ENTERPRISE_AUTO_BILLING_ENABLED !== "true") {
        return () => {};
    }
    let running = false;
    const check = async () => {
        if (running) {
            return;
        }
        running = true;
        try {
            await runMonthlyBilling();
        } catch (error) {
            console.error("MONTHLY_BILLING_ERROR", {
                code: error.code || error.name
            });
        } finally {
            running = false;
        }
    };
    void check();
    const timer = setInterval(check, 60 * 60 * 1000);
    timer.unref?.();
    return () => clearInterval(timer);
};

/** Consulta incidencias y resultados recientes de los cierres automáticos. */
export const listMonthlyJobs = async () => {
    return BillingMonthlyJob.find().select("-_id").sort({
        date: -1,
        time: -1
    }).limit(200).lean();
};
