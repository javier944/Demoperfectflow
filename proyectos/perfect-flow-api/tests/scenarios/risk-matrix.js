/** Matriz determinista del motor real. No lee .env, base de datos ni proveedores. */
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {defaultRiskPolicy,validateRiskPolicy} from '../../src/services/risk/riskPolicy.js';
import {calculateRuleRisk} from '../../src/services/risk/riskRuleCalculation.js';
import {riskRuleCatalog} from '../../src/services/risk/riskRuleCatalog.js';
const defs=riskRuleCatalog(), actions=[null,'allow','notify','review','reject'],rank={allow:0,notify:1,review:2,reject:3};
const p=defaultRiskPolicy();p.enabled=true;p.engine='rules';
const base={amountCents:10000000,currency:'MXN',depositCents:10000,depositsCount:1,pendingCents:0,approvedCents:0,paidCents:0,unknownWithdrawals:0,recentRequests:10,sharedPlayers:3,clabesCount:1,trustedRfcAvailable:true,sharedRfcProfiles:2,historicalApprovedCount:5,historicalMedianCents:10000,minutesSinceDeposit:1,recentDepositsCount:10,recentDepositCents:200000,accountHasApprovedWithdrawal:false,accountApprovedMaxCents:null};
const datasets=[['todas_las_señales',base],['sin_señales',{...base,amountCents:10000,sharedPlayers:1,sharedRfcProfiles:0,recentRequests:1,minutesSinceDeposit:60,recentDepositsCount:1,recentDepositCents:10000,accountHasApprovedWithdrawal:true,accountApprovedMaxCents:10000000}],['evidencia_parcial',{...base,amountCents:null,depositCents:0,clabesCount:0,trustedRfcAvailable:false,historicalApprovedCount:0,minutesSinceDeposit:null}],['importes_históricos_desconocidos',{...base,unknownWithdrawals:1}]];
const report={startedAt:new Date().toISOString(),scope:'motor real, datos sintéticos; no persistencia ni proveedores',scenarios:[],evaluations:0,assertions:0,failures:0};const start=Date.now();
for(const [name,m]of datasets){
 for(const d of defs)p.rules[d.id]={enabled:true,action:'allow'};
 const reference=calculateRuleRisk(p,m);
 for(let code=1;code<5**8;code++){
  let state=code,expectedAction='allow',enabled=0,evaluated=0;const groups={amount:0,identity:0,activity:0};
  for(let i=0;i<8;i++){const choice=state%5;state=Math.floor(state/5);const r=reference.rules[i],d=defs[i];p.rules[d.id]={enabled:choice!==0,action:actions[choice]};if(!choice)continue;enabled++;if(r.state!=='not_evaluated')evaluated++;if(r.state==='triggered'){groups[d.group]=Math.max(groups[d.group],r.points);if(rank[actions[choice]]>rank[expectedAction])expectedAction=actions[choice];}}
  const e=calculateRuleRisk(p,m),score=groups.amount+groups.identity+groups.activity;
  assert.equal(e.score,score,`${name}/${code}/score`);assert.equal(e.action,expectedAction,`${name}/${code}/action`);assert.equal(e.evaluatedRules,evaluated);assert.equal(e.totalRules,enabled);assert.equal(e.status,evaluated===enabled&&m.unknownWithdrawals===0?'complete':'partial');assert.ok(e.score>=0&&e.score<=100);assert.equal(e.rules.length,8);
  for(let i=0;i<8;i++)if(!p.rules[defs[i].id].enabled){assert.equal(e.rules[i].state,'disabled');assert.equal(e.rules[i].points,0);report.assertions+=2;}
  report.evaluations++;report.assertions+=7;
 }
 report.scenarios.push({name,evaluations:5**8-1});
}
for(const r of Object.values(p.rules))r.enabled=false;assert.throws(()=>validateRiskPolicy(p));report.assertions++;
report.completedAt=new Date().toISOString();report.durationMs=Date.now()-start;console.log(JSON.stringify(report,null,2));if(process.argv[2])writeFileSync(process.argv[2],JSON.stringify(report,null,2));
