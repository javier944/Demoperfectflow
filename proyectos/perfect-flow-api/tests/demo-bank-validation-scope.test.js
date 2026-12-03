import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { demoBankValidationMode } from "../src/services/demoBankValidation.service.js";

test("la validación simulada queda limitada al comercio, la base y el usuario de pruebas en ambos entornos", () => {
    Object.assign(process.env, {
        DEMO_BANK_VALIDATION_SIMULATION: "true",
        DEMO_LAB_RESET_CLIENT_ID: "1",
        DEMO_LAB_RESET_DB_NAME: "pf_demo_test",
        DEMO_LAB_RESET_TEST_USER_IDS: "pf-lab-confirmed,pf-lab-bank-validation",
        MONGO_URI: "mongodb+srv://test.invalid/pf_demo_test",
    });
    mongoose.connection.name = "pf_demo_test";

    for (const mode of ["development", "production"]) {
        process.env.NODE_ENV = mode;
        assert.equal(demoBankValidationMode("1", "pf-lab-bank-validation"), "simulation");
        assert.equal(demoBankValidationMode("1", "cliente-real"), null);
        assert.equal(demoBankValidationMode("2", "pf-lab-bank-validation"), null);
    }
    mongoose.connection.name = "otra-base";
    assert.equal(demoBankValidationMode("1", "pf-lab-bank-validation"), null);
});
