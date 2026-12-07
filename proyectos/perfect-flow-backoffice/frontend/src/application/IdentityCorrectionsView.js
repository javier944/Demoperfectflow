import { element } from "../components/element.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";

const CORRECTION_STATUS_LABELS = {
    pending_review: "Pendiente de revisión",
    applied: "Aplicada",
    rejected: "Rechazada",
    collecting: "Recopilando evidencia",
    superseded: "Reemplazada"
};

const SOURCE_LABELS = {
    withdrawal_identity: "Identidad de retiro",
    pld_integral: "Expediente PLD integral"
};

const FIELD_LABELS = {
    nombres: "Nombres",
    apellidoPaterno: "Primer apellido",
    apellidoMaterno: "Segundo apellido",
    fechaNacimiento: "Fecha de nacimiento",
    curp: "CURP",
    rfc: "RFC"
};

const formatDate = value => {
    if (!value) return "—";
    try {
        return mexicoDates.formatDateTime(value);
    } catch {
        return String(value);
    }
};

/**
 * Panel compacto de revisión de correcciones de identidad en Backoffice.
 * Respeta roles (auditor sólo consulta; admin/superadmin resuelven con motivo documentado y bloqueo optimista).
 */
export default class IdentityCorrectionsView {
    constructor({ apiUrl, headers, canManage = false, request = (...args) => fetch(...args) }) {
        this.apiUrl = apiUrl;
        this.headers = headers;
        this.canManage = Boolean(canManage);
        this.request = request;
        this.generation = 0;
        this.detailGeneration = 0;
        this.page = 1;
        this.limit = 20;
    }

    render(container) {
        this.container = container;
        const section = element("section", "risk-panel identity-corrections-panel");
        section.id = "identityCorrectionsSection";

        const title = element("h3", "", "Correcciones de identidad");
        const intro = element(
            "p",
            "pld-evidence__meta",
            "Revisa discrepancias detectadas por lectura oficial del INE (servicios de retiro o PLD integral). La aprobación actualiza el perfil atómicamente con aserción firmada del operador y recalcula el RFC."
        );

        const filterForm = element("form", "pld-search-form identity-corrections__filters");
        const statusLabel = element("label", "pld-field", "Estado");
        const statusSelect = element("select", "pld-control");
        statusSelect.name = "status";
        for (const [value, label] of [
            ["pending_review", "Pendientes de revisión"],
            ["", "Todos los estados"],
            ["applied", "Aplicadas"],
            ["rejected", "Rechazadas"]
        ]) {
            const opt = element("option", "", label);
            opt.value = value;
            statusSelect.append(opt);
        }
        statusLabel.append(statusSelect);

        const userLabel = element("label", "pld-field", "ID del jugador");
        const userInput = element("input", "pld-control");
        userInput.name = "websiteUsernameId";
        userInput.placeholder = "Opcional";
        userInput.maxLength = 120;
        userLabel.append(userInput);

        const searchBtn = element("button", "button button--secondary", "Consultar correcciones");
        searchBtn.type = "submit";
        filterForm.append(statusLabel, userLabel, searchBtn);

        this.statusMessage = element("p", "pld-management__feedback");
        this.statusMessage.setAttribute("role", "status");
        this.listBox = element("div", "identity-corrections__list");
        this.detailBox = element("div", "identity-corrections__detail");

        section.append(title, intro, filterForm, this.statusMessage, this.listBox, this.detailBox);
        container.append(section);

        this.filters = { statusSelect, userInput };
        filterForm.addEventListener("submit", event => {
            event.preventDefault();
            this.page = 1;
            void this.loadList();
        });

        void this.loadList();
    }

