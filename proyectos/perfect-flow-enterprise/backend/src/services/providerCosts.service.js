import ProviderCostRate from "../models/ProviderCostRate.js";
import BillingRate from "../models/BillingRate.js";
import MerchantCompany from "../models/MerchantCompany.js";
import ProviderBillingAttempt from "../models/source/ProviderBillingAttempt.js";
import BillingEvent from "../models/source/BillingEvent.js";
import { deploymentEnvironment, reportModel, withClientReportSource } from "./merchantDeployment.service.js";
import { ensureClient, billingPeriod } from "./commercialBilling.service.js";
import { reportMidnight } from "../utils/ReportDateRange.js";
import { toCents } from "./billingCalculation.service.js";

/** Solo unidades observables en las fuentes actuales; no habilita conexiones. */
const concepts = [
    { provider: "stp", service: "bank_validation", label: "STP · Validación bancaria", coverage: "technical_attempts", sales: ["bank_account_verification", "manual_bank_account_verification"] },
    { provider: "verificamex", service: "bank_validation", label: "Verificamex · Validación bancaria", coverage: "technical_attempts", sales: ["bank_account_verification", "manual_bank_account_verification"] },
    { provider: "verificamex", service: "identity_pld", label: "Verificamex · Identidad PLD", coverage: "observed_provider_events", sales: ["pld_identity_verification"] },
    { provider: "verificamex", service: "fiscal_rfc_validation", label: "Verificamex · Consulta fiscal SAT", coverage: "observed_provider_events", sales: ["fiscal_rfc_validation"] }
];

const MICROS = 1000000;
const REPORT_LIMIT = 20000;
const errorFor = (status, code, message) => Object.assign(new Error(message), { status, code });
const costKey = (provider, service) => provider + ":" + service;
const dateMillis = value => value ? new Date(value).getTime() : NaN;
const unknownCost = () => errorFor(422, "PROVIDER_COST_AMOUNT_TOO_LARGE", "El cálculo excede el límite exacto.");

/** Precisión exacta en millonésimas de USD; cero es una tarifa explícita, no ausencia. */
export const toCostMicros = value => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1000000) {
        throw errorFor(400, "INVALID_PROVIDER_COST", "Indica un costo USD no negativo, de hasta seis decimales.");
    }
    const result = Math.round(value * MICROS);
    if (!Number.isSafeInteger(result) || Math.abs(result - value * MICROS) > 0.0001) {
        throw errorFor(400, "INVALID_PROVIDER_COST", "El costo admite un máximo de seis decimales.");
    }
    return result;
};

export const validateCostRate = input => {
    const clientId = ensureClient(input?.clientId);
    const concept = concepts.find(item => item.provider === input.provider && item.service === input.service);
    if (!concept) throw errorFor(400, "INVALID_PROVIDER_COST_SERVICE", "El proveedor no tiene una unidad de consumo observable para este servicio.");
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
        throw errorFor(400, "PROVIDER_COST_VERSION_REQUIRED", "Consulta la versión vigente antes de guardar el costo.");
    }
    return { clientId, provider: concept.provider, service: concept.service,
        expectedVersion: input.expectedVersion, unitCostMicros: toCostMicros(input.unitCostUsd) };
};

const presentRate = rate => rate ? {
    version: rate.version,
    unitCostUsd: rate.unitCostMicros / MICROS,
    effectiveAt: rate.effectiveAt,
    updatedBy: rate.updatedBy?.username || null
} : null;

const assertCompany = async clientId => {
    if (!await MerchantCompany.exists({ clientId })) {
        throw errorFor(404, "COMPANY_NOT_FOUND", "Comercio no encontrado.");
    }
};

