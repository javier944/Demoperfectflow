import { element } from "../components/element.js";

/** Los datos del expediente se administran en Backoffice; sólo registra lo que consta al comercio. */
const completeAddressFields = [
    ["street", "Calle"],
    ["exteriorNumber", "Número exterior"],
    ["interiorNumber", "Número interior (opcional)", false],
    ["neighborhood", "Colonia"],
    ["postalCode", "Código postal"],
    ["municipality", "Municipio o alcaldía"],
    ["city", "Ciudad o población", false],
    ["state", "Estado"],
    ["country", "País de residencia"]
];

export default class PldManagementView {
    constructor({ customerId, apiUrl, headers, isCurrent, onSaved, request = (...args) => fetch(...args) }) {
        this.customerId = customerId;
        this.apiUrl = apiUrl;
        this.headers = headers;
        this.isCurrent = isCurrent;
        this.onSaved = onSaved;
        this.request = request;
    }

    section(container, title, open) {
        const details = element("details", "pld-evidence__attempt");
        details.open = open;
        details.append(element("summary", "", title));
        const form = element("form", "risk-form pld-management__form");
        details.append(form);
        container.append(details);
        return form;
    }

    input(form, label, name, options = {}) {
        const wrapper = element("label", "risk-field pld-field", label);
        const control = element(options.choices ? "select" : "input", "pld-control");
        control.name = name;
        if (options.choices) {
            for (const [value, text] of options.choices) {
                const option = element("option", "", text);
                option.value = value;
                control.append(option);
            }
        } else {
            control.type = options.type || "text";
            if (control.type !== "checkbox" && control.type !== "file") {
                control.maxLength = options.maxLength || 150;
            }
        }
        control.required = options.required !== false;
        control.value = options.initial || "";
        wrapper.append(control);
        form.append(wrapper);
        return control;
    }

    submit(form, label, section, payload) {
        const button = element("button", "button button--primary", label);
        button.type = "submit";
        const feedback = element("p", "pld-management__feedback");
        feedback.setAttribute("role", "status");
        const actions = element("div", "pld-form-actions");
        actions.append(button, feedback);
        form.append(actions);

        form.onsubmit = async event => {
            event.preventDefault();
            if (!this.isCurrent() || button.disabled || !form.reportValidity()) {
                return;
            }
            button.disabled = true;
            feedback.textContent = "Guardando expediente...";
            try {
                const data = await payload();
                if (!this.isCurrent()) {
                    return;
                }
                const result = await this.request(
                    this.apiUrl + "/api/pld/expedients/" + encodeURIComponent(this.customerId) + "/" + section,
                    {
                        method: "POST",
                        cache: "no-store",
                        signal: AbortSignal.timeout(section === "documents" ? 65000 : 25000),
                        headers: { ...this.headers(), "Content-Type": "application/json" },
                        body: JSON.stringify(data)
                    }
                );
                const response = await result.json();
                if (!result.ok || response?.success !== true) {
                    throw new Error(response?.message || "No fue posible guardar el expediente.");
                }
                if (this.isCurrent()) {
                    feedback.textContent = "Información registrada.";
                    await this.onSaved?.();
                }
            } catch (error) {
                if (this.isCurrent()) {
                    feedback.textContent = error.message;
                }
            } finally {
                button.disabled = false;
            }
        };
    }

