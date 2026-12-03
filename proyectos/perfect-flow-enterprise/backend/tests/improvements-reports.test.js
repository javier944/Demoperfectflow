/** Casos nuevos de reportes con fixtures y modelos explícitos; no consulta MongoDB operativo. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {customerActivityStages} from '../src/services/customerActivity.service.js';
import {buildClientsFilters} from '../src/services/reportFilters.service.js';
import {getDailyReport,getDashboard} from '../src/services/dailyReports.service.js';
import {addCustomerTotals} from '../src/services/customerTotals.service.js';
import {getWithdrawalsReport} from '../src/services/reports.service.js';
import Deposit from '../src/models/source/DepositTransaction.js';
import Verification from '../src/models/source/AccountVerification.js';
import Withdrawal from '../src/models/source/FinancialWithdrawal.js';
import Billing from '../src/models/source/BillingEvent.js';
const period={clientId:'1',startDate:'2026-11-01',endDate:'2026-11-14'};
const chain=value=>({lean(){return this},sort(){return this},skip(){return this},limit(){return this},exec:async()=>value,then(resolve,reject){return Promise.resolve(value).then(resolve,reject)}});
test('Clientes por actividad: cada relación usa comercio y jugador, no solo fecha de alta',()=>{
 const stages=customerActivityStages(period);assert.deepEqual(stages.filter(s=>s.$lookup).map(s=>s.$lookup.from),['deposittransactions','withdrawaltransactions','accountverifications']);
 for(const s of stages.filter(s=>s.$lookup)){assert.deepEqual(s.$lookup.let,{merchant:'$clientId',player:'$websiteUsernameId'});assert.deepEqual(s.$lookup.pipeline[0].$match.$expr,{$and:[{$eq:['$clientId','$$merchant']},{$eq:['$websiteUsernameId','$$player']}]});}
 assert.ok(!JSON.stringify(buildClientsFilters(period)).includes('createdAt'));assert.ok(JSON.stringify(buildClientsFilters({...period,dateBasis:'created'})).includes('createdAt'));assert.deepEqual(customerActivityStages({...period,dateBasis:'created'}),[]);
});
test('Retiros históricos consultan movimiento permanente y sobrevive ausencia de sesión',async t=>{
 assert.equal(Withdrawal.collection.name,'withdrawaltransactions');t.mock.method(Withdrawal,'countDocuments',async()=>1);
 t.mock.method(Withdrawal,'find',(filter)=>{assert.ok(JSON.stringify(filter).includes('1'));return chain([{clientId:'1',websiteUsernameId:'p',sessionId:'permanente',amountCents:1000000,currency:'MXN',status:'approved',clabe:'721180100045293748',createdAt:new Date('2026-11-05')}]);});
 const report=await getWithdrawalsReport(period,'user');assert.equal(report.total,1);assert.equal(report.rows[0].amount,10000);assert.equal(report.rows[0].paymentConfirmation,'Pago no confirmado');
});
test('Diario y dashboard no pierden movimientos si falla únicamente facturación',async t=>{
 t.mock.method(Deposit,'aggregate',()=>({exec:async()=>[{_id:{date:'2026-11-05',currency:'MXN'},count:1,amount:500}]}));
 t.mock.method(Verification,'aggregate',()=>({exec:async()=>[]}));
 t.mock.method(Withdrawal,'aggregate',()=>({exec:async()=>[{_id:{date:'2026-11-05',status:'approved'},count:1},{_id:{date:'2026-11-05',status:'paid'},count:1},{_id:{date:'2026-11-05',status:'rejected'},count:1}]}));
 t.mock.method(Billing,'aggregate',()=>({exec:async()=>{throw new Error('Fallo sintético de facturación');}}));
 const rows=await getDailyReport(period);assert.equal(rows[0].deposits,1);assert.equal(rows[0].withdrawals,3);assert.equal(rows[0].approvedWithdrawals,2);assert.equal(rows[0].billableEvents,null);assert.equal(rows[0].billingUnavailable,true);
 const dashboard=await getDashboard(period);assert.equal(dashboard.totals.deposits,1);assert.equal(dashboard.totals.approvedWithdrawals,2);assert.equal(dashboard.totals.billableEvents,null);assert.ok(dashboard.commercialWarning);
});
test('Error de la fuente operativa no se convierte en un reporte vacío exitoso',async t=>{
 t.mock.method(Deposit,'aggregate',()=>({exec:async()=>{throw new Error('Fallo operativo sintético');}}));for(const M of [Verification,Withdrawal,Billing])t.mock.method(M,'aggregate',()=>({exec:async()=>[]}));await assert.rejects(getDailyReport(period),/Fallo operativo/);
});
test("Dashboard: todos los agregados aplican el cliente final y el comercio seleccionados", async t => {
    const date = "2026-11-05";
    const rowsByModel = [
        [Deposit, [{ _id: { date, currency: "MXN" }, count: 1, amount: 500 }]],
        [Verification, [{ _id: { date, status: "verified" }, count: 2 }]],
        [Withdrawal, [
            { _id: { date, status: "approved" }, count: 1 },
            { _id: { date, status: "pending" }, count: 2 },
        ]],
        [Billing, [
            { _id: { date, status: "billable" }, count: 1, quantity: 4 },
            { _id: { date, status: "billed" }, count: 1, quantity: 2 },
        ]],
    ];
    const calls = rowsByModel.map(([model, rows]) =>
        t.mock.method(model, "aggregate", () => ({ exec: async () => rows }))
    );

    const dashboard = await getDashboard({ ...period, websiteUsernameId: " usuario-A " });

    for (const aggregate of calls) {
        const [pipeline] = aggregate.mock.calls[0].arguments;
        const customerScope = pipeline[0].$match.$and.filter(filter =>
            "clientId" in filter || "websiteUsernameId" in filter
        );
        assert.deepEqual(customerScope, [
            { clientId: "1" },
            { websiteUsernameId: "usuario-A" },
        ]);
    }
    assert.deepEqual(dashboard.totals, {
        deposits: 1,
        verified: 2,
        rejected: 0,
        reviews: 0,
        withdrawals: 3,
        approvedWithdrawals: 1,
        billableEvents: 4,
        billedEvents: 2,
    });
});
test('Balance por moneda descuenta aprobado y paid una vez, nunca rechazado ni sesión',async t=>{
 const rows=[{clientId:'1',websiteUsernameId:'p'}];t.mock.method(Deposit,'aggregate',()=>({option:async()=>[{_id:{clientId:'1',user:'p',unit:'MXN'},cents:50000,count:1}]}));
 t.mock.method(Withdrawal,'aggregate',p=>{assert.deepEqual(p[0].$match,{$or:rows.map(({clientId,websiteUsernameId})=>({clientId,websiteUsernameId}))});return {option:async()=>[{_id:{clientId:'1',user:'p',unit:'MXN',status:'approved'},cents:1000000,count:1},{_id:{clientId:'1',user:'p',unit:'MXN',status:'rejected'},cents:2000000,count:1}]};});
 await addCustomerTotals(rows);assert.equal(rows[0].operationalBalance,'-9500.00 MXN');assert.equal(rows[0].withdrawalsApprovedTotal,'10000.00 MXN');assert.equal(rows[0].withdrawalsRejectedTotal,'20000.00 MXN');assert.equal(rows[0].withdrawalsTotal,'0.00');assert.equal(rows[0].officialBalance,null);
});
