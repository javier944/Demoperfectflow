import test from "node:test";
import assert from "node:assert/strict";
import { summarizeSharedClabeHours } from "../src/services/sharedClabeHours.service.js";
import { createXlsx } from "../src/services/reports.service.js";
import ExcelJS from "exceljs";

const observations = [
    {
        clientId: "1",
        websiteUsernameId: "a",
        verifiedDate: "2026-10-21",
        verifiedTime: "09:10:00",
    },
    {
        clientId: "1",
        websiteUsernameId: "b",
        verifiedDate: "2026-10-21",
        verifiedTime: "09:55:00",
    },
    {
        clientId: "1",
        websiteUsernameId: "c",
        verifiedDate: "2026-10-21",
        verifiedTime: "14:10:00",
    },
    {
        clientId: "1",
        websiteUsernameId: "c",
        verifiedDate: "2026-10-21",
        verifiedTime: "14:10:00",
    },
    {
        clientId: "1",
        websiteUsernameId: "d",
        verifiedDate: "",
        verifiedTime: "",
    },
];

test("los patrones horarios se basan en registros y propietarios distintos", () => {
    const result = summarizeSharedClabeHours(observations);
    assert.equal(result.hourCoincidences, 1);
    assert.deepEqual(result.verifiedHourCounts, [
        { hour: 9, count: 2 },
        { hour: 14, count: 1 },
    ]);
});

test("sin horas verificadas no se inventan señales", () => {
    assert.deepEqual(summarizeSharedClabeHours([]), {
        hourCoincidences: 0,
        verifiedHourCounts: [],
    });
});

test("Excel generado conserva encabezados en español y CLABE como texto", async () => {
    const result = await createXlsx("accounts", [
        {
            clientId: "1",
            websiteUsernameId: "1001",
            customerName: "ROSA MARIA",
            accounts: {
                clabe: "014180140430065410",
                beneficiaryName: "ROSA MARIA",
                verificationStatus: "verified",
                canWithdraw: false,
            },
        },
    ]);
    assert.equal(Buffer.from(result).subarray(0, 2).toString(), "PK");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(result));
    const sheet = workbook.worksheets[0];
    const headers = sheet.getRow(1).values;
    assert(headers.includes("CLABE"));
    assert(headers.includes("ID de empresa"));
    assert.equal(sheet.getRow(2).getCell(headers.indexOf("CLABE")).value, "014180140430065410");
});
