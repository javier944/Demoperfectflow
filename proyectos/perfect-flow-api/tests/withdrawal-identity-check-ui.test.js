import test from "node:test";
import assert from "node:assert/strict";
import WithdrawalIdentityCheckFlow from "../public/withdrawal/WithdrawalIdentityCheckFlow.js";

const fixture = ({ send, onReady = async () => {} } = {}) => {
    const flow = new WithdrawalIdentityCheckFlow({
        sessionId: "1e2f4321-1234-1234-1234-abcdef012345",
        container: { classList: { remove() {} } },
        send, onReady, onReload: async () => {}
    });
    flow.generation = 1;
    flow.controller = new AbortController();
    flow.clabe = "012345678901234567";
    return flow;
};
const authorization = () => ({
    awsLiveness: { sessionId: "3e2f4321-1234-1234-1234-abcdef012345", region: "us-east-1", expiresAt: new Date(Date.now() + 170000).toISOString() },
    credentials: { accessKeyId: "fixture", secretAccessKey: "fixture", sessionToken: "fixture", expiration: new Date(Date.now() + 600000).toISOString() }
});

test("autorización temporal sólo acepta sesión, región y vigencia confirmadas", () => {
    const flow = fixture();
    const result = flow.validateAuthorization(authorization());
    assert.ok(result.expiry > Date.now());
    assert.ok(result.credentials.expiration instanceof Date);
    for (const alter of [
        row => { row.awsLiveness.sessionId = "incorrecta"; },
        row => { row.awsLiveness.region = "https://example.invalid"; },
        row => { row.awsLiveness.expiresAt = new Date(Date.now() - 1).toISOString(); },
        row => { row.credentials.expiration = row.awsLiveness.expiresAt; },
        row => { delete row.credentials.sessionToken; }
    ]) {
        const data = authorization();
        alter(data);
        assert.throws(() => flow.validateAuthorization(data), /No se confirmó/);
    }
});

test("estado listo confirmado sólo continúa la misma cuenta y no repite automáticamente", async () => {
    const calls = [];
    const flow = fixture({ onReady: async value => calls.push(value) });
    flow.showLoading = () => {};
    await flow.renderState({ required: true, ready: true, status: "verified", pending: [], completed: ["ine_ocr_front"] }, 1);
    assert.deepEqual(calls, [flow.clabe]);
    // Una respuesta antigua, aunque sea exitosa, no vuelve a seleccionar cuenta.
    flow.cancel();
    await flow.renderState({ required: true, ready: true, status: "verified" }, 1);
    assert.deepEqual(calls, [flow.clabe]);
});

test("respuesta incompleta o no confirmada jamás continúa el retiro", async () => {
    const calls = [];
    const flow = fixture({ onReady: async value => calls.push(value) });
    flow.showPending = (...args) => assert.ok(args[1]);
    await flow.renderState({ ready: true, status: "pending" }, 1);
    await flow.renderState({ ready: true, status: "unknown" }, 1);
    await flow.renderState({ ready: true, status: "verified" }, 1);
    await flow.renderState({ ready: true, status: "verified", pending: ["face_liveness"], completed: ["ine_ocr_front"] }, 1);
    await flow.renderState(null, 1);
    assert.deepEqual(calls, []);
});