    profile(container, data, selectedSessionId) {
        const domicile = data.domicile?.source === "withdrawal_portal" ? data.domicile : null;
        const merchantValues = Object.fromEntries(
            Object.entries(data.merchantProfile || {}).filter(([, value]) => value)
        );
        const saved = {
            ...(data.profile || {}),
            ...merchantValues,
            ...(domicile?.address && { address: domicile.address, interiorNumber: domicile.address.interiorNumber })
        };
        const verifiedIdentity = data.identity?.verified === true &&
            (!selectedSessionId || data.identity.sessionId === selectedSessionId)
            ? data.identityData
            : null;
        const verifiedAddress = Boolean(
            verifiedIdentity && typeof verifiedIdentity.address === "string" && verifiedIdentity.address.trim()
        );

        const form = this.section(container, "Datos y domicilio del titular", !data.profileRecorded);
        form.append(
            element(
                "p",
                "pld-evidence__meta",
                "Usa los datos que el comercio ya recabó. No registres datos estimados ni un domicilio sin confirmación del titular."
            )
        );
        if (data.identityData?.address) {
            const prefix = verifiedAddress
                ? "Domicilio de INE validada: "
                : "Domicilio leído de la identificación consultada: ";
            form.append(element("p", "pld-management__source", prefix + data.identityData.address));
        }

        const fields = {};
        for (const [key, label, type, required, maxLength] of [
            ["countryOfBirth", "País de nacimiento", "text", true, 80],
            ["nationality", "Nacionalidad", "text", true, 80],
            ["occupation", "Ocupación o profesión", "text", true, 200],
            ["phone", "Teléfono registrado por el comercio", "tel", true, 40],
            ["email", "Correo electrónico registrado por el comercio", "email", true, 254]
        ]) {
            const initial =
                (verifiedIdentity && ["nationality", "countryOfBirth"].includes(key) ? verifiedIdentity[key] : null) ||
                saved[key] ||
                "";
            fields[key] = this.input(form, label, key, { type, required, maxLength, initial });
            if (type === "text") {
                fields[key].oninput = () => {
                    fields[key].value = fields[key].value.toLocaleUpperCase("es-MX");
                };
            }
        }

        let source;
        if (verifiedAddress) {
            source = this.input(form, "Origen del domicilio", "addressSource", {
                choices: [
                    ["verified_ine", "Usar domicilio de la INE validada"],
                    ["declared", "Domicilio proporcionado al comercio"]
                ],
                initial: saved.address?.source === "verified_ine" || !saved.address ? "verified_ine" : "declared"
            });
        }

        const address = element("div", "risk-form pld-management__address");
        const addressFields = {};
        for (const [key, label, required] of completeAddressFields) {
            addressFields[key] = this.input(address, label, key, {
                required: required !== false,
                initial: saved.address?.[key] || (key === "interiorNumber" ? saved.interiorNumber : ""),
                maxLength: key === "interiorNumber" ? 30 : 150
            });
        }
        form.append(address);

        const setAddressMode = () => {
            const useIne = source?.value === "verified_ine";
            address.hidden = useIne;
            for (const input of Object.values(addressFields)) {
                input.disabled = useIne;
            }
        };
        if (source) {
            source.onchange = setAddressMode;
        }
        setAddressMode();

        const confirmed = this.input(
            form,
            "El titular confirmó que este es su domicilio actual y consta al comercio.",
            "addressConfirmed",
            { type: "checkbox" }
        );
        if (domicile?.address) {
            confirmed.checked = true;
            confirmed.disabled = true;
            if (source) {
                source.value = domicile.matchesIne ? "verified_ine" : "declared";
                source.disabled = true;
            }
            setAddressMode();
            for (const input of Object.values(addressFields)) {
                input.disabled = true;
            }
            form.append(
                element(
                    "p",
                    "pld-management__source",
                    "Domicilio confirmado por el titular en la sesión de retiro. Revisa el comprobante asociado desde Evidencias cuando corresponda."
                )
            );
        }

        this.submit(form, "Guardar datos", "profile", () => {
            if (!confirmed.checked) {
                throw new Error("Registra la confirmación del domicilio por parte del titular.");
            }
            const values = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value.trim()]));
            if (source?.value === "verified_ine") {
                return { ...values, addressConfirmed: true, addressSource: "verified_ine" };
            }
            return {
                ...values,
                addressConfirmed: true,
                address: Object.fromEntries(
                    Object.entries(addressFields).map(([key, field]) => [key, field.value.trim()])
                )
            };
        });
    }

    declarations(container, data) {
        const saved = data.declarations || {};
        const form = this.section(
            container,
            "Declaraciones registradas por el comercio",
            !data.declarationsRecorded || data.declarationsStatus === "missing"
        );
        form.append(
            element(
                "p",
                "pld-evidence__meta",
                "Registra únicamente declaraciones acreditadas del titular. La constancia sobre beneficiario controlador debe estar firmada; adjúntala en Documentos. Si declaró conocer a otra persona, identifica y documenta cuando disponga de la información. La versión del aviso sólo identifica el documento aceptado; no acredita por sí sola una firma."
            )
        );

        const funds = this.input(
            form,
            "¿El titular declaró que sus recursos le pertenecen y actúa por cuenta propia?",
            "fundsOwnAndOnOwnBehalf",
            {
                choices: [["", "Selecciona la respuesta del titular"], ["false", "No"], ["true", "Sí"]],
                initial: typeof saved.fundsOwnAndOnOwnBehalf === "boolean" ? String(saved.fundsOwnAndOnOwnBehalf) : ""
            }
        );
        const owner = this.input(
            form,
            "¿El titular declaró conocer un beneficiario controlador distinto de sí mismo?",
            "knowsBeneficialOwner",
            {
                choices: [["", "Selecciona la respuesta del titular"], ["false", "No"], ["true", "Sí"]],
                initial: typeof saved.knowsBeneficialOwner === "boolean" ? String(saved.knowsBeneficialOwner) : ""
            }
        );

        const optional = element("div", "pld-declarations-details");
        const info = this.input(
            optional,
            "¿El titular dispone de datos para identificar al beneficiario?",
            "beneficialOwnerInfoAvailable",
            {
                choices: [["", "Selecciona la respuesta del titular"], ["false", "No"], ["true", "Sí"]],
                initial: typeof saved.beneficialOwnerInfoAvailable === "boolean" ? String(saved.beneficialOwnerInfoAvailable) : ""
            }
        );
        const details = element("div", "pld-declarations-details");
        const name = this.input(details, "Nombre del beneficiario, si lo conoce", "beneficialOwnerName", {
            initial: saved.beneficialOwnerName,
            maxLength: 200,
            required: false
        });
        const identification = this.input(details, "Otros datos de identificación disponibles", "beneficialOwnerDetails", {
            initial: saved.beneficialOwnerDetails,
            maxLength: 500,
            required: false
        });
        optional.append(details);
        form.append(optional);

        const synchronize = () => {
            optional.hidden = owner.value !== "true";
            info.disabled = optional.hidden;
            details.hidden = optional.hidden || info.value !== "true";
            name.disabled = details.hidden;
            identification.disabled = details.hidden;
        };
        owner.onchange = synchronize;
        info.onchange = synchronize;
        synchronize();

        const accurate = this.input(form, "Consta que el titular declaró que sus datos son verdaderos.", "dataAccurate", {
            type: "checkbox"
        });
        const privacy = this.input(
            form,
            "Consta que el titular aceptó el aviso de privacidad directamente con el casino.",
            "privacyNoticeAccepted",
            { type: "checkbox" }
        );
        const version = this.input(form, "Referencia / versión del aviso aceptado", "privacyNoticeVersion", {
            initial: saved.privacyNoticeVersion || data.privacyNotice?.version,
            maxLength: 128
        });
        const reference = this.input(form, "Referencia de la evidencia de aceptación del titular", "signatureReference", {
            initial: saved.signatureReference,
            maxLength: 128
        });
        const recorded = this.input(
            form,
            "El comercio cuenta con la evidencia de estas declaraciones del titular.",
            "recordedByMerchant",
            { type: "checkbox" }
        );

        this.submit(form, "Registrar declaraciones", "declarations", () => {
            if (
                !["true", "false"].includes(funds.value) ||
                !["true", "false"].includes(owner.value) ||
                !accurate.checked ||
                !privacy.checked ||
                !recorded.checked
            ) {
                throw new Error("Registra únicamente declaraciones y aceptación documentadas del titular.");
            }
            const payload = {
                fundsOwnAndOnOwnBehalf: funds.value === "true",
                knowsBeneficialOwner: owner.value === "true",
                dataAccurate: true,
                privacyNoticeAccepted: true,
                privacyNoticeVersion: version.value.trim(),
                signatureReference: reference.value.trim(),
                recordedByMerchant: true
            };
            if (payload.knowsBeneficialOwner) {
                if (!["true", "false"].includes(info.value)) {
                    throw new Error("Indica si el titular dispone de información del beneficiario controlador.");
                }
                payload.beneficialOwnerInfoAvailable = info.value === "true";
                if (payload.beneficialOwnerInfoAvailable) {
                    payload.beneficialOwnerName = name.value.trim().toLocaleUpperCase("es-MX");
                    payload.beneficialOwnerDetails = identification.value.trim().toLocaleUpperCase("es-MX");
                    if (!payload.beneficialOwnerName && !payload.beneficialOwnerDetails) {
                        throw new Error("Registra los datos de identificación que consten al comercio.");
                    }
                }
            }
            return payload;
        });
    }

    declarationsReview(container, data) {
        if (!["review_pending", "review_rejected"].includes(data.declarationsStatus) || !data.declarationsFingerprint) {
            return;
        }
        const form = this.section(container, "Revisión de fondos y beneficiario controlador", true);
        form.append(
            element(
                "p",
                "pld-evidence__meta",
                "Los fondos de terceros, el conocimiento de otro beneficiario o las declaraciones corregidas requieren una decisión documentada del comercio. Revisa la evidencia y registra el motivo y referencia. Esta decisión únicamente resuelve las declaraciones, no autoriza por sí sola el retiro."
            )
        );
        const status = this.input(form, "Resultado de revisión", "declarationsReviewStatus", {
            choices: [
                ["", "Selecciona resultado"],
                ["accepted", "Aceptar declaración revisada"],
                ["rejected", "Rechazar / solicitar corrección"]
            ]
        });
        const reason = this.input(form, "Motivo de revisión", "declarationsReviewReason", { maxLength: 500 });
        const reference = this.input(
            form,
            "Referencia de evidencia revisada (obligatoria para aceptar)",
            "declarationsReviewEvidence",
            { maxLength: 200, required: false }
        );
        status.onchange = () => {
            reference.required = status.value === "accepted";
        };

        this.submit(form, "Registrar revisión documentada", "declarations/review", () => {
            if (
                !["accepted", "rejected"].includes(status.value) ||
                !reason.value.trim() ||
                (status.value === "accepted" && !reference.value.trim())
            ) {
                throw new Error("Indica el resultado, el motivo y la referencia de la evidencia revisada si aceptas.");
            }
            return {
                declarationFingerprint: data.declarationsFingerprint,
                status: status.value,
                reason: reason.value.trim().toLocaleUpperCase("es-MX"),
                evidenceReference: reference.value.trim()
            };
        });
    }

    documents(container) {
        const form = this.section(container, "Documentos adicionales (si aplica)", false);
        form.append(
            element(
                "p",
                "pld-evidence__meta",
                "Adjunta sólo los documentos necesarios. Se guardarán protegidos y quedarán pendientes de revisión."
            )
        );
        const category = this.input(form, "Tipo de documento", "category", {
            choices: [
                ["address_proof", "Comprobante de domicilio"],
                ["fiscal_certificate", "Constancia fiscal"],
                ["other_identification", "Identificación adicional"],
                ["curp_certificate", "Constancia CURP"],
                ["beneficial_owner_declaration", "Constancia firmada de beneficiario controlador"],
                ["beneficial_owner_identification", "Datos y documentos del beneficiario controlador"],
                ["representation_document", "Documento de representación"],
                ["privacy_notice_evidence", "Evidencia de aceptación del aviso"]
            ],
            initial: "address_proof"
        });
        const file = this.input(form, "Documento PDF, JPG o PNG (máximo 4 MB)", "document", { type: "file" });
        file.accept = "application/pdf,image/jpeg,image/png";

        this.submit(form, "Enviar documento para revisión", "documents", async () => {
            const selected = file.files?.[0];
            if (
                !selected ||
                !selected.size ||
                selected.size > 4 * 1024 * 1024 ||
                !["application/pdf", "image/jpeg", "image/png"].includes(selected.type)
            ) {
                throw new Error("Selecciona un archivo PDF, JPG o PNG de hasta 4 MB.");
            }
            const contentBase64 = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result).split(",")[1]);
                reader.onerror = () => reject(new Error("No fue posible leer el documento."));
                reader.readAsDataURL(selected);
            });
            return { category: category.value, mimeType: selected.type, contentBase64 };
        });
    }

    render(container, data, selectedSessionId) {
        const section = element("section", "pld-evidence pld-management");
        section.append(element("h4", "", "Administración del expediente"));
        this.profile(section, data, selectedSessionId);
        this.declarations(section, data);
        this.declarationsReview(section, data);
        this.documents(section);
        container.append(section);
        return section;
    }
}
