import "../styles/index.css";
import Auth from "../components/Auth.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { DateInput } from "../components/DateInput.js";
import { Modal } from "../components/Modal.js";
import IndicatorCard from "../components/IndicatorCard.js";
import { element } from "../components/element.js";
import { openReportDialog } from "../components/ReportDialog.js";
import { formatField } from "../utils/ReportFields.js";
import "../styles/operations.css";
import "../styles/dashboard-3d.css";
import "../styles/dashboard-charts.css";
import { chart } from "../utils/ChartPresentation.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";
import { API_URL } from "../config.js";
import { getReportPeriodError } from "../utils/ReportDateRange.js";
import RiskNotificationsView from "../application/RiskNotificationsView.js";
import BankErrorNotificationsView from "../application/BankErrorNotificationsView.js";

const WITHDRAWAL_SERIES = [
    { field: "withdrawals", label: "Solicitados", style: "requested" },
    { field: "approvedWithdrawals", label: "Aprobados o pagados", style: "approved" },
];
const DAY_IN_MS = 86400000;
const chartNumber = new Intl.NumberFormat("es-MX");
const chartDate = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", timeZone: "UTC" });

/** Traza los conteos del backend por fecha de solicitud y permite consultar cada día. */
function RetirosPorFechaChart(daily, existing) {
    if (existing) {
        existing.update(daily);
        return existing;
    }
    const panel = element("section", "analytics-chart dashboard-trend");
    const header = element("header", "dashboard-trend__header");
    header.append(element("h3", "analytics-chart__title", "Retiros por fecha de solicitud"));
    const legend = element("ul", "dashboard-trend__legend");
    for (const series of WITHDRAWAL_SERIES) {
        const label = element("li", "", series.label);
        label.dataset.series = series.style;
        legend.append(label);
    }
    const empty = element("p", "analytics-chart__empty", "No hay datos de retiros para el período.");
    const content = element("div", "dashboard-trend__content");
    const axes = element("div", "dashboard-trend__axes");
    const scale = element("div", "dashboard-trend__scale");
    scale.setAttribute("aria-hidden", "true");
    const track = element("div", "dashboard-trend__track");
    const plot = element("div", "dashboard-trend__plot");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 1000 180");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    plot.append(svg);
    const marker = element("span", "dashboard-trend__marker");
    marker.setAttribute("aria-hidden", "true");
    const dots = element("div", "dashboard-trend__dots");
    dots.setAttribute("aria-hidden", "true");
    plot.append(dots, marker);
    const marks = WITHDRAWAL_SERIES.map(series => {
        const mark = element("span", "dashboard-trend__point");
        mark.dataset.series = series.style;
        mark.setAttribute("aria-hidden", "true");
        plot.append(mark);
        return mark;
    });
    const ticks = element("div", "dashboard-trend__dates");
    ticks.setAttribute("aria-hidden", "true");
    track.append(plot, ticks);
    axes.append(scale, track);

    const readout = element("div", "dashboard-trend__readout");
    const dateLabel = element("label", "dashboard-trend__day");
    const dateInput = element("select");
    dateInput.setAttribute("aria-label", "Día");
    dateLabel.append(dateInput);
    const details = element("div", "dashboard-trend__values");
    details.setAttribute("aria-live", "polite");
    readout.append(dateLabel, details);
    plot.append(readout);
    content.append(axes);
    header.append(legend);
    panel.append(header, empty, content);

    let rows = [];
    let selection;
    let maximum = 3;
    let duration = DAY_IN_MS;
    const x = day => rows.length === 1 ? 500 : 10 + (day - rows[0].day) / duration * 980;
    const y = value => 176 - value / maximum * 172;

    function selectDay(row) {
        if (selection === row) return;
        selection = row;
        dateInput.value = row.date;
        marker.style.left = `${x(row.day) / 10}%`;
        const points = WITHDRAWAL_SERIES.map(series => row[series.field]).filter(Number.isFinite);
        const lowest = points.length ? y(Math.min(...points)) : 90;
        const offset = x(row.day) > 650 ? "-" : "+";
        const inset = offset === "-" ? "calc(var(--tooltip-width) + 10px)" : "10px";
        readout.style.left = `clamp(0px, calc(${marker.style.left} ${offset} ${inset}), calc(100% - var(--tooltip-width)))`;
        readout.style.top = `clamp(3px, calc(${lowest / 180 * 100}% + 9px), calc(100% - 90px))`;
        WITHDRAWAL_SERIES.forEach((series, index) => {
            const value = row[series.field];
            const mark = marks[index];
            mark.hidden = !Number.isFinite(value);
            mark.style.left = marker.style.left;
            if (!mark.hidden) mark.style.top = `${y(value) / 180 * 100}%`;
        });
        details.replaceChildren(...WITHDRAWAL_SERIES.map(series => {
            const value = row[series.field];
            const item = element("span", "dashboard-trend__value");
            item.dataset.series = series.style;
            item.append(element("span", "", `${series.label}: `),
                element("strong", "", Number.isFinite(value) ? chartNumber.format(value) : "No disponible"));
            return item;
        }));
    }

    function selectOnPlot(event) {
        if (readout.contains(event.target)) return;
        const bounds = plot.getBoundingClientRect();
        if (!rows.length || !bounds.width) return;
        const position = (event.clientX - bounds.left) / bounds.width * 1000;
        const closest = rows.reduce((best, row) => Math.abs(x(row.day) - position) < Math.abs(x(best.day) - position) ? row : best);
        selectDay(closest);
    }
    plot.addEventListener("click", selectOnPlot);
    plot.addEventListener("pointermove", event => {
        if (event.pointerType === "mouse") selectOnPlot(event);
    });
    dateInput.addEventListener("change", () => {
        const row = rows.find(item => item.date === dateInput.value);
        if (row) selectDay(row);
    });

    panel.update = data => {
        const previousDate = selection?.date;
        selection = undefined;
        rows = data.map(row => ({ ...row, day: Date.parse(row.date + "T00:00:00Z") }))
            .filter(row => Number.isFinite(row.day))
            .sort((a, b) => a.day - b.day);
        const values = rows.flatMap(row => WITHDRAWAL_SERIES.map(series => row[series.field])).filter(Number.isFinite);
        legend.hidden = content.hidden = values.length === 0;
        empty.hidden = values.length !== 0;
        if (values.length === 0) return;

        duration = Math.max(DAY_IN_MS, rows.at(-1).day - rows[0].day);
        const step = Math.max(1, Math.ceil(Math.max(...values) / 3));
        maximum = step * 3;
        scale.replaceChildren(...[3, 2, 1, 0].map(level => element("span", "", chartNumber.format(level * step))));
        const axisDays = Math.round((rows.at(-1).day - rows[0].day) / DAY_IN_MS);
        const tickCount = Math.min(6, axisDays);
        const tickDays = tickCount ? Array.from({ length: tickCount + 1 }, (_, index) => Math.round(axisDays * index / tickCount)) : [0];
        ticks.replaceChildren(...tickDays.map((offset, index) => {
            const tick = element("span", "dashboard-trend__tick", chartDate.format(rows[0].day + offset * DAY_IN_MS));
            if (tickCount > 3 && index % 2 === 1 && index < tickCount) tick.dataset.compact = "hidden";
            tick.style.left = `${x(rows[0].day + offset * DAY_IN_MS) / 10}%`;
            return tick;
        }));

        const gridLines = document.createElementNS("http://www.w3.org/2000/svg", "path");
        gridLines.setAttribute("class", "dashboard-trend__gridlines");
        gridLines.setAttribute("d", [3, 2, 1, 0].map(level => `M0 ${y(level * step)} H1000`).join(" "));
        const axisLines = document.createElementNS("http://www.w3.org/2000/svg", "path");
        axisLines.setAttribute("class", "dashboard-trend__axis-lines");
        axisLines.setAttribute("d", `M0 4 V176 H1000`);
        const dayDots = [];
        svg.replaceChildren(gridLines, axisLines, ...WITHDRAWAL_SERIES.map(series => {
            const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
            path.setAttribute("data-series", series.style);
            let lastDay;
            let trace = "";
            for (const row of rows) {
                const value = row[series.field];
                if (!Number.isFinite(value)) continue;
                const point = `${x(row.day)} ${y(value)}`;
                const dot = element("span", "dashboard-trend__dot");
                dot.dataset.series = series.style;
                dot.style.left = `${x(row.day) / 10}%`;
                dot.style.top = `${y(value) / 180 * 100}%`;
                dayDots.push(dot);
                trace += row.day - lastDay === DAY_IN_MS ? `L ${point} ` : `M ${point} h .01 `;
                lastDay = row.day;
            }
            path.setAttribute("d", trace);
            return path;
        }));
        dots.replaceChildren(...dayDots);

        dateInput.replaceChildren(...rows.map(row => {
            const option = element("option", "", chartDate.format(row.day));
            option.value = row.date;
            return option;
        }));
        selectDay(rows.find(row => row.date === previousDate) || rows.at(-1));
    };
    panel.update(daily);
    return panel;
}

