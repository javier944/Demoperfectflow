import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import {
    environment,
    flush,
    deferred,
    session,
    account,
} from "./helpers/withdrawal-environment.js";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const entry of ["src/index.js", "index.js"]) {
    const create = (options) => environment(path.join(root, entry), options);
    const check = (name, run) => test(`${entry}: ${name}`, run);
    check("no incluye el botón adicional", () => {
        const source = readFileSync(path.join(root, entry), "utf8");
        assert.doesNotMatch(
            source,
            /withdrawalRecoveryButton|updateWithdrawalRecoveryButton|Abrir sesión de retiro existente/,
        );
    });
    check("doble clic: una ventana y un POST, sin esperar el KYC informativo", async () => {
        const env = create({
            kycPromise: new Promise(() => {}),
        });
        const first = env.open();
        const second = env.open();
        assert.equal(env.calls.opens.length, 1);
        assert.equal(env.calls.posts.length, 1);
        assert.equal(env.calls.kyc, 0);
        assert.equal(env.button.disabled, true);
        env.calls.posts[0].resolve(session("first"));
        await Promise.all([first, second]);
        await flush();
        assert.deepEqual(env.calls.navigations, [session("first").withdrawalUrl]);
        assert.equal(env.button.disabled, false);
    });
    check("popup bloqueado no crea una sesión", async () => {
        const env = create({
            blocked: true,
        });
        await env.open();
        assert.equal(env.calls.posts.length, 0);
        assert.equal(env.calls.alerts.at(-1)[0], "Sesión no disponible");
    });
    check("un fallo de focus no pierde la ventana ni bloquea el POST", async () => {
        const env = create({
            focusThrows: true,
        });
        await env.begin();
        assert.equal(env.calls.posts.length, 1);
        assert.equal(env.calls.navigations.length, 1);
    });
    check("no se vuelve a navegar un portal externo mientras se llena el formulario", async () => {
        const env = create({
            crossOrigin: true,
        });
        await env.begin();
        await env.open();
        await env.open();
        assert.equal(env.calls.posts.length, 1);
        assert.equal(env.calls.opens.length, 1);
        assert.equal(env.calls.navigations.length, 1);
        assert.equal(env.timers.size, 1);
    });
    check("un GET fallido se recupera y presenta el resultado sin cerrar el portal", async () => {
        const env = create({
            getErrors: 1,
        });
        await env.begin();
        assert.equal(env.timers.size, 1);
        assert.equal(env.calls.closed, 0);
        env.setResponse({
            status: "approved",
            success: true,
            canWithdraw: true,
            account,
        });
        await env.tick();
        assert.equal(env.calls.closed, 0);
        assert.equal(env.timers.size, 0);
        assert.equal(env.calls.alerts.length, 0);
        assert.equal(env.flow.getSession().status, "approved");
        assert.equal(env.storage.size, 0);
        env.popup.close();
        assert.equal(env.calls.closed, 1);
        assert.equal(env.flow.getSession(), null);
    });
    check(
        "los fallos de red consecutivos conservan una sola consulta con espera limitada",
        async () => {
            const env = create({
                getErrors: 30,
            });
            await env.begin();
            for (let i = 0; i < 6; i++) {
                await env.tick();
                assert.equal(env.timers.size, 1);
            }
            assert.equal(env.calls.posts.length, 1);
            assert.equal(env.calls.maxActive, 1);
            assert.ok(Array.from(env.timers.values())[0].delay <= 15000);
            assert.equal(env.calls.alerts.length, 0);
        },
    );
    check("no acumula GET cuando el servidor tarda", async () => {
        const query = deferred();
        const env = create({
            getSession: () => query.promise,
        });
        await env.begin();
        await env.open();
        await env.open();
        assert.equal(env.calls.gets.length, 1);
        assert.equal(env.timers.size, 0);
        query.resolve({
            status: "pending",
        });
        await flush();
        assert.equal(env.timers.size, 1);
        assert.equal(env.calls.maxActive, 1);
    });
    check("KYC verificado nunca se utiliza como autorización de retiro", async () => {
        const env = create();
        await env.begin();
        env.setResponse({
            status: "verified",
            alreadyVerified: true,
            account,
        });
        await env.tick();
        assert.equal(env.calls.closed, 0);
        assert.ok(env.flow.getSession());
    });
    check("el resultado de otra sesión no cierra esta ventana", async () => {
        const env = create();
        await env.begin("mine");
        env.setResponse({
            sessionId: "different",
            status: "approved", canWithdraw: true,
            account,
        });
        await env.tick();
        assert.equal(env.calls.closed, 0);
        assert.ok(env.flow.getSession());
    });
    check("almacenamiento bloqueado no rompe la apertura", async () => {
        const env = create({
            storageBlocked: true,
        });
        await env.begin();
        assert.equal(env.calls.navigations.length, 1);
    });
    check("una respuesta atrasada de un seguimiento anterior se descarta", async () => {
        const old = deferred();
        const env = create({
            getSession: (id) =>
                id === "first"
                    ? old.promise
                    : Promise.resolve({
                          status: "pending",
                      }),
        });
        await env.begin("first");
        env.flow.replaceSessionForTest(session("second"));
        await flush();
        old.resolve({
            sessionId: "first",
            status: "approved", canWithdraw: true,
            account,
        });
        await flush();
        assert.equal(env.flow.getSession().sessionId, "second");
        assert.equal(env.calls.closed, 0);
        assert.equal(env.calls.alerts.length, 0);
        assert.equal(env.timers.size, 1);
    });
    check("cerrar el diálogo revoca el borrador y volver abre otro", async () => {
        const env = create();
        await env.begin("first");
        env.popup.close();
        assert.deepEqual(env.calls.revoked, ["first"]);
        assert.equal(env.flow.getSession(), null);
        assert.equal(env.timers.size, 0);
        await env.begin("next");
        assert.equal(env.calls.posts.length, 2);
        assert.equal(env.flow.getSession().sessionId, "next");
    });
    check("pagehide descarta el borrador y recargar no hace GET ni POST", async () => {
        const env = create();
        await env.begin("before-refresh");
        env.flow.pagehide();
        const later = create({ storage: env.storage });
        assert.equal(later.calls.gets.length, 0);
        assert.equal(later.calls.posts.length, 0);
        assert.deepEqual(env.calls.revoked, ["before-refresh"]);
    });
    check("una creación tardía después de cerrar se revoca sin navegar", async () => {
        const env = create();
        const opening = env.open();
        await flush();
        env.popup.close();
        env.calls.posts[0].resolve(session("late"));
        await opening;
        assert.deepEqual(env.calls.revoked, ["late"]);
        assert.equal(env.timers.size, 0);
        assert.equal(env.calls.navigations.length, 0);
    });
    check("cerrar durante un GET impide que su respuesta toque la siguiente sesión", async () => {
        const old = deferred();
        const env = create({ getSession: (id) => id === "old" ? old.promise : Promise.resolve({status:"pending"}) });
        await env.begin("old");
        env.popup.close();
        await env.begin("latest");
        old.resolve({status:"approved", canWithdraw:true, account});
        await flush();
        assert.equal(env.flow.getSession().sessionId, "latest");
        assert.equal(env.calls.alerts.length, 0);
    });
    check("la autorización expresa permite RFC ausente y detiene el polling", async () => {
        const env = create();
        await env.begin();
        env.setResponse({ status:"approved", canWithdraw:true, account:{clabe:account.clabe, rfc:null}, message:"Cuenta autorizada" });
        await env.tick();
        assert.equal(env.flow.getSession().status, "approved");
        assert.equal(env.timers.size, 0);
        assert.equal(env.calls.alerts.length, 0);
        assert.equal(env.popup.closed, false);
    });
    check("la revisión vigente conserva abierto el portal hasta recibir un resultado", async () => {
        const env = create();
        await env.begin();
        env.setResponse({ status: "review", success: true, canWithdraw: false });
        await env.tick();
        assert.equal(env.popup.closed, false);
        assert.equal(env.flow.getSession().sessionId, "session-001");
        assert.equal(env.timers.size, 1);
        assert.equal(env.calls.alerts.length, 0);
        env.setResponse({ status: "approved", success: true, canWithdraw: true, account });
        await env.tick();
        assert.equal(env.popup.closed, false);
        assert.equal(env.timers.size, 0);
        assert.equal(env.calls.alerts.length, 0);
        assert.equal(env.flow.getSession().status, "approved");
    });
    for (const status of ["review", "rejected", "expired", "canceled", "failed", "returned", "completed"]) {
        check("la respuesta definitiva " + status + " detiene las consultas", async () => {
            const env = create();
            await env.begin();
            env.setResponse({ status, success: status !== "review", message:"Resultado de PerfectFlow" });
            await env.tick();
            assert.equal(env.timers.size, 0);
            assert.equal(env.flow.getSession().status, status);
            assert.equal(env.calls.alerts.length, 0);
            assert.equal(env.popup.closed, false);
        });
    }
    check("al fallar el POST el diálogo presenta el error y el siguiente clic abre otro borrador", async () => {
        const env = create();
        const opening = env.open();
        await flush();
        env.calls.posts[0].reject(new Error("Conexión interrumpida"));
        await opening;
        assert.equal(env.calls.posts.length, 1);
        assert.equal(env.calls.gets.length, 0);
        env.popup.close();
        await env.begin("new");
        assert.equal(env.flow.getSession().sessionId, "new");
    });
}


