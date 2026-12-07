import { API_URL } from "../config.js";
import { openReportDialog } from "../components/ReportDialog.js";
import { Inputs } from "../components/Inputs.js";
import { DateInput } from "../components/DateInput.js";
import { Modal } from "../components/Modal.js";
import { element } from "../components/element.js";

/** Da formato a la fecha recibida sin presentar una fecha ficticia si falta el dato. */
function formatDate(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return "Fecha no informada";
    return date.toLocaleString("es-MX");
}

/** El cero es una puntuación válida. Una evaluación sin score se identifica por separado. */
function formatScore(value) {
    return Number.isFinite(value) ? value + "/100" : "Sin puntuación";
}

/** Lista alertas persistidas y su explicación. Leer una notificación nunca equivale a resolver una revisión. */
export default class RiskNotificationsView {
    constructor({
        canDecide
    }) {
        this.canDecide = canDecide;
        this.page = 1;
        this.history = false;
        this.pendingReads = new Set();
    }

    /** Mantiene filtros y diálogo fuera del nodo que se actualiza con los resultados. */
    async render(container) {
        this.panel = element("details", "risk-panel");
        this.panel.id = "riskInbox";
        this.tab = element("summary", "", "Notificaciones");
        this.panel.open = true;
        this.panel.append(this.tab);
        const history = element("button", "button button--secondary", "Historial");
        history.type = "button";
        history.onclick = () => {
            this.history = !this.history;
            this.page = 1;
            this.stateInput.value = this.history ? "" : "open";
            filters.hidden = !this.history;
            history.textContent = this.history ? "Volver a pendientes" : "Historial";
            void this.load();
        };
        this.panel.append(history);
        const filters = element("form", "risk-range");
        const startDateClass = new DateInput({ id: "riskNoticeStartDate", labelTextContent: "Desde" });
        startDateClass.render(filters);
        this.startDate = startDateClass;
        const endDateClass = new DateInput({ id: "riskNoticeEndDate", labelTextContent: "Hasta" });
        endDateClass.render(filters);
        this.endDate = endDateClass;
        const usernameClass = new Inputs({ id: "riskNoticeUsername", labelTextContent: "Usuario" });
        usernameClass.render(filters);
        this.usernameInput = usernameClass.input;
        const typeClass = new Inputs({
            id: "riskNoticeType", labelTextContent: "Operación",
            options: [{ value: "", text: "Todas" }, { value: "registration", text: "Registro de usuario" }, { value: "deposit", text: "Depósito" }, { value: "withdrawal", text: "Retiro" }, { value: "identity", text: "Identidad PLD" }],
        });
        typeClass.render(filters);
        this.typeInput = typeClass.input;
        const levelClass = new Inputs({
            id: "riskNoticeLevel", labelTextContent: "Nivel según la acción",
            options: [
                { value: "", text: "Todos" }, { value: "allow", text: "Continuar" },
                { value: "notify", text: "Aviso" }, { value: "review", text: "Revisión" }, { value: "reject", text: "Rechazo" },
            ],
        });
        levelClass.render(filters);
        this.levelInput = levelClass.input;
        const stateClass = new Inputs({
            id: "riskNoticeState", labelTextContent: "Estado",
            options: [
                { value: "", text: "Todos" }, { value: "open", text: "Pendiente de mi lectura" },
                { value: "acknowledged", text: "Leída por mí" }, { value: "resolved", text: "Atendida" },
            ],
        });
        stateClass.render(filters);
        this.stateInput = stateClass.input;
        this.stateInput.value = "open";
        filters.hidden = true;
        const search = element("button", "button button--primary", "Filtrar");
        filters.append(search);
        filters.onsubmit = event => {
            event.preventDefault();
            this.page = 1;
            void this.load();
        };
        this.output = element("div", "risk-inbox__results");
        const previous = element("button", "button button--secondary", "Anterior");
        const next = element("button", "button button--secondary", "Siguiente");
        previous.onclick = () => {
            if (this.page > 1) {
                this.page--;
                void this.load();
            }
        };
        next.onclick = () => {
            if (this.page * 20 < this.total) {
                this.page++;
                void this.load();
            }
        };
        this.panel.append(filters, this.output, previous, next);
        container.append(this.panel);
        await this.load();
        const ref = new URLSearchParams(window.location.search).get("alert");
        if (ref && /^[a-f0-9]{24}$/i.test(ref)) {
            try {
                this.panel.open = true;
                const httpResponse1 = await fetch(API_URL + ("/api/risk/alerts?alertId=" + ref), {
                    method: 'GET',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                    },
                    signal: AbortSignal.timeout(20000)
                });
                let responseData1;
                try {
                    responseData1 = await httpResponse1.json();
                    if (!responseData1 || typeof responseData1 !== 'object' || Array.isArray(responseData1) || httpResponse1.ok && responseData1.success !== true) {
                        throw new Error('Contrato no válido');
                    }
                } catch {
                    const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                    error.status = 502;
                    error.code = 'INVALID_SERVER_RESPONSE';
                    error.requestId = httpResponse1.headers.get('x-request-id') || null;
                    throw error;
                }
                if (!httpResponse1.ok) {
                    const error = new Error(responseData1.message || 'La solicitud no pudo completarse.');
                    error.status = httpResponse1.status;
                    error.code = responseData1.code;
                    error.requestId = responseData1.requestId || httpResponse1.headers.get('x-request-id') || null;
                    error.upstreamRequestId = responseData1.upstreamRequestId || null;
                    throw error;
                }
                const result = responseData1;
                const alert = result.data.rows.find(item => item._id === ref);
                if (alert && this.panel.isConnected) {
                    this.selectedAlert = alert;
                    this.detail = openReportDialog(this.panel, "Detalle de la alerta", this.alertCard(alert));
                }
            } catch (error) {
                this.tab.textContent = "Notificaciones · " + error.message;
            }
        }
    }

    // La etiqueta describe el tratamiento elegido por el comercio para esa evaluación.
    levels = {
        allow: "Continuar",
        notify: "Aviso",
        review: "Revisión",
        reject: "Rechazo"
    };
    load = async () => {
        const generation = this.sequence = (this.sequence || 0) + 1;
        const query = new URLSearchParams({
            page: String(this.page)
        });
        if (this.history && (!this.startDate.input.reportValidity() || !this.endDate.input.reportValidity())) return;
        const startDate = this.startDate.readDate();
        const endDate = this.endDate.readDate();
        if (startDate) query.set("startDate", startDate);
        if (endDate) query.set("endDate", endDate);
        if (this.usernameInput.value.trim()) query.set("websiteUsernameId", this.usernameInput.value.trim());
        if (this.typeInput.value) query.set("type", this.typeInput.value);
        if (this.levelInput.value) query.set("level", this.levelInput.value);
        if (this.stateInput.value) query.set("state", this.stateInput.value);
        try {
            const httpResponse2 = await fetch(API_URL + ("/api/risk/alerts?" + query), {
                method: 'GET',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                },
                signal: AbortSignal.timeout(20000)
            });
            let responseData2;
            try {
                responseData2 = await httpResponse2.json();
                if (!responseData2 || typeof responseData2 !== 'object' || Array.isArray(responseData2) || httpResponse2.ok && responseData2.success !== true) {
                    throw new Error('Contrato no válido');
                }
            } catch {
                const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                error.status = 502;
                error.code = 'INVALID_SERVER_RESPONSE';
                error.requestId = httpResponse2.headers.get('x-request-id') || null;
                throw error;
            }
            if (!httpResponse2.ok) {
                const error = new Error(responseData2.message || 'La solicitud no pudo completarse.');
                error.status = httpResponse2.status;
                error.code = responseData2.code;
                error.requestId = responseData2.requestId || httpResponse2.headers.get('x-request-id') || null;
                error.upstreamRequestId = responseData2.upstreamRequestId || null;
                throw error;
            }
            const result = responseData2;
            if (generation !== this.sequence || !this.panel.isConnected) return;
            this.total = result.data.total;
            this.tab.textContent = Number.isInteger(result.data.open)
                ? "Notificaciones · " + result.data.open + " pendientes de lectura"
                : "Notificaciones · Recuento de pendientes no disponible";
            const rows = result.data.rows || [];
            const list = element("div", "risk-inbox__list");
            list.append(element("p", "risk-inbox__meta", this.total + " resultados · página " + this.page));
            for (const alert of rows) {
                const row = element("article", "risk-inbox__item");
                const evaluation = alert.evaluation || {};
                const type = alert.noticeType === "first_deposit" ? "Primer depósito" : alert.noticeType === "withdrawal_identity_review" ? "Identidad en retiro" : alert.operationType === "identity" ? "Identidad PLD" : alert.operationType === "registration" ? "Registro de usuario" : alert.operationType === "deposit" ? "Depósito" : "Retiro";
                const trigger = evaluation.rules?.find(rule => rule.state === "triggered");
                const state = alert.state === "resolved" ? "Atendida" : alert.readByMe ? "Leída" : "Nueva";
                row.append(element("strong", "risk-inbox__customer", (alert.customerName || "Nombre no informado") + " · " + (alert.websiteUsernameId || "Usuario no informado")), element("p", "risk-inbox__subject", trigger?.label || trigger?.name || type), element("p", "risk-inbox__meta", formatDate(alert.createdAt) + " · " + type + " · " + state), element("p", "risk-inbox__meta", formatScore(evaluation.score) + " · Nivel: " + (alert.riskLevel || "Sin nivel") + " · Acción: " + (this.levels[evaluation.action] || "Sin acción")));
                const detail = element("button", "button button--secondary", "Ver detalle");
                detail.onclick = () => {
                    this.selectedAlert = alert;
                    this.detail = openReportDialog(this.panel, "Detalle de la alerta", this.alertCard(alert));
                };
                const actions = element("div", "risk-inbox__actions");
                actions.append(detail);
                const feedback = this.appendReadButton(actions, alert);
                row.append(actions, feedback);
                list.append(row);
                if (this.detail?.open && this.selectedAlert?._id === alert._id && (this.selectedAlert.currentEvaluation !== alert.currentEvaluation || this.selectedAlert.withdrawalStatus !== alert.withdrawalStatus || this.selectedAlert.state !== alert.state || this.selectedAlert.readByMe !== alert.readByMe)) {
                    const position = this.detail.scrollTop;
                    this.detail.lastElementChild.replaceWith(this.alertCard(alert));
                    this.detail.scrollTop = position;
                    this.selectedAlert = alert;
                }
            }
            // Una acción puede sacar el aviso del filtro actual. Mantén su detalle coherente con la API.
            if (this.detail?.open && !rows.some(row => row._id === this.selectedAlert._id)) {
                const id = this.selectedAlert._id;
                const httpResponse3 = await fetch(API_URL + ("/api/risk/alerts?alertId=" + encodeURIComponent(id)), {
                    method: 'GET',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                    },
                    signal: AbortSignal.timeout(20000)
                });
                let responseData3;
                try {
                    responseData3 = await httpResponse3.json();
                    if (!responseData3 || typeof responseData3 !== 'object' || Array.isArray(responseData3) || httpResponse3.ok && responseData3.success !== true) {
                        throw new Error('Contrato no válido');
                    }
                } catch {
                    const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                    error.status = 502;
                    error.code = 'INVALID_SERVER_RESPONSE';
                    error.requestId = httpResponse3.headers.get('x-request-id') || null;
                    throw error;
                }
                if (!httpResponse3.ok) {
                    const error = new Error(responseData3.message || 'La solicitud no pudo completarse.');
                    error.status = httpResponse3.status;
                    error.code = responseData3.code;
                    error.requestId = responseData3.requestId || httpResponse3.headers.get('x-request-id') || null;
                    error.upstreamRequestId = responseData3.upstreamRequestId || null;
                    throw error;
                }
                const selected = responseData3;
                if (generation !== this.sequence || !this.detail.open || id !== this.selectedAlert._id) return;
                const current = selected.data.rows.find(row => row._id === id);
                if (current && (current.state !== this.selectedAlert.state || current.readByMe !== this.selectedAlert.readByMe || current.withdrawalStatus !== this.selectedAlert.withdrawalStatus || current.currentEvaluation !== this.selectedAlert.currentEvaluation)) {
                    const scroll = this.detail.scrollTop;
                    this.detail.lastElementChild.replaceWith(this.alertCard(current));
                    this.detail.scrollTop = scroll;
                    this.selectedAlert = current;
                }
            }
            if (this.visibleList !== JSON.stringify(result.data)) {
                this.output.replaceChildren(list);
                this.visibleList = JSON.stringify(result.data);
            }
        } catch (error) {
            if (generation === this.sequence) this.tab.textContent = "Notificaciones · " + error.message;
        }
    };
    /** Confirma una sola vez una acción guardada, sin recargar el documento. */
    confirmSaved(message) {
        if (this.detail?.open) {
            openReportDialog(this.panel, "Cambio guardado", element("p", "risk-detail__text", message));
            return;
        }
        if (!this.feedback) this.feedback = new Modal();
        this.feedback.open(message, "Cambio guardado");
    }

    /** Formatea centavos de la evaluación sin transformar monedas ni inventar importes ausentes. */
    amount = cents => cents === null || cents === undefined ? "No informado" : `${(cents / 100).toLocaleString("es-MX", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    })}`;

    /** Añade el acuse de lectura y devuelve el nodo para mensajes del operador. */
    appendReadButton(card, alert) {
        const message = element("p", "risk-notice__feedback");
        message.setAttribute("role", "status");
        if (!alert.readByMe) {
            const read = element("button", "button button--secondary", "Marcar como leída");
            read.disabled = this.pendingReads.has(alert._id);
            read.addEventListener("click", async () => {
                if (this.pendingReads.has(alert._id)) return;
                this.pendingReads.add(alert._id);
                read.disabled = true;
                try {
                    const httpResponse4 = await fetch(API_URL + `/api/risk/alerts/${alert._id}/acknowledge`, {
                        method: 'PATCH',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                        },
                        body: JSON.stringify({}),
                        signal: AbortSignal.timeout(20000)
                    });
                    let responseData4;
                    try {
                        responseData4 = await httpResponse4.json();
                        if (!responseData4 || typeof responseData4 !== 'object' || Array.isArray(responseData4) || httpResponse4.ok && responseData4.success !== true) {
                            throw new Error('Contrato no válido');
                        }
                    } catch {
                        const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                        error.status = 502;
                        error.code = 'INVALID_SERVER_RESPONSE';
                        error.requestId = httpResponse4.headers.get('x-request-id') || null;
                        throw error;
                    }
                    if (!httpResponse4.ok) {
                        const error = new Error(responseData4.message || 'La solicitud no pudo completarse.');
                        error.status = httpResponse4.status;
                        error.code = responseData4.code;
                        error.requestId = responseData4.requestId || httpResponse4.headers.get('x-request-id') || null;
                        error.upstreamRequestId = responseData4.upstreamRequestId || null;
                        throw error;
                    }
                    await this.load();
                    this.confirmSaved("Aviso marcado como leído. No cambia la autorización de una cuenta.");
                } catch (error) {
                    message.textContent = error.message;
                    read.disabled = false;
                } finally {
                    this.pendingReads.delete(alert._id);
                }
            });
            card.append(read);
        }
        return message;
    }

    /** Muestra el acuse individual persistido por la API. */
    appendReads(card, alert) {
        if (alert.reads?.length) for (const read of alert.reads) {
            card.append(element("p", "risk-detail__note", "Leída por " + read.username + " (" + read.userId + ")" + " · " + formatDate(read.readAt)));
        }
    }

    /** Explica por qué se notificó, qué datos se usaron y qué puede hacer el operador con esta sesión. */
    alertCard = alert => {
        const evaluation = alert.evaluation || {};
        const isDeposit = alert.operationType === "deposit";
        const metrics = evaluation.metrics || {};
        const currentState = {
            approved: "Autorizado",
            paid: "Pagado",
            pending: "Pendiente",
            review: "En revisión",
            rejected: "Rechazado",
            failed: "Fallido",
            canceled: "Cancelado",
            returned: "Devuelto"
        };
        const noticeState = alert.state === "resolved" ? "Atendida" : alert.readByMe ? "Leída" : "Nueva";
        const card = element("article", "risk-detail");
        const customer = alert.customerName || "Nombre no informado";
        const username = alert.websiteUsernameId || "Usuario no informado";
        const evaluatedAt = formatDate(evaluation.evaluatedAt || alert.createdAt);
        if (["identity", "registration"].includes(alert.operationType)) {
            const labels = { withdrawal_identity_review: "Identidad del retiro · revisión", pld_identity_review: "Identidad en revisión", pld_identity_failed: "Identidad rechazada", pld_identity_unavailable: "Verificación no confirmada", pld_shared_identity: "Identidad coincidente" };
            const isRegistration = alert.operationType === "registration";
            card.append(element("h4", "risk-detail__title", isRegistration ? "Señales de registro coincidentes" : labels[alert.noticeType] || "Identidad PLD"),
                element("p", "risk-detail__text", isRegistration ? "Usuario " + username + " · Registro de perfil" : "Usuario " + username + " · Sesión " + (alert.sessionId || "sin referencia")),
                element("p", "risk-detail__meta", evaluatedAt), element("p", "risk-detail__note", evaluation.customerMessage || (isRegistration ? "Revisa las coincidencias registradas." : "Consulta el reporte PLD.")));
            if (alert.operationType === "registration") for (const rule of evaluation.rules || []) card.append(element("p", "risk-detail__text", rule.label + ": " + rule.explanation));
            if (isRegistration) card.append(element("p", "risk-detail__note", "La IP, el identificador de dispositivo y la MAC declarada son señales opcionales distintas. Las coincidencias no prueban fraude ni crean una sesión de retiro."));
            if (alert.relatedProfiles?.length) card.append(element("p", "risk-detail__text", "Perfiles relacionados: " + alert.relatedProfiles.join(", ")));
            this.appendReads(card, alert);
            const message = this.appendReadButton(card, alert); card.append(message);
            if (alert.resolution) card.append(element("p", "risk-detail__text", "Atendida: " + alert.resolution));
            if (this.canDecide && alert.state !== "resolved") {
                const reason = element("textarea"); reason.placeholder = "Motivo de atención (10 a 500 caracteres)"; reason.maxLength = 500;
                const attend = element("button", "button button--secondary", "Marcar atendida"); attend.type = "button";
                attend.onclick = async () => {
                    if (reason.value.trim().length < 10) { message.textContent = "Explica la atención en al menos 10 caracteres."; return; }
                    attend.disabled = true;
                    try {
                        const response = await fetch(API_URL + "/api/risk/alerts/" + encodeURIComponent(alert._id) + "/attend", {
                            method: "PATCH", headers: { Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || ""), "Content-Type": "application/json" }, body: JSON.stringify({ reason: reason.value.trim() }) });
                        const result = await response.json(); if (!response.ok || !result.success) throw new Error(result.message || "No se pudo atender.");
                        message.textContent = "Aviso atendido. No se modificó el resultado de identidad ni se aprobó un retiro."; reason.disabled = true; await this.load();
                    } catch (error) { message.textContent = error.message; attend.disabled = false; }
                };
                card.append(reason, attend);
            }
            return card;
        }
        if (alert.noticeType === "first_deposit") {
            card.append(element("h4", "risk-detail__title", "Primer depósito · " + customer), element("p", "risk-detail__text", "Usuario " + username + " · Depósito " + (alert.relatedDepositId || "sin referencia")), element("p", "risk-detail__meta", evaluatedAt));
            if (evaluation.customerMessage) {
                card.append(element("p", "risk-detail__note", evaluation.customerMessage));
            }
            this.appendReads(card, alert);
            card.append(this.appendReadButton(card, alert));
            return card;
        }
        const actions = {
            allow: "Continuar",
            notify: "Avisar y continuar",
            review: "Retener para revisión",
            reject: "Rechazar sesión"
        };
        card.append(element("h4", "risk-detail__title", customer + " · usuario " + username), element("p", "risk-detail__score", formatScore(evaluation.score)));
        card.append(element("p", "risk-detail__text", isDeposit ? `Depósito ${alert.relatedDepositId || "sin referencia"} · aviso ${noticeState}` : `Sesión ${alert.sessionId || "sin referencia"} · estado ${currentState[alert.withdrawalStatus] || "Sin estado"} · aviso ${noticeState}`));
        const action = actions[evaluation.action] || "Sin acción informada";
        const policy = evaluation.policyVersion == null ? "" : " · Política " + evaluation.policyVersion;
        const range = evaluation.range;
        const rangeLabel = range ? "Rango " + range.minimum + " a " + range.maximum + " · " : "";
        card.append(element("p", "risk-detail__text", rangeLabel + action + policy));
        if (evaluation.evaluatedRules != null && evaluation.totalRules != null) {
            const coverage = evaluation.status === "complete" ? "completa" : "parcial";
            card.append(element("p", "risk-detail__note", `Cobertura ${coverage} · ${evaluation.evaluatedRules}/${evaluation.totalRules} reglas evaluadas.`));
        }
        if (metrics.unknownWithdrawals != null) {
            card.append(element("p", "risk-detail__text", "Retiros del historial sin monto: " + metrics.unknownWithdrawals));
        }
        card.append(element("p", "risk-detail__meta", "Evaluado: " + evaluatedAt));
        if (metrics.periodStart && metrics.periodEnd) {
            card.append(element("p", "risk-detail__meta", "Periodo: " + formatDate(metrics.periodStart) + " a " + formatDate(metrics.periodEnd)));
        }
        if (alert.evidenceSource) {
            card.append(element("p", "risk-detail__meta", "Origen: " + alert.evidenceSource));
        }
        const first = alert.isFirstDeposit === true ? "Sí" : alert.isFirstDeposit === false ? "No" : alert.depositContext === "no_related_deposit" ? "Sin depósito relacionado" : "Historial insuficiente";
        card.append(element("p", "risk-detail__text", `Primer depósito registrado: ${first}. Referencia: ${alert.relatedDepositId || "Sin depósito relacionado"}.`));
        if (alert.relatedProfiles?.length) card.append(element("p", "risk-detail__text", `Perfiles relacionados: ${alert.relatedProfiles.join(", ")}. Procedencia: ${alert.evidenceSource || metrics.rfcSource || "Consulta la evidencia"}.`));
        if (evaluation.customerMessage) card.append(element("p", "risk-detail__note", evaluation.customerMessage));
        if (metrics.depositSources) {
            card.append(element("p", "risk-detail__note", "Depósitos considerados: " + (metrics.depositSources.sandbox || 0) + " de demostración, " + (metrics.depositSources.merchant || 0) + " declarados por el comercio, " + (metrics.depositSources.provider || 0) + " con evidencia del proveedor."));
        }
        if (!isDeposit) {
            const totals = element("dl", "risk-detail__metrics");
            const values = [["Solicitado", this.amount(metrics.amountCents)], ["Depósitos registrados por el comercio", this.amount(metrics.depositCents)], ["Solicitudes pendientes", this.amount(metrics.pendingCents)], ["Aprobados por PerfectFlow", this.amount(metrics.approvedCents)], ["Pagos confirmados, cuando existe evidencia", this.amount(metrics.paidCents)], ["Exposición usada en la relación", this.amount(evaluation.exposureCents)], ["CLABEs revisadas", metrics.clabesCount ?? "No informado"], ["Máximo de usuarios por CLABE", metrics.sharedPlayers ?? "No informado"]];
            for (const [label, value] of values) {
                const metric = element("div", "risk-detail__metric");
                metric.append(element("dt", "risk-detail__label", label), element("dd", "risk-detail__value", value));
                totals.append(metric);
            }
            card.append(element("h4", "risk-detail__heading", "Información financiera"), totals);
            if (Number.isFinite(evaluation.ratio)) card.append(element("p", "risk-detail__text", "Relación retiros/depósitos: " + evaluation.ratio.toFixed(2) + " veces."));
        }
        card.append(element("h4", "risk-detail__heading", "Reglas evaluadas"));
        const list = element("ul", "risk-detail__rules");
        for (const rule of evaluation.rules || []) {
            const state = rule.state === "authorized" ? "Condición autorizada previamente" : rule.state === "not_evaluated" ? "Sin datos suficientes" : rule.state === "triggered" ? "Señal detectada" : rule.state === "disabled" ? "Regla desactivada" : rule.state === "clear" ? "Sin señal detectada" : "No evaluada";
            const item = element("li", "risk-detail__rule");
            item.append(element("strong", "risk-detail__rule-name", rule.label || rule.code || "Regla"));
            const points = Number.isFinite(rule.points) ? " · +" + rule.points + " puntos" : "";
            item.append(element("p", "risk-detail__meta", state + points));
            if (rule.explanation) {
                const explanation = String(rule.explanation).replace(/\s+\b(?:MXN|USD)\b/g, "");
                item.append(element("p", "risk-detail__text", explanation));
            }
            list.append(item);
        }
        if (evaluation.rules?.length) card.append(list);else card.append(element("p", "risk-detail__meta", "Sin detalle de reglas en esta evaluación."));
        if (!isDeposit && alert.currentEvaluation === false) card.append(element("p", "risk-detail__note", "Evidencia histórica: hay una evaluación más reciente. No resuelvas la sesión con este aviso."));
        this.appendReads(card, alert);
        if (alert.resolution) card.append(element("p", "risk-detail__text", `Resolución: ${alert.resolution}. Operador: ${alert.resolvedBy || "no informado"}.`));
        const message = this.appendReadButton(card, alert);
        if (isDeposit) {
            card.append(element("p", "risk-detail__note", "El depósito ya está registrado. Revisa la procedencia del dato y los perfiles relacionados. La acción configurada se evaluará al solicitar o autorizar un retiro; este aviso no cancela un depósito ni crea una sesión."), message);
            return card;
        }
        if (this.canDecide && alert.sessionId && ["pending", "review", "rejected"].includes(alert.withdrawalStatus)) {
            const refresh = element("button", "button button--secondary", "Actualizar evaluación del retiro");
            refresh.type = "button";
            refresh.onclick = async () => {
                refresh.disabled = true;
                try {
                    const response = await fetch(API_URL + `/api/risk/withdrawals/${encodeURIComponent(alert.sessionId)}/refresh`, {
                        method: "POST", headers: { Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || "") }, signal: AbortSignal.timeout(20000)
                    });
                    const result = await response.json();
                    if (!response.ok || result.success !== true) throw new Error(result.message || "No se pudo actualizar la evaluación.");
                    await this.load();
                    message.textContent = "Evaluación actualizada. Cierra este detalle y consulta el aviso vigente. No se ejecutó un pago ni una nueva consulta bancaria.";
                } catch (error) { message.textContent = error.message; refresh.disabled = false; }
            };
            card.append(refresh);
        }
        if (evaluation.action === "review") {
            card.append(element("p", "risk-detail__note", "Revisa identidad, titularidad, origen de fondos y explicación del comercio. Aprobar permite continuar con las comprobaciones bancarias; no confirma ni ejecuta un pago."));
            if (this.canDecide && alert.currentEvaluation && alert.withdrawalStatus === "review") {
                const form = element("form", "risk-form");
                const label = element("label", "risk-field", "Motivo de la decisión (10 a 500 caracteres)");
                const reason = element("textarea");
                reason.minLength = 10;
                reason.maxLength = 500;
                reason.required = true;
                label.append(reason);
                form.append(label);
                for (const choice of [["approved", "Permitir continuar"], ["rejected", "Rechazar sesión"]]) {
                    const button = element("button", "button button--secondary", choice[1]);
                    button.type = "submit";
                    button.value = choice[0];
                    form.append(button);
                }
                let saving = false;
                form.addEventListener("submit", async event => {
                    event.preventDefault();
                    if (saving || !form.reportValidity()) return;
                    saving = true;
                    const decision = event.submitter.value;
                    form.querySelectorAll("button").forEach(button => {
                        button.disabled = true;
                    });
                    try {
                        const httpResponse5 = await fetch(API_URL + `/api/risk/withdrawals/${encodeURIComponent(alert.sessionId)}/decision`, {
                            method: 'PATCH',
                            headers: {
                                'Content-Type': 'application/json',
                                Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                            },
                            body: JSON.stringify({
                                decision,
                                reason: reason.value.trim(),
                                fingerprint: alert.fingerprint
                            }),
                            signal: AbortSignal.timeout(20000)
                        });
                        let responseData5;
                        try {
                            responseData5 = await httpResponse5.json();
                            if (!responseData5 || typeof responseData5 !== 'object' || Array.isArray(responseData5) || httpResponse5.ok && responseData5.success !== true) {
                                throw new Error('Contrato no válido');
                            }
                        } catch {
                            const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                            error.status = 502;
                            error.code = 'INVALID_SERVER_RESPONSE';
                            error.requestId = httpResponse5.headers.get('x-request-id') || null;
                            throw error;
                        }
                        if (!httpResponse5.ok) {
                            const error = new Error(responseData5.message || 'La solicitud no pudo completarse.');
                            error.status = httpResponse5.status;
                            error.code = responseData5.code;
                            error.requestId = responseData5.requestId || httpResponse5.headers.get('x-request-id') || null;
                            error.upstreamRequestId = responseData5.upstreamRequestId || null;
                            throw error;
                        }
                        await this.load();
                        this.confirmSaved("Decisión registrada. PerfectFlow conservará las comprobaciones de identidad y cuenta pendientes.");
                    } catch (error) {
                        message.textContent = error.message;
                        form.querySelectorAll("button").forEach(button => {
                            button.disabled = false;
                        });
                    } finally {
                        saving = false;
                    }
                });
                card.append(form);
            } else card.append(element("p", "risk-detail__note", alert.review?.decision === "approved" ? `Revisión aprobada por ${alert.review.operator || "el comercio"}. Consulta el historial; no es necesario aprobar este aviso nuevamente.` : alert.review?.decision === "rejected" ? "Esta revisión ya fue rechazada. El aviso conserva su evidencia histórica." : !alert.currentEvaluation ? "Este aviso pertenece a una evaluación anterior. Consulta la evaluación vigente del retiro." : !this.canDecide ? "Tu rol puede consultar este aviso, pero no resolver revisiones." : `El retiro está en estado ${alert.withdrawalStatus || "desconocido"}; no hay una revisión pendiente en este aviso.`));
        } else if (actions[evaluation.action]) card.append(element("p", "risk-detail__note", evaluation.action === "reject" ? "Esta sesión quedó rechazada. Investiga las señales y corrige los datos o la política cuando corresponda; una nueva solicitud se evaluará de nuevo." : "La sesión puede continuar con sus validaciones. Revisa las señales y deja constancia de la atención al aviso."));
        card.append(message);
        return card;
    };
}