function ResultadosVerificacionesChart(totals, existing) {
    const values = [
        { label: "Verificadas", total: totals.verified },
        { label: "En revisión", total: totals.reviews },
        { label: "Rechazadas", total: totals.rejected },
    ];
    if (existing) {
        existing.update(values);
        return existing;
    }
    const panel = chart("Resultados de verificaciones", values);
    panel.classList.add("dashboard-verifications");
    return panel;
}

function EventosComercialesChart(totals, existing) {
    const values = [
        { label: "Facturables", total: totals.billableEvents },
        { label: "Facturados", total: totals.billedEvents },
    ];
    if (existing) {
        existing.update(values);
        return existing;
    }
    const panel = chart("Eventos comerciales", values);
    panel.classList.add("dashboard-commercial");
    return panel;
}

class DashboardRiskAlerts {
    constructor() {
        this.status = document.querySelector("#dashboardRiskStatus");
        this.items = document.querySelector("#dashboardRiskItems");
        this.previous = "";
    }

    render(container) {
        this.reset();
        container.hidden = false;
    }

    reset() {
        this.previous = "";
        this.items.replaceChildren();
        this.setStatus("Consultando alertas…");
    }

    setStatus(message) {
        if (this.status.textContent !== message) this.status.textContent = message;
    }

