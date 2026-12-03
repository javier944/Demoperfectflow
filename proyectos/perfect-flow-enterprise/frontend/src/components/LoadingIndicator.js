/** Indicador compartido de cargas HTTP y estados visibles; no bloquea la interfaz. */
export default class LoadingIndicator {
    constructor(browser) {
        this.browser = browser;
        this.document = browser.document;
        this.pending = 0;
        this.timer = null;
        this.networkReady = false;
        this.primary = null;
        this.selector = '[role="status"], [aria-live], .loading, .infoText, .scenario-lab__hint, .session-progress__status, .bank-session__status, [data-state="loading"], [data-pf-loading="true"], [aria-busy], button';
    }
    render() {
        this.element = this.document.createElement("div");
        this.element.className = "pf-network-loading";
        this.element.setAttribute("aria-hidden", "true");
        this.document.body.append(this.element);
        this.element.hidden = true;
        const request = this.browser.fetch.bind(this.browser);
        this.browser.fetch = (...args) => {
            this.begin();
            try { return Promise.resolve(request(...args)).finally(() => this.end()); }
            catch (error) { this.end(); throw error; }
        };
        if (this.browser.MutationObserver) {
            const observer = new this.browser.MutationObserver(changes => {
                for (const change of changes) {
                    this.updateStatus(change.target.nodeType === 1 ? change.target : change.target.parentElement);
                    for (const node of change.addedNodes || []) if (node.nodeType === 1) this.scan(node);
                }
                this.syncLoading();
            });
            observer.observe(this.document.body, { childList: true, characterData: true, attributes: true, attributeFilter: ["data-state", "aria-busy", "class", "hidden", "open", "aria-hidden", "data-pf-session", "data-pf-session-external", "data-profile-state"], subtree: true });
            this.scan(this.document.body);
        }
        this.syncLoading();
    }
    begin() {
        this.pending++;
        if (this.pending === 1) this.timer = this.browser.setTimeout(() => {
            this.timer = null;
            if (this.pending) {
                this.networkReady = true;
                this.syncLoading();
            }
        }, 140);
    }
    end() {
        this.pending = Math.max(0, this.pending - 1);
        if (this.pending) return;
        if (this.timer !== null) this.browser.clearTimeout(this.timer);
        this.timer = null;
        this.networkReady = false;
        this.syncLoading();
    }
    isVisible(node) {
        return node.isConnected && !node.closest('[hidden], dialog:not([open]), [aria-hidden="true"]') &&
            node.getClientRects().length > 0 && this.browser.getComputedStyle(node).visibility === "visible";
    }
    findPrimary(session) {
        const find = selector => Array.from(session.querySelectorAll(selector)).find(node => this.isVisible(node.matches('.pending .spinner') ? node.parentElement : node));
        return find('.session-progress[data-state="loading"], .session-progress--busy') ||
            find('.pf-loading-card') ||
            find('[data-pf-loading="true"]:not(.session-progress):not(.session-progress *):not(:has(.session-progress))') ||
            find('.pending .spinner, .profile-card__name[data-profile-state="pending"]');
    }
    syncLoading() {
        const sessions = Array.from(this.document.querySelectorAll?.('[data-pf-session]') || [])
            .filter(node => this.isVisible(node));
        const dialogs = sessions.filter(node => node.matches("dialog[open]"));
        const session = dialogs[dialogs.length - 1] || sessions[sessions.length - 1];
        const external = session && (session.getAttribute("data-pf-session-external") === "true" ||
            Array.from(session.querySelectorAll('iframe[data-pf-session-external="true"]')).some(frame => this.isVisible(frame)));
        const primary = session && !external ? this.findPrimary(session) : null;
        if (this.primary !== primary) {
            this.primary?.removeAttribute("data-pf-loading-primary");
            primary?.setAttribute("data-pf-loading-primary", "true");
            this.primary = primary;
        }
        if (session) this.document.body.setAttribute("data-pf-session-active", "true");
        else this.document.body.removeAttribute?.("data-pf-session-active");
        const show = this.networkReady && !primary && !external;
        const container = show && session ? session : this.document.body;
        if (this.element.parentElement !== undefined && this.element.parentElement !== container) container.append(this.element);
        if (this.element.hidden === show) this.element.hidden = !show;
    }
    updateStatus(node) {
        if (node?.closest?.(".session-progress")) {
            node.removeAttribute("data-pf-loading");
            return;
        }
        if (!node?.matches?.(this.selector)) return;
        const text = (node.textContent || "").trim();
        const state = node.getAttribute?.("data-state");
        const ariaBusy = node.getAttribute?.("aria-busy");
        const finished = ["ready", "empty", "error", "complete", "completed", "success", "idle", "loaded"].includes(state);
        const busy = !finished && ariaBusy !== "false" && (state === "loading" || ariaBusy === "true" ||
            /^(Consultando|Cargando|Preparando|Conectando|Procesando|Guardando|Comprobando|Enviando|Generando|Descargando|Actualizando|Validando|Iniciando|Verificando)\b/i.test(text));
        if (busy) node.setAttribute("data-pf-loading", "true");
        else node.removeAttribute("data-pf-loading");
    }
    scan(node) {
        this.updateStatus(node);
        for (const status of node.querySelectorAll?.(this.selector) || []) this.updateStatus(status);
    }
    static install(browser = typeof window === "undefined" ? null : window) {
        if (!browser?.document?.body?.append || typeof browser.fetch !== "function" || !browser.document.createElement) return;
        if (browser.__perfectFlowLoading) return browser.__perfectFlowLoading;
        const indicator = new LoadingIndicator(browser);
        browser.__perfectFlowLoading = indicator;
        indicator.render();
        return indicator;
    }
}
