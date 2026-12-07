/** Chromium + Webpack, tráfico exclusivamente local y respuestas sintéticas. */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const playwright = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const dist = fileURLToPath(new URL("../dist", import.meta.url));
const server = http.createServer((request,response) => {
    try {
        const file = path.resolve(dist,"."+decodeURIComponent(new URL(request.url,"http://localhost").pathname));
        if (!file.startsWith(dist+path.sep)) throw new Error("Ruta inválida");
        response.setHeader("Content-Type", { ".html":"text/html", ".js":"text/javascript", ".css":"text/css" }[path.extname(file)] || "application/octet-stream");
        response.end(fs.readFileSync(file));
    } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
const base = "http://127.0.0.1:"+server.address().port;
const browser = await playwright.chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH || (process.platform==="win32"?"C:/Program Files/Google/Chrome/Application/chrome.exe":"/usr/bin/chromium"),args:["--no-sandbox"]});
const context = await browser.newContext({ viewport:{width:1280,height:900} });
await context.addInitScript(() => sessionStorage.setItem("backoffice_token","synthetic-token"));
const requests = [], errors = [];
let role = "admin", noActivity = false;
const currentRates = new Map([["verificamex:identity_integral", {active:false,unitCostUsd:0.915,unitCostMxn:17.94562,version:2,effectiveAt:"2026-11-30T18:00:00Z"}]]);
const header = {"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"GET,PUT,POST,OPTIONS","content-type":"application/json"};
const fixture = {
    totals:{estimatedCostUsd:null,knownCostUsd:0,comparableSaleUsd:0.25,comparableMarginUsd:0.25,comparableEvents:1,partialRows:1,consumptionStatus:"partial",referenceEstimatedCostUsd:0.015,referenceKnownCostUsd:0.015},
    rows:[
        { date:"2026-12-03",label:"Cálculo RFC",reference:"ref1",providers:["perfectflow"],fallbackUsed:false,saleUsd:0.25,estimatedCostUsd:0,referenceEstimatedCostUsd:0,referenceKnownCostUsd:0,marginUsd:0.25,steps:[{provider:"perfectflow",service:"rfc_calculation",status:"accepted",estimatedCostUsd:0}] },
        { date:"2026-12-03",label:"Identidad PLD",reference:"ref2",providers:["aws"],fallbackUsed:false,saleUsd:2,estimatedCostUsd:null,referenceEstimatedCostUsd:0.015,referenceKnownCostUsd:0.015,marginUsd:null,steps:[{provider:"aws",service:"face_liveness",status:"accepted",estimatedCostUsd:null,issue:"RATE_NOT_AVAILABLE"}] }
    ],groups:[{provider:"aws",service:"face_liveness",accepted:1,notSent:0,unconfirmed:0,missingRate:1,partial:true,knownCostUsd:null,referenceEstimatedCostUsd:0.015,referenceKnownCostUsd:0.015}],
    referenceExchangeRate:{mxnPerUsd:19.6127,date:"2026-12-03"},
    referenceFlows:[
        {id:"pld_identity_verification",label:"Identidad PLD integral",providerLabel:"Verificamex",referenceUsd:0.910125,referenceMxn:17.849974,components:[],currentUsd:null,currentMxn:null},
        {id:"pld_identity_verification_aws:hybrid",label:"Identidad PLD híbrida",providerLabel:"Amazon AWS + Verificamex",referenceUsd:0.292038,referenceMxn:5.727658,components:[{label:"Face Liveness"},{label:"INE Lista Nominal"}],currentUsd:null,currentMxn:null},
        {id:"identity_ocr_front:aws",label:"OCR frontal INE (independiente)",providerLabel:"Amazon AWS",referenceUsd:0.0015,referenceMxn:0.029419,components:[{label:"Textract OCR frente"}],currentUsd:null,currentMxn:null},
        {id:"identity_ocr_front:verificamex",label:"OCR frontal INE (independiente)",providerLabel:"Verificamex",referenceUsd:0.227531,referenceMxn:4.4625,components:[{label:"OCR Verificamex frente"}],currentUsd:null,currentMxn:null}
    ],
    rates:[
        {provider:"aws",service:"face_liveness",label:"Face Liveness",referenceUsd:0.015,referenceMxn:0.294191},
        {provider:"aws",service:"ine_ocr_front",label:"Textract OCR frente",referenceUsd:0.0015,referenceMxn:0.029419},
        {provider:"verificamex",service:"ine_ocr_front",label:"OCR Verificamex frente",referenceUsd:0.227531,referenceMxn:4.4625},
        {provider:"verificamex",service:"identity_integral",label:"Identidad integral",referenceUsd:0.910125,referenceMxn:17.849974},
        {provider:"stp",service:"bank_validation",label:"Prueba de centavo STP",referenceUsd:null,referenceMxn:null}
    ],
    clientId:"merchant-a",environment:"development",startDate:"2026-12-01",endDate:"2026-12-03",total:2,page:1,limit:30,note:"Estimación, no cargo conciliado."
};
await context.route("**/*", async route => {
    const request=route.request(), url=new URL(request.url()), p=url.pathname;
    if (!p.startsWith("/api/")) return url.origin===base ? route.continue() : route.abort();
    if (request.method()==="OPTIONS") return route.fulfill({status:204,headers:header});
    requests.push({path:p,method:request.method(),query:url.search,body:["PUT","POST"].includes(request.method())?request.postDataJSON():null});
    let data={rows:[],total:0};
    if (p==="/api/auth/me") data={user:{id:"507f1f77bcf86cd799439011",username:"operador",role,mfaEnabled:true,mfaEnrollmentRequired:false}};
    if (p==="/api/billing/provider-costs") data={
        ...fixture,
        ...(noActivity ? {total:0,rows:[],groups:[],totals:{consumptionStatus:"no_activity",estimatedCostUsd:null,knownCostUsd:null,
            referenceEstimatedCostUsd:null,referenceKnownCostUsd:null,comparableEvents:0,partialRows:0}} : {}),
        rates:fixture.rates.map(rate=>({...rate,current:currentRates.get(rate.provider+":"+rate.service)||null}))
    };
    if (p==="/api/billing/provider-rates") {
        const body=request.postDataJSON();
        assert.equal(body.clientId,"merchant-a");
        assert.equal(body.unitCostUsd,0.015);
        assert.equal(body.expectedVersion,0);
        data={active:body.active,unitCostUsd:body.unitCostUsd,unitCostMxn:0.294191,version:1,effectiveAt:"2026-12-03T20:00:00Z"};
        currentRates.set(body.provider+":"+body.service,data);
    }
    if (p==="/api/billing/provider-rates/apply-references") {
        const body=request.postDataJSON();
        assert.deepEqual(body,{clientId:"merchant-a",reason:"Referencias revisadas"});
        const created=[], skipped=[];
        for (const rate of fixture.rates) {
            const key=rate.provider+":"+rate.service;
            if (currentRates.has(key)) skipped.push({provider:rate.provider,service:rate.service,status:"already_configured"});
            else if (rate.referenceUsd===null) skipped.push({provider:rate.provider,service:rate.service,status:"reference_unavailable"});
            else {
                currentRates.set(key,{active:true,unitCostUsd:rate.referenceUsd,unitCostMxn:rate.referenceMxn,version:1,effectiveAt:"2026-12-03T20:00:00Z"});
                created.push({provider:rate.provider,service:rate.service,version:1});
            }
        }
        data={created,skipped,failed:[]};
    }
    return route.fulfill({status:200,headers:header,body:JSON.stringify({success:true,data})});
});
const page = await context.newPage();
page.on("pageerror",error=> errors.push(error.message));
const open = async () => {
    await page.goto(base+"/billing.html?clientId=merchant-a&startDate=2026-12-01&endDate=2026-12-03");
    await page.locator("#backofficeView:not(.hidden)").waitFor();
};
try {
    await open();
    await page.locator("#providerCostSearch").click();
    await page.locator("#providerCostDetail:not(.hidden)").waitFor();
    assert.match(await page.locator("#providerCostRows").innerText(), /03\/12\/2026/);
    assert.match(await page.locator("#providerCostRows").innerText(), /0\.000000/);
    assert.match(await page.locator("#providerCostRows").innerText(), /No estimable/);
    assert.match(await page.locator("#providerCostRows").innerText(), /Amazon AWS/);
    await page.locator("#providerCostRows details summary").nth(1).click();
    assert.match(await page.locator("#providerCostRows").innerText(),/Sin tarifa vigente/);
    assert.equal(await page.locator("#providerRateForm").isVisible(),true);
    assert.match(await page.locator("#providerRateCatalog").innerText(), /0\.015000/);
    assert.match(await page.locator("#providerRateCatalog").innerText(), /0\.2942/);
    assert.match(await page.locator("#providerRateCatalog").innerText(), /Consultar contrato/);
    assert.match(await page.locator("#providerRateCatalog").innerText(), /Desactivada/);
    assert.match(await page.locator("#providerCostFlows").innerText(), /0\.292038/);
    assert.match(await page.locator("#providerCostFlows").innerText(), /MXN\s+5\.73/);
    assert.match(await page.locator("#providerCostFlows").innerText(), /OCR frontal INE \(independiente\)/);
    assert.match(await page.locator("#providerCostFlows").innerText(), /0\.227531/);
    assert.match(await page.locator("#providerCostFlows").innerText(), /0\.001500/);
    assert.match(await page.locator("#providerCostSummary").innerText(), /Consumo según referencias/);
    const style = await page.locator("#providerRateCost").evaluate(el => ({height:el.getBoundingClientRect().height,radius:getComputedStyle(el).borderTopLeftRadius}));
    assert.ok(style.height>=42);
    assert.notEqual(style.radius,"0px");
    const capture = process.env.PF_COSTS_SCREENSHOTS;
    if (capture) {
        fs.mkdirSync(capture,{recursive:true});
        await page.locator(".provider-costs__table-container").evaluateAll(nodes=>nodes.forEach(node=>node.scrollLeft=0));
        await page.locator("#providerCostReport").screenshot({path:path.join(capture,"costos-desktop.png")});
    }
    await page.getByRole("button", {name:"Usar referencia: Amazon AWS · Face Liveness"}).click();
    assert.equal(await page.locator("#providerRateCost").inputValue(),"0.015000");
    assert.equal(requests.filter(row => row.method==="PUT").length,0);
    await page.locator("#providerRateReason").fill("Tarifa validada en contrato");
    await page.locator("#providerRateSave").click();
    await page.getByText(/Tarifa guardada/).waitFor();
    assert.equal(requests.filter(row => row.method==="PUT").length,1);
    await page.locator("#providerApplyReferences").click();
    await page.locator("#providerReferenceCancel").click();
    assert.equal(requests.filter(row=>row.path.endsWith("/apply-references")).length,0);
    await page.locator("#providerApplyReferences").click();
    await page.locator("#providerReferenceReason").fill("Referencias revisadas");
    await page.locator("#providerReferenceConfirm").click();
    await page.getByText(/Tarifas registradas: 2\./).waitFor();
    assert.equal(requests.filter(row=>row.path.endsWith("/apply-references")).length,1);
    assert.equal(currentRates.get("verificamex:identity_integral").version,2);
    assert.equal(await page.locator("#providerApplyReferences").isDisabled(),true);
    noActivity=true;
    await page.locator("#providerCostSearch").click();
    await page.getByText("No se registraron operaciones", {exact:false}).waitFor();
    assert.match(await page.locator("#providerCostSummary").innerText(), /Sin consumo/);
    assert.doesNotMatch(await page.locator("#providerCostSummary").innerText(), /0\.000000/);
    assert.match(await page.locator("#providerRateCatalog").innerText(), /Face Liveness/);
    await page.locator("#providerCostMonth").click();
    await page.locator("#providerCostDetail:not(.hidden)").waitFor();
    const monthQuery=new URLSearchParams(requests.filter(row=>row.path==="/api/billing/provider-costs").at(-1).query);
    assert.match(monthQuery.get("startDate"), /^\d{4}-\d{2}-01$/);
    assert.equal(monthQuery.get("startDate").slice(0,7),monthQuery.get("endDate").slice(0,7));
    role="auditor";
    await page.setViewportSize({width:390,height:780});
    await open();
    await page.locator("#providerCostSearch").click();
    await page.locator("#providerCostDetail:not(.hidden)").waitFor();
    assert.equal(await page.locator("#providerRateForm").isVisible(),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 2),true);
    assert.equal(await page.locator("#providerCostDetail button:visible").filter({hasText:/Usar referencia|Editar tarifa|Aplicar referencias/}).count(),0);
    if (capture) await page.locator("#providerCostReport").screenshot({path:path.join(capture,"costos-mobile.png")});
    role="moderator";
    const before=requests.filter(row=>row.path==="/api/billing/provider-costs").length;
    await open();
    await page.locator("#billingSearch").waitFor();
    assert.equal(await page.locator("#providerCostReport").isVisible(),false);
    assert.equal(requests.filter(row=>row.path==="/api/billing/provider-costs").length,before);
    role="systems";
    await open();
    assert.equal(await page.locator("#providerCostReport").isVisible(),false);
    assert.equal(requests.filter(row=>row.path==="/api/billing/provider-costs").length,before);
    assert.deepEqual(errors,[]);
    console.log("4 roles; referencias USD/MXN, tarifas, consumo vacío, confirmación masiva, mes, edición y móvil verificados.");
} finally {
    await browser.close();
    await new Promise(resolve=>server.close(resolve));
}