    async loadList(page = this.page) {
        this.page = Math.max(1, Number(page) || 1);
        const current = ++this.generation;
        this.statusMessage.textContent = "Consultando propuestas de corrección...";
        this.listBox.replaceChildren();
        try {
            const params = new URLSearchParams();
            if (this.filters.statusSelect.value) params.set("status", this.filters.statusSelect.value);
            if (this.filters.userInput.value.trim()) params.set("websiteUsernameId", this.filters.userInput.value.trim());
            params.set("page", String(this.page));
            params.set("limit", String(this.limit));
            const query = params.toString() ? "?" + params.toString() : "";
            const response = await this.request(`${this.apiUrl}/api/identity-corrections${query}`, {
                headers: this.headers(),
                cache: "no-store",
                signal: AbortSignal.timeout(20000)
            });
            const body = await response.json();
            if (current !== this.generation) return;
            if (!response.ok || body?.success !== true) {
                throw new Error(body?.message || "No fue posible consultar las correcciones de identidad.");
            }
            const items = body.data?.items || [];
            const pagination = body.data?.pagination || {};
            const total = Number.isFinite(Number(pagination.total)) ? Number(pagination.total) : items.length;
            const totalPages = Math.max(1, Number(pagination.totalPages) || Math.ceil(total / this.limit) || 1);
            if (!items.length) {
                this.statusMessage.textContent = "Sin propuestas de corrección para los filtros seleccionados.";
                return;
            }
            this.statusMessage.textContent = `${total} propuesta(s) en total · Página ${this.page} de ${totalPages}.`;
            const wrapper = element("div", "table-scroll");
            const table = element("table", "data-table");
            const thead = element("thead");
            const headRow = element("tr");
            for (const col of ["Usuario", "Origen", "Campos", "Estado", "Fecha", "Acción"]) {
                headRow.append(element("th", "", col));
            }
            thead.append(headRow);
            const tbody = element("tbody");
            for (const item of items) {
                const tr = element("tr");
                const fieldsText = (item.changedFields || []).map(f => FIELD_LABELS[f] || f).join(", ") || "—";
                tr.append(
                    element("td", "", item.websiteUsernameId || "—"),
                    element("td", "", SOURCE_LABELS[item.source] || "Identidad de retiro"),
                    element("td", "", fieldsText),
                    element("td", "", CORRECTION_STATUS_LABELS[item.status] || item.status || "—"),
                    element("td", "", formatDate(item.createdAt))
                );
                const actionCell = element("td");
                const btn = element("button", "button button--secondary", "Revisar evidencia");
                btn.type = "button";
                btn.onclick = () => void this.loadDetail(item.correctionId);
                actionCell.append(btn);
                tr.append(actionCell);
                tbody.append(tr);
            }
            table.append(thead, tbody);
            wrapper.append(table);
            this.listBox.append(wrapper);

            if (totalPages > 1) {
                const pager = element("div", "pld-form-actions identity-corrections__pager");
                const prevBtn = element("button", "button button--secondary", "Anterior");
                prevBtn.type = "button";
                prevBtn.disabled = this.page <= 1;
                prevBtn.onclick = () => void this.loadList(this.page - 1);
                const pageLabel = element("span", "pld-evidence__meta", `Página ${this.page} de ${totalPages} (${total} registros)`);
                const nextBtn = element("button", "button button--secondary", "Siguiente");
                nextBtn.type = "button";
                nextBtn.disabled = this.page >= totalPages;
                nextBtn.onclick = () => void this.loadList(this.page + 1);
                pager.append(prevBtn, pageLabel, nextBtn);
                this.listBox.append(pager);
            }
        } catch (error) {
            if (current === this.generation) {
                this.statusMessage.textContent = error.message || "Error al consultar correcciones.";
            }
        }
    }

