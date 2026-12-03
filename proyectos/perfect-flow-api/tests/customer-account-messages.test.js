import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { accountIssue, accountStatus } from "../public/shared/accountMessages.js";
import WithdrawalPortal from "../public/withdrawal/WithdrawalPortal.js";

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
        portal.renderIdentityReview({ reviews: [{ status: "review", reason: "initials_require_review" }] });
        assert.match(text(content), /confirmar los datos/);
        assert.doesNotMatch(text(content), /no coincide con tu nombre/);
    } finally {
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
    }
});
