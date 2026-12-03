import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { allowsCompleteDemoReset } from "../src/services/demoCustomerReset.service.js";
test("Complete reset is restricted to registered user in actual demo cluster", () => {
 const env = { PERFECT_FLOW_DEPLOYMENT_CLIENT_ID:"1", DEMO_LAB_RESET_CLIENT_ID:"1", DEMO_LAB_RESET_DB_NAME:"perfectflow", DEMO_LAB_RESET_TEST_USER_IDS:"pf-lab-bank-validation", MONGO_URI:"mongodb+srv://perfectflow-demo.lnhocnh.mongodb.net/perfectflow" };
 const previous = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));const db=mongoose.connection.name;
 try { Object.assign(process.env,env);mongoose.connection.name="perfectflow";const owner={clientId:"1",websiteUsernameId:"pf-lab-bank-validation"};assert.equal(allowsCompleteDemoReset(owner),true);assert.equal(allowsCompleteDemoReset({...owner,clientId:"2"}),false);assert.equal(allowsCompleteDemoReset({...owner,websiteUsernameId:"another"}),false);process.env.MONGO_URI="mongodb+srv://perfectflow-operativo.kk1k3p.mongodb.net/perfectflow";assert.equal(allowsCompleteDemoReset(owner),false); }
 finally { mongoose.connection.name=db;for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;} }
});

import DemoResetAudit from "../src/models/DemoResetAudit.js";
test("GridFS counters are valid audit map keys", () => { const row = new DemoResetAudit({ _id: "fixture", operationId: "fixture", operatorId: "fixture", operatorEmail: "fixture@example.test", database: "perfectflow", clientId: "1", scope: "registered_test_customer", counts: { pld_evidence_files: 7, pld_evidence_chunks: 12 }, deletedCount: 19, skippedCount: 0 }); assert.equal(row.validateSync(), undefined); });