test("consultas de estado y resultado no envían imágenes ni decisiones del navegador", async () => {
    const calls = [];
    const flow = fixture({ send: async (...args) => {
        calls.push(args);
        return Response.json({ success: true, data: { ready: false, status: "pending", nextStep: "processing", pending: ["face_liveness"], completed: [] } });
    } });
    await flow.request("state");
    await flow.request("liveness/result", {});
    assert.match(calls[0][0], /\/identity-check\/state$/);
    assert.equal(calls[0][1].method, "GET");
    assert.equal(calls[0][1].body, undefined);
    assert.match(calls[1][0], /\/identity-check\/liveness\/result$/);
    assert.deepEqual(JSON.parse(calls[1][1].body), {});
});
test("lectura documental presenta fecha mexicana, vigencia ausente e identificadores enmascarados sin implicar aprobación", () => {
    const flow = fixture();
    const node = (tag, text = "") => ({
        tag, text, children: [], attributes: {},
        append(...children) { this.children.push(...children); },
        setAttribute(name, value) { this.attributes[name] = value; }
    });
    flow.element = (tag, text = "", className = "") => Object.assign(node(tag, text), { className });
    const panel = node("div");
    const state = { documentReadings: { status: "read_not_confirmed",
        front: { nombres: "ANA", apellidoPaterno: "GARCIA", apellidoMaterno: null,
            fechaNacimiento: "1990-05-15", vigencia: null, curp: "•••• PN09", domicilio: "NO MOSTRAR" },
        back: { cic: "•••• 6789", idCiudadano: "987654321" }
    } };
    flow.appendDocumentReadings(panel, state);
    const serialize = JSON.stringify(panel);
    assert.match(serialize, /15\/05\/1990/);
    assert.match(serialize, /No leída/);
    assert.match(serialize, /•••• PN09/);
    assert.match(serialize, /•••• 6789/);
    assert.match(serialize, /No acredita la identidad ni autoriza el retiro/);
    assert(!serialize.includes("NO MOSTRAR"));
    assert(!serialize.includes("987654321"));
    const empty = node("div");
    flow.appendDocumentReadings(empty, { documentReadings: { status: "verified", front: {} } });
    assert.equal(empty.children.length, 0);
});

test("la vista de retiro distingue comprobación oficial y bancaria pendientes sin continuar automáticamente", async () => {
    const continued = [];
    const flow = fixture({ onReady: async value => continued.push(value) });
    flow.setProgress = () => {};
    flow.appendChecklist = () => {};
    flow.button = text => ({ text });
    flow.element = (tag, text) => ({ tag, text });
    let panel;
    flow.panel = (title, description) => (panel = { title, description, children:[], append(...children) { this.children.push(...children); } });
    const base = { required:true, status:"review", nextStep:"review", ready:false, pending:[], completed:["ine_ocr_front","ine_ocr_back"], nameReviewOnly:true };
    await flow.renderState({ ...base, reviewReason:"DEMO_SIMULATION_NOT_ELIGIBLE", nextAction:"COMPLETE_REAL_IDENTITY" }, 1);
    assert.equal(panel.title, "Comprobación oficial pendiente");
    assert.match(panel.description, /verificación real de identidad/);
    assert(!JSON.stringify(panel).includes("Documentos recibidos"));
    await flow.renderState({ ...base, reviewReason:"OFFICIAL_VALIDATION_REQUIRED", nextAction:"VERIFY_OFFICIAL_IDENTITY" }, 1);
    assert.match(panel.description, /INE y la CURP/);
    await flow.renderState({ ...base, reviewReason:"BANK_HOLDER_CORROBORATION_REQUIRED", nextAction:"VERIFY_BANK_ACCOUNT" }, 1);
    assert.equal(panel.title, "Confirmación bancaria pendiente");
    assert.match(panel.description, /titularidad/);
    assert.deepEqual(continued, []);
});