/** La versión y el índice único impiden sobrescribir cambios concurrentes o retroactivos. */
export const saveProviderCost = async (input, actor) => {
    const values = validateCostRate(input);
    if (actor?.role !== "admin" || !actor.id || !actor.username) {
        throw errorFor(403, "ROLE_FORBIDDEN", "Solo un administrador puede guardar costos.");
    }
    await assertCompany(values.clientId);
    const filter = { clientId: values.clientId, environment: deploymentEnvironment(),
        provider: values.provider, service: values.service };
    const prior = await ProviderCostRate.findOne(filter).sort({ version: -1 }).lean();
    const version = prior?.version ?? 0;
    if (version !== values.expectedVersion) {
        throw errorFor(409, "PROVIDER_COST_VERSION_CONFLICT", "El costo cambió. Consulta nuevamente antes de guardar.");
    }
    if (prior?.unitCostMicros === values.unitCostMicros) return presentRate(prior);
    try {
        const saved = await ProviderCostRate.create({
            ...filter, version: version + 1, currency: "USD",
            unitCostMicros: values.unitCostMicros, effectiveAt: new Date(),
            updatedBy: { userId: String(actor.id), username: actor.username }
        });
        return presentRate(saved);
    } catch (error) {
        if (error.code === 11000) throw errorFor(409, "PROVIDER_COST_VERSION_CONFLICT", "El costo cambió. Consulta nuevamente antes de guardar.");
        throw error;
    }
};

const sumExact = (left, right) => {
    const result = left + right;
    if (!Number.isSafeInteger(result)) throw unknownCost();
    return result;
};

const salesPrice = rate => {
    if (!rate || rate.active !== true || rate.currency !== "USD") return null;
    try { return toCents(rate.unitPrice) / 100; }
    catch { return null; }
};

