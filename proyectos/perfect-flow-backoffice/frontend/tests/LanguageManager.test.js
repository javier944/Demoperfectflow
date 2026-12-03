import test from "node:test";
import assert from "node:assert/strict";
import { LanguageManager } from "../src/utils/LanguageManager.js";
import { es } from "../src/languages/es.js";
import { en } from "../src/languages/en.js";

const createStorage = (initial) => ({
    value: initial,
    getItem() {
        return this.value;
    },
    setItem(_key, value) {
        this.value = value;
    },
});

test("orígenes bancarios se traducen conservando manual, validate, certeza y retiro", () => {
    const language = new LanguageManager({ storage: null });
    language.setLanguage("en");
    assert.equal(language.t("Verificación manual"), "Manual verification");
    assert.equal(language.t("Automática (validate)"), "Automatic (validate)");
    assert.equal(language.t("Automática desde retiro"), "Automatic from withdrawal");
    assert.equal(language.t("Datos con certeza del procesador"), "Certified processor data");
    assert.equal(language.t("external_validation"), "external_validation");
});

test("both dictionaries contain the same UI keys", () => {
    assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
});

test("Spanish is default and locale is persisted across instances", () => {
    const storage = createStorage(null);
    const a = new LanguageManager({ storage });
    assert.equal(a.getLanguage(), "es");
    assert.equal(a.t("Buscar"), "Buscar");
    assert.equal(a.setLanguage("en"), true);
    assert.equal(storage.value, "en");
    const b = new LanguageManager({ storage });
    assert.equal(b.t("Buscar"), "Search");
    assert.equal(b.t("  Facturación  "), "  Billing  ");
    assert.equal(b.setLanguage("es"), true);
    assert.equal(b.t("Buscar"), "Buscar");
});

test("does not translate customer names, API identifiers, amounts or unknown messages", () => {
    const a = new LanguageManager({ storage: null });
    a.setLanguage("en");
    for (const value of [
        "JUAN PEREZ LOPEZ",
        "bank_account_verification",
        "clientId",
        "734180020022163900",
        "$5,000.00",
        "custom message",
    ]) {
        assert.equal(a.t(value), value);
    }
});

test("translates known parameterized UI messages without changing dynamic data", () => {
    const a = new LanguageManager({ storage: null });
    a.setLanguage("en");
    assert.equal(a.t("Página 3 · 120 registros"), "Page 3 · 120 records");
    assert.equal(a.t("4 procesadores activos."), "4 active processors.");
    assert.equal(
        a.t("Usuarios activos: 4 / Sin límite · Cuota aplicada por Enterprise."),
        "Active users: 4 / Unlimited · Enterprise limit enforced.",
    );
});

test("ignores unsupported languages and tolerates disabled browser storage", () => {
    const storage = {
        getItem() {
            throw Error("storage disabled");
        },
        setItem() {
            throw Error("storage disabled");
        },
    };
    const a = new LanguageManager({ storage });
    assert.equal(a.getLanguage(), "es");
    assert.equal(a.setLanguage("fr"), false);
    assert.equal(a.setLanguage("en"), true);
});
