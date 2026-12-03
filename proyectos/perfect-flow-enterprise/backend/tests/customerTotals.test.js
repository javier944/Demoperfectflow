import test from "node:test";
import assert from "node:assert/strict";
import { addCustomerTotals } from "../src/services/customerTotals.service.js";
import Deposit from "../src/models/source/DepositTransaction.js";
import Withdrawal from "../src/models/source/FinancialWithdrawal.js";

/** Verifica el alcance de las consultas y los valores entregados a la tabla y a Excel. */
test("El mismo usuario en dos comercios conserva totales independientes y balance desconocido", async t => {
    const rows = [{clientId:"A", websiteUsernameId:"jugador"}, {clientId:"B", websiteUsernameId:"jugador"}];
    const owners = rows.map(row => Object.assign({}, row));
    t.mock.method(Deposit, "aggregate", pipeline => {
        assert.deepEqual(pipeline[0].$match.$or, owners);
        return {option: async () => [
            {_id:{clientId:"A", user:"jugador", unit:"USD"}, cents:500},
            {_id:{clientId:"A", user:"jugador", unit:"MXN"}, cents:10000},
        ]};
    });
    t.mock.method(Withdrawal, "aggregate", pipeline => {
        assert.deepEqual(pipeline[0].$match, {$or:owners});
        return {option: async () => [{_id:{clientId:"B", user:"jugador", unit:"MXN", status:"paid"}, cents:0, missing:1, count:1}]};
    });
    await addCustomerTotals(rows);
    assert.equal(rows[0].depositsTotal, "100.00 MXN · 5.00 USD");
    assert.equal(rows[0].withdrawalsTotal, "0.00");
    assert.equal(rows[1].depositsTotal, "0.00");
    assert.equal(rows[1].withdrawalsTotal, "Importe incompleto MXN");
    assert.equal(rows[0].officialBalance, null);
    assert.equal(rows[0].balanceStatus, "not_provided");
    assert.equal(rows[0].balanceSource, null);
    assert.match(rows[0].balanceMessage, /saldo oficial/);
});

test("Excel conserva las tres columnas financieras y distingue un saldo desconocido", async () => {
    const { createXlsx } = await import("../src/services/reportWorkbook.service.js");
    const { default: ExcelJS } = await import("exceljs");
    const sheetData = await createXlsx("clients", [{
        clientId: "A", websiteUsernameId: "jugador", depositsTotal: "100.00 MXN",
        withdrawalsTotal: "0.00", officialBalance: null,
    }]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(sheetData);
    const sheet = workbook.worksheets[0];
    const titles = sheet.getRow(1).values;
    for (const [name, value] of [
        ["Depósitos acumulados", "100.00 MXN"],
        ["Retiros pagados", "0.00"],
        ["Balance oficial", "No disponible"],
    ]) {
        assert.equal(sheet.getRow(2).getCell(titles.indexOf(name)).value, value);
    }
});

test("Excel distingue un saldo cero real de un saldo no proporcionado", async () => {
    const { excelValue } = await import("../src/utils/ReportPresentation.js");
    assert.equal(excelValue(0, "officialBalance"), 0);
    assert.equal(excelValue(null, "officialBalance"), "No disponible");
});