/** El cálculo usa solo hechos observados; un timeout o un histórico sin proveedor no se transforma en cargo. */
export const summarizeProviderCosts = ({ attempts = [], events = [], rates = [], saleRates = [], startDate, endDate }) => {
    const first = reportMidnight(startDate).getTime();
    const after = reportMidnight(endDate, true).getTime();
    const inPeriod = value => Number.isFinite(value) && value >= first && value < after;
    const dateInPeriod = date => typeof date === "string" && date >= startDate && date <= endDate;
    const relevantRates = new Map();
    for (const rate of rates) {
        const key = costKey(rate.provider, rate.service);
        if (!concepts.some(concept => costKey(concept.provider, concept.service) === key)
            || !Number.isSafeInteger(rate.version) || !Number.isSafeInteger(rate.unitCostMicros)
            || rate.unitCostMicros < 0 || rate.currency !== "USD" || !Number.isFinite(dateMillis(rate.effectiveAt))) continue;
        const list = relevantRates.get(key) || [];
        list.push(rate);
        relevantRates.set(key, list);
    }
    for (const list of relevantRates.values()) list.sort((a, b) => b.version - a.version);
    const bySale = new Map(saleRates.map(rate => [rate.eventType, rate]));
    const rows = new Map(concepts.map(concept => {
        const key = costKey(concept.provider, concept.service);
        const salePrices = concept.sales.map(eventType => ({ eventType, unitPriceUsd: salesPrice(bySale.get(eventType)) }));
        return [key, { provider: concept.provider, service: concept.service, label: concept.label,
            coverage: concept.coverage, accepted: 0, uncertain: 0, notSent: 0, failed: 0, unattributed: 0,
            priced: 0, unpriced: 0, estimatedCostUsd: null, rate: presentRate(relevantRates.get(key)?.[0]),
            rateVersionsUsed: [], saleRates: salePrices, saleUnitPriceUsd: salePrices.length === 1 ? salePrices[0].unitPriceUsd : null,
            estimatedSaleUsd: null, estimatedMarginUsd: null } ];
    }));
    const unknown = { provider: "unknown", service: "bank_validation", label: "Validación bancaria sin atribución fiable",
        coverage: "no_attribution", accepted: 0, uncertain: 0, notSent: 0, failed: 0, unattributed: 0,
        priced: 0, unpriced: 0, estimatedCostUsd: null, rate: null, rateVersionsUsed: [], saleRates: [],
        saleUnitPriceUsd: null, estimatedSaleUsd: null, estimatedMarginUsd: null };
    const amounts = new Map();
    const saleAmounts = new Map();
    const pricesComparable = new Map();
    const used = new Map();

    function addAccepted(row, when, quantity, saleEvent = null) {
        row.accepted = sumExact(row.accepted, quantity);
        const key = costKey(row.provider, row.service);
        const chosen = relevantRates.get(key)?.find(rate => dateMillis(rate.effectiveAt) <= when);
        if (!chosen || !Number.isFinite(when)) row.unpriced = sumExact(row.unpriced, quantity);
        else {
            row.priced = sumExact(row.priced, quantity);
            amounts.set(key, sumExact(amounts.get(key) || 0, chosen.unitCostMicros * quantity));
            const versions = used.get(key) || new Set();
            versions.add(chosen.version);
            used.set(key, versions);
        }
        if (saleEvent) {
            const saleRate = bySale.get(saleEvent.eventType);
            const unit = salesPrice(saleRate);
            // No se reconstruye el precio histórico ni el importe de facturas cerradas.
            if (unit === null || !Number.isFinite(when) || !Number.isFinite(dateMillis(saleRate.updatedAt))
                || dateMillis(saleRate.updatedAt) > when || saleEvent.status !== "billable"
                || saleEvent.commercialClosingId || saleEvent.commercialStatementId || saleEvent.billedDate) {
                pricesComparable.set(key, false);
            } else {
                const cents = toCents(unit);
                saleAmounts.set(key, sumExact(saleAmounts.get(key) || 0, cents * 10000 * quantity));
            }
        }
    }
    const technical = new Map();
    for (const operation of attempts) {
        const list = Array.isArray(operation.providerAttempts) ? operation.providerAttempts : [];
        if (!list.length) {
            if (dateInPeriod(operation.date)) unknown.unattributed++;
            continue;
        }
        for (const attempt of list) {
            const when = dateMillis(attempt.startedAt);
            if (!inPeriod(when)) {
                if (!Number.isFinite(when) && dateInPeriod(operation.date)) unknown.unattributed++;
                continue;
            }
            if (typeof attempt.id !== "string" || !attempt.id) { unknown.unattributed++; continue; }
            const prior = technical.get(attempt.id);
            // Si se encuentra el mismo intento repetido, no se vuelve a contar ni se presume un resultado ante conflicto.
            if (!prior) technical.set(attempt.id, { provider: attempt.provider, status: attempt.status, when });
            else if (prior.provider !== attempt.provider || prior.status !== attempt.status || prior.when !== when) prior.conflict = true;
        }
    }
    for (const attempt of technical.values()) {
        const row = rows.get(costKey(attempt.provider, "bank_validation"));
        if (!row || attempt.conflict) { unknown.unattributed++; continue; }
        if (attempt.status === "accepted") addAccepted(row, attempt.when, 1);
        else if (attempt.status === "not_sent") row.notSent++;
        else if (attempt.status === "failed") row.failed++;
        else if (["sending", "uncertain"].includes(attempt.status)) row.uncertain++;
        else row.unattributed++;
    }
    for (const event of events) {
        if (!dateInPeriod(event.createdDate)) continue;
        let service = null;
        if (event.eventType === "pld_identity_verification" && event.verificationSource === "verificamex_v3"
            && ["FINISHED", "FAILED"].includes(event.providerStatus)) service = "identity_pld";
        if (event.eventType === "fiscal_rfc_validation" && event.verificationSource === "verificamex_sat"
            && event.providerHttpStatus === 200 && ["VALID", "INVALID"].includes(event.providerStatus)) service = "fiscal_rfc_validation";
        const targetService = event.eventType === "pld_identity_verification" ? "identity_pld" :
            event.eventType === "fiscal_rfc_validation" ? "fiscal_rfc_validation" : null;
        if (!targetService) continue;
        const row = rows.get(costKey("verificamex", targetService));
        if (!service || !Number.isSafeInteger(event.quantity) || event.quantity < 1) { row.unattributed++; continue; }
        // La evidencia corresponde al evento consumido; no pretende reconstruir una solicitud que falló sin registro.
        addAccepted(row, dateMillis(event.createdAt), event.quantity, event);
    }
    for (const [key, row] of rows) {
        row.estimatedCostUsd = row.priced > 0 ? amounts.get(key) / MICROS : null;
        row.rateVersionsUsed = [...(used.get(key) || [])].sort((a, b) => a - b);
        if (row.service !== "bank_validation" && row.accepted > 0 && row.unpriced === 0 && row.unattributed === 0
            && pricesComparable.get(key) !== false && saleAmounts.has(key)) {
            row.estimatedSaleUsd = saleAmounts.get(key) / MICROS;
            row.estimatedMarginUsd = sumExact(saleAmounts.get(key), -amounts.get(key)) / MICROS;
        }
    }
    if (unknown.unattributed > 0) rows.set("unknown:bank_validation", unknown);
    const warnings = [
        "Costos estimados de unidades observadas, no facturas de proveedores. El subtotal excluye intentos inciertos, fallidos, sin atribución y sin tarifa.",
        "Las tarifas aplican desde su vigencia, no retroactivamente. Los costos bancarios cuentan intentos aceptados; PLD y SAT solo eventos explícitos del proveedor. Otros servicios aún no tienen cobertura de costo.",
        "Las tarifas de venta son vigentes. El margen visible solo compara eventos observados no cerrados con costos y precios vigentes al ocurrir; no es un margen contable. El costo bancario puede incluir intentos distintos de una venta."
    ];
    return { rows: [...rows.values()], warnings };
};

