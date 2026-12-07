import { areTaxIdsCompatible } from "../src/services/accountEligibility.service.js";
import test from "node:test";
import assert from "node:assert/strict";
import { compareNames, isMinorNameDifference } from "../src/utils/nameComparison.js";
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

test("una letra omitida en palabra corta sugiere revisión, nunca autoriza", () => {
    for (const [expected, received] of [
        ["ANA MARIA GARCIA SOLIS", "ANA MARIA GARCIA SOLS"],
        ["ANA MARIA GARCIA SOLS", "GARCIA SOLIS ANA MARIA"],
        ["ANA MARIA GARCIA SOLIS", "ANA MARIA GARCIA SOILS"],
        ["ANA MARIA PEREZ LOPEZ", "ANA MARIA PEREZ LOPES"]
    ]) {
        const result = compareNames(expected, received);
        assert.equal(result.decision, "review");
        assert.equal(result.match, false);
        assert.equal(isMinorNameDifference(result), true);
        assert.equal(nameDecisionToStatus(result), "review");
    }
});

test("la señal de errata menor no confunde iniciales, nombres parciales o discrepancias múltiples", () => {
    const name = "ANA MARIA GARCIA SOLIS";
    for (const candidate of [
        "A MARIA GARCIA SOLIS", "ANA MARIA GARCIA",
        "ANA MARIA GARCA SOLS", "ANA MARIA GARCIA LOPEZ",
        "ANAMARIA GARCIA SOLIS", "ANA MARIA GARCIA SOLIS JR",
        "ANA MARIA GARCIA SOLIS\u200D", "ANA MARIA GARCIA SОLIS",
        "ANA MARIA GARCIA SOLIS\n", "ANA MARIA GARCIA SOLIS 9"
    ]) {
        const result = compareNames(name, candidate);
        assert.equal(result.match, false);
        assert.equal(isMinorNameDifference(result), false);
    }
    assert.equal(isMinorNameDifference(compareNames("ANA ANA GARCIA SOLIS", "ANA ANA GARCIA SOLS")), false);
    assert.equal(isMinorNameDifference(compareNames("CAROLINA MARIA GARCIA SOLIS", "CARALENA MARIA GARCIA SOLIS")), false);
    assert.equal(isMinorNameDifference(compareNames("MARÍA GARCÍA SOLÍS", "SOLIS MARIA GARCIA")), false);
});
test("ISAS e ISLAS quedan en review aunque exista la variable heredada de rechazo", () => {
    const previous = process.env.NAME_MATCH_REVIEW_STATUS;
    try {
        process.env.NAME_MATCH_REVIEW_STATUS = "rejected";
        const typo = compareNames("JAVIER ANTONIO BENITEZ ISAS", "JAVIER ANTONIO BENITEZ ISLAS");
        assert.equal(typo.decision, "review");
        assert.equal(isMinorNameDifference(typo), true);
        assert.equal(nameDecisionToStatus(typo), "review");
        assert.equal(nameDecisionToStatus(compareNames("ANA MARIA GARCIA LOPEZ", "ANA M GARCIA LOPEZ")), "review");
        assert.equal(nameDecisionToStatus(compareNames("JAVIER ANTONIO BENITEZ ISAS", "DANIEL RIVERA MORALES")), "rejected");
    } finally {
        if (previous === undefined) delete process.env.NAME_MATCH_REVIEW_STATUS;
        else process.env.NAME_MATCH_REVIEW_STATUS = previous;
    }
});