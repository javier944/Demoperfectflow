import { readFileSync } from "node:fs";
import path from "node:path";
import { moduleLoader } from "./module-loader.js";
export const flush = () => new Promise((resolve) => setImmediate(resolve));
export function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return {
        promise,
        resolve,
        reject,
    };
}
export const account = {
    beneficiaryName: "CLIENTE DE PRUEBA",
    clabe: "012345678901234567",
    rfc: "XAXX010101000",
};
export const session = (id) => ({
    sessionId: id,
    withdrawalUrl: `http://localhost:4000/withdrawal/${id}`,
});
export function environment(filename, options = {}) {
    const source = readFileSync(filename, "utf8");
    const calls = {
        opens: [],
        posts: [],
        gets: [],
        navigations: [],
        alerts: [],
        focus: 0,
        closed: 0,
        kyc: 0,
        active: 0,
        maxActive: 0,
    };
    const elements = new Map();
    const timers = new Map();
    const storage = options.storage || new Map();
    let sequence = 0;
    let currentResponse = {
        status: "pending",
        success: true,
        message: "Pendiente desde API",
    };
    let errorCount = options.getErrors || 0;
    const popups = [];
    function element(tag = "div") {
        return {
            tag,
            style: {},
            children: [],
            textContent: "",
            disabled: false,
            append(...children) {
                for (const _item of children) {
                    this.children.push(_item);
                }
            },
            replaceChildren(...children) {
                this.children = children;
            },
            setAttribute() {},
            insertAdjacentElement(position, child) {
                elements.set(child.id, child);
            },
            remove() {
                elements.delete(this.id);
            },
        };
    }
    const button = element("button");
    elements.set("withdrawalButton", button);
    function makePopup(url) {
        let href = url;
        const popup = {
            closed: false,
            navigated: url !== "about:blank",
            failNavigation: false,
            document: {
                title: "",
                body: element("body"),
                createElement: element,
            },
            location: {
                get href() {
                    if (options.crossOrigin && popup.navigated) throw new Error("SecurityError");
                    return href;
                },
                set href(url) {
                    if (popup.failNavigation) throw new Error("Navigation failed");
                    href = url;
                    popup.navigated = true;
                    calls.navigations.push(url);
                },
                replace(url) {
                    if (popup.failNavigation) throw new Error("Navigation failed");
                    href = url;
                    popup.navigated = true;
                    calls.navigations.push(url);
                },
            },
            focus() {
                calls.focus++;
                if (options.focusThrows) throw new Error("Focus denied");
            },
            close() {
                popup.closed = true;
                calls.closed++;
                this.onDismiss?.();
            },
        };
        popups.push(popup);
        return popup;
    }
    const window = {
        addEventListener(name, callback) { this[name] = callback; },
        screenX: 0,
        screenY: 0,
        outerWidth: 1400,
        outerHeight: 900,
        open(url, name) {
            calls.opens.push({
                url,
                name,
            });
            if (options.blocked) return null;
            return makePopup(url);
        },
        focus() {
            calls.mainFocused = true;
        },
        setTimeout(callback, delay) {
            const id = ++sequence;
            timers.set(id, {
                callback,
                delay,
                interval: false,
            });
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
        },
        setInterval(callback, delay) {
            const id = ++sequence;
            timers.set(id, {
                callback,
                delay,
                interval: true,
            });
            return id;
        },
        clearInterval(id) {
            timers.delete(id);
        },
        sessionStorage: {
            getItem(key) {
                if (options.storageBlocked) throw Error("Storage blocked");
                return storage.get(key) || null;
            },
            setItem(key, value) {
                if (options.storageBlocked) throw Error("Storage blocked");
                storage.set(key, value);
            },
            removeItem(key) {
                storage.delete(key);
            },
        },
    };
    const context = {
        crypto: globalThis.crypto,
        window,
        console: {
            error() {},
        },
        URL,
        Date,
        Math,
        CLIENT_API_URL: "http://localhost:3000",
        WEBSITE_USERNAME_ID: "test-customer",
        document: {
            querySelector(selector) {
                return elements.get(selector.replace(/^#/, "")) || null;
            },
            createElement: element,
        },
        getSafeExternalUrl(value) {
            try {
                const u = new URL(value);
                return ["http:", "https:"].includes(u.protocol) ? u.href : null;
            } catch {
                return null;
            }
        },
        async closePortalSession(kind, id) { (calls.revoked ||= []).push(id); },
        createWithdrawalSession(...args) {
            const request = { ...deferred(), args };
            calls.posts.push(request);
            return request.promise;
        },
        async getWithdrawalSession(id) {
            calls.gets.push(id);
            calls.active++;
            calls.maxActive = Math.max(calls.maxActive, calls.active);
            try {
                if (options.getSession) return await options.getSession(id, calls.gets.length);
                if (errorCount > 0) {
                    errorCount--;
                    throw new Error("Temporary network failure");
                }
                return currentResponse;
            } finally {
                calls.active--;
            }
        },
        getDemoKycStatus() {
            calls.kyc++;
            return (
                options.kycPromise ||
                Promise.resolve({
                    success: true,
                    alreadyVerified: true,
                })
            );
        },
        setOperationText() {},
        showAlert(...args) {
            calls.alerts.push(args);
        },
    };
    const project = path.basename(path.dirname(filename)) === "src"
        ? path.resolve(path.dirname(filename), "..")
        : path.dirname(filename);
    const Controller = moduleLoader(context)(
        path.join(project, "src/application/WithdrawalFlow.js"),
    ).default;
    const app = Object.assign({}, context, {
        api: context,
        createDialog(url, name) {
            const dialog = window.open(url, name);
            if (dialog) {
                dialog.url = url;
                dialog.status = element("div");
                dialog.showState = () => {};
                dialog.confirmResult = value => (calls.confirmations ||= []).push(value);
                dialog.navigate = (next) => {
                    dialog.location.replace(next);
                    dialog.url = next;
                };
            }
            return dialog;
        },
    });
    const controller = new Controller(app);
    controller.start();
    context.flow = {
        pagehide: () => window.pagehide(),
        open: controller.openWithdrawalFlow,
        getSession: () => controller.withdrawalSession,
        isUncertain: () => controller.withdrawalSessionUncertain,
        replaceSessionForTest: (session) => {
            controller.withdrawalSession = session;
            controller.watchWithdrawalSession(session.sessionId, controller.withdrawalPopup);
        },
    };
    return {
        source,
        calls,
        elements,
        timers,
        storage,
        popups,
        button,
        flow: context.flow,
        open: context.flow.open,
        get popup() {
            return popups.at(-1);
        },
        setResponse(response) {
            currentResponse = response;
        },
        async begin(id = "session-001") {
            const task = context.flow.open();
            await flush();
            calls.posts.at(-1)?.resolve(session(id));
            await task;
            await flush();
        },
        async tick() {
            const item = timers.entries().next().value;
            if (!item) return false;
            const [id, timer] = item;
            if (!timer.interval) timers.delete(id);
            await timer.callback();
            await flush();
            return true;
        },
    };
}
