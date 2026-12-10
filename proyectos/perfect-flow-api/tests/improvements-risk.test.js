/** Pruebas nuevas del contrato acordado. Solo cálculo y repositorio aislado, sin banco ni MongoDB real. */
import test, {before, beforeEach, after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import mongoose from 'mongoose';
import {defaultRiskPolicy, validateRiskPolicy} from '../src/services/risk/riskPolicy.js';
import {calculateRuleRisk} from '../src/services/risk/riskRuleCalculation.js';
import {riskRuleCatalog} from '../src/services/risk/riskRuleCatalog.js';
import {compareRiskValues, riskOperators} from '../src/services/risk/riskOperators.js';
import {applyRiskAuthorizations, riskIdentitySignature, riskRuleSignature} from '../src/services/risk/riskAuthorizationCalculation.js';
import {createRiskWithdrawalSession,evaluateBeforeAccountApproval,markWithdrawalAuthorized,refreshRiskDecision} from '../src/services/risk/withdrawalRisk.service.js';
import {saveRiskPolicy,decideWithdrawalRisk} from '../src/services/risk/riskAdministration.service.js';
import {revokeRiskAuthorization} from '../src/services/risk/riskAuthorization.service.js';
import {loadRiskMetrics} from '../src/services/risk/riskMetrics.service.js';
import {installMemoryDatabase} from './helpers/memoryDatabase.js';
import WithdrawalSession from '../src/models/WithdrawalSession.js';
import WithdrawalTransaction from '../src/models/WithdrawalTransaction.js';
import RiskAuthorization from '../src/models/RiskAuthorization.js';
import Deposit from '../src/models/DepositTransaction.js';
import MerchantAction from '../src/models/MerchantAction.js';
import {getDateTimeParts} from '../src/utils/dateTime.js';
const policy = () => {const p=defaultRiskPolicy();p.enabled=true;p.engine='rules';for(const r of Object.values(p.rules)){r.enabled=true;r.action='review';}return p;};
const metrics = () => ({amountCents:1000000,currency:'MXN',depositCents:50000,depositsCount:1,pendingCents:0,approvedCents:0,paidCents:0,unknownWithdrawals:0,recentRequests:1,sharedPlayers:1,clabesCount:1,trustedRfcAvailable:true,sharedRfcProfiles:0,historicalApprovedCount:0,historicalMedianCents:null,minutesSinceDeposit:60,recentDepositsCount:1,recentDepositCents:50000,accountHasApprovedWithdrawal:false,accountApprovedMaxCents:null});
const subject={clientId:'c',websiteUsernameId:'p',clabe:'721180100045293748',currency:'MXN',amountCents:1000000,customerName:'CLIENTE PRUEBA'};
const grant=(p,code,extra={})=>({id:'a'.repeat(64),...subject,active:true,maxAmountCents:1000000,ruleCode:code,ruleSignature:riskRuleSignature(p,code),identitySignature:riskIdentitySignature(subject),approvedAt:new Date(),operator:'operador',role:'admin',userId:'actor1',reason:'Condición y evidencia revisadas',...extra});
for(const op of riskOperators.filter(operator => operator !== 'BETWEEN')) for(const delta of [-1,0,1]) test(`Operador ${op}: frontera ${delta}`,()=>{
 const a=10000+delta,b=10000;
 const expected={'=':a===b,'≠':a!==b,'>':a>b,'>=':a>=b,'<':a<b,'<=':a<=b}[op];assert.equal(compareRiskValues(a,op,b),expected);
});
test('Alias normalizados, NaN y operadores no ejecutables',()=>{
 assert.equal(compareRiskValues(1,'≥',1),true);assert.equal(compareRiskValues(1,'≤',1),true);assert.equal(compareRiskValues(1,'!=',2),true);
 assert.equal(compareRiskValues(null,'=',0),false);assert.equal(compareRiskValues(NaN,'>=',1),false);assert.throws(()=>compareRiskValues(1,'=>',1));
 const p=policy();p.rules.amountRatio.operators={ratioMedium:'≥',minimumAmount:'>'};assert.equal(validateRiskPolicy(p).rules.amountRatio.operators.ratioMedium,'>=');p.rules.sharedClabe.operators={velocityCount:'>='};assert.throws(()=>validateRiskPolicy(p));
});
test('Y y O se ejecutan en el mismo motor sin inventar evidencia ausente',()=>{
 const p=policy();p.minimumAmount=20000;p.ratioMedium=10;const m=metrics();
 assert.equal(calculateRuleRisk(p,m).rules[0].state,'clear');p.rules.amountRatio.combination='or';assert.equal(calculateRuleRisk(p,m).rules[0].state,'triggered');m.depositCents=0;assert.equal(calculateRuleRisk(p,m).rules[0].state,'not_evaluated');
});
for(const amount of [1000000,800000,1]) test(`Autorización de la misma condición conserva monto ${amount} centavos`,()=>{
 const p=policy();p.rules.amountRatio.enabled=false;const m={...metrics(),amountCents:amount};p.newAccountMinimum=0.01;
 const raw=calculateRuleRisk(p,m);const e=applyRiskAuthorizations({...raw,metrics:m},p,{...subject,amountCents:amount},[grant(p,'new_account_amount')]);
 assert.equal(e.rawScore,15);assert.equal(e.score,0);assert.equal(e.action,'allow');assert.equal(e.rules.find(r=>r.code==='new_account_amount').state,'authorized');assert.equal(e.authorizationIds.length,1);
});
for(const change of ['mayor','cuenta','comercio','cliente','moneda','nombre','revocada','vencida','política']) test(`La autorización no se transfiere: ${change}`,()=>{
 const p=policy();p.rules.amountRatio.enabled=false;const g=grant(p,'new_account_amount');let s={...subject};let m=metrics();
 if(change==='mayor') {s.amountCents=2000000;m.amountCents=2000000;}
 if(change==='cuenta')s.clabe='002010000000000001';if(change==='comercio')s.clientId='otro';if(change==='cliente')s.websiteUsernameId='otro';if(change==='moneda')s.currency='USD';if(change==='nombre')s.customerName='OTRA PERSONA';if(change==='revocada')g.active=false;if(change==='vencida')g.expiresAt=new Date(0);if(change==='política')p.newAccountMinimum=5000;
 const raw=calculateRuleRisk(p,m),e=applyRiskAuthorizations({...raw,metrics:m},p,s,[g]);assert.equal(e.authorizationIds.length,0);assert.equal(e.score,15);
});
for(const action of ['notify','review','reject'])test(`Otra regla ${action} prevalece sobre la condición autorizada`,()=>{
 const p=policy();p.rules.amountRatio.enabled=false;p.rules.sharedClabe.action=action;const m={...metrics(),sharedPlayers:2};const e=applyRiskAuthorizations({...calculateRuleRisk(p,m),metrics:m},p,subject,[grant(p,'new_account_amount')]);assert.equal(e.action,action);assert.equal(e.rawScore,40);assert.equal(e.score,25);assert.equal(e.rules.find(r=>r.code==='shared_clabe').state,'triggered');
});
test('Aumento de exposición exige reevaluar esa regla; otra regla no invalida una autorización equivalente',()=>{
 const p=policy(),m=metrics();const g=grant(p,'amount_ratio',{metricLimits:{exposureCents:1000000,ratio:20}});let e=applyRiskAuthorizations({...calculateRuleRisk(p,m),metrics:m},p,subject,[g]);assert.ok(e.authorizationIds.length);
 m.approvedCents=1000000;e=applyRiskAuthorizations({...calculateRuleRisk(p,m),metrics:m},p,subject,[g]);assert.equal(e.authorizationIds.length,0);
 const g2=grant(p,'new_account_amount');p.rules.requestFrequency.action='reject';assert.equal(g2.ruleSignature,riskRuleSignature(p,'new_account_amount'));
});
let memory;before(()=>{memory=installMemoryDatabase([WithdrawalSession,Deposit,MerchantAction]);});beforeEach(()=>memory.clear());after(()=>memory.restore());
const draft=(amount,key=randomUUID())=>createRiskWithdrawalSession({...subject,sessionId:randomUUID(),expiresAt:new Date(Date.now()+600000)}, {withdrawalAmount:amount,currency:'MXN',gameIp:'198.51.100.20'},key);
const evaluate=async d=>{await mongoose.connection.transaction(s=>evaluateBeforeAccountApproval(d.session,subject.clabe,s));return WithdrawalTransaction.findOne({sessionId:d.session.sessionId});};
const approve=async t=>decideWithdrawalRisk('c',t.sessionId,{decision:'approved',fingerprint:t.risk.fingerprint,reason:'Identidad y condición revisadas por el operador'},'admin',{userId:'user1',role:'admin'});
const seed=async()=>{const n=getDateTimeParts();await Deposit.create({clientId:'c',websiteUsernameId:'p',customerName:subject.customerName,transactionId:randomUUID(),paymentProcessor:'test',clabe:subject.clabe,amount:500,currency:'MXN',createdDate:n.date,createdTime:n.time,updatedDate:n.date,updatedTime:n.time});};
test('Integración: $10,000 revisado; igual y menor continúan, mayor se vuelve a evaluar sin paid',async()=>{
 const p=policy();for(const [id,r] of Object.entries(p.rules))r.enabled=id==='newAccountAmount';await saveRiskPolicy('c',{version:0,settings:p},'admin');await seed();
 const first=await draft(10000,'first');let row=await evaluate(first);assert.equal(row.status,'review');assert.equal(row.risk.score,15);await approve(row);assert.equal(await RiskAuthorization.countDocuments({active:true}),1);
 await mongoose.connection.transaction(s=>markWithdrawalAuthorized(first.session,subject.clabe,s));row=await WithdrawalTransaction.findOne({sessionId:first.session.sessionId});assert.equal(row.status,'approved');assert.equal(row.payment?.status,undefined);
 for(const amount of [10000,8000]){const d=await draft(amount);const r=await evaluate(d);assert.equal(r.risk.action,'allow');assert.equal(r.risk.score,0);}
 const higher=await evaluate(await draft(20000));assert.equal(higher.risk.action,'review');assert.equal(higher.risk.score,15);
 assert.equal(await WithdrawalTransaction.countDocuments({status:'paid'}),0);
});
test('Integración: aprobado $10,000 más $20,000 activan proporción distinta y rechazan',async()=>{
 const p=policy();for(const [id,r] of Object.entries(p.rules)){r.enabled=['amountRatio','newAccountAmount'].includes(id);r.action=id==='amountRatio'?'reject':'review';}p.minimumAmount=20000;p.ratioMedium=10;
 await saveRiskPolicy('c',{version:0,settings:p},'admin');await seed();const d=await draft(10000);let r=await evaluate(d);assert.equal(r.risk.score,15);await approve(r);await mongoose.connection.transaction(s=>markWithdrawalAuthorized(d.session,subject.clabe,s));r=await evaluate(await draft(20000));assert.equal(r.risk.action,'reject');assert.equal(r.risk.ratio,60);assert.equal(r.risk.score,40);
});
test('Integración: aprobación en revisión pendiente puede reutilizarse con menor monto sin forzar original',async()=>{
 const p=policy();for(const [id,r]of Object.entries(p.rules))r.enabled=id==='newAccountAmount';await saveRiskPolicy('c',{version:0,settings:p},'admin');await seed();const d=await draft(10000);const r=await evaluate(d);await approve(r);
 const second=await draft(8000);assert.notEqual(second.session.sessionId,d.session.sessionId);const newer=await evaluate(second);assert.equal(newer.risk.action,'allow');assert.equal((await WithdrawalTransaction.findOne({sessionId:d.session.sessionId})).amountCents,1000000);
});
test('Integración: aprobación histórica permanece cuando caduca/elimina la sesión y revocación queda auditada',async()=>{
 const p=policy();for(const [id,r]of Object.entries(p.rules))r.enabled=id==='newAccountAmount';await saveRiskPolicy('c',{version:0,settings:p},'admin');const d=await draft(10000);const r=await evaluate(d);await approve(r);await WithdrawalSession.deleteMany({});const g=await RiskAuthorization.findOne({active:true});assert.ok(g);
 await mongoose.connection.transaction(s=>revokeRiskAuthorization('c',g.id,{username:'admin',userId:'user1',role:'admin'},'Cambio confirmado de antecedentes',s));assert.equal((await RiskAuthorization.findOne({id:g.id})).active,false);assert.equal(await MerchantAction.countDocuments({action:'risk_authorization_revoked'}),1);
});
test('Reevaluación vigente no reabre un retiro finalizado; no consulta proveedor',async()=>{
 const d=await draft(500);const r=await evaluate(d);await mongoose.connection.transaction(s=>markWithdrawalAuthorized(d.session,subject.clabe,s));await assert.rejects(refreshRiskDecision('c',r.sessionId,{username:'admin',role:'admin'}));
});
// Cada umbral permitido se comprueba también atravesando el motor de reglas, no solo el comparador.
const boundaryCases=[
 ['amountRatio','minimumAmount',10000,(m,p,v)=>{m.amountCents=Math.round(v*100);m.depositCents=100;p.ratioMedium=1;}],
 ['amountRatio','ratioMedium',10,(m,p,v)=>{m.depositCents=10000;m.amountCents=Math.round(v*10000);p.minimumAmount=0.01;}],
 ['sharedClabe','sharedPlayers',2,(m,p,v)=>{m.sharedPlayers=v;}],
 ['sharedRfc','sharedRfcMinimum',2,(m,p,v)=>{m.sharedRfcProfiles=v;m.trustedRfcAvailable=true;}],
 ['requestFrequency','velocityCount',5,(m,p,v)=>{m.recentRequests=v;}],
 ['quickWithdrawal','quickWithdrawalMinutes',10,(m,p,v)=>{m.minutesSinceDeposit=v;}],
 ['depositFrequency','depositCount',6,(m,p,v)=>{m.recentDepositsCount=v;m.recentDepositCents=1000000;p.depositTotalMinimum=1;}],
 ['depositFrequency','depositTotalMinimum',1000,(m,p,v)=>{m.recentDepositCents=Math.round(v*100);m.recentDepositsCount=10;}],
 ['unusualAmount','historyMultiplier',5,(m,p,v)=>{m.historicalApprovedCount=10;m.historicalMedianCents=10000;m.amountCents=Math.round(v*10000);} ],
 ['newAccountAmount','newAccountMinimum',10000,(m,p,v)=>{m.amountCents=Math.round(v*100);m.accountHasApprovedWithdrawal=false;}]
];
for(const [id,field,threshold,configure]of boundaryCases)for(const operator of riskOperators.filter(value => value !== 'BETWEEN'))test(`Regla ${id}.${field} con ${operator}: debajo, igual y encima`,()=>{
 for(const delta of [-1,0,1]){const p=policy();for(const [name,r]of Object.entries(p.rules))r.enabled=name===id;p[field]=threshold;p.rules[id].operators={[field]:operator};const m=metrics();const value=threshold+delta;configure(m,p,value);const e=calculateRuleRisk(p,m);const r=e.rules.find(r=>r.code===riskRuleCatalog().find(d=>d.id===id).code);assert.equal(r.state,compareRiskValues(value,operator,threshold)?'triggered':'clear');}
});
test('Simulador y cálculo productivo coinciden para autorización y contexto nuevo',async()=>{
 const {previewRiskPolicy}=await import('../src/services/risk/riskPresentation.js');const p=policy();for(const [id,r]of Object.entries(p.rules))r.enabled=['newAccountAmount','amountRatio'].includes(id);p.minimumAmount=20000;p.ratioMedium=10;p.rules.amountRatio.action='reject';
 const first=previewRiskPolicy({settings:p,sample:{deposits:500,withdrawalAmount:10000,approvedRules:['new_account_amount'],previousApprovalAmount:10000}});assert.equal(first.evaluation.rawScore,15);assert.equal(first.evaluation.effectiveScore,0);assert.equal(first.simulation,true);
 const larger=previewRiskPolicy({settings:p,sample:{deposits:500,withdrawalAmount:20000,approvedWithdrawals:10000,approvedRules:['new_account_amount'],previousApprovalAmount:10000}});assert.equal(larger.evaluation.action,'reject');assert.equal(larger.evaluation.ratio,60);
});
