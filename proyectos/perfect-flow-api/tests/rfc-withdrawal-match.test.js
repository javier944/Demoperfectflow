import test from "node:test";
import assert from "node:assert/strict";
import { compareBankRfc, confirmKycIdentity } from "../src/services/rfcWithdrawalMatch.service.js";
const person = {
    nombres: "JAVIER ANTONIO",
    apellidoPaterno: "BENITEZ",
    apellidoMaterno: "ISLAS",
    fechaNacimiento: "1987-08-27",
};
const profile = {
    webSiteKycStatus: "verified",
    kycReferenceId: "KYC-DEMO-1001",
    fiscalIdentity: person,
};
const bankHolder = "JAVIER ANTONIO BENITEZ ISLAS";
test("si el banco solo aporta CURP y KYC no tiene RFC, se pide confirmación", () => {
    const actual = compareBankRfc(
        profile,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
            taxId: "BEIJ870827HMCNSV16",
        },
    );
    assert.equal(actual.matchRfc, null);
    assert.equal(actual.identityRequired, true);
});
test("RFC de banco incompatible bloquea", () => {
    const actual = compareBankRfc(
        profile,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
            taxId: "GALA900515741",
        },
    );
    assert.equal(actual.matchRfc, false);
});
test("RFC de proveedor KYC se compara completo con RFC bancario", () => {
    const withProvider = Object.assign({}, profile, {
        fiscalIdentity: Object.assign({}, person, {
            rfcSource: "kyc_provider",
            suppliedRfc: "BEIJ870827PZ4",
        }),
    });
    const ok = compareBankRfc(
        withProvider,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
            taxId: "BEIJ870827PZ4",
        },
    );
    const mismatch = compareBankRfc(
        withProvider,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
            taxId: "BEIJ870827PMA",
        },
    );
    assert.equal(ok.matchRfc, true);
    assert.equal(mismatch.matchRfc, false);
});
test("sin RFC externo se requiere confirmación del RFC calculado", () => {
    const actual = compareBankRfc(
        profile,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
        },
    );
    assert.equal(actual.matchRfc, null);
    assert.equal(actual.identityRequired, true);
});
test("sin nombre verificado del banco no se permite confirmación de sesión", () => {
    assert.equal(compareBankRfc(profile, {}, {}).matchRfc, false);
});
test("confirmación comprueba apellidos y fecha exacta", () => {
    assert.equal(confirmKycIdentity(profile, person, "1987-08-27", bankHolder), true);
    assert.equal(
        confirmKycIdentity(
            profile,
            Object.assign({}, person, {
                apellidoPaterno: "OTRO",
            }),
            "1987-08-27",
            bankHolder,
        ),
        false,
    );
    assert.equal(confirmKycIdentity(profile, person, "1987-08-28", bankHolder), false);
    assert.equal(confirmKycIdentity(profile, person, "1987-02-30", bankHolder), false);
});
test("no permite usar datos sin KYC verificado", () => {
    assert.equal(
        confirmKycIdentity(
            Object.assign({}, profile, {
                webSiteKycStatus: "pending",
            }),
            person,
            "1987-08-27",
            bankHolder,
        ),
        false,
    );
});
test("RFC aportado por KYC elimina la pregunta aunque el banco no lo aporte", () => {
    const withProvider = Object.assign({}, profile, {
        fiscalIdentity: Object.assign({}, person, {
            rfcSource: "kyc_provider",
            suppliedRfc: "BEIJ870827PZ4",
        }),
    });
    const actual = compareBankRfc(
        withProvider,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
        },
    );
    assert.equal(actual.identityRequired, false);
    assert.equal(actual.matchRfc, true);
});
test("confirmación previa del cliente no se confunde con fuente externa", () => {
    const confirmed = Object.assign({}, profile, {
        fiscalIdentity: Object.assign({}, person, {
            rfcSource: "calculated",
            status: "confirmed",
            confirmationSource: "customer_self_attestation",
            confirmedDate: "2026-10-20",
        }),
    });
    const actual = compareBankRfc(
        confirmed,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
        },
    );
    assert.equal(actual.identityRequired, false);
    assert.equal(actual.matchRfc, null);
    assert.equal(actual.reason, "CALCULATED_RFC_CUSTOMER_CONFIRMED");
});
test("RFC del procesador autorizado evita la pregunta", () => {
    const actual = compareBankRfc(
        profile,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
            source: "payment_processor",
        },
        "BEIJ870827PZ4",
    );
    assert.equal(actual.identityRequired, false);
    assert.equal(actual.matchRfc, true);
    assert.equal(actual.rfcSource, "payment_processor");
});
test("RFC calculado sin fuentes externas no es una verificación", () => {
    const actual = compareBankRfc(
        profile,
        {},
        {
            verifiedBeneficiaryName: bankHolder,
        },
    );
    assert.equal(actual.identityRequired, true);
    assert.equal(actual.matchRfc, null);
});