test("datos del motor OCR se muestran arriba de la captura con validaciones y sin exponer nombres internos", () => {
    const flow = fixture();
    flow.documentCaptureFactory = () => ({ render() {}, destroy() {} });
    const node = (tag, text = "", className = "") => ({
        tag, text, className, children: [], attributes: {}, dataset: {},
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
        setAttribute(name, value) { this.attributes[name] = value; }
    });
    flow.element = node;
    flow.setProgress = () => {};
    let panel;
    flow.panel = (title, description) => (panel = node("section", title + " " + description));
    const state = {
        required: true, ready: false, status: "pending", nextStep: "document",
        completed: ["ine_ocr_front"], pending: ["ine_ocr_back"],
        documentReadings: {
            status: "read_not_confirmed",
            front: {
                nombres: "DANIEL", apellidoPaterno: "RIVERA", apellidoMaterno: "MORALES",
                fechaNacimiento: "1990-05-15", vigencia: "2031", curp: "•••• MR09"
            }
        },
        ocrData: {
            rfcRecalculado: "RIMD900515AB1",
            validaciones: { curpCheckDigit: true, mrzCheckDigits: null, cruceFrenteReverso: null },
            camposConInconsistencia: []
        }
    };
    flow.showDocument(state, { service: "ine_ocr_back", side: "back", key: "backImage", label: "Reverso del INE" }, 1);
    const readingsIndex = panel.children.findIndex(c => c.className === "withdrawal-identity-check__readings");
    const captureHostIndex = panel.children.findIndex(c => c.className === "aws-liveness__documents");
    assert.ok(readingsIndex >= 0, "Debe renderizar los datos leídos del INE");
    assert.ok(readingsIndex < captureHostIndex, "Los datos leídos deben aparecer arriba de la captura");
    assert.equal(panel.children.filter(c => c.className === "withdrawal-identity-check__readings").length, 1);
    const serialized = JSON.stringify(panel.children[readingsIndex]);
    assert.match(serialized, /DANIEL/);
    assert.match(serialized, /RIMD900515AB1/);
    assert.match(serialized, /Validación CURP/);
    assert.match(serialized, /Válida/);
    assert.equal(/perfect_flow_ocr|textract|bedrock|aws/i.test(serialized), false);
});

test("paneles de review y unavailable muestran datos leidos estructurados arriba de la lista de comprobaciones", async () => {
    const flow = fixture();
    const node = (tag, text = "", className = "") => ({
        tag, text, className, children: [], attributes: {}, dataset: {},
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
        setAttribute(name, value) { this.attributes[name] = value; }
    });
    flow.element = node;
    flow.setProgress = () => {};
    let panel;
    flow.panel = (title, description) => (panel = node("section", title + " " + description));
    const baseState = {
        required: true, ready: false, completed: [], pending: ["ine_ocr_front", "ine_ocr_back"],
        serviceProgress: [
            { serviceId: "ine_ocr_front", state: "received" },
            { serviceId: "ine_ocr_back", state: "waiting" }
        ],
        documentReadings: {
            status: "read_not_confirmed",
            front: {
                nombres: "CARLOS ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS",
                fechaNacimiento: "1990-01-15", vigencia: null, curp: "•••• LR04"
            }
        },
        ocrData: {
            rfcRecalculado: "BEIC900115AB1",
            validaciones: { curpCheckDigit: true },
            camposConInconsistencia: []
        }
    };
    await flow.renderState({ ...baseState, status: "review", reviewReason: "DOCUMENT_EXPIRY_REVIEW" }, 1);
    const reviewReadingsIdx = panel.children.findIndex(c => c.className === "withdrawal-identity-check__readings");
    const reviewStepsIdx = panel.children.findIndex(c => c.className === "withdrawal-identity-check__steps");
    assert.ok(reviewReadingsIdx >= 0 && reviewStepsIdx > reviewReadingsIdx, "En review los datos estructurados van antes de la lista de pasos");
    assert.equal(panel.children.filter(c => c.className === "withdrawal-identity-check__readings").length, 1);

    await flow.renderState({ ...baseState, status: "unavailable" }, 1);
    const unavailReadingsIdx = panel.children.findIndex(c => c.className === "withdrawal-identity-check__readings");
    const unavailStepsIdx = panel.children.findIndex(c => c.className === "withdrawal-identity-check__steps");
    assert.ok(unavailReadingsIdx >= 0 && unavailStepsIdx > unavailReadingsIdx, "En unavailable los datos estructurados van antes de la lista de pasos");
    assert.equal(panel.children.filter(c => c.className === "withdrawal-identity-check__readings").length, 1);
});
