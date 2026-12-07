import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sessionMessage, sessionBankName, sessionErrorMessage } from "../public/shared/sessionMessage.js";
import { accountIssue, accountStatus } from "../public/shared/accountMessages.js";
import WithdrawalPortal from "../public/withdrawal/WithdrawalPortal.js";
import { compareNames } from "../src/utils/nameComparison.js";

test("todos los motivos del comparador tienen un mensaje para el cliente sin códigos", () => {
    const source = readFileSync(new URL("../src/utils/nameComparison.js", import.meta.url), "utf8");
    const reasons = new Set([...source.matchAll(/(?:reason:\s*|\?\s*|:\s*|error:\s*)"([a-z]+_[a-z_]+)"/g)].map(match => match[1]));
    assert.ok(reasons.size >= 15);
    for (const reason of reasons) {
        for (const status of ["review", "rejected"]) {
            const message = accountIssue({ reason, status });
            assert.ok(message.length > 20 && message.length < 160, reason);
            assert.ok(!message.includes(reason), reason);
            assert.ok(!message.includes("undefined"));
            if (reason === "conflicting_name_parts") {
                assert.match(message, /no coincide con tu nombre/);
            } else {
                assert.doesNotMatch(message, /no coincide con tu nombre/);
            }
            assert.match(message, /valida|Valida|Cuidado al Cliente/);
        }
    }
});

test("fallos técnicos, espera y datos fiscales no se presentan como cuentas de terceros", () => {
    for (const reason of ["BANK_VALIDATION_TIMEOUT_10M", "PROVIDER_ERROR", "BANK_RFC_KYC_MISMATCH", "BANK_RFC_KYC_PROVIDER_MISMATCH"]) {
        const message = accountIssue({ reason });
        assert.doesNotMatch(message, /no coincide con tu nombre/);
        assert.ok(!message.includes(reason));
    }
    assert.match(accountIssue({ reason: "BANK_VALIDATION_TIMEOUT_10M" }), /Consulta el estado/);
    assert.match(accountIssue({ status: "pending" }), /Espera el resultado/);
    assert.match(accountIssue({ status: "expired" }), /nueva sesión/);
    assert.match(accountIssue({ status: "blocked" }), /Cuidado al Cliente/);
    assert.match(accountIssue({ status: "error" }), /consulta al banco/);
    assert.match(accountIssue({ status: "verified", reason: "exact_match" }), /coincide/);
    assert.match(accountIssue({ status: "approved", reason: "same_words_different_order" }), /coincide/);
    assert.match(accountIssue({ reason: "UNKNOWN_PROVIDER_REASON" }), /confirmar/);
    assert.match(accountIssue(), /confirmar/);
});

test("una contradicción bancaria, fiscal o decisión del comercio no se presenta como errata", () => {
    const cases = [
        ["BANK_ACCOUNT_DATA_CONFLICT", /aclaración/],
        ["ACCOUNT_REJECTED_BY_REVIEW", /El comercio no autorizó/],
        ["BANK_TAX_ID_INVALID", /información fiscal/],
        ["PROCESSOR_TAX_ID_INVALID", /información fiscal/],
        ["KYC_FISCAL_DATA_INVALID", /información fiscal/],
        ["BANK_RFC_KYC_MISMATCH", /datos fiscales/],
        ["BANK_RFC_KYC_PROVIDER_MISMATCH", /datos fiscales/],
        ["TAX_ID_MISMATCH", /datos fiscales/],
        ["NAME_FISCAL_CONTRADICTION", /datos fiscales/]
    ];
    for (const [reason, expected] of cases) {
        const message = accountIssue({ reason, status: "rejected", nameMatchReason: "possible_spelling_difference" });
        assert.match(message, expected);
        assert.doesNotMatch(message, /diferencia de escritura|no coincide con tu nombre/);
        assert.ok(!message.includes(reason));
    }
});

test("los estados bancarios se muestran en español y toleran valores desconocidos", () => {
    for (const status of ["verified", "approved", "pending", "initiating", "review", "rejected", "error", "expired", "blocked", "unknown", undefined]) {
        const label = accountStatus(status);
        assert.ok(label && !label.includes("undefined"));
        if (status) assert.ok(!label.includes(status));
    }
});

