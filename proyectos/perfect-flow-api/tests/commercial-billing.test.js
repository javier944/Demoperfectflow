import test from "node:test";
import assert from "node:assert/strict";

test("la ruta interna no admite solicitudes sin secreto correcto", async () => {
    const old = process.env.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET;
    process.env.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET =
        "nueva-clave-de-pruebas-mayor-de-32-caracteres";
    const { default: router } = await import("../src/commercial/billing.routes.js");
    const { default: express } = await import("express");
    const app = express();
    app.use(express.json());
    app.use("/internal/commercial", router);
    const server = app.listen(0, "127.0.0.1");
    try {
        await new Promise((resolve) => server.once("listening", resolve));
        const port = server.address().port;
        const res = await fetch(
            `http://127.0.0.1:${port}/internal/commercial/billing-events/mark-billed`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: "{}",
            },
        );
        assert.equal(res.status, 401);
        const retired = await fetch("http://127.0.0.1:" + port + "/internal/commercial/billing-events/mark-billed", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Enterprise-Billing-Secret": process.env.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET,
            },
            body: "{}",
        });
        assert.equal(retired.status, 410);
        assert.equal((await retired.json()).code, "COMMERCIAL_FLOW_SIMPLIFIED");
    } finally {
        await new Promise((resolve) => server.close(resolve));
        if (old === undefined) delete process.env.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET;
        else process.env.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET = old;
    }
});
