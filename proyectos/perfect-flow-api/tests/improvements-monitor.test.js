/** Contrato de borrado acotado y auditado, sobre doble de repositorio; no MongoDB real. */
import test,{before,beforeEach,after} from 'node:test';
import assert from 'node:assert/strict';
import Event from '../src/models/ProcessEvent.js';
import Plan from '../src/models/MonitorDeletion.js';
import Audit from '../src/models/MerchantAction.js';
import {installMemoryDatabase} from './helpers/memoryDatabase.js';
import {validateMonitorDeletion,prepareMonitorDeletion,executeMonitorDeletion} from '../src/services/monitorDeletion.service.js';
const actor={id:'admin-1',username:'admin',role:'admin'};
const request={websiteUsernameId:'jugador',startDate:'2026-11-13',endDate:'2026-11-13',reason:'Limpieza de eventos de demostración'};
let memory;before(()=>memory=installMemoryDatabase([Event,Plan,Audit]));beforeEach(()=>memory.clear());after(()=>memory.restore());
const event=async(id,extra={})=>Event.create({eventId:id,clientId:'c',websiteUsernameId:'jugador',occurredAt:new Date('2026-11-13T16:00:00Z'),process:'POST /deposits',phase:'response',status:'recorded',code:'OK',message:'Registrado',severity:'info',httpStatus:201,...extra});
for(const role of ['auditor','systems','moderator','user',null]) test(`Borrado no autorizado para rol ${role}`,()=>{assert.throws(()=>validateMonitorDeletion('c',request,{...actor,role}),{code:'MONITOR_DELETE_FORBIDDEN'});});
for(const dates of [['2026-02-30','2026-03-01'],['2026-11-14','2026-11-13'],['2026-10-01','2026-11-01'],['xxx','2026-11-13']])test(`Fechas inválidas ${dates.join('/')}`,()=>{assert.throws(()=>validateMonitorDeletion('c',{...request,startDate:dates[0],endDate:dates[1]},actor),{code:'INVALID_PERIOD'});});
test('31 fechas inclusivas y límites locales de Monterrey',()=>{
 const f=validateMonitorDeletion('c',{...request,startDate:'2026-10-01',endDate:'2026-10-31'},actor);assert.equal(f.occurredAt.$gte.toISOString(),'2026-10-01T06:00:00.000Z');assert.equal(f.occurredAt.$lt.toISOString(),'2026-11-01T06:00:00.000Z');
});
test('Vista previa congela IDs, protege errores y aísla comercio, jugador, período',async()=>{
 await event('info');await event('error',{severity:'error',httpStatus:500});await event('httperror',{httpStatus:403});await event('uncertain',{status:'uncertain'});await event('other',{clientId:'otro'});await event('player',{websiteUsernameId:'otro'});await event('old',{occurredAt:new Date('2026-10-13')});
 const preview=await prepareMonitorDeletion('c',request,actor,'req1');assert.equal(preview.eligibleCount,1);assert.equal(preview.protectedErrors,3);await event('new');
 const result=await executeMonitorDeletion('c',{planId:preview.planId,confirm:true},actor,'req2');assert.equal(result.deletedCount,1);assert.equal(await Event.countDocuments({}),7);assert.ok(await Event.findOne({eventId:'new'}));const audit=await Audit.findOne({action:'monitor_events_deleted'});assert.equal(audit.after.role,'admin');assert.equal(audit.after.userId,'admin-1');assert.equal(audit.after.deletedCount,1);
 const again=await executeMonitorDeletion('c',{planId:preview.planId,confirm:true},actor,'req3');assert.equal(again.alreadyCompleted,true);assert.deepEqual(again.eventIds,result.eventIds);assert.equal(await Audit.countDocuments({action:'monitor_events_deleted'}),1);
});
test('Otro administrador y otro comercio no consumen el plan',async()=>{
 await event('info');const p=await prepareMonitorDeletion('c',request,actor,'req');
 await assert.rejects(executeMonitorDeletion('c',{planId:p.planId,confirm:true},{...actor,id:'otro'},'req'),{code:'MONITOR_DELETE_NOT_FOUND'});
 await assert.rejects(executeMonitorDeletion('otro',{planId:p.planId,confirm:true},actor,'req'),{code:'MONITOR_DELETE_NOT_FOUND'});assert.equal(await Event.countDocuments({}),1);
});
test('Plan vencido, confirmación ausente y evento convertido en error no se borran',async()=>{
 const e=await event('info');const p=await prepareMonitorDeletion('c',request,actor,'req');await assert.rejects(executeMonitorDeletion('c',{planId:p.planId},actor,'req'),{code:'MONITOR_DELETE_FORBIDDEN'});
 await Event.updateOne({_id:e._id},{$set:{severity:'error'}});const r=await executeMonitorDeletion('c',{planId:p.planId,confirm:true},actor,'req');assert.equal(r.deletedCount,0);assert.equal(await Event.countDocuments({}),1);
 const p2=await prepareMonitorDeletion('c',request,actor,'req');await Plan.updateOne({id:p2.planId},{$set:{expiresAt:new Date(0)}});await assert.rejects(executeMonitorDeletion('c',{planId:p2.planId,confirm:true},actor,'req'),{code:'MONITOR_DELETE_EXPIRED'});
});
test('Fallo de auditoría revierte el borrado en el doble transaccional',async()=>{
 await event('info');const p=await prepareMonitorDeletion('c',request,actor,'req');memory.failNext(Audit,'updateOne');await assert.rejects(executeMonitorDeletion('c',{planId:p.planId,confirm:true},actor,'req'));assert.equal(await Event.countDocuments({}),1);assert.equal((await Plan.findOne({id:p.planId})).completedAt,null);
});
