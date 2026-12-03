/** Proyección y clasificación reales con consultas simuladas que sí aplican select y paginación. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import BillingEvent from "../src/models/BillingEvent.js";
import AccountVerification from "../src/models/AccountVerification.js";
import { getBillingClassification } from "../src/controllers/billingReport.controller.js";
const original = {
    find: BillingEvent.find,
    count: BillingEvent.countDocuments,
    verification: AccountVerification.find,
};
after(() => {
    BillingEvent.find = original.find;
    BillingEvent.countDocuments = original.count;
    AccountVerification.find = original.verification;
});
const query = (records) => {
    let fields,
        skip = 0,
        limit = Infinity;
    return {
        sort() {
            return this;
        },
        skip(n) {
            skip = n;
            return this;
        },
        limit(n) {
            limit = n;
            return this;
        },
        select(value) {
            fields = value.split(/\s+/);
            return this;
        },
        async lean() {
            return records
                .slice(skip, skip + limit)
                .map((row) =>
                    fields
                        ? Object.fromEntries(
                              Object.entries(row).filter(
                                  ([key]) => key === "_id" || fields.includes(key),
                              ),
                          )
                        : row,
                );
        },
    };
};
const invoke = async (input) => {
    let response;
    const res = {
        status(code) {
            this.code = code;
            return this;
        },
        json(body) {
            response = { status: this.code, body };
            return this;
        },
    };
    await getBillingClassification({ query: input }, res, (error) => {
        throw error;
    });
    return response;
};
for (const source of ["external_validation", "withdrawal"])
    for (const linked of [false, true]) {
        test(`Reporte: ${source}, evidencia vinculada=${linked} conserva el origen del consumo`, async () => {
            const id = "507f1f77bcf86cd799439011";
            const rows = [
                {
                    _id: "event-1",
                    clientId: "a",
                    websiteUsernameId: "player",
                    eventType: "bank_account_verification",
                    quantity: 1,
                    referenceType: "ProviderBillingAttempt",
                    referenceId: "provider-uuid",
                    verificationSource: source,
                    accountVerificationId: linked ? id : null,
                    status: "billable",
                },
            ];
            BillingEvent.find = (filter) => {
                assert.deepEqual(filter, { clientId: "a" });
                return query(rows);
            };
            BillingEvent.countDocuments = async (filter) => {
                assert.equal(filter.clientId, "a");
                return 1;
            };
            AccountVerification.find = (filter) => {
                assert.equal(filter.clientId, "a");
                return query(linked ? [{ _id: id, source: "manual" }] : []);
            };
            const result = await invoke({ clientId: "a" });
            assert.equal(result.status, 200);
            const event = result.body.data.events[0];
            assert.equal(
                event.verificationSource,
                source,
                "el origen facturable persistido prevalece sobre evidencia reutilizada",
            );
            assert.match(event.billingConcept, /automática/);
            assert.match(
                event.billingConcept,
                source === "withdrawal" ? /retiro/ : /depósito sin certeza/,
            );
            assert.equal(event.quantity, 1);
        });
    }
test("Reporte histórico: recupera origen por evidencia del mismo comercio cuando el evento no lo guardaba", async () => {
    const id = "507f1f77bcf86cd799439012";
    BillingEvent.find = () =>
        query([
            {
                _id: "legacy",
                clientId: "a",
                eventType: "bank_account_verification",
                referenceType: "AccountVerification",
                accountVerificationId: id,
            },
        ]);
    BillingEvent.countDocuments = async () => 1;
    AccountVerification.find = (filter) => {
        assert.equal(filter.clientId, "a");
        assert.deepEqual(filter._id.$in, [id]);
        return query([{ _id: id, source: "external_validation" }]);
    };
    const result = await invoke({ clientId: "a" });
    assert.equal(result.body.data.events[0].verificationSource, "external_validation");
});
for (const [type, label] of [
    ["rfc_calculation", "Cálculo de RFC"],
    ["manual_bank_account_verification", "Verificación bancaria manual"],
    ["withdrawal_management", "Gestión de retiro"],
]) {
    test(`Reporte clasifica ${type} sin inferir cargo a partir de una sesión`, async () => {
        BillingEvent.find = () => query([{ _id: "evt", clientId: "a", eventType: type }]);
        BillingEvent.countDocuments = async () => 1;
        AccountVerification.find = () => {
            throw Error("Este concepto no necesita consultar evidencia bancaria");
        };
        const result = await invoke({ clientId: "a" });
        assert.equal(result.body.data.events[0].billingConcept, label);
    });
}
test("Reporte pagina los eventos y conserva el total completo del comercio", async () => {
    BillingEvent.find = () =>
        query(
            Array.from({ length: 5 }, (_, i) => ({
                _id: String(i),
                eventType: "withdrawal_management",
            })),
        );
    BillingEvent.countDocuments = async () => 5;
    const result = await invoke({ clientId: "a", page: 2, limit: 2 });
    assert.deepEqual(
        result.body.data.events.map((row) => row._id),
        ["2", "3"],
    );
    assert.equal(result.body.data.total, 5);
});
for (const input of [
    {},
    { clientId: "a", page: 0 },
    { clientId: "a", limit: 101 },
    { clientId: "a", page: 9999999 },
]) {
    test(`Reporte rechaza filtro inválido ${JSON.stringify(input)} sin consultar`, async () => {
        BillingEvent.find = () => {
            throw Error("No debe consultar");
        };
        assert.equal((await invoke(input)).status, 400);
    });
}