test("Retiro PLD: el Demo abre una sola sesion de API y nunca implementa formularios ni genera otro retiro", async () => {
    const env = environment(path.join(root, "src/index.js"));
    const opening = env.open({ amount: 379.50, currency: "MXN", paymentMethod: "bank_transfer" });
    await flush();
    env.calls.posts[0].resolve(session("pld-portal"));
    await opening;
    assert.equal(env.calls.posts.length, 1);
    assert.deepEqual(Array.from(env.calls.posts[0].args.slice(0, 3)), [379.50, "MXN", "bank_transfer"]);
    assert.deepEqual(env.calls.navigations, [session("pld-portal").withdrawalUrl]);
    env.setResponse({ status: "pending", canWithdraw: false, message: "Completa tu identidad en Perfect Flow" });
    await env.tick();
    assert.equal(env.calls.posts.length, 1);
    assert.equal(env.calls.opens.length, 1);
    assert.equal(env.calls.alerts.length, 0);
    env.setResponse({ status: "approved", success: true, canWithdraw: true, account });
    await env.tick();
    assert.equal(env.popup.closed, false);
    assert.equal(env.calls.alerts.length, 0);
    assert.equal(env.flow.getSession().status, "approved");
    env.popup.close();
    assert.equal(env.flow.getSession(), null);
});

test("Solo la autorización autenticada de la sesión activa confirma el cierre", async () => {
    const env = environment(path.join(root, "src/index.js"));
    await env.begin("approved-session");
    env.setResponse({ sessionId: "approved-session", status: "approved", success: true, canWithdraw: true, account });
    await env.tick();
    assert.equal(env.calls.confirmations.length, 1);
    assert.equal(env.calls.confirmations[0].title, "Solicitud de retiro autorizada");
    assert.match(env.calls.confirmations[0].message, /resultado financiero/);
    assert.equal(env.calls.closed, 0);
    env.popup.close();
    assert.equal(env.calls.closed, 1);
});