test("el rechazo muestra una explicación breve y permite validar una cuenta propia", () => {
    class Node {
        constructor() { this.children = []; this.textContent = ""; this.events = {}; this.attributes = {}; }
        setAttribute(name, value) { this.attributes[name] = value; }
        append(...nodes) { this.children.push(...nodes); }
        replaceChildren(...nodes) { this.children = nodes; }
        addEventListener(name, fn) { this.events[name] = fn; }
    }
    const originalDocument = globalThis.document, originalWindow = globalThis.window;
    const content = new Node(), message = new Node();
    globalThis.document = { querySelector: selector => selector === "#content" ? content : message, createElement: () => new Node() };
    globalThis.window = { location: { pathname: "/withdrawal/session-test" } };
    try {
        const portal = new WithdrawalPortal();
        let formOpened = false;
        portal.renderClabe = (data, inline) => { formOpened = inline && data.message.includes("a tu nombre"); };
        portal.renderIdentityReview({ reviews: [{ clabeLast4: "1234", status: "rejected", reason: "conflicting_name_parts" }] });
        const text = node => node.textContent + node.children.map(text).join(" ");
        assert.match(text(content), /no coincide con tu nombre/);
        assert.doesNotMatch(text(content), /rejected|conflicting_name_parts|Motivo:/);
        content.children.at(-1).events.click();
        assert.equal(formOpened, true);
        assert.match(text(content), /Cuenta no disponible para retirar/);
        assert.doesNotMatch(text(content), /Consultar revisión/);
        portal.renderIdentityReview({ reviews: [{ status: "review", reason: "initials_require_review" }] });
        assert.match(text(content), /confirmar los datos/);
        assert.doesNotMatch(text(content), /no coincide con tu nombre/);

        // El caso concreto de una errata en el apellido, sin evidencia independiente suficiente.
        const compared = compareNames("JAVIER ANTONIO BENITEZ ISAS", "JAVIER ANTONIO BENITEZ ISLAS");
        assert.equal(compared.decision, "review");
        portal.renderIdentityReview({ reviews: [{ clabeLast4: "1234", status: compared.decision, reason: compared.reason }] });
        assert.match(text(content), /Cuenta en revisión/);
        assert.match(text(content), /diferencia de escritura/);
        assert.match(text(content), /No necesitas validar otra cuenta/);
        assert.match(message.textContent, /en revisión no está rechazada/);
        assert.doesNotMatch(text(content), /no coincide con tu nombre|Cuenta no disponible|Confirmar identidad para revisión|Continuar retiro/);
        assert.equal(content.children.at(-1).className, "secondary-button");
        assert.equal(content.children.at(-1).textContent, "Validar otra cuenta (opcional)");
        assert.equal(content.children.at(-2).textContent, "Consultar revisión");

        // Si el comercio configuró comprobaciones complementarias en modo equilibrado, se ofrece la misma revisión guiada.
        portal.renderIdentityReview({ reviews: [{ clabeLast4: "1234", status: compared.decision, reason: compared.reason,
            canCollectIdentityEvidence: true, reviewVerificationId: "000000000000000000000123" }] });
        assert.match(text(content), /Cuenta en revisión/);
        assert.match(text(content), /Confirmar identidad para revisión/);
        assert.doesNotMatch(text(content), /Cuenta no disponible|Continuar retiro/);
        assert.equal(content.children.at(-1).className, "secondary-button");
        assert.equal(content.children.at(-2).className, "secondary-button");

        portal.renderIdentityReview({ reviews: [{ status: "rejected", reason: "BANK_RFC_KYC_MISMATCH" }] });
        assert.match(text(content), /datos fiscales/);
        assert.match(text(content), /Cuenta no disponible para retirar/);
        assert.doesNotMatch(text(content), /diferencia de escritura|Consultar revisión|Confirmar identidad para revisión/);
    } finally {
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
    }
});

test("El texto de sesiones oculta proveedores y enlaces sin ocultar el estado", () => {
    for (const provider of ["Amazon AWS", "AWS Rekognition", "Amazon Web Services", "Textract", "Face Liveness", "Verificamex", "Safe Onboarding", "STP"]) {
        assert.equal(sessionMessage(provider + " no confirmó la comprobación."), "El servicio externo no confirmó la comprobación.");
        assert.equal(sessionErrorMessage(new Error(provider + " rechazó la comprobación.")), "El servicio externo rechazó la comprobación.");
        assert.equal(sessionBankName(provider), "Institución bancaria");
    }
    for (const url of ["https://rekognition.us-east-1.amazonaws.com/estado", "kyc.verificamex.com/verify/ejemplo", "validacionidentidad.com/verify/ejemplo"]) {
        assert.match(sessionMessage("Consulta " + url), /^Consulta el estado de tu sesión/);
    }
    assert.equal(sessionMessage("La cuenta requiere revisión del titular."), "La cuenta requiere revisión del titular.");
    assert.equal(sessionBankName("BBVA México"), "BBVA México");
    assert.equal(sessionMessage("AWS_LIVENESS_CAPTURE_UNAVAILABLE: No se pudo confirmar la captura."), "comprobación externa: No se pudo confirmar la captura.");
});

test("La revisión de identidad inicia sin confirmar previamente nombre o RFC", async () => {
    class Node {
        constructor() { this.children = []; this.textContent = ""; this.events = {}; this.attributes = {}; }
        setAttribute(name, value) { this.attributes[name] = value; }
        append(...nodes) { this.children.push(...nodes); }
        replaceChildren(...nodes) { this.children = nodes; }
        addEventListener(name, fn) { this.events[name] = fn; }
    }
    const originalDocument = globalThis.document, originalWindow = globalThis.window;
    const content = new Node(), message = new Node();
    globalThis.document = { querySelector: selector => selector === "#content" ? content : message, createElement: () => new Node() };
    globalThis.window = { location: { pathname: "/withdrawal/session-test" } };
    try {
        const portal = new WithdrawalPortal();
        const requests = [], rendered = [];
        let resolveStart;
        portal.request = (path, options) => { requests.push({ path, options }); return new Promise(resolve => { resolveStart = resolve; }); };
        portal.render = data => rendered.push(data);
        const verificationId = "000000000000000000000123";
        portal.renderIdentityReview({ reviews: [{ status: "review", reason: "possible_spelling_difference", canCollectIdentityEvidence: true, reviewVerificationId: verificationId }] });
        const button = content.children[0].children.find(node => node.textContent === "Confirmar identidad para revisión");
        assert.ok(button);
        const starting = button.events.click();
        await button.events.click();
        assert.equal(requests.length, 1);
        assert.equal(requests[0].path, "/withdrawal-api/session-test/name-review/start");
        assert.deepEqual(JSON.parse(requests[0].options.body), { verificationId });
        assert.equal(button.disabled, true);
        resolveStart({ success: false, scenario: "identity_check_required" });
        await starting;
        assert.deepEqual(rendered, [{ success: false, scenario: "identity_check_required" }]);
    } finally {
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
    }
});
