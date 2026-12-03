import {
    excelLabel,
    excelValue,
    getNestedField,
} from "../utils/ReportPresentation.js";

/**
 * Construye el archivo Excel con los encabezados y formatos del reporte.
 */
export const createXlsx = async (name, rows) => {
    const {
        default: ExcelJS
    } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(name.slice(0, 31));
    const dailyColumns = [
        "date",
        "deposits",
        "verified",
        "rejected",
        "reviews",
        "withdrawals",
        "approvedWithdrawals",
        "billableEvents",
    ];
    const extraColumns = ["verificationSource", "billingConcept", "unitPrice", "amountUsd", "pricingIssue"];
    // La exportación declara sus columnas. No selecciona modelos ni construye consultas.
    let columns;
    switch (name) {
        case "clients":
            columns = [
                "clientId",
                "websiteUsernameId",
                "customerName",
                "depositsTotal",
                "withdrawalsRequestedTotal",
                "withdrawalsPendingTotal",
                "withdrawalsApprovedTotal",
                "withdrawalsRejectedTotal",
                "withdrawalsTotal",
                "withdrawalsCount",
                "withdrawalsByStatus",
                "operationalBalance",
                "operationalBalanceBasis",
                "officialBalance",
                "webSiteKycStatus",
                "latestWithdrawalRiskScore",
                "latestWithdrawalRiskCoverage",
                "latestWithdrawalRiskAction",
                "latestWithdrawalRiskEvaluatedAt",
                "lastRiskScore",
                "lastRiskCoverage",
                "lastRiskEvaluatedRules",
                "lastRiskTotalRules",
                "lastRiskAction",
                "lastRiskEvaluatedAt",
                "lastRiskSourceLabel",
                "lastRiskSessionId",
                "lastRiskPolicyVersion",
                "customerRiskScore",
                "customerRiskCoverage",
                "riskEvaluatedAt",
                "kycProvider",
                "createdAt",
            ];
            break;
        case "deposits":
            columns = [
                "clientId",
                "websiteUsernameId",
                "transactionId",
                "customerName",
                "paymentProcessor",
                "amount",
                "confirmedData",
                "evidenceTrust",
                "bankVerificationId",
                "bankVerificationReused",
                "createdDate",
                "createdTime",
            ];
            break;
        case "manual_verifications":
            columns = [
                "_id",
                "clientId",
                "websiteUsernameId",
                "clabe",
                "source",
                "status",
                "trackingCode",
                "createdDate",
                "createdTime",
                "completedDate",
                "completedTime",
                "verificationDurationMinutes",
            ];
            break;
        case "validations":
            columns = [
                "_id",
                "clientId",
                "websiteUsernameId",
                "transactionId",
                "paymentProcessor",
                "clabe",
                "source",
                "status",
                "matchRfc",
                "matchRfcReason",
                "nameMatch",
                "nameMatchScore",
                "nameMatchReason",
                "trackingCode",
                "bankProvider",
                "evidenceProvider",
                "primaryProvider",
                "fallbackUsed",
                "providerPolicyVersion",
                "decisionEngine",
                "createdDate",
                "createdTime",
            ];
            break;
        case "withdrawals":
            columns = [
                "clientId",
                "websiteUsernameId",
                "sessionId",
                "customerName",
                "status",
                "selectedAccount.clabe",
                "selectedAccount.beneficiaryName",
                "selectedAccount.rfc",
                "createdAt",
                "approvedAt",
                "expiresAt",
                "amount",
            ];
            break;
        case "billing":
            columns = [
                "clientId",
                "websiteUsernameId",
                "eventType",
                "referenceType",
                "referenceId",
                "paymentProcessor",
                "quantity",
                "createdDate",
                "createdTime",
            ];
            break;
        case "accounts":
            columns = [
                "clientId",
                "websiteUsernameId",
                "customerName",
                "webSiteKycStatus",
                "accounts.clabe",
                "accounts.beneficiaryName",
                "accounts.bankName",
                "accounts.matchRfc",
                "accounts.verificationStatus",
                "accounts.canWithdraw",
                "accounts.paymentProcessor",
            ];
            break;
        case "daily":
            columns = dailyColumns.concat(["billingAmountUsd", "unpricedEvents", "billingUnavailable", "billingWarning"]);
            break;
        case "activity_by_client":
            columns = [
                "clientId",
                "websiteUsernameId",
                "customerName",
                "deposits",
                "validations",
                "sessions",
                "pendingWithdrawals",
                "approvedWithdrawals",
                "rejectedWithdrawals",
                "lastSessionDate",
                "lastActivityDate",
            ];
            break;
        case "leads":
            columns = ["name", "email", "mobile", "message", "createdAt"];
            break;
        default:
            {
                const error = new Error("El reporte no existe.");
                error.status = 404;
                error.code = "REPORT_NOT_FOUND";
                throw error;
            }
    }
    if (["billing", "manual_verifications"].includes(name)) {
        for (const field of extraColumns) {
            if (!columns.includes(field)) {
                columns.push(field);
            }
        }
    }
    sheet.columns = columns.map(key => ({
        header: excelLabel(key),
        key,
        width: Math.min(39, Math.max(18, excelLabel(key).length + 4))
    }));
    for (const row of rows) {
        const values = {};
        for (const key of columns) {
            values[key] = excelValue(getNestedField(row, key), key);
        }
        sheet.addRow(values);
    }

    // Las CLABEs y referencias largas se escriben siempre como texto.
    columns.forEach((key, index) => {
        if (/clabe|referenceId|transactionId|sessionId|trackingCode/i.test(key)) {
            sheet.getColumn(index + 1).numFmt = "@";
        }
    });
    sheet.getRow(1).font = {
        bold: true,
        color: {
            argb: "FFFFFFFF"
        }
    };
    sheet.getRow(1).fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
            argb: "FF0B3477"
        }
    };
    sheet.getRow(1).alignment = {
        vertical: "middle",
        wrapText: true
    };
    sheet.getRow(1).height = 32;
    sheet.views = [
        {
            state: "frozen",
            ySplit: 1
        },
    ];
    sheet.autoFilter = {
        from: {
            row: 1,
            column: 1
        },
        to: {
            row: 1,
            column: columns.length
        }
    };
    return workbook.xlsx.writeBuffer();
};
