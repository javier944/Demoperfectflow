import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import { demoProjectFile } from "./helpers/projectPaths.js";
import { datosDeCarga } from "./helpers/identidadesCarga.js";
import ProviderBillingAttempt from "../src/models/ProviderBillingAttempt.js";
import AccountValidationRetry from "../src/models/AccountValidationRetry.js";
import { MerchantApiCredential, ProcessorAuthorization, seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Billing from "../src/models/BillingEvent.js";
import Profile from "../src/models/WithdrawalProfile.js";
import Deposit from "../src/models/DepositTransaction.js";
import Verification from "../src/models/AccountVerification.js";
import Session from "../src/models/WithdrawalSession.js";
import BankSession from "../src/models/AccountVerificationSession.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { compareNames } from "../src/utils/nameComparison.js";
import { generarRfc } from "../src/services/rfc.service.js";
import { extractDepositAccount } from "../src/utils/paymentData.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import StpPennyTest from "../src/models/StpPennyTest.js";
import BankValidationPolicy from "../src/models/BankValidationPolicy.js";
import { defaultBankProviderPolicy } from "../src/utils/bankProviderPolicy.js";
import { applyVerificamexEvidence } from "../src/services/verificamexResult.service.js";
import StpCep from "../src/models/StpCep.js";
import StpCallback from "../src/models/StpCallback.js";
import VerificamexEvidence from "../src/models/VerificamexEvidence.js";
import Bridge from "../src/models/BackofficeBridgeCredential.js";
import { applyStpEvidence } from "../src/services/stpResult.service.js";
import { normalizeStpEvidence } from "../src/services/stpEvidence.service.js";
import { getStpConfig } from "../src/config/stp.js";
import { reconcileProviderCharges } from "../src/services/bankBilling.service.js";
import { reconcileNextVerificamexValidation } from "../src/services/verificamexReconciliation.service.js";
let keyDirectory;
const bridgeSecret = "e".repeat(64);
process.env.NODE_ENV = "test";
process.env.PERFECT_FLOW_CLIENT_ID = "revision-test-a";
process.env.PERFECT_FLOW_API_KEY = "revision-key-a";
process.env.PERFECT_FLOW_CLIENTS_JSON = JSON.stringify([{
  clientId: "revision-test-a",
  apiKey: "revision-key-a"
}, {
  clientId: "revision-test-b",
  apiKey: "revision-key-b"
}]);
process.env.PERFECT_FLOW_ENABLE_POLLING = "false";
process.env.PERFECT_FLOW_ENABLE_SANDBOX = "true";
process.env.DEMO_SANDBOX_KYC = "true";
process.env.PERFECT_FLOW_TRUSTED_ACCOUNT_CLIENTS = "revision-test-a,revision-test-b";
process.env.PERFECT_FLOW_BACKOFFICE_TOKEN = "test-operator-token";
process.env.PERFECT_FLOW_BACKOFFICE_OPERATOR_ID = "test-operator";
process.env.DEMO_WEB_SITE_ID = "1001";
process.env.DEMO_CUSTOMER_NAME = "ANA MARIA GARCIA LOPEZ";
process.env.DEMO_CUSTOMER_PHONE = "5550101001";
process.env.DEMO_CUSTOMER_EMAIL = "ana@example.invalid";
process.env.DEMO_FISCAL_NOMBRES = "ANA MARIA";
process.env.DEMO_FISCAL_APELLIDO_PATERNO = "GARCIA";
process.env.DEMO_FISCAL_APELLIDO_MATERNO = "LOPEZ";
process.env.DEMO_FISCAL_FECHA_NACIMIENTO = "1990-05-15";
const models = [BankValidationPolicy, StpPennyTest, StpCallback, StpCep, VerificamexEvidence, Bridge, ProviderBillingAttempt, AccountValidationRetry, MerchantApiCredential, ProcessorAuthorization, Billing, Profile, Deposit, Verification, Session, BankSession];
const databaseUri = process.env.TEST_MONGO_URI;
let memory;
/** Interrumpe una escritura; el resto del caso utiliza su persistencia real o en memoria. */
const failNext = (context, Model, method) => {
  if (memory) return memory.failNext(Model, method);
  const original = Model[method];
  context.mock.method(Model, method, function (...args) {
    return original.apply(this, args).error(new Error("Fallo de escritura inyectado para verificar rollback"));
  }, {
    times: 1
  });
};
let server;
let demoServer;
let base;
let demoBase;
let providerCalls = 0;
let providerMode = "success";
const realFetch = globalThis.fetch;
const customer = {
  websiteUsernameId: "1001",
  customerName: "ANA MARIA GARCIA LOPEZ"
};
const fiscal = {
  ...customer,
  nombres: "ANA MARIA",
  apellidoPaterno: "GARCIA",
  apellidoMaterno: "LOPEZ",
  fechaNacimiento: "1990-05-15"
};
const approvedFiscal = {
  ...fiscal,
  webSiteKycStatus: "verified",
  kycProvider: "verified-provider-fixture",
  kycReferenceId: "provider-approval-fixture-1",
  rfc: "GALA900515741"
};
const clabe = "721180100045293748";
const headers = {
  "Content-Type": "application/json",
  "X-Client-Id": "revision-test-a",
  "X-API-Key": "revision-key-a"
};
const accountBody = {
  ...customer,
  clabe,
  transactionId: "account-1",
  beneficiaryName: customer.customerName,
  paymentProcessor: "conekta",
  confirmedData: true,
  amount: 3,
  currency: "MXN",
  rfc: "GALA900515741"
};
const depositBody = {
  ...customer,
  amount: 3,
  currency: "MXN",
  transactionId: "deposit-1",
  paymentProcessor: "conekta",
  confirmedData: false,
  beneficiaryName: customer.customerName,
  clabe
};
const request = async (route, {
  body,
  method = body === undefined ? "GET" : "POST",
  auth = true,
  extraHeaders = {},
  target = base,
  raw
} = {}) => {
  const response = await realFetch(`${target}${route}`, {
    method,
    headers: {
      ...(auth ? headers : {
        "Content-Type": "application/json"
      }),
      ...(target === demoBase ? { "X-Demo-Portal": "1", Cookie: "pf_demo_session=approved.revision" } : {}),
      ...extraHeaders
    },
    ...(raw !== undefined ? {
      body: raw
    } : body === undefined ? {} : {
      body: JSON.stringify(withProfileContactFixture(route, body))
    })
  });
  return {
    status: response.status,
    data: await response.json(),
    headers: response.headers
  };
};
/** Persiste la identidad externa por la misma ruta que utiliza el comercio. */
const approveKyc = async () => {
  const result = await request("/api/v1/rfc/profile", {
    body: approvedFiscal
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
};
/** Crea una sesión sólo después del KYC; el body no puede aprobar identidad. */
const createSession = async () => {
  await approveKyc();
  const result = await request("/api/v1/withdrawals/session", {
    body: customer
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.sessionId;
};
/** Prepara permiso, KYC y depósito comprobable antes de importar la cuenta. */
const trustedAccount = async () => {
  await approveKyc();
  await authorizeProcessor("revision-test-a", "conekta");
  const deposit = await request("/api/v1/deposits", {
    body: accountBody
  });
  assert.equal(deposit.status, 201, JSON.stringify(deposit.data));
  const result = await request("/api/v1/accounts/verified", {
    body: accountBody
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
};
const bankCharges = () => Billing.countDocuments({
  eventType: "manual_bank_account_verification"
});
const withdrawalCharges = () => Billing.countDocuments({
  eventType: "withdrawal_management"
});
/** Los reportes exigen también la credencial del operador. */
const requestReport = (query = "") => request(`/api/v1/accounts/shared-deposit-clabes${query}`, {
  extraHeaders: {
    Authorization: "Bearer test-operator-token"
  }
});
/** Abre la sesión autenticada y somete la CLABE por la misma ruta del portal. */
async function solicitarComprobacion(body) {
  const opened = await request("/api/v1/accounts/verification-session", { body: customer });
  if (opened.status !== 201) return opened;
  return request("/account-verification-api/" + opened.data.sessionId + "/verify-clabe", {
    auth: false, body: { clabe: body.clabe }
  });
}

/** Usa una respuesta bancaria de prueba correlacionada con la orden realmente enviada por la API. */
async function confirmarEvidencia(trackingCode, name, status = "LQ") {
  const attempt = await ProviderBillingAttempt.findOne({ trackingCode, bankProvider:"verificamex" });
  assert.ok(attempt, "Debe existir un intento Verificamex para este UUID");
  await VerificamexEvidence.updateOne({attemptId: attempt.id}, {$set:{
    attemptId:attempt.id, clientId:attempt.clientId, websiteUsernameId:attempt.websiteUsernameId,
    trackingCode, clabe:attempt.clabe, status:status === "LQ" ? "FINISHED" : "OPEN",
    beneficiaryName:name, taxId:approvedFiscal.rfc, source:"authenticated_provider_query", receivedAt:new Date()
  }},{upsert:true});
  return applyVerificamexEvidence(attempt.id);
}

/** Envía la decisión autenticada del operador del comercio. */
function decidirCuenta(id, reason, secret = bridgeSecret) {
  return request("/internal/backoffice/verifications/" + id + "/decision", {
    auth: false, method: "PATCH",
    extraHeaders: { "X-Backoffice-Secret": secret, "X-Backoffice-Client-Id": "revision-test-a" },
    body: { clientId: "revision-test-a", operatorId: "test-operator", status: "verified", authorizationReason: reason }
  });
}
before(async () => {
  keyDirectory = await mkdtemp(path.join(tmpdir(), "pf-regresion-"));
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keyPath = path.join(keyDirectory, "fixture.pem");
  await writeFile(keyPath, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  Object.assign(process.env, {
    STP_ENABLED: "true", STP_EMPRESA: "PRUEBA", STP_PRIVATE_KEY_PATH: keyPath,
    STP_CUENTA_ORDENANTE: "646180157020911121", STP_NOMBRE_ORDENANTE: "COMERCIO DE PRUEBA",
    STP_RFC_CURP_ORDENANTE: "AAA010101AAA", STP_INSTITUTIONS_JSON: '{"721":"90721","014":"40014"}',
    STP_LATITUDE: "19.43", STP_LONGITUDE: "-99.13",
    PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET: "a".repeat(64)
  });
  if (databaseUri) {
    const name = new URL(databaseUri).pathname.slice(1);
    if (!/(^|[_-])(test|prueba)([_-]|$)/i.test(name)) throw new Error("Usa una base aislada con test o prueba en el nombre.");
    await mongoose.connect(databaseUri, {
      serverSelectionTimeoutMS: 5000
    });
    await Promise.all(models.map(Model => Model.init()));
    console.info("PERSISTENCE_MODE: real MongoDB; proveedores simulados");
  } else {
    memory = installMemoryDatabase(models);
    mongoose.connection.name = "pf_revision_lab";
    console.info("PERSISTENCE_MODE: memoria; NO es una prueba de MongoDB real");
  }
  Object.assign(process.env, {
    MONGO_URI: databaseUri || "mongodb://127.0.0.1/pf_revision_lab",
    DEMO_LAB_RESET_DB_NAME: mongoose.connection.name,
    DEMO_LAB_RESET_CLIENT_ID: "revision-test-a",
    DEMO_LAB_DEDICATED: "true",
    DEMO_PORTAL_API_URL: "http://127.0.0.1:1"
  });
  globalThis.fetch = async (url, options) => {
    if (String(url) === "http://127.0.0.1:1/portal-api/me") {
      assert.equal(options.headers.Cookie, "pf_docs_session=approved.revision");
      return Response.json({ success: true, code: "ACCESS_GRANTED",
        data: { id: "operator", email: "operator@example.invalid", status: "approved" } });
    }
    if (String(url) !== "https://api.verificamex.com/identity/v1/penny-tests") {
      assert.equal(new URL(url).hostname, "127.0.0.1", "Esta prueba permite únicamente el servidor local.");
      return realFetch(url, options);
    }
    assert.equal(options.method, "POST");
    assert.ok(/^\d{18}$/.test(JSON.parse(options.body).query));
    providerCalls += 1;
    if (providerMode === "timeout") throw new DOMException("timeout", "TimeoutError");
    if (providerMode === "failure") return new Response(JSON.stringify({
      message: "SECRET_UPSTREAM_CREDENTIAL"
    }), {
      status: 500,
      headers: {
        "Content-Type": "application/json"
      }
    });
    return new Response(JSON.stringify({
      data: { uuid: randomUUID() }
    }), {
      status: 200,
      headers: {
        "Content-Type": "application/json"
      }
    });
  };
  const app = (await import("../src/app.js")).default;
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.PERFECT_FLOW_PUBLIC_URL = base;
  process.env.PERFECT_FLOW_API_URL = base;
  const demoApp = (await import(demoProjectFile("Demo/client-demo-backend/src/app.js"))).default;
  demoServer = demoApp.listen(0, "127.0.0.1");
  await new Promise(resolve => demoServer.once("listening", resolve));
  demoBase = `http://127.0.0.1:${demoServer.address().port}`;
});
beforeEach(async () => {
  providerCalls = 0;
  providerMode = "success";
  process.env.STP_ENABLED = "false";
  process.env.VERIFICAMEX_API_KEY = "fixture-vmex-key";
  if (memory) memory.clear();else for (const Model of models) await Model.deleteMany({
    clientId: {
      $in: ["revision-test-a", "revision-test-b"]
    }
  });
  await Bridge.create({ clientId: "revision-test-a", active: true, secretHash: createHash("sha256").update(bridgeSecret).digest("hex"), version: 1 });
  await seedMerchant("revision-test-a", "revision-key-a");
  await seedMerchant("revision-test-b", "revision-key-b");
  const policy = defaultBankProviderPolicy();
  policy.primaryProvider = "verificamex";
  policy.providers.stp.enabled = false;
  policy.providers.verificamex.enabled = true;
  await BankValidationPolicy.findByIdAndUpdate("bank-validation", {
    $set:{...policy,version:1,updatedBy:{userId:"fixture",username:"fixture",role:"admin"},
        changedAt:new Date(),changeId:randomUUID()}
  },{upsert:true,new:true});
  // Cada escenario usa una instancia nueva de la API y su propio rate limiter.
  // No se desactiva ni se aumenta el límite de producción para ejecutar pruebas.
  if (server) await new Promise(resolve => server.close(resolve));
  const app = (await import(`../src/app.js?scenario=${randomUUID()}`)).default;
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.PERFECT_FLOW_PUBLIC_URL = base;
  process.env.PERFECT_FLOW_API_URL = base;
});
after(async () => {
  globalThis.fetch = realFetch;
  await rm(keyDirectory, { recursive: true, force: true });
  if (server) await new Promise(resolve => server.close(resolve));
  if (demoServer) await new Promise(resolve => demoServer.close(resolve));
  if (memory) memory.restore();else {
    for (const Model of models) await Model.deleteMany({
      clientId: {
        $in: ["revision-test-a", "revision-test-b"]
      }
    });
    await mongoose.disconnect();
  }
});
test("Auth: sin credenciales y credenciales equivocadas devuelven 401 uniforme", async () => {
  for (const options of [{
    auth: false
  }, {
    extraHeaders: {
      "X-API-Key": "wrong"
    }
  }]) {
    const result = await request("/api/v1/accounts/shared-deposit-clabes", options);
    assert.equal(result.status, 401);
    assert.equal(result.data.source, "perfect-flow");
    assert.equal(result.data.success, false);
    assert.ok(result.data.requestId);
  }
});
test("HTTP: ruta inexistente devuelve JSON 404 sin HTML", async () => {
  const result = await request("/api/v1/does-not-exist");
  assert.equal(result.status, 404);
  assert.equal(result.data.code, "ROUTE_NOT_FOUND");
});
test("HTTP: JSON inválido, tamaño y content-type tienen respuestas uniformes", async () => {
  const invalid = await request("/api/v1/deposits", {
    method: "POST",
    raw: "{"
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.data.code, "INVALID_JSON");
  const large = await request("/api/v1/deposits", {
    body: {
      data: "a".repeat(110_000)
    }
  });
  assert.equal(large.status, 413);
  const type = await request("/api/v1/deposits", {
    body: {},
    extraHeaders: {
      "Content-Type": "text/plain"
    }
  });
  assert.equal(type.status, 415);
});
test("Entrada: rechaza objetos en identificadores y operadores MongoDB", async () => {
  for (const body of [{
    ...customer,
    websiteUsernameId: {}
  }, {
    ...customer,
    customerName: []
  }, {
    ...customer,
    websiteUsernameId: {
      $ne: null
    }
  }]) {
    const result = await request("/api/v1/accounts/profile", {
      body
    });
    assert.equal(result.status, 400);
  }
  assert.equal(await Profile.countDocuments({}), 0);
});
test("Entrada: impide prototype pollution y claves peligrosas anidadas", async () => {
  const result = await request("/api/v1/deposits", {
    method: "POST",
    raw: '{"websiteUsernameId":"1001","customerName":"ANA","paymentData":{"__proto__":{"admin":true}}}'
  });
  assert.equal(result.status, 400);
  assert.equal({}.admin, undefined);
});
test("RFC: estructura, homoclave y fechas inválidas", () => {
  assert.match(generarRfc(fiscal).rfc, /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/);
  assert.throws(() => generarRfc({
    ...fiscal,
    fechaNacimiento: "1990-02-30"
  }), (error) => error instanceof Error && error.status === 400 && error.code === "RFC_INVALID_DATA");
});
test("Nombres: partículas vacías y palabras duplicadas no generan aprobaciones falsas", () => {
  assert.equal(compareNames("DE LA", "DE LOS").match, false);
  assert.equal(compareNames("ANA ANA ANA", "ANA PEDRO").match, false);
  assert.equal(compareNames("ANA GARCIA LOPEZ", "LOPEZ GARCIA ANA").match, true);
  assert.ok(compareNames("ANA ANA", "ANA").score <= 100);
});
test("RFC: primera solicitud factura; Idempotency-Key repetida no duplica", async () => {
  const options = {
    body: fiscal,
    extraHeaders: {
      "Idempotency-Key": "rfc-operation-1"
    }
  };
  const first = await request("/api/v1/rfc/calculate", options);
  const second = await request("/api/v1/rfc/calculate", options);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.billing.billable, true);
  assert.equal(second.data.billing.billable, false);
  assert.equal(await Billing.countDocuments({
    eventType: "rfc_calculation"
  }), 1);
});
test("RFC: misma clave con otra identidad devuelve conflicto y no cobra", async () => {
  await request("/api/v1/rfc/calculate", {
    body: fiscal,
    extraHeaders: {
      "Idempotency-Key": "same-identity-001"
    }
  });
  const result = await request("/api/v1/rfc/calculate", {
    body: {
      ...fiscal,
      nombres: "ELENA"
    },
    extraHeaders: {
      "Idempotency-Key": "same-identity-001"
    }
  });
  assert.equal(result.status, 409);
  assert.equal(await Billing.countDocuments({}), 1);
});
test("RFC: datos inválidos no crean un evento facturable", async () => {
  const result = await request("/api/v1/rfc/calculate", {
    body: {
      ...fiscal,
      fechaNacimiento: "1990-02-31"
    }
  });
  assert.equal(result.status, 400);
  assert.equal(await Billing.countDocuments({}), 0);
});
test("RFC/profile: guarda KYC y billing; reintento devuelve alreadyVerified", async () => {
  const first = await request("/api/v1/rfc/profile", {
    body: approvedFiscal
  });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.billing.eventType, "rfc_calculation");
  assert.equal(first.data.billing.billableAgain, false);
  const profile = await Profile.findOne({
    websiteUsernameId: customer.websiteUsernameId
  });
  assert.ok(profile.kycVerifiedDate);
  assert.ok(profile.kycVerifiedTime);
  const second = await request("/api/v1/rfc/profile", {
    body: approvedFiscal
  });
  assert.equal(second.data.alreadyVerified, true);
  assert.equal(second.data.billing.billableAgain, false);
  assert.equal(await Billing.countDocuments({}), 1);
});
test("RFC/profile: la identidad fiscal no se puede cambiar dejando cuentas autorizadas", async () => {
  await request("/api/v1/rfc/profile", {
    body: approvedFiscal
  });
  const result = await request("/api/v1/rfc/profile", {
    body: {
      ...approvedFiscal,
      nombres: "OTRA PERSONA",
      rfc: null
    }
  });
  assert.equal(result.status, 409);
  assert.equal(await Billing.countDocuments({}), 1);
});
test("Perfil genérico no degrada KYC ni cambia el titular de websiteUsernameId", async () => {
  await request("/api/v1/rfc/profile", {
    body: approvedFiscal
  });
  const repeat = await request("/api/v1/accounts/profile", {
    body: customer
  });
  assert.equal(repeat.status, 200);
  assert.equal((await Profile.findOne({
    websiteUsernameId: "1001"
  })).webSiteKycStatus, "verified");
  const rename = await request("/api/v1/accounts/profile", {
    body: {
      ...customer,
      customerName: "OTRO TITULAR"
    }
  });
  assert.equal(rename.status, 200);
  assert.equal((await Profile.findOne({ websiteUsernameId: "1001" })).customerName, customer.customerName);
});
test("Sandbox: exige sesión y confirmación, y opera con el comercio de pruebas en producción", async () => {
  const result = await request("/client-api/kyc/sandbox/approve", {
    target: demoBase,
    auth: false,
    body: {}
  });
  assert.equal(result.status, 400);
  assert.equal(result.data.code, "CONFIRMATION_REQUIRED");
  const old = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const blocked = await request("/client-api/kyc/sandbox/approve", {
      target: demoBase,
      auth: false,
      extraHeaders: { Cookie: "" },
      body: {
        simulationConfirmed: true
      }
    });
    assert.equal(blocked.status, 401);
    assert.equal(blocked.data.code, "DEMO_PORTAL_REQUIRED");
    assert.equal(await Profile.countDocuments({}), 0);
    const approved = await request("/client-api/kyc/sandbox/approve", {
      target: demoBase, auth: false, body: { simulationConfirmed: true }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
  } finally {
    process.env.NODE_ENV = old;
  }
});
test("Depósito: se guarda aunque la CLABE sea null y no crea autorización", async () => {
  const result = await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      clabe: null
    }
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  assert.equal((await Deposit.findOne({})).clabe, null);
  assert.equal(await Deposit.countDocuments({}), 1);
  assert.equal(await Verification.countDocuments({}), 0);
});
test("Depósito: extrae CLABE histórica/nueva de Conekta y no confunde la receptora", async () => {
  const paymentData = {
    data: {
      object: {
        payment_method: {
          type: "spei",
          issuing_account_number: clabe,
          issuing_account_holder_name: customer.customerName
        }
      }
    }
  };
  const result = await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      clabe: null,
      paymentData
    }
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  assert.equal((await Deposit.findOne({})).clabe, clabe);
  assert.equal((await Deposit.findOne({})).beneficiaryName, customer.customerName);
  assert.equal(extractDepositAccount({
    paymentProcessor: "conekta",
    paymentData: {
      data: {
        object: {
          payment_method: {
            type: "spei",
            receiving_account_number: clabe
          }
        }
      }
    }
  }).clabe, null);
});
test("Depósito: mismo transactionId con CLABE diferente devuelve 409", async () => {
  await request("/api/v1/deposits", {
    body: depositBody
  });
  const replay = await request("/api/v1/deposits", {
    body: depositBody
  });
  assert.equal(replay.data.alreadyRegistered, true);
  const changed = await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      clabe: "012345678901234567"
    }
  });
  assert.equal(changed.status, 409);
  assert.equal(await Deposit.countDocuments({}), 1);
});
test("Depósito: rechaza decimales excesivos, monto string y campos inválidos", async () => {
  for (const amount of ["3", 0, -2, 0.001]) {
    const result = await request("/api/v1/deposits", {
      body: {
        ...depositBody,
        amount
      }
    });
    assert.equal(result.status, 400);
  }
  assert.equal(await Deposit.countDocuments({}), 0);
});
test("Depósito: metadata no conserva secretos ni CVV", async () => {
  const result = await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      paymentData: {
        secret: "SECRET",
        nested: {
          cvv: "123",
          transaction: "ok"
        }
      }
    }
  });
  assert.equal(result.status, 201);
  const saved = await Deposit.findOne({});
  assert.equal(saved.paymentData.secret, undefined);
  assert.equal(saved.paymentData.nested.cvv, undefined);
});
test("Reporte: reproduce depósitos 3 + 1000, dos jugadores y la CLABE compartida", async () => {
  for (const [websiteUsernameId, customerName, amount] of [["1001", "ANA GARCIA LOPEZ", 3], ["1002", "ELENA LOPEZ GARCIA", 1000]]) {
    // Documentos históricos: clabe superior null, dato bancario en paymentData.
    await Deposit.create({
      clientId: "revision-test-a",
      websiteUsernameId,
      customerName,
      transactionId: `historic-${websiteUsernameId}`,
      amount,
      currency: "MXN",
      paymentProcessor: "conekta",
      clabe: null,
      paymentData: {
        data: {
          object: {
            payment_method: {
              type: "spei",
              issuing_account_number: clabe
            }
          }
        }
      },
      createdDate: "2026-10-14",
      createdTime: "16:56:52",
      updatedDate: "2026-10-14",
      updatedTime: "16:56:52"
    });
  }
  const result = await requestReport();
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.data.length, 1);
  assert.equal(result.data.data[0].playerCount, 2);
  assert.equal(result.data.data[0].depositCount, 2);
  assert.equal(result.data.data[0].totalsByCurrency.MXN, 1003);
  const serialized = JSON.stringify(result.data);
  assert.equal(serialized.includes("paymentData"), false);
  assert.equal(serialized.includes('"_id"'), false);
});
test("Reporte: no considera compartida una CLABE usada varias veces por un solo jugador", async () => {
  await request("/api/v1/deposits", {
    body: depositBody
  });
  await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      transactionId: "deposit-2"
    }
  });
  const result = await requestReport();
  assert.equal(result.data.data.length, 0);
});
test("Reporte: nunca mezcla dos empresas aunque tengan el mismo websiteUsernameId/CLABE", async () => {
  await request("/api/v1/deposits", {
    body: depositBody
  });
  await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      websiteUsernameId: "1002"
    },
    extraHeaders: {
      "X-Client-Id": "revision-test-b",
      "X-API-Key": "revision-key-b"
    }
  });
  const result = await requestReport();
  assert.equal(result.data.data.length, 0);
});
test("Reporte: monedas separadas y depósitos sin CLABE fuera de grupos", async () => {
  await request("/api/v1/deposits", {
    body: depositBody
  });
  await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      websiteUsernameId: "1002",
      customerName: "OTRA PERSONA",
      transactionId: "two",
      amount: 10,
      currency: "USD"
    }
  });
  await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      transactionId: "unknown",
      clabe: null
    }
  });
  const result = await requestReport();
  assert.deepEqual(result.data.data[0].totalsByCurrency, {
    MXN: 3,
    USD: 10
  });
  assert.equal(result.data.unassignedDeposits.length, 1);
  assert.equal(result.data.data[0].depositCount, 2);
});
test("Reporte: paginación inválida no llega a MongoDB", async () => {
  const result = await requestReport("?limit=100000");
  assert.equal(result.status, 400);
});
test("Verificación manual: inicia correctamente sin funciones faltantes", async () => {
  await approveKyc();
  const result = await solicitarComprobacion({ clabe });
  assert.equal(result.status, 202, JSON.stringify(result.data));
  assert.ok(result.data.trackingCode);
  assert.equal(providerCalls, 1);
});
test("Verificación: pendiente reutilizada no vuelve a llamar al proveedor", async () => {
  await approveKyc();
  const options = {
    body: {
      ...customer,
      clabe
    }
  };
  const first = await solicitarComprobacion(options.body);
  const second = await solicitarComprobacion(options.body);
  assert.equal(second.status, 202);
  assert.ok(first.data.trackingCode);
  assert.equal((await Verification.findOne({})).trackingCode, first.data.trackingCode);
  assert.equal(providerCalls, 1);
});
test("Verificación manual: una consulta vencida informa el timeout sin otro envío", async () => {
  await approveKyc();
  const trackingCode = "expired-external-validation";
  await Verification.create({
    clientId: headers["X-Client-Id"],
    websiteUsernameId: customer.websiteUsernameId,
    expectedBeneficiaryName: customer.customerName,
    clabe,
    trackingCode,
    source: "external_validation",
    bankProvider: "verificamex",
    status: "pending",
    createdAt: new Date(Date.now() - 6 * 60_000)
  });
  const opened = await request("/api/v1/accounts/verification-session", { body: customer });
  assert.equal(opened.status, 201);
  const sessionPath = "/account-verification-api/" + opened.data.sessionId;
  for (let index = 0; index < 2; index++) {
    const result = await request(sessionPath + "/verify-clabe", { auth: false, body: { clabe } });
    assert.equal(result.status, 409, JSON.stringify(result.data));
    assert.equal(result.data.errorCode, "BANK_VALIDATION_TIMEOUT_5M");
    assert.equal(result.data.errorCategory, "time_out");
    assert.equal(result.data.billable, false);
    assert.equal(result.data.trackingCode, trackingCode);
  }
  const state = await request(sessionPath + "/state", { auth: false });
  assert.equal(state.data.status, "error");
  assert.equal(state.data.errorCode, "BANK_VALIDATION_TIMEOUT_5M");
  assert.equal(providerCalls, 0);
  assert.equal(await bankCharges(), 0);
});
test("Verificación: cuenta ya verificada no factura ni consulta proveedor", async () => {
  await trustedAccount();
  const result = await solicitarComprobacion({ clabe });
  assert.equal(result.status, 200);
  assert.equal(result.data.alreadyVerified, true);
  assert.equal(providerCalls, 0);
  assert.equal(await bankCharges(), 0);
});
test("Verificación: cliente bloqueado no puede iniciar un nuevo intento", async () => {
  await approveKyc();
  await Profile.updateOne({ clientId: "revision-test-a", websiteUsernameId: customer.websiteUsernameId }, { $set: { requiresCustomerService: true } });
  const result = await solicitarComprobacion({ clabe });
  assert.equal(result.status, 423);
  assert.equal(providerCalls, 0);
});
test("Proveedor: respuesta HTTP de error no expone secretos y deja el cargo sin confirmar", async () => {
  await approveKyc();
  providerMode = "failure";
  const result = await solicitarComprobacion({ clabe });
  assert.equal(result.status, 502);
  assert.equal(JSON.stringify(result.data).includes("SECRET_UPSTREAM"), false);
  assert.equal(await bankCharges(), 0);
});
test("Proveedor: timeout no dispara un segundo penny test automático", async () => {
  await approveKyc();
  providerMode = "timeout";
  const first = await solicitarComprobacion({ clabe });
  assert.equal(first.status, 502);
  await solicitarComprobacion({ clabe });
  assert.equal(providerCalls, 1);
});
test("Aviso STP: una notificación sin empresa ni referencia es inválida", async () => {
  const result = await request("/webhooks/stp/cep", {
    auth: false,
    body: {
      data: {}
    }
  });
  assert.equal(result.status, 400);
  assert.equal(result.data.code, "STP_NOTICE_INVALID");
});
test("Verificamex: la orden registrada sigue pendiente y no se factura", async () => {
  await approveKyc();
  const start = await solicitarComprobacion({ clabe });
  assert.equal(await bankCharges(), 0);
  await confirmarEvidencia(start.data.trackingCode, null, "REGISTRADA");
  assert.equal((await Verification.findOne({})).status, "pending");
  assert.equal(await bankCharges(), 0);
});
test("Verificamex: evidencia final registra cuenta y billing; replay no duplica", async () => {
  await approveKyc();
  const start = await solicitarComprobacion({ clabe });
  await confirmarEvidencia(start.data.trackingCode, customer.customerName);
  await confirmarEvidencia(start.data.trackingCode, customer.customerName);
  assert.equal((await Verification.findOne({})).status, "verified");
  assert.equal(await bankCharges(), 1);
  assert.equal((await Profile.findOne({})).accounts.length, 1);
});
test("Verificamex: titular distinto queda rechazado con un solo intento bancario", async () => {
  await approveKyc();
  const start = await solicitarComprobacion({ clabe });
  await confirmarEvidencia(start.data.trackingCode, "PERSONA DISTINTA");
  await confirmarEvidencia(start.data.trackingCode, "PERSONA DISTINTA");
  assert.equal((await Verification.findOne({})).status, "rejected");
  assert.equal((await BankSession.findOne({})).bankAttempts, 1);
  assert.equal(await bankCharges(), 1);
});
test("Importación: exige permiso persistido y no autoriza al titular de otro jugador", async () => {
  await approveKyc();
  const blocked = await request("/api/v1/accounts/verified", {
    body: accountBody
  });
  assert.equal(blocked.status, 403);
  await authorizeProcessor("revision-test-a", "conekta");
  const evidence = {
    ...accountBody,
    beneficiaryName: "OTRO TITULAR"
  };
  assert.equal((await request("/api/v1/deposits", {
    body: evidence
  })).status, 201);
  const mismatch = await request("/api/v1/accounts/verified", {
    body: evidence
  });
  assert.equal(mismatch.status, 422, JSON.stringify(mismatch.data));
  assert.equal(mismatch.data.canWithdraw, false);
  assert.equal(await bankCharges(), 0);
});
test("Sesión: sin KYC responde 403 y conserva el perfil pendiente", async () => {
  const result = await request("/api/v1/withdrawals/session", {
    body: customer
  });
  assert.equal(result.status, 403);
  assert.equal(await Session.countDocuments({}), 0);
  assert.equal(await Profile.countDocuments({ clientId: "revision-test-a", websiteUsernameId: customer.websiteUsernameId, webSiteKycStatus: "not_verified" }), 1);
});
test("Sesión: Host manipulable no altera la URL pública configurada", async () => {
  await approveKyc();
  const result = await request("/api/v1/withdrawals/session", {
    body: {
      ...customer,
      webSiteKycStatus: "verified"
    },
    extraHeaders: {
      Host: "evil.example"
    }
  });
  assert.ok(result.data.withdrawalUrl.startsWith(base));
});
test("Sesión: aislada por empresa y por jugador del backend cliente", async () => {
  const id = await createSession();
  const otherTenant = await request(`/api/v1/withdrawals/session/${id}`, {
    extraHeaders: {
      "X-Client-Id": "revision-test-b",
      "X-API-Key": "revision-key-b"
    }
  });
  assert.equal(otherTenant.status, 404);
  const otherPlayer = await request(`/api/v1/withdrawals/session/${id}?websiteUsernameId=9999`);
  assert.equal(otherPlayer.status, 404);
});
test("Sesión: expiración devuelve 410 antes de consultar o seleccionar", async () => {
  const id = await createSession();
  await Session.updateOne({
    sessionId: id
  }, {
    $set: {
      expiresAt: new Date(Date.now() - 1000)
    }
  });
  const result = await request(`/api/v1/withdrawals/session/${id}`);
  assert.equal(result.status, 410);
  const select = await request(`/withdrawal-api/${id}/select-account`, {
    body: {
      clabe
    }
  });
  assert.equal(select.status, 410);
});
test("Retiro: sin cuenta autorizada devuelve 422 sin facturar", async () => {
  const id = await createSession();
  const result = await request(`/withdrawal-api/${id}/select-account`, {
    body: {
      clabe
    }
  });
  assert.equal(result.status, 422);
  assert.equal(await withdrawalCharges(), 0);
});
test("Retiro: primera selección factura una vez; otra sesión no duplica", async () => {
  await trustedAccount();
  const firstId = await createSession();
  const first = await request(`/withdrawal-api/${firstId}/select-account`, {
    body: {
      clabe
    }
  });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.billable, true);
  const replay = await request(`/withdrawal-api/${firstId}/select-account`, {
    body: {
      clabe
    }
  });
  assert.equal(replay.data.billable, false);
  const secondId = await createSession();
  const next = await request(`/withdrawal-api/${secondId}/select-account`, {
    body: {
      clabe
    }
  });
  assert.equal(next.data.billable, false);
  assert.equal(await Billing.countDocuments({
    eventType: "withdrawal_management"
  }), 1);
});
test("Retiro: selección simultánea deja una sola autorización facturable", async () => {
  await trustedAccount();
  const id = await createSession();
  const results = await Promise.all(Array.from({
    length: 20
  }, () => request(`/withdrawal-api/${id}/select-account`, {
    body: {
      clabe
    }
  })));
  assert.ok(results.every(result => result.status === 200), JSON.stringify(results.map(result => result.data)));
  assert.equal(results.filter(result => result.data.billable).length, 1);
  assert.equal(await withdrawalCharges(), 1);
});
test("Retiro: una sesión completada no puede iniciar nuevas validaciones", async () => {
  await trustedAccount();
  const id = await createSession();
  await request(`/withdrawal-api/${id}/select-account`, {
    body: {
      clabe
    }
  });
  const result = await request(`/withdrawal-api/${id}/verify-clabe`, {
    body: {
      clabe: "012345678901234567"
    }
  });
  assert.equal(result.status, 409);
  assert.equal(providerCalls, 0);
});
test("Retiro: la validación pendiente guarda el proveedor que aceptó el intento", async () => {
  const sessionId = await createSession();
  const response = await request(`/withdrawal-api/${sessionId}/verify-clabe`, { body: { clabe } });
  assert.equal(response.status, 202, JSON.stringify(response.data));
  const verification = await Verification.findOne({ withdrawalSessionId: sessionId });
  const attempt = await ProviderBillingAttempt.findOne({ id: verification.providerBillingAttemptId });
  assert.equal(verification.status, "pending");
  assert.equal(verification.trackingCode, attempt.trackingCode);
  assert.equal(verification.bankProvider, "verificamex");
  assert.equal(attempt.bankProvider, verification.bankProvider);
  assert.equal(providerCalls, 1);
});
for (const overdue of [false, true]) {
  test(`Retiro: ${overdue ? "conserva el vencimiento con evidencia tardía" : "concilia evidencia Verificamex a tiempo"} aunque falte el proveedor en la validación`, async (t) => {
    const sessionId = await createSession();
    const clientId = "revision-test-a";
    const websiteUsernameId = customer.websiteUsernameId;
    const trackingCode = randomUUID();
    const attemptId = randomUUID();
    const startedAt = new Date(Date.now() - (overdue ? 6 : 1) * 60_000);
    const attempt = await ProviderBillingAttempt.create({
      id: attemptId, clientId, websiteUsernameId, clabe, source: "withdrawal",
      bankProvider: "verificamex", orderAccepted: true, providerResponded: true,
      status: "accepted", trackingCode, providerNextQueryAt: startedAt,
      date: "2026-11-20", time: "10:10:00"
    });
    const verification = await Verification.create({
      clientId, websiteUsernameId, clabe, withdrawalSessionId: sessionId, source: "withdrawal",
      status: "pending", trackingCode: "uuid-distinto", providerBillingAttemptId: attemptId,
      createdAt: startedAt, expectedBeneficiaryName: customer.customerName
    });
    await VerificamexEvidence.create({
      attemptId, clientId, websiteUsernameId, clabe, trackingCode, status: "FINISHED",
      source: "authenticated_provider_query", receivedAt: new Date(),
      beneficiaryName: customer.customerName, taxId: approvedFiscal.rfc
    });
    const providerRequest = t.mock.method(globalThis, "fetch", async () => {
      throw new Error("La conciliación debe usar la evidencia guardada");
    });

    assert.equal(attempt.verificationId, null);
    assert.equal(await reconcileNextVerificamexValidation(), false);
    assert.equal((await Verification.findById(verification._id)).bankProvider, null);
    await Verification.updateOne({ _id: verification._id }, { $set: { trackingCode } });
    await ProviderBillingAttempt.updateOne({ id: attemptId }, { $set: { providerNextQueryAt: startedAt } });

    assert.equal(await reconcileNextVerificamexValidation(), true);
    const result = await request(`/api/v1/accounts/validation/${trackingCode}`);
    assert.equal(result.data.status, overdue ? "error" : "verified");
    assert.equal(result.data.evidenceProvider, overdue ? null : "verificamex");
    if (overdue) {
      assert.equal(result.data.errorCategory, "time_out");
      assert.equal(result.data.billable, false);
    }
    const completed = await ProviderBillingAttempt.findOne({ id: attemptId });
    assert.ok(completed.providerEvidenceAppliedAt);
    assert.equal(String(completed.verificationId), String(verification._id));
    assert.equal(await reconcileNextVerificamexValidation(), false);
    assert.equal(await Billing.countDocuments({ providerAttemptId: attemptId }), overdue ? 0 : 1);
    assert.equal(providerRequest.mock.callCount(), 0);
  });
}
test("Retiro: bloqueo de soporte impide seleccionar una cuenta previamente verificada", async () => {
  await trustedAccount();
  const id = await createSession();
  await Profile.updateOne({
    websiteUsernameId: "1001"
  }, {
    $set: {
      requiresCustomerService: true
    }
  });
  const result = await request(`/withdrawal-api/${id}/select-account`, {
    body: {
      clabe
    }
  });
  assert.equal(result.status, 423);
  assert.equal(await withdrawalCharges(), 0);
});
test("Backoffice: cuenta rechazada con CLABE incongruente no se puede autorizar", async () => {
  await approveKyc();
  const verification = await Verification.create({
    clientId: "revision-test-a",
    ...customer,
    expectedBeneficiaryName: customer.customerName,
    source: "manual",
    clabe,
    status: "rejected",
    trackingCode: "bank-mismatch-clabe",
    bankProvider: "verificamex",
    bankEvidenceConfirmed: true,
    verifiedBeneficiaryName: "OTRO TITULAR",
    bankDataMatchesClabe: false
  });
  const result = await decidirCuenta(verification._id, "Prueba controlada");
  assert.equal(result.status, 422);
});
test("Backoffice: conserva razón y operador cuando la excepción está autorizada", async () => {
  await approveKyc();
  const verification = await Verification.create({
    clientId: "revision-test-a",
    ...customer,
    expectedBeneficiaryName: customer.customerName,
    source: "manual",
    clabe,
    status: "review",
    verifiedBeneficiaryName: "ANA M GARCIA LOPEZ",
    trackingCode: "bank-reviewed-name",
    bankProvider: "verificamex",
    bankEvidenceConfirmed: true,
    bankDataMatchesClabe: true
  });
  const result = await decidirCuenta(verification._id, "Evidencia revisada por operador");
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.canWithdraw, true);
  const profile = await Profile.findOne({});
  assert.equal(profile.accounts[0].authorizedBy, "test-operator");
  assert.equal(profile.accounts[0].authorizationReason, "Evidencia revisada por operador");
});
test("Proxy: el reporte requiere operador y conserva la respuesta de denegación de la API", async () => {
  const result = await request("/client-api/accounts/shared-deposit-clabes", {
    target: demoBase,
    auth: false
  });
  assert.equal(result.status, 403, JSON.stringify(result.data));
  assert.equal(result.data.source, "perfect-flow");
  assert.equal(await Billing.countDocuments({}), 0);
  assert.equal(result.data.requestId, result.headers.get("x-request-id"));
});
test("Proxy: KYC, RFC y errores de negocio vienen de Perfect Flow", async () => {
  const status = await request("/client-api/kyc/status", {
    target: demoBase,
    auth: false
  });
  assert.equal(status.data.webSiteKycStatus, "not_verified");
  assert.equal(status.data.alreadyVerified, false);
  const rejected = await request("/client-api/withdrawals/session", {
    target: demoBase,
    auth: false,
    body: {
      webSiteKycStatus: "verified",
      websiteUsernameId: "hacker"
    }
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.data.source, "perfect-flow");
  const approved = await request("/client-api/kyc/sandbox/approve", {
    target: demoBase,
    auth: false,
    body: {
      simulationConfirmed: true
    }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.billing.eventType, "rfc_calculation");
  const session = await request("/client-api/withdrawals/session", {
    target: demoBase,
    auth: false,
    body: {
      websiteUsernameId: "hacker"
    }
  });
  assert.equal(session.status, 201);
});
test("Proxy: origen ajeno no recibe autorización CORS", async () => {
  const result = await request("/client-api/kyc/status", {
    target: demoBase,
    auth: false,
    extraHeaders: {
      Origin: "https://evil.example"
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("access-control-allow-origin"), null);
});
test("Proxy: la ruta retirada de Stripe responde 404", async () => {
  const result = await realFetch(demoBase + "/stripe/1001/bank-transfer", { method: "POST" });
  assert.equal(result.status, 404);
});
test("Proxy: falta de conexión se distingue de una respuesta de negocio", async () => {
  const previous = process.env.PERFECT_FLOW_API_URL;
  delete process.env.PERFECT_FLOW_API_URL;
  try {
    const result = await request("/client-api/kyc/status", {
      target: demoBase,
      auth: false
    });
    assert.equal(result.status, 503);
    assert.equal(result.data.source, "client-demo-transport");
  } finally {
    process.env.PERFECT_FLOW_API_URL = previous;
  }
});
test("HTTP: cabeceras de privacidad y CSP protegen las respuestas", async () => {
  const result = await request("/");
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(result.headers.get("referrer-policy"), "no-referrer");
  assert.ok(result.headers.get("content-security-policy").includes("frame-ancestors 'none'"));
});
test("Fallo de persistencia: RFC/profile conserva evidencia y recupera el cargo en el reintento", async t => {
  failNext(t, Billing, "findOneAndUpdate");
  const result = await request("/api/v1/rfc/profile", {
    body: approvedFiscal
  });
  assert.equal(result.status, 500);
  assert.equal(await Profile.countDocuments({}), 1);
  assert.equal(await Billing.countDocuments({}), 0);
  assert.equal(JSON.stringify(result.data).includes("secret"), false);
  assert.equal(result.data.billing, undefined);
  const retry = await request("/api/v1/rfc/profile", {
    body: approvedFiscal
  });
  assert.equal(retry.status, 200);
  await request("/api/v1/rfc/profile", {
    body: approvedFiscal
  });
  assert.equal(await Billing.countDocuments({
    eventType: "rfc_calculation"
  }), 1);
});
test("Fallo de persistencia: retiro no queda aprobado ni facturado parcialmente", async t => {
  await trustedAccount();
  const id = await createSession();
  failNext(t, Session, "findOneAndUpdate");
  const result = await request(`/withdrawal-api/${id}/select-account`, {
    body: {
      clabe
    }
  });
  assert.equal(result.status, 500);
  assert.equal((await Session.findOne({
    sessionId: id
  })).status, "pending");
  assert.equal(await withdrawalCharges(), 0);
});
test("Fallo de persistencia: evidencia bancaria y cargo se recuperan sin repetir la orden", async t => {
  await approveKyc();
  const start = await solicitarComprobacion({ clabe });
  const trackingCode = start.data.trackingCode;
  failNext(t, Billing, "findOneAndUpdate");
  await assert.rejects(confirmarEvidencia(trackingCode, customer.customerName));
  assert.equal((await Verification.findOne({ trackingCode })).status, "pending");
  assert.equal(await bankCharges(), 0);
  await confirmarEvidencia(trackingCode, customer.customerName);
  await reconcileProviderCharges();
  assert.equal(await bankCharges(), 1);
  assert.equal(providerCalls, 1);
});
test("Configuración: no reserva una validación si falta el proveedor", async () => {
  await approveKyc();
  process.env.VERIFICAMEX_API_KEY = "";
  const result = await solicitarComprobacion({ clabe });
  assert.equal(result.status, 503);
  assert.equal(result.data.code, "VERIFICAMEX_NOT_CONFIGURED");
  assert.equal(await Verification.countDocuments({}), 0);
  assert.equal(await bankCharges(), 0);
  assert.equal(providerCalls, 0);
});
test("Sesión bancaria: dos solicitudes paralelas no inician dos CLABEs", async () => {
  await approveKyc();
  const created = await request("/api/v1/accounts/verification-session", {
    body: customer
  });
  const id = created.data.sessionId;
  const results = await Promise.all([clabe, "014180140430065410"].map(value => request(`/account-verification-api/${id}/verify-clabe`, {
    auth: false,
    body: {
      clabe: value
    }
  })));
  assert.equal(results.filter(result => result.status === 202).length, 1, JSON.stringify(results));
  assert.equal(results.filter(result => result.status === 409).length, 1);
  assert.equal(providerCalls, 1);
});
test("Sesión bancaria: no reemplaza una CLABE todavía pendiente", async () => {
  await approveKyc();
  const created = await request("/api/v1/accounts/verification-session", {
    body: customer
  });
  const route = `/account-verification-api/${created.data.sessionId}/verify-clabe`;
  assert.equal((await request(route, {
    auth: false,
    body: {
      clabe
    }
  })).status, 202);
  const result = await request(route, {
    auth: false,
    body: {
      clabe: "014180140430065410"
    }
  });
  assert.equal(result.status, 409);
  assert.equal(result.data.code, "SESSION_VALIDATION_PENDING");
  assert.equal(providerCalls, 1);
});
test("Sesión bancaria: reutilizar cuenta verificada completa el popup sin cargo", async () => {
  await trustedAccount();
  const created = await request("/api/v1/accounts/verification-session", {
    body: customer
  });
  const result = await request(`/account-verification-api/${created.data.sessionId}/verify-clabe`, {
    auth: false,
    body: {
      clabe
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.status, "verified");
  const state = await request(`/api/v1/accounts/verification-session/${created.data.sessionId}`);
  assert.equal(state.data.status, "verified");
  assert.equal(await bankCharges(), 0);
});
test("Sesión bancaria: concilia un resultado final recibido antes del enlace de sesión", async () => {
  await approveKyc();
  const created = await request("/api/v1/accounts/verification-session", {
    body: customer
  });
  const started = await solicitarComprobacion({ clabe });
  await confirmarEvidencia(started.data.trackingCode, customer.customerName);
  await BankSession.updateOne({
    sessionId: created.data.sessionId
  }, {
    $set: {
      clabe,
      trackingCode: started.data.trackingCode
    }
  });
  const state = await request(`/api/v1/accounts/verification-session/${created.data.sessionId}`);
  assert.equal(state.data.status, "verified");
  assert.equal(await bankCharges(), 1);
});
test("Reporte: un bloqueo de soporte no se presenta como permiso para retirar", async () => {
  await trustedAccount();
  await Profile.updateOne({
    clientId: "revision-test-a",
    websiteUsernameId: "1001"
  }, {
    $set: {
      requiresCustomerService: true
    }
  });
  await request("/api/v1/deposits", {
    body: {
      ...depositBody,
      websiteUsernameId: "1002",
      customerName: "ELENA LOPEZ TORRES",
      transactionId: "second-player"
    }
  });
  const report = await requestReport();
  assert.equal(report.data.data[0].players.find(player => player.websiteUsernameId === "1001").account.canWithdraw, false);
});
test("Proxy: depósito usa la identidad del backend y conserva la respuesta de Perfect Flow", async () => {
  const result = await request("/client-api/deposits", {
    target: demoBase,
    auth: false,
    body: {
      ...depositBody,
      websiteUsernameId: "other-player",
      customerName: "ATTACKER"
    }
  });
  assert.equal(result.status, 201);
  assert.equal(result.data.websiteUsernameId, "1001");
  assert.equal(result.data.source, "perfect-flow");
});
test("Documentación: todas las operaciones de la guía existen y exigen su autenticación", async () => {
  const {
    readFile
  } = await import("node:fs/promises");
  const {
    guide
  } = await import(demoProjectFile("landingPerfectFlow/frontend/src/guide-data.js"));
  assert.ok(guide.endpoints.length >= 13);
  const ids = new Set();
  for (const endpoint of guide.endpoints) {
    assert.equal(ids.has(endpoint.id), false);
    ids.add(endpoint.id);
    const route = endpoint.path.replaceAll(":sessionId", randomUUID()).replaceAll(":trackingCode", "test-unknown").replaceAll(":verificationId", "000000000000000000000001").replaceAll(":websiteUsernameId", "1001");
    const result = await request(route, {
      auth: false,
      method: endpoint.method,
      ...(endpoint.method === "GET" ? {} : {
        body: endpoint.request || {}
      })
    });
    assert.notEqual(result.data.code, "ROUTE_NOT_FOUND", `${endpoint.method} ${endpoint.path}`);
    assert.ok(endpoint.response.message);
    if (route.startsWith("/api/v1/")) assert.equal(result.status, 401, endpoint.path);
  }
});
test("Demo: consultar otro jugador no revela su sesión de retiro", async () => {
  await approveKyc();
  const other = await request("/api/v1/rfc/profile", {
    body: {
      ...approvedFiscal,
      websiteUsernameId: "2002"
    }
  });
  assert.equal(other.status, 200);
  const session = await request("/api/v1/withdrawals/session", {
    body: {
      ...customer,
      websiteUsernameId: "2002"
    }
  });
  assert.equal(session.status, 201);
  const denied = await request(`/client-api/withdrawals/session/${session.data.sessionId}`, {
    target: demoBase,
    auth: false
  });
  assert.equal(denied.status, 404);
  assert.equal(denied.data.account, undefined);
  const ownId = await createSession();
  const own = await request(`/client-api/withdrawals/session/${ownId}`, {
    target: demoBase,
    auth: false
  });
  assert.equal(own.status, 200);
  assert.equal(own.data.websiteUsernameId, "1001");
});
test("Sesión bancaria: reserva fallida no consulta ni factura al proveedor", async t => {
  await approveKyc();
  const session = await request("/api/v1/accounts/verification-session", {
    body: customer
  });
  assert.equal(session.status, 201);
  failNext(t, BankSession, "findOneAndUpdate");
  const result = await request(`/account-verification-api/${session.data.sessionId}/verify-clabe`, {
    auth: false,
    body: {
      clabe
    }
  });
  assert.equal(result.status, 500);
  assert.equal(providerCalls, 0);
  assert.equal(await bankCharges(), 0);
  assert.equal((await BankSession.findOne({
    sessionId: session.data.sessionId
  })).clabe, null);
});

/** Registra el depósito y solicita su evidencia bancaria sin abrir un portal manual. */
const startUnconfirmedDeposit = async () => {
  await approveKyc();
  const deposit = await request('/api/v1/deposits', {
    body: depositBody
  });
  assert.equal(deposit.status, 201, JSON.stringify(deposit.data));
  const validation = await request('/api/v1/accounts/validation', {
    body: depositBody
  });
  assert.equal(validation.status, 202, JSON.stringify(validation.data));
  return validation.data.trackingCode;
};
test('Depósito sin certeza: crea una evidencia externa, ninguna sesión manual y un solo consumo bancario', async () => {
  const trackingCode = await startUnconfirmedDeposit();
  assert.ok(trackingCode);
  assert.equal(await Billing.countDocuments({ eventType: 'bank_account_verification' }), 0);
  await confirmarEvidencia(trackingCode, customer.customerName);
  const verification = await Verification.findOne({
    trackingCode
  });
  const deposit = await Deposit.findOne({
    transactionId: depositBody.transactionId
  });
  assert.equal(verification.source, 'external_validation');
  assert.equal((await Billing.findOne({
    eventType: 'bank_account_verification'
  })).paymentProcessor, depositBody.paymentProcessor);
  assert.equal((await ProviderBillingAttempt.findOne({
    trackingCode
  })).paymentProcessor, depositBody.paymentProcessor);
  assert.equal(verification.transactionId, depositBody.transactionId);
  assert.equal(String(deposit.bankVerificationId), String(verification._id));
  assert.equal(await BankSession.countDocuments({}), 0);
  assert.equal(await Verification.countDocuments({}), 1);
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 1);
  assert.equal(await bankCharges(), 0);
  assert.equal(providerCalls, 1);
});
test('Depósito sin certeza: reintentos concurrentes reutilizan la verificación y no abren sesiones', async () => {
  const trackingCode = await startUnconfirmedDeposit();
  const results = await Promise.all(Array.from({
    length: 3
  }, () => request('/api/v1/accounts/validation', {
    body: depositBody
  })));
  for (const result of results) {
    assert.equal(result.status, 202, JSON.stringify(result.data));
    assert.equal(result.data.status, "pending");
    assert.equal(result.data.reused, true);
    assert.equal(result.data.billable, false);
    assert.equal(result.data.trackingCode, trackingCode);
  }
  assert.equal(await Verification.countDocuments({}), 1);
  assert.equal(await BankSession.countDocuments({}), 0);
  assert.equal(providerCalls, 1);
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 0);
});
test('Depósito sin certeza + popup: ambos registros comparten evidencia y no agregan cargo manual', async () => {
  const trackingCode = await startUnconfirmedDeposit();
  const created = await request('/api/v1/accounts/verification-session', {
    body: customer
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const reused = await request(`/account-verification-api/${created.data.sessionId}/verify-clabe`, {
    auth: false,
    body: {
      clabe
    }
  });
  assert.equal(reused.status, 202, JSON.stringify(reused.data));
  const session = await BankSession.findOne({
    sessionId: created.data.sessionId
  });
  assert.equal(session.trackingCode, trackingCode);
  assert.equal(await Verification.countDocuments({}), 1);
  assert.equal(await Verification.countDocuments({
    source: 'manual'
  }), 0);
  assert.equal(await BankSession.countDocuments({}), 1);
  assert.equal(await bankCharges(), 0);
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 0);
  assert.equal(providerCalls, 1);
  await confirmarEvidencia(trackingCode, customer.customerName);
  await confirmarEvidencia(trackingCode, customer.customerName);
  const completed = await BankSession.findOne({
    sessionId: created.data.sessionId
  });
  assert.equal(completed.status, 'verified');
  assert.equal((await Verification.findOne({
    trackingCode
  })).source, 'external_validation');
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 1);
  assert.equal(await bankCharges(), 0);
});
test('Depósito sin certeza: otro depósito de la misma CLABE reutiliza evidencia sin confundir sus referencias', async () => {
  const trackingCode = await startUnconfirmedDeposit();
  const body = {
    ...depositBody,
    transactionId: 'deposit-2',
    amount: 1000
  };
  assert.equal((await request('/api/v1/deposits', {
    body
  })).status, 201);
  const result = await request('/api/v1/accounts/validation', {
    body
  });
  assert.equal(result.status, 202, JSON.stringify(result.data));
  assert.equal(result.data.trackingCode, trackingCode);
  const deposits = await Deposit.find({}).lean();
  assert.equal(deposits.length, 2);
  assert.equal(String(deposits[0].bankVerificationId), String(deposits[1].bankVerificationId));
  assert.equal(deposits[1].bankVerificationReused, true);
  assert.equal(await BankSession.countDocuments({}), 0);
  assert.equal(await Verification.countDocuments({}), 1);
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 0);
  assert.equal(providerCalls, 1);
});
test('Depósito sin certeza: timeout conserva conciliación sin crear sesión ni cargo confirmado', async () => {
  await approveKyc();
  assert.equal((await request('/api/v1/deposits', {
    body: depositBody
  })).status, 201);
  providerMode = 'timeout';
  const result = await request('/api/v1/accounts/validation', {
    body: depositBody
  });
  assert.equal(result.status, 502, JSON.stringify(result.data));
  assert.equal(await BankSession.countDocuments({}), 0);
  assert.equal(await Verification.countDocuments({}), 1);
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 0);
  assert.equal(await bankCharges(), 0);
  assert.equal(providerCalls, 1);
  const verification = await Verification.findOne({});
  assert.equal(verification.reconciliationRequired, true);
});

/** Combinaciones de aislamiento: cada cambio de comercio, ID de jugador o CLABE identifica otro primer uso. */
for (const otherClient of [false, true]) for (const otherPlayer of [false, true]) for (const otherClabe of [false, true]) {
  test(`Certeza: primer retiro por combinación comercio=${otherClient}, ID=${otherPlayer}, CLABE=${otherClabe}`, async () => {
    const prepareCertified = async (clientId, websiteUsernameId, accountClabe, transactionId) => {
      const extraHeaders = clientId === "revision-test-b" ? {
        "X-Client-Id": clientId,
        "X-API-Key": "revision-key-b"
      } : {};
      const send = (route, body) => request(route, {
        body,
        extraHeaders
      });
      if (!(await ProcessorAuthorization.findOne({
        clientId,
        paymentProcessor: "conekta"
      }))) await authorizeProcessor(clientId, "conekta");
      assert.equal((await send("/api/v1/rfc/profile", {
        ...approvedFiscal,
        websiteUsernameId
      })).status, 200);
      const body = {
        ...accountBody,
        websiteUsernameId,
        clabe: accountClabe,
        transactionId
      };
      assert.equal((await send("/api/v1/deposits", body)).status, 201);
      const verified = await send("/api/v1/accounts/verified", body);
      assert.ok([200, 201].includes(verified.status), JSON.stringify(verified.data));
      const session = await send("/api/v1/withdrawals/session", {
        ...customer,
        websiteUsernameId
      });
      assert.equal(session.status, 201, JSON.stringify(session.data));
      return session.data.sessionId;
    };
    const first = await prepareCertified("revision-test-a", "1001", clabe, "certain-1");
    assert.equal(await Billing.countDocuments({
      eventType: "bank_account_verification"
    }), 0);
    assert.equal(await withdrawalCharges(), 0, "el depósito y abrir la sesión no crean gestión");
    const selected = await request(`/withdrawal-api/${first}/select-account`, {
      body: {
        clabe
      }
    });
    assert.equal(selected.status, 200, JSON.stringify(selected.data));
    assert.equal(selected.data.billable, true);
    assert.equal((await Billing.findOne({
      eventType: "withdrawal_management"
    })).paymentProcessor, "conekta");
    const nextClient = otherClient ? "revision-test-b" : "revision-test-a";
    const nextPlayer = otherPlayer ? "1002" : "1001";
    const nextClabe = otherClabe ? "646180401621036695" : clabe;
    const second = await prepareCertified(nextClient, nextPlayer, nextClabe, "certain-2");
    const results = await Promise.all(Array.from({
      length: 3
    }, () => request(`/withdrawal-api/${second}/select-account`, {
      body: {
        clabe: nextClabe
      }
    })));
    for (const response of results) assert.equal(response.status, 200, JSON.stringify(response.data));
    const newPair = otherClient || otherPlayer || otherClabe;
    assert.equal(results.filter(x => x.data.billable).length, newPair ? 1 : 0);
    assert.equal(await withdrawalCharges(), newPair ? 2 : 1);
    assert.equal(await Billing.countDocuments({
      eventType: "bank_account_verification"
    }), 0);
    assert.equal(await bankCharges(), 0);
    assert.equal(await ProviderBillingAttempt.countDocuments({}), 0);
    assert.equal(providerCalls, 0, "la certeza se reutiliza sin enviar validate");
    assert.equal(await Deposit.countDocuments({}), 2);
    assert.equal(await BankSession.countDocuments({}), 0);
    assert.equal(await Session.countDocuments({
      status: "approved"
    }), 2);
  });
}
test("Certeza: dos sesiones concurrentes del mismo ID y CLABE comparten un único cargo de gestión", async () => {
  await trustedAccount();
  const first = await createSession();
  const second = await createSession();
  const results = await Promise.all([first, second].map(id => request(`/withdrawal-api/${id}/select-account`, {
    body: {
      clabe
    }
  })));
  assert.equal(results[0].status, 410);
  assert.equal(results[0].data.code, "SESSION_CLOSED");
  assert.equal(results[1].status, 200);
  assert.equal(results.filter(x => x.data.billable).length, 1);
  assert.equal(await withdrawalCharges(), 1);
  assert.equal(await Billing.countDocuments({
    eventType: "bank_account_verification"
  }), 0);
  assert.equal(providerCalls, 0);
});
test('Manual primero y depósito sin certeza después: reutiliza el intento sin reclasificarlo', async () => {
  await approveKyc();
  const manual = await solicitarComprobacion({ clabe });
  assert.equal(manual.status, 202, JSON.stringify(manual.data));
  assert.equal((await request('/api/v1/deposits', {
    body: depositBody
  })).status, 201);
  const automatic = await request('/api/v1/accounts/validation', {
    body: depositBody
  });
  assert.equal(automatic.status, 202, JSON.stringify(automatic.data));
  assert.equal(automatic.data.trackingCode, manual.data.trackingCode);
  assert.equal(providerCalls, 1);
  assert.equal(await bankCharges(), 0);
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 0);
  assert.equal((await Verification.findOne({
    trackingCode: manual.data.trackingCode
  })).source, 'manual');
  assert.equal((await Deposit.findOne({
    transactionId: depositBody.transactionId
  })).bankVerificationReused, true);
});
/** El origen pertenece a la consulta que creó la evidencia, aunque después se utilice desde validate. */
for (const completed of [false, true]) {
  test(`Sesión manual primero y validate después: conserva origen y consumo, completada=${completed}`, async () => {
    await approveKyc();
    const created = await request('/api/v1/accounts/verification-session', {
      body: customer
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const manual = await request(`/account-verification-api/${created.data.sessionId}/verify-clabe`, {
      auth: false,
      body: {
        clabe
      }
    });
    assert.equal(manual.status, 202, JSON.stringify(manual.data));
    const session = await BankSession.findOne({
      sessionId: created.data.sessionId
    });
    const trackingCode = session.trackingCode;
    assert.ok(trackingCode);
    if (completed) await confirmarEvidencia(trackingCode, customer.customerName);
    assert.equal((await request('/api/v1/deposits', {
      body: depositBody
    })).status, 201);
    const automatic = await request('/api/v1/accounts/validation', {
      body: depositBody
    });
    assert.ok([200, 202].includes(automatic.status), JSON.stringify(automatic.data));
    const verification = await Verification.findOne({
      trackingCode
    });
    assert.equal(verification.source, 'manual');
    assert.equal(await Verification.countDocuments({}), 1);
    assert.equal(await BankSession.countDocuments({}), 1);
    assert.equal(await bankCharges(), completed ? 1 : 0);
    assert.equal(await Billing.countDocuments({
      eventType: 'bank_account_verification'
    }), 0);
    assert.equal(providerCalls, 1);
    const deposit = await Deposit.findOne({
      transactionId: depositBody.transactionId
    });
    assert.equal(String(deposit.bankVerificationId), String(verification._id));
    assert.equal(deposit.bankVerificationReused, true);
  });
}
test('Certeza primero y depósito sin certeza después: evidencia vigente evita validate y cargo bancario', async () => {
  await trustedAccount();
  assert.equal((await request('/api/v1/deposits', {
    body: depositBody
  })).status, 201);
  const result = await request('/api/v1/accounts/validation', {
    body: depositBody
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.status, 'verified');
  assert.equal(result.data.reused, true);
  assert.equal(providerCalls, 0);
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 0);
  assert.equal(await bankCharges(), 0);
  assert.equal(await withdrawalCharges(), 0);
  const session = await createSession();
  const withdrawal = await request(`/withdrawal-api/${session}/select-account`, {
    body: {
      clabe
    }
  });
  assert.equal(withdrawal.status, 200);
  assert.equal(await withdrawalCharges(), 1);
});
test('RFC explícito sin Idempotency-Key representa dos solicitudes facturables; el cliente debe conservar su clave', async () => {
  for (let i = 0; i < 2; i++) assert.equal((await request('/api/v1/rfc/calculate', {
    body: fiscal
  })).status, 200);
  const events = await Billing.find({
    eventType: 'rfc_calculation'
  }).lean();
  assert.equal(events.length, 2);
  assert.notEqual(events[0].referenceId, events[1].referenceId);
});
test('Manual pendiente no permite enlazar un depósito de otro titular ni aprobarlo', async () => {
  await approveKyc();
  assert.equal((await solicitarComprobacion({ clabe })).status, 202);
  const body = {
    ...depositBody,
    beneficiaryName: 'LUIS PEREZ MARTINEZ'
  };
  assert.equal((await request('/api/v1/deposits', {
    body
  })).status, 201);
  const result = await request('/api/v1/accounts/validation', {
    body
  });
  assert.equal(result.status, 409);
  assert.equal(result.data.code, 'BANK_HOLDER_CONFLICT');
  assert.equal(providerCalls, 1);
  assert.equal(await bankCharges(), 0);
  assert.equal(await withdrawalCharges(), 0);
  assert.equal((await Deposit.findOne({
    transactionId: body.transactionId
  })).bankVerificationId, null);
});
test('Manual terminada sin nombre declarado por depósito permite enlazar su evidencia bancaria sin otro cargo', async () => {
  await approveKyc();
  const result = await solicitarComprobacion({ clabe });
  await confirmarEvidencia(result.data.trackingCode, customer.customerName);
  const verification = await Verification.findOne({
    trackingCode: result.data.trackingCode
  });
  assert.equal(verification.reportedBeneficiaryName, null);
  assert.equal(verification.verifiedBeneficiaryName, customer.customerName);
  assert.equal((await request('/api/v1/deposits', {
    body: depositBody
  })).status, 201);
  const linked = await request('/api/v1/accounts/validation', {
    body: depositBody
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.data));
  assert.equal(linked.data.reused, true);
  assert.equal(providerCalls, 1);
  assert.equal(await bankCharges(), 1);
  assert.equal(await Billing.countDocuments({
    eventType: 'bank_account_verification'
  }), 0);
});

/** Los índices se comprueban en MongoDB real, no se simula su garantía de exclusión. */
test("MongoDB: índices únicos impiden repetir sesión y clave contable", {
  skip: !databaseUri
}, async () => {
  const sessionId = randomUUID();
  const session = {
    clientId: "revision-test-a",
    ...customer,
    sessionId,
    expiresAt: new Date(Date.now() + 600_000)
  };
  await Session.create(session);
  await assert.rejects(Session.create(session), error => error.code === 11000);
  const billingKey = randomUUID();
  const event = {
    clientId: "revision-test-a",
    websiteUsernameId: customer.websiteUsernameId,
    eventType: "withdrawal_management",
    referenceType: "withdrawal_session",
    quantity: 1,
    status: "billable",
    createdDate: "2026-11-02",
    createdTime: "12:00:00",
    billingKey
  };
  await Billing.create({
    ...event,
    referenceId: randomUUID()
  });
  await assert.rejects(Billing.create({
    ...event,
    referenceId: randomUUID()
  }), error => error.code === 11000);
  assert.equal(await Session.countDocuments({
    sessionId
  }), 1);
  assert.equal(await Billing.countDocuments({
    billingKey
  }), 1);
});
for (const kind of ["cep", "state"]) {
  test("STP: aviso " + kind + " con rastreo desconocido no autoriza ni factura", async () => {
    const result = await request("/webhooks/stp/" + kind, {
      auth: false, body: { empresa: "PRUEBA", claveRastreo: "PFDESCONOCIDO" }
    });
    assert.equal(result.status, 404);
    assert.equal(result.data.code, "STP_NOTICE_UNKNOWN");
    assert.equal(await Verification.countDocuments({}), 0);
    assert.equal(await bankCharges(), 0);
  });
}
for (const secret of ["", "f".repeat(64)]) {
  test("Backoffice: decisión con credencial " + (secret ? "distinta" : "ausente"), async () => {
    const result = await decidirCuenta(new mongoose.Types.ObjectId(), "Revisión de prueba", secret);
    assert.equal(result.status, 403);
    assert.equal(await Verification.countDocuments({}), 0);
  });
}

test("Verificamex: 100 depósitos registrados envían 100 órdenes y se facturan al concluir", async () => {
  const bodies = [];
  for (let index = 0; index < 100; index++) {
    const identity = datosDeCarga(index);
    const clock = { createdDate: "2026-11-11", updatedDate: "2026-11-11", createdTime: "12:00:00", updatedTime: "12:00:00" };
    const body = Object.assign({}, depositBody, {
      transactionId: "depo-carga-" + index, websiteUsernameId: identity.websiteUsernameId,
      customerName: identity.customerName, beneficiaryName: identity.customerName, amount: 125 + index * 10
    });
    await Profile.create({ clientId: headers["X-Client-Id"], websiteUsernameId: identity.websiteUsernameId,
      customerName: identity.customerName, webSiteKycStatus: "verified", kycProvider:"verified-provider-fixture", kycReferenceId: "kyc-" + index, fiscalIdentity: identity });
    await Deposit.create(Object.assign({}, body, clock, { clientId: headers["X-Client-Id"] }));
    bodies.push(body);
  }
  const results = await Promise.all(bodies.map(body => request("/api/v1/accounts/validation", { body })));
  const references = new Set();
  for (const [index, result] of results.entries()) {
    assert.equal(result.status, 202, JSON.stringify(result.data));
    assert.equal(result.data.transactionId, bodies[index].transactionId);
    assert.equal(result.data.status, "pending");
    assert.equal(result.data.canWithdraw, false);
    assert.equal(result.data.billable, false);
    references.add(result.data.trackingCode);
  }
  assert.equal(references.size, 100);
  assert.equal(providerCalls, 100);
  assert.equal(await ProviderBillingAttempt.countDocuments({bankProvider:"verificamex"}), 100);
  assert.equal(await BankSession.countDocuments({}), 0);
  assert.equal(await Billing.countDocuments({}), 0);
  const repetido = await request("/api/v1/accounts/validation", { body: bodies[48] });
  assert.equal(repetido.status, 202);
  assert.equal(repetido.data.trackingCode, results[48].data.trackingCode);
  assert.equal(repetido.data.billable, false);
  for (const [index, result] of results.entries()) {
    await confirmarEvidencia(result.data.trackingCode, bodies[index].beneficiaryName);
  }
  const cargos = await Billing.find({ eventType: "bank_account_verification", verificationSource: "external_validation" });
  assert.equal(cargos.length, 100);
  assert.equal(cargos.reduce((total, cargo) => total + cargo.quantity, 0), 100);
  assert.equal(await bankCharges(), 0);
  assert.equal(await Billing.countDocuments({}), 100);
  assert.equal(providerCalls, 100);
});