    update(rows, total) {
        const alerts = rows.slice(0, 2).map(alert => {
            const rules = (alert.evaluation?.rules || []).filter(rule => rule.state === "triggered");
            const action = alert.evaluation?.action;
            const titles = rules.map(rule => rule.label || rule.name).filter(Boolean);
            const reasons = rules.map(rule => rule.explanation).filter(Boolean);
            const operation = alert.noticeType === "withdrawal_identity_review" ? "Identidad en retiro" : alert.operationType === "identity" ? "Identidad PLD" : alert.operationType === "registration" ? "Registro de usuario" : alert.operationType === "deposit" ? "Depósito" : "Retiro";
            const title = titles.join(" · ") || (alert.noticeType === "first_deposit" ? "Primer depósito" : operation);
            const reason = reasons.join(" · ") || alert.message || alert.evaluation?.customerMessage || "Motivo no informado.";
            const status = alert.state === "resolved" ? "Atendida" : ["review", "reject"].includes(action)
                ? formatField(action, "status") : alert.riskLevel || "Sin nivel informado";
            const tone = alert.state === "resolved" ? "resolved" : action;
            return { title, reason, status, tone };
        });
        const next = JSON.stringify(alerts);
        if (next !== this.previous) {
            this.items.replaceChildren(...alerts.map(alert => this.renderAlert(alert)));
            this.previous = next;
        }
        const count = new Intl.NumberFormat("es-MX");
        this.setStatus(alerts.length
            ? `Mostrando ${count.format(alerts.length)} de ${count.format(total)}`
            : "Sin alertas para el período.");
    }

    renderAlert({ title, reason, status, tone }) {
        const item = element("li", "dashboard-risk__item");
        const badge = element("span", "dashboard-risk__badge", status);
        if (tone) badge.dataset.tone = tone;
        const description = element("p", "dashboard-risk__reason");
        description.append(element("strong", "", "Motivo: "), document.createTextNode(reason));
        item.append(badge, element("h3", "dashboard-risk__subject", title), description);
        return item;
    }

    showError() {
        this.setStatus(this.items.childElementCount
            ? "Sin actualizar. Se muestra el último resultado."
            : "No se pudieron consultar las alertas.");
    }
}