    async loadDetail(correctionId) {
        const current = ++this.detailGeneration;
        this.detailBox.replaceChildren(element("p", "", "Cargando evidencia y comparación..."));
        try {
            const response = await this.request(`${this.apiUrl}/api/identity-corrections/${encodeURIComponent(correctionId)}`, {
                headers: this.headers(),
                cache: "no-store",
                signal: AbortSignal.timeout(20000)
            });
            const body = await response.json();
            if (current !== this.detailGeneration) return;
            if (!response.ok || body?.success !== true) {
                throw new Error(body?.message || "No fue posible cargar el detalle de la corrección.");
            }
            this.renderDetail(body.data);
        } catch (error) {
            if (current === this.detailGeneration) {
                this.detailBox.replaceChildren(element("p", "pld-management__feedback", error.message));
            }
        }
    }

    renderDetail(data) {
        this.detailBox.replaceChildren();
        const card = element("article", "pld-evidence__attempt identity-correction-detail");
        const heading = element("h4", "", `Propuesta · ${data.websiteUsernameId} (${CORRECTION_STATUS_LABELS[data.status] || data.status})`);
        card.append(heading);

        const meta = element(
            "p",
            "pld-evidence__meta",
            `Origen: ${SOURCE_LABELS[data.source] || "Identidad de retiro"} · Motivo detección: ${data.reason || "—"} · Versión perfil: ${data.currentProfileVersion ?? data.profileVersionBefore ?? 0}`
        );
        card.append(meta);

        if (data.staleProfile) {
            card.append(
                element(
                    "p",
                    "pld-management__feedback",
                    "Advertencia: el perfil del jugador cambió desde que se creó esta propuesta. No se puede aprobar con datos obsoletos."
                )
            );
        }

        const before = data.reviewData?.before || {};
        const proposed = data.reviewData?.proposed || {};
        const refs = data.evidenceRefs || {};

        const tableWrap = element("div", "table-scroll");
        const compareTable = element("table", "data-table");
        const thead = element("thead");
        const headRow = element("tr");
        for (const col of ["Campo", "Perfil registrado", "Lectura INE propuesta"]) {
            headRow.append(element("th", "", col));
        }
        thead.append(headRow);
        const tbody = element("tbody");
        const rows = [
            ["Nombre completo", before.customerName || "—", proposed.legalName || "—"],
            ["Fecha de nacimiento", before.fechaNacimientoDisplay || before.fechaNacimiento || "—", proposed.fechaNacimientoDisplay || proposed.fechaNacimiento || "—"],
            ["CURP (parcial)", before.curpMasked || "No registrada", proposed.curpMasked || "—"],
            ["RFC", before.rfc ? `${before.rfc} (${before.rfcSource || "—"})` : "—", proposed.calculatedRfc ? `${proposed.calculatedRfc} (calculado nuevo)` : "—"],
            ["Titular bancario observado", data.reviewData?.bankHolder || "Sin cuenta corroborada", data.clabeLast4 ? `CLABE •••• ${data.clabeLast4}` : "—"]
        ];
        for (const [label, oldVal, newVal] of rows) {
            const tr = element("tr");
            tr.append(element("td", "", label), element("td", "", oldVal), element("td", "", newVal));
            tbody.append(tr);
        }
        compareTable.append(thead, tbody);
        tableWrap.append(compareTable);
        card.append(tableWrap);

        const evidenceSummary = [
            `OCR frente: ${refs.ine_ocr_front ? "recibido" : "pendiente"}`,
            `OCR reverso: ${refs.backEvidenceValid ? "válido" : "no verificado"}`,
            `Consistencia frente/reverso: ${refs.backConsistency || "sin confirmar"}`,
            `INE Lista Nominal: ${refs.officialIneValid === true ? "confirmado" : refs.officialIneValid === false ? "no confirmado" : "no ejecutado"}`,
            `CURP RENAPO: ${refs.officialCurpValid === true ? "confirmado" : refs.officialCurpValid === false ? "no confirmado" : "no ejecutado"}`
        ].join(" · ");
        card.append(element("p", "pld-evidence__meta", evidenceSummary));

        const evidenceActionBox = element("div", "identity-corrections__evidence");
        const evidenceBtn = element("button", "button button--secondary", "Consultar evidencia autorizada");
        evidenceBtn.type = "button";
        const evidenceOutput = element("div", "identity-corrections__evidence-body");
        evidenceBtn.addEventListener("click", async () => {
            evidenceBtn.disabled = true;
            evidenceOutput.replaceChildren(element("p", "pld-evidence__meta", "Consultando evidencia autorizada del comercio..."));
            try {
                const evRes = await this.request(
                    `${this.apiUrl}/api/identity-corrections/${encodeURIComponent(data.correctionId)}/evidence`,
                    { headers: this.headers(), cache: "no-store", signal: AbortSignal.timeout(20000) }
                );
                const evBody = await evRes.json();
                if (!evRes.ok || evBody?.success !== true) {
                    throw new Error(evBody?.message || "No fue posible consultar la evidencia autorizada.");
                }
                const ev = evBody.data || {};
                const controls = ev.documentaryControls || {};
                evidenceOutput.replaceChildren();
                const lines = [
                    `Control de acceso: sesión autenticada del comercio (sin enlaces públicos).`,
                    `Corroboración oficial: ${controls.officialCorroborationStatus || (controls.officialIneValid ? "corroborada" : "pendiente / parcial")}.`,
                    ev.linkedPldSession ? `Sesión PLD vinculada: ${ev.linkedPldSession.sessionId} (${ev.linkedPldSession.status})` : null,
                    ev.linkedCheck ? `Comprobación de retiro: ${ev.linkedCheck.checkId} (${ev.linkedCheck.status})` : null
                ].filter(Boolean);
                for (const line of lines) {
                    evidenceOutput.append(element("p", "pld-evidence__meta", line));
                }
                const linkedFiles = Array.isArray(ev.linkedFiles) ? ev.linkedFiles : [];
                if (linkedFiles.length) {
                    const filesList = element("div", "identity-corrections__files");
                    const previewArea = element("div", "identity-corrections__preview");
                    for (const file of linkedFiles) {
                        const openBtn = element("button", "button button--secondary", `Ver ${file.type || "evidencia"}`);
                        openBtn.type = "button";
                        openBtn.addEventListener("click", async () => {
                            openBtn.disabled = true;
                            previewArea.replaceChildren(element("p", "pld-evidence__meta", "Descargando evidencia autorizada..."));
                            try {
                                const fileRes = await this.request(`${this.apiUrl}${file.authorizedProxyPath}`, {
                                    headers: this.headers(),
                                    cache: "no-store",
                                    signal: AbortSignal.timeout(25000)
                                });
                                if (!fileRes.ok) throw new Error("No fue posible consultar el documento autorizado.");
                                const blob = await fileRes.blob();
                                const objectUrl = URL.createObjectURL(blob);
                                previewArea.replaceChildren();
                                if ((file.mimeType || "").startsWith("image/")) {
                                    const img = element("img", "identity-corrections__preview-img");
                                    img.src = objectUrl;
                                    img.alt = `Evidencia ${file.type || "documento"}`;
                                    img.style.maxWidth = "100%";
                                    img.onload = () => URL.revokeObjectURL(objectUrl);
                                    previewArea.append(img);
                                } else {
                                    const link = element("a", "button button--secondary", `Descargar ${file.type || "archivo"}`);
                                    link.href = objectUrl;
                                    link.download = `${file.type || "evidencia"}-${file.storageId}`;
                                    previewArea.append(link);
                                }
                            } catch (fileErr) {
                                previewArea.replaceChildren(element("p", "pld-management__feedback", fileErr.message || "Error al abrir evidencia."));
                            } finally {
                                openBtn.disabled = false;
                            }
                        });
                        filesList.append(openBtn);
                    }
                    evidenceOutput.append(filesList, previewArea);
                } else {
                    evidenceOutput.append(element(
                        "p",
                        "pld-evidence__meta",
                        ev.evidenceArchiveNote || "No existe archivo fotográfico original archivado para esta corrección; sólo se conservó evidencia estructurada cifrada."
                    ));
                }
            } catch (error) {
                evidenceOutput.replaceChildren(element("p", "pld-management__feedback", error.message || "Error al cargar evidencia."));
            } finally {
                evidenceBtn.disabled = false;
            }
        });
        evidenceActionBox.append(evidenceBtn, evidenceOutput);
        card.append(evidenceActionBox);

        if (data.status !== "pending_review") {
            const auditText = `Resolución: ${CORRECTION_STATUS_LABELS[data.status] || data.status} · Operador: ${data.authorizedBy || "—"} (${data.authorizedRole || "—"}) · Fecha: ${formatDate(data.resolvedAt)} · Motivo: ${data.resolutionReason || "—"}`;
            card.append(element("p", "pld-management__source", auditText));
            this.detailBox.append(card);
            return;
        }

        if (!this.canManage) {
            card.append(
                element(
                    "p",
                    "pld-evidence__meta",
                    "Tu rol es de sólo consulta. Un administrador autorizado debe aprobar o rechazar esta corrección."
                )
            );
            this.detailBox.append(card);
            return;
        }

        const form = element("form", "risk-form identity-correction-decision-form");
        const decisionLabel = element("label", "pld-field", "Decisión del comercio");
        const decisionSelect = element("select", "pld-control");
        decisionSelect.name = "decision";
        for (const [value, label] of [
            ["approve", "Aprobar y actualizar perfil"],
            ["reject", "Rechazar y conservar perfil actual"]
        ]) {
            const opt = element("option", "", label);
            opt.value = value;
            decisionSelect.append(opt);
        }
        decisionLabel.append(decisionSelect);

        const reasonLabel = element("label", "pld-field", "Motivo documentado (10 a 500 caracteres)");
        const reasonInput = element("input", "pld-control");
        reasonInput.name = "reason";
        reasonInput.minLength = 10;
        reasonInput.maxLength = 500;
        reasonInput.required = true;
        reasonInput.placeholder = "Describe la evidencia comprobada para esta resolución";
        reasonLabel.append(reasonInput);

        const submitBtn = element("button", "button button--primary", "Registrar decisión");
        submitBtn.type = "submit";
        if (data.staleProfile) submitBtn.disabled = true;

        const feedback = element("p", "pld-management__feedback");
        feedback.setAttribute("role", "status");
        const actions = element("div", "pld-form-actions");
        actions.append(submitBtn, feedback);
        form.append(decisionLabel, reasonLabel, actions);

        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (submitBtn.disabled || !form.reportValidity()) return;
            submitBtn.disabled = true;
            feedback.textContent = "Firmando y aplicando decisión...";
            try {
                const response = await this.request(
                    `${this.apiUrl}/api/identity-corrections/${encodeURIComponent(data.correctionId)}/decision`,
                    {
                        method: "PATCH",
                        cache: "no-store",
                        signal: AbortSignal.timeout(25000),
                        headers: { ...this.headers(), "Content-Type": "application/json" },
                        body: JSON.stringify({
                            decision: decisionSelect.value,
                            reason: reasonInput.value.trim(),
                            expectedProfileVersion: data.currentProfileVersion,
                            expectedProfileFingerprint: data.currentProfileFingerprint
                        })
                    }
                );
                const result = await response.json();
                if (!response.ok || result?.success !== true) {
                    throw new Error(result?.message || "No fue posible registrar la decisión.");
                }
                feedback.textContent = result.message || "Decisión registrada.";
                await this.loadList();
                await this.loadDetail(data.correctionId);
            } catch (error) {
                feedback.textContent = error.message || "Error al registrar decisión.";
                submitBtn.disabled = false;
            }
        });

        card.append(form);
        this.detailBox.append(card);
    }
}