export const readProviderCosts = async query => {
    const clientId = ensureClient(query.clientId);
    const { startDate, endDate } = billingPeriod(query);
    await assertCompany(clientId);
    const filter = { clientId, environment: deploymentEnvironment() };
    return withClientReportSource(clientId, async () => {
        const [attempts, events, rates, sales] = await Promise.all([
            reportModel(ProviderBillingAttempt).aggregate([
                { $match: { clientId, $or: [
                    { date: { $gte: startDate, $lte: endDate } },
                    { "providerAttempts.startedAt": { $gte: reportMidnight(startDate), $lt: reportMidnight(endDate, true) } }
                ] } },
                { $project: { _id: 0, date: 1, "providerAttempts.id": 1, "providerAttempts.provider": 1,
                    "providerAttempts.status": 1, "providerAttempts.startedAt": 1 } },
                { $limit: REPORT_LIMIT + 1 }
            ]),
            reportModel(BillingEvent).aggregate([
                { $match: { clientId, createdDate: { $gte: startDate, $lte: endDate },
                    eventType: { $in: ["pld_identity_verification", "fiscal_rfc_validation"] } } },
                { $project: { _id: 0, eventType: 1, referenceType: 1, verificationSource: 1, providerStatus: 1,
                    providerHttpStatus: 1, quantity: 1, createdDate: 1, createdAt: 1, status: 1,
                    commercialClosingId: 1, commercialStatementId: 1, billedDate: 1 } },
                { $limit: REPORT_LIMIT + 1 }
            ]),
            ProviderCostRate.find(filter).select("provider service version unitCostMicros effectiveAt currency updatedBy").lean(),
            BillingRate.find({ clientId }).select("eventType unitPrice currency active updatedAt").lean()
        ]);
        if (attempts.length > REPORT_LIMIT || events.length > REPORT_LIMIT) {
            throw errorFor(422, "PROVIDER_COST_PERIOD_TOO_LARGE", "Reduce el período de consulta: supera el límite de operaciones del reporte.");
        }
        return { clientId, startDate, endDate, currency: "USD",
            ...summarizeProviderCosts({ attempts, events, rates, saleRates: sales, startDate, endDate }) };
    });
};
