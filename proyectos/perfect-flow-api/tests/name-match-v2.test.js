import { areTaxIdsCompatible } from "../src/services/accountEligibility.service.js";
import test from "node:test";
import assert from "node:assert/strict";
import { compareNames } from "../src/utils/nameComparison.js";
import { nameDecisionToStatus } from "../src/config/verificationPolicy.js";

const KYC = "DANIEL ANTONIO GARCIA LOPEZ";
test("coincidencia exacta y reordenada", () => {
    assert.equal(compareNames(KYC, KYC).decision, "match");
    assert.equal(compareNames(KYC, "GARCIA LOPEZ DANIEL ANTONIO").match, true);
});
test("el parentesco o apellido compartido nunca basta", () => {
    const result = compareNames(KYC, "ROSA MARIA LOPEZ MELCHOR");
    assert.equal(result.decision, "no_match");
    assert.equal(nameDecisionToStatus(result), "rejected");
});
test("una inicial y un nombre truncado obligan a revisión", () => {
    assert.equal(compareNames(KYC, "DANIEL A GARCIA LOPEZ").decision, "review");
    assert.equal(compareNames(KYC, "DANIEL ANTONIO GARCIA").decision, "review");
});
test("apellidos diferentes son rechazo aunque los nombres coincidan", () => {
    assert.equal(compareNames(KYC, "DANIEL ANTONIO PEREZ DIAZ").decision, "no_match");
});
test("partículas y acentos no generan rechazos falsos", () => {
    assert.equal(compareNames("MARÍA DE LA CRUZ", "MARIA CRUZ").decision, "match");
});
test("no reutiliza palabras, no aprueba nombres vacíos ni ruido", () => {
    assert.equal(compareNames("ANA ANA ANA", "ANA PEDRO").match, false);
    assert.equal(compareNames("DE LA", "DE LOS").match, false);
    assert.equal(compareNames("ANA GARCIA LOPEZ", "LOPEZ GARCIA ANA").match, true);
});
test("errata de una letra solo lleva a revisión", () => {
    assert.equal(compareNames(KYC, "DANIEL ANTONIO GARCIA LOPES").decision, "review");
});

test("CURP no se compara como RFC ni produce una contradicción fiscal", () => {
    assert.equal(areTaxIdsCompatible("GALA900515AB1", "GALA900515MDFRPN06"), true);
    assert.equal(areTaxIdsCompatible("GALA900515AB1", "PERO900515MDFRPN06"), true);
    assert.equal(areTaxIdsCompatible("GALA900515AB1", "DATO-INVALIDO"), true);
});