/** Monitor de datos reales de esta pantalla, con puntos accesibles y consultas seriales. */
function createDashboardMonitor({ dates = {}, onError = () => {}, riskAlerts } = {}) {
    const endpoint = "/api/risk/alerts";
    const technical = false;
    let filters = { ...dates };
    let events = [];
    let selectedId = null;
    let generation = 0;
    let loading = false;
    let stopped = false;
    let paused = false;
    let timer;
    let controller;
    let observer;
    let animationFrame;
    let previousFrame;
    let rotation = 0;
    let hovering = false;
    let focused = false;
    const motionPreference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let motionPaused = motionPreference?.matches === true;
    const points = new Map();
    const root = element("section", "live-monitor");
    const heading = element("header", "live-monitor__header");
    const status = element("p", "live-monitor__status", "Consultando datos…");
    status.setAttribute("role", "status");
    const pause = element("button", "live-monitor__pause", "Pausar actualizaciones");
    pause.type = "button";
    const retry = element("button", "live-monitor__pause", "Actualizar");
    retry.type = "button";
    const motion = element("button", "live-monitor__pause");
    motion.type = "button";
    motion.onclick = () => {
        motionPaused = !motionPaused;
        updateMotion();
    };
    heading.append(element("h2", "", "Alertas de tus clientes"), status, pause, retry, motion);
    const grid = element("div", "live-monitor__grid");
    const stage = element("div", "live-monitor__stage");
    const plot = element("div", "live-monitor__plot");
    plot.setAttribute("role", "group");
    plot.setAttribute("aria-label", "Eventos del período. Cada punto permite consultar su información.");
    const sphere = element("div", "live-monitor__sphere");
    sphere.setAttribute("aria-hidden", "true");
    for (let index = 0; index < 4; index++) {
        sphere.append(element("span", "live-monitor__orbit"));
    }
    plot.append(sphere);
    plot.onpointerenter = () => { hovering = true; updateMotion(); };
    plot.onpointerleave = () => { hovering = false; updateMotion(); };
    plot.onfocusin = () => { focused = true; updateMotion(); };
    plot.onfocusout = event => {
        focused = plot.contains(event.relatedTarget);
        updateMotion();
    };
    const empty = element("p", "live-monitor__empty", "Consultando eventos…");
    const count = element("p", "live-monitor__count", "Esperando respuesta");
    stage.append(plot, empty, count);
    const detail = element("article", "live-monitor__detail");
    detail.setAttribute("aria-label", "Información del evento seleccionado");
    const inbox = element("section", "live-monitor__alerts");
    grid.append(stage, detail);
    root.append(heading, grid, element("p", "live-monitor__legend",
        "Cada punto representa un evento recibido. Pasa el cursor, toca un punto o usa Tab y Enter para consultar su detalle. La posición es ilustrativa; no representa un puntaje."), inbox);

    function eventId(event) {
        return String(event.eventId || event._id || event.id || JSON.stringify([event.requestId, event.createdAt, event.occurredAt, event.websiteUsernameId, event.code]));
    }

    function eventTitle(event) {
        const rules = (event.evaluation?.rules || []).filter(rule => rule.state === "triggered");
        return technical ? event.code || "Error registrado" : rules.map(rule => rule.label).join(" · ") || event.message || "Alerta del cliente";
    }

    function eventDate(event) {
        const value = event.occurredAt || event.createdAt;
        const date = new Date(value);
        return value && Number.isFinite(date.getTime()) ? date.toLocaleString("es-MX", { timeZone: "America/Mexico_City" }) : "Fecha no informada";
    }

    function showEvent(event) {
        selectedId = eventId(event);
        for (const [id, point] of points) point.node.setAttribute("aria-pressed", String(id === selectedId));
        const title = element("h3", "", eventTitle(event));
        const date = element("p", "live-monitor__meta", eventDate(event));
        const customer = element("p", "", `Comercio ${event.clientId || "Sin informar"} · Cliente ${event.websiteUsernameId || "Sin informar"}`);
        const message = element("p", "", event.message || event.evaluation?.customerMessage || "Consulta el detalle para ver la evidencia disponible.");
        const action = event.evaluation?.action || event.status;
        const outcome = element("p", "live-monitor__badge", formatField(action, "status"));
        const button = element("button", "live-monitor__pause", "Ver detalle completo");
        button.type = "button";
        button.onclick = () => openEvent(event);
        detail.replaceChildren(element("span", "live-monitor__eyebrow", technical ? "INCIDENTE TÉCNICO" : "ALERTA DEL CLIENTE"), title, date, customer, outcome, message);
        const score = event.evaluation?.score;
        if (Number.isFinite(score)) detail.append(element("p", "live-monitor__score", `Puntaje recibido: ${score}/100`));
        if (event.httpStatus != null) detail.append(element("p", "live-monitor__meta", `Respuesta HTTP: ${event.httpStatus}`));
        detail.append(button);
    }

    function openEvent(event) {
        showEvent(event);
        const content = element("section", "dashboard-event-detail");
        content.append(element("p", "", `Comercio ${event.clientId || "Sin informar"} · Cliente ${event.websiteUsernameId || "Sin informar"}`), element("p", "", event.message || eventTitle(event)), element("p", "", eventDate(event)));
        if (event.process) content.append(element("p", "", "Proceso: " + event.process));
        if (event.httpStatus != null) content.append(element("p", "", "Respuesta HTTP: " + event.httpStatus));
        for (const rule of event.evaluation?.rules || []) {
            if (rule.state === "triggered") content.append(element("p", "", `${rule.label}: ${rule.explanation || "Sin explicación publicada"}`));
        }
        const raw = element("details");
        raw.append(element("summary", "", "Datos técnicos recibidos"), element("pre", "operations-json", JSON.stringify(event, null, 2)));
        content.append(raw);
        openReportDialog(root, eventTitle(event), content);
    }

    function renderPoints(rows, total) {
        const activeIds = new Set();
        rows.forEach((event, index) => {
            const id = eventId(event);
            activeIds.add(id);
            let point = points.get(id);
            if (!point) {
                const node = element("button", "live-monitor__point");
                node.type = "button";
                point = { node, event };
                node.onpointerenter = () => showEvent(point.event);
                node.onfocus = () => showEvent(point.event);
                node.onclick = () => openEvent(point.event);
                points.set(id, point);
                plot.append(node);
            }
            point.event = event;
            // Distribución sobre una esfera; la profundidad solo controla la presentación.
            const vertical = 1 - 2 * (index + .5) / rows.length;
            const radius = Math.sqrt(1 - vertical * vertical);
            const angle = index * 2.399963;
            point.position = { x: Math.cos(angle) * radius, y: vertical, z: Math.sin(angle) * radius };
            point.node.dataset.kind = technical || ["review", "reject"].includes(event.evaluation?.action) ? "attention" : "notice";
            point.node.title = `${eventTitle(event)} · Cliente ${event.websiteUsernameId || "Sin informar"} · ${eventDate(event)}`;
            point.node.setAttribute("aria-label", point.node.title);
            point.node.setAttribute("aria-pressed", String(id === selectedId));
        });
        for (const [id, point] of points) if (!activeIds.has(id)) { point.node.remove(); points.delete(id); }
        projectPoints();
        updateMotion();
        empty.hidden = rows.length > 0;
        empty.textContent = "No hay eventos para los filtros seleccionados.";
        count.textContent = `${rows.length} puntos visibles · ${Number(total).toLocaleString("es-MX")} registros en la consulta`;
        const selected = rows.find(event => eventId(event) === selectedId) || rows[0];
        if (selected) showEvent(selected);
        else detail.replaceChildren(element("h3", "", "Información del evento"), element("p", "", "Cuando existan eventos, selecciona un punto para consultar su fecha, cliente y explicación."));
    }

    /** Proyecta coordenadas 3D y conserva los botones orientados hacia quien los consulta. */
    function projectPoints() {
        const cosine = Math.cos(rotation);
        const sine = Math.sin(rotation);
        for (const point of points.values()) {
            const position = point.position;
            const x = position.x * cosine + position.z * sine;
            const depth = position.z * cosine - position.x * sine;
            const y = position.y * .97 - depth * .24;
            const z = position.y * .24 + depth * .97;
            const perspective = 3 / (3 - z);
            point.node.style.left = `${50 + x * perspective * 33}%`;
            point.node.style.top = `${50 + y * perspective * 33}%`;
            point.node.style.setProperty("--point-scale", String(.85 + (z + 1) * .2));
            point.node.style.opacity = String(.5 + (z + 1) * .25);
            point.node.style.zIndex = String(Math.round((z + 1) * 100) + 1);
        }
    }

    /** La rotación se detiene al consultar un punto, pausar, ocultar la pestaña o salir. */
    function animate(time) {
        if (previousFrame !== undefined) rotation += Math.min(time - previousFrame, 64) * Math.PI / 24000;
        previousFrame = time;
        projectPoints();
        animationFrame = window.requestAnimationFrame(animate);
    }

    function updateMotion() {
        if (animationFrame !== undefined) window.cancelAnimationFrame(animationFrame);
        animationFrame = undefined;
        previousFrame = undefined;
        const stationary = motionPaused || paused || hovering || focused || document.hidden || stopped || points.size === 0;
        root.dataset.motionPaused = String(stationary);
        motion.textContent = motionPaused ? "Activar movimiento" : "Pausar movimiento";
        motion.setAttribute("aria-pressed", String(!motionPaused));
        if (!stationary && points.size > 0 && root.isConnected && typeof window.requestAnimationFrame === "function") {
            animationFrame = window.requestAnimationFrame(animate);
        }
    }

    function changeMotionPreference(event) {
        motionPaused = event.matches;
        updateMotion();
    }

    function isVisibleEvent(event) {
        if (!technical) return Boolean(event && typeof event === "object");
        const httpStatus = Number(event?.httpStatus);
        return event?.severity === "error" || httpStatus >= 400 || ["error", "failed", "failure", "timeout"].includes(event?.status) || event?.success === false;
    }

    async function refresh() {
        if (stopped || paused || loading || !root.isConnected) return;
        clearTimeout(timer);
        loading = true;
        retry.disabled = true;
        const requestedGeneration = generation;
        const request = new AbortController();
        controller = request;
        const timeout = setTimeout(() => request.abort(), 20000);
        try {
            const response = await fetch(`${API_URL}${endpoint}?${new URLSearchParams(filters)}`, {
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` }, signal: controller.signal, cache: "no-store"
            });
            const result = await response.json();
            if (stopped || paused || requestedGeneration !== generation) return;
            if (!response.ok) {
                if ([401, 403].includes(response.status)) {
                    riskAlerts.reset();
                    riskAlerts.showError();
                    destroy();
                    onError({ status: response.status, message: result.message });
                }
                throw new Error(result.message || "No pudimos actualizar los eventos.");
            }
            if (result.success !== true || !Array.isArray(result.data?.rows)) throw new Error("El servidor no devolvió un listado válido.");
            const unique = new Map(result.data.rows.filter(isVisibleEvent).map(event => [eventId(event), event]));
            events = [...unique.values()];
            root.dataset.stale = "false";
            status.textContent = "Actualizado · " + new Date().toLocaleTimeString("es-MX");
            const total = result.data.total ?? events.length;
            renderPoints(events, total);
            riskAlerts.update(events, total);
            if (monitor.refreshInbox) await monitor.refreshInbox();
        } catch (error) {
            if (stopped || paused || requestedGeneration !== generation) return;
            root.dataset.stale = "true";
            status.textContent = "Sin actualizar · " + error.message + (events.length ? " Se conserva el último resultado." : "");
            if (!events.length) empty.textContent = "No se pudo consultar. Pulsa Actualizar para volver a intentarlo.";
            riskAlerts.showError();
        } finally {
            clearTimeout(timeout);
            loading = false;
            retry.disabled = false;
            if (!stopped && !paused) timer = setTimeout(refresh, requestedGeneration === generation ? 5000 : 0);
        }
    }

    function setDates(next) {
        filters = { ...next };
        generation++;
        clearTimeout(timer);
        controller?.abort();
        events = [];
        selectedId = null;
        paused = false;
        pause.textContent = "Pausar actualizaciones";
        renderPoints([], 0);
        riskAlerts.reset();
        empty.textContent = "Consultando los eventos del período…";
        count.textContent = "Esperando respuesta del servidor";
        status.textContent = "Consultando los filtros seleccionados…";
        void refresh();
    }

    function destroy() {
        stopped = true;
        updateMotion();
        controller?.abort();
        clearTimeout(timer);
        observer?.disconnect();
        window.removeEventListener("pagehide", destroy);
        window.removeEventListener("perfectflow:logout", destroy);
        document.removeEventListener("visibilitychange", updateMotion);
        motionPreference?.removeEventListener?.("change", changeMotionPreference);
    }

    function render(container) {
        container.append(root);
        observer = new MutationObserver(() => { if (!root.isConnected) destroy(); });
        observer.observe(document.body, { childList: true, subtree: true });
        window.addEventListener("pagehide", destroy);
        window.addEventListener("perfectflow:logout", destroy);
        document.addEventListener("visibilitychange", updateMotion);
        motionPreference?.addEventListener?.("change", changeMotionPreference);
        updateMotion();
        void refresh();
    }

    pause.onclick = () => {
        paused = !paused;
        updateMotion();
        pause.textContent = paused ? "Reanudar actualizaciones" : "Pausar actualizaciones";
        if (paused) { clearTimeout(timer); status.textContent = "Actualizaciones en pausa"; }
        else void refresh();
    };
    retry.onclick = () => {
        paused = false;
        pause.textContent = "Pausar actualizaciones";
        updateMotion();
        void refresh();
    };
    const monitor = { render, setDates, destroy, alerts: inbox, refreshInbox: null };
    return monitor;
}


const auth = new Auth();
const dashboardAlertModal = new Modal();
const titleContainer = document.querySelector("#dashboardTitle");
const inputsContainer = document.querySelector("#dashboardInputs");
const searchForm = document.querySelector("#dashboardFilters");
const searchButton = document.querySelector("#dashboardSearch");
const chartsContainer = document.querySelector("#dashboardCharts");
const alertsContainer = document.querySelector("#dashboardAlerts");
const statusText = document.querySelector("#dashboardStatus");
const initial = new URLSearchParams(window.location.search);
let riskChart;
let currentUser;
let isLoading = false;
let dashboardCharts;

new Title({ text: "Resumen general", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Indicadores operativos y alertas de riesgo del período autorizado.", className: "report__subtitle" }).render(titleContainer);

const startDateClass = new DateInput({ id: "startDate", labelTextContent: "Fecha inicial" });
startDateClass.render(inputsContainer);
startDateClass.update(initial.get("startDate"));

const endDateClass = new DateInput({ id: "endDate", labelTextContent: "Fecha final" });
endDateClass.render(inputsContainer);
endDateClass.update(initial.get("endDate") || mexicoDates.dayKey(new Date()));

const depositsCard = new IndicatorCard("Depósitos", "↓", "blue");
depositsCard.render(document.querySelector("#depositsCard"));
const verifiedCard = new IndicatorCard("Cuentas verificadas", "✓", "green");
verifiedCard.render(document.querySelector("#verifiedCard"));
const withdrawalsCard = new IndicatorCard("Retiros", "→", "cyan");
withdrawalsCard.render(document.querySelector("#withdrawalsCard"));
const approvedWithdrawalsCard = new IndicatorCard("Retiros aprobados", "✓", "green");
approvedWithdrawalsCard.render(document.querySelector("#approvedWithdrawalsCard"));
const reviewsCard = new IndicatorCard("En revisión", "!", "yellow");
reviewsCard.render(document.querySelector("#reviewsCard"));
const rejectedCard = new IndicatorCard("Rechazadas", "×", "red");
rejectedCard.render(document.querySelector("#rejectedCard"));
const billableEventsCard = new IndicatorCard("Eventos facturables", "$", "cyan");
billableEventsCard.render(document.querySelector("#billableEventsCard"));
const billedEventsCard = new IndicatorCard("Eventos facturados", "✓", "blue");
billedEventsCard.render(document.querySelector("#billedEventsCard"));

/** Cada indicador conserva el campo del backend que representa; un dato ausente nunca se convierte en cero. */
const renderDashboardIndicators = (totals, failed = false) => {
    depositsCard.update(totals.deposits, failed);
    verifiedCard.update(totals.verified, failed);
    withdrawalsCard.update(totals.withdrawals, failed);
    approvedWithdrawalsCard.update(totals.approvedWithdrawals, failed);
    reviewsCard.update(totals.reviews, failed);
    rejectedCard.update(totals.rejected, failed);
    billableEventsCard.update(totals.billableEvents, failed);
    billedEventsCard.update(totals.billedEvents, failed);
};

/** Actualiza las gráficas con los datos del período conservando sus paneles. */
const renderDashboardCharts = ({ daily, totals }) => {
    const next = [
        RetirosPorFechaChart(daily, dashboardCharts?.[0]),
        ResultadosVerificacionesChart(totals, dashboardCharts?.[1]),
        EventosComercialesChart(totals, dashboardCharts?.[2]),
    ];
    if (!dashboardCharts) {
        const summary = element("div", "dashboard-charts__summary");
        summary.append(next[1], next[2]);
        chartsContainer.append(next[0], summary);
    }
    dashboardCharts = next;
    chartsContainer.hidden = false;
};

const dashboardValidator = () => {
    const errors = [];
    if (!startDateClass.readDate()) errors.push("La fecha inicial es requerida.");
    if (!endDateClass.readDate()) errors.push("La fecha final es requerida.");
    if (startDateClass.readDate() && endDateClass.readDate()) {
        const error = getReportPeriodError({ startDate: startDateClass.readDate(), endDate: endDateClass.readDate() });
        if (error) errors.push(error);
    }
    return errors;
};

/** Reinicia el monitor con el mismo período de los indicadores y cancela el ciclo anterior. */
const renderRiskAlerts = (filters) => {
    if (riskChart) { riskChart.setDates(filters); return; }
    if (!["admin", "superadmin", "moderator", "auditor"].includes(currentUser.role)) return;
    const riskAlerts = new DashboardRiskAlerts();
    riskAlerts.render(document.querySelector("#dashboardRiskAlerts"));
    riskChart = createDashboardMonitor({ dates: filters, onError: auth.showError, riskAlerts });
    riskChart.render(alertsContainer);
    const notifications = new RiskNotificationsView({ canDecide: ["admin", "superadmin", "moderator"].includes(currentUser.role) });
    void notifications.render(riskChart.alerts);
    riskChart.refreshInbox = () => notifications.load();
    const bankIncidents = new BankErrorNotificationsView({ canAttend: ["admin", "superadmin", "moderator"].includes(currentUser.role) });
    void bankIncidents.render(alertsContainer);
};

/** Obtiene los indicadores; el error HTTP se muestra sin presentar ceros como resultados válidos. */
const fetchDashboard = async () => {
    if (isLoading) return;
    const errors = dashboardValidator();
    if (errors.length) { dashboardAlertModal.open(errors[0]); return; }
    const filters = { startDate: startDateClass.readDate(), endDate: endDateClass.readDate() };
    const params = new URLSearchParams(filters);
    isLoading = true;
    searchButton.disabled = true;
    statusText.textContent = "Consultando indicadores…";
    chartsContainer.hidden = true;
    renderRiskAlerts(filters);
    try {
        const response = await fetch(`${API_URL}/api/reports/dashboard?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (!response.ok) {
            renderDashboardIndicators({}, true);
            statusText.dataset.stale = "true";
            statusText.textContent = result.message || "No fue posible consultar los indicadores.";
            if (response.status === 401) auth.authentication.showLogin();
            dashboardAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true || !result.data?.totals || !Array.isArray(result.data.daily)) {
            throw new Error("La respuesta de indicadores no es válida.");
        }
        renderDashboardIndicators(result.data.totals);
        renderDashboardCharts(result.data);
        statusText.dataset.stale = "false";
        statusText.textContent = result.data?.commercialWarning || "Indicadores actualizados para el período seleccionado.";
    } catch (error) {
        renderDashboardIndicators({}, true);
        statusText.dataset.stale = "true";
        statusText.textContent = error.message;
        dashboardAlertModal.open(error.message);
    } finally {
        isLoading = false;
        searchButton.disabled = false;
    }
};

/** Consulta informativa del siguiente cierre; no provoca la ejecución de un cierre. */
const fetchNextBillingClosing = async () => {
    const closingText = document.querySelector("#nextBillingClosing");
    try {
        const response = await fetch(`${API_URL}/api/billing/account`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (!response.ok) { closingText.textContent = result.message || "Cierre no disponible."; return; }
        if (result.success !== true || !result.data) throw new Error("El cierre recibido no es válido.");
        const account = result.data;
        closingText.textContent = `Próximo cierre: ${account.nextClosingDate || "Sin fecha disponible"}. ${account.automaticClosingEnabled ? "Cierre automático activado." : "El cierre requiere gestión administrativa."}`;
    } catch (error) { closingText.textContent = error.message; }
};

/** La sesión y los permisos se comprueban antes de iniciar consultas o ciclos de actualización. */
auth.protectPage("dashboard", async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Resumen general";
    searchForm.addEventListener("submit", (event) => { event.preventDefault(); void fetchDashboard(); });
    void fetchNextBillingClosing();
    await fetchDashboard();
});
