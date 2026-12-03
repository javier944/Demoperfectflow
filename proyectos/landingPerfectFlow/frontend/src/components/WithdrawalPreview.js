import { SessionProgress } from "./SessionProgress.js";

const stages = [
    {
        label: "Solicitud recibida",
        title: "Abriendo la sesión de retiro",
        accountStatus: "Cuenta seleccionada",
        duration: 1600,
    },
    {
        label: "Validando información",
        title: "Validando la cuenta",
        accountStatus: "Validando cuenta",
        duration: 2300,
    },
    {
        label: "Procesando retiro",
        title: "Procesando el retiro",
        accountStatus: "Cuenta verificada",
        duration: 1850,
    },
    {
        label: "Enviado al banco",
        title: "Enviando el retiro al banco",
        accountStatus: "Envío en curso",
        duration: 1700,
    },
    {
        label: "Completado",
        title: "Retiro completado",
        accountStatus: "Cuenta aprobada",
        duration: 3900,
    },
];

/** Presenta las etapas de un retiro de ejemplo en la portada. */
export default class WithdrawalPreview {
    constructor() {
        this.progress = new SessionProgress(stages.map(stage => stage.label));
        this.stage = 0;
        this.timer = null;
        this.inView = true;
        this.motion = window.matchMedia("(prefers-reduced-motion: reduce)");
        this.paused = this.motion.matches;
    }

    render(container) {
        this.container = container;
        this.control = container.querySelector("[data-preview-control]");
        this.accountStatus = container.querySelector("[data-preview-account-status]");
        this.progress.render(container.querySelector("#sessionProgress"));
        container.querySelector('[role="status"]').setAttribute("aria-live", "off");
        this.control.hidden = false;
        this.control.addEventListener("click", () => this.setPaused(!this.paused));
        this.motion.addEventListener("change", (event) => this.setPaused(event.matches));
        document.addEventListener("visibilitychange", this.schedule);
        window.addEventListener("pagehide", this.stop);
        window.addEventListener("pageshow", this.schedule);

        if ("IntersectionObserver" in window) {
            const observer = new IntersectionObserver(([entry]) => {
                this.inView = entry.isIntersecting;
                this.schedule();
            });
            observer.observe(container);
        }

        this.update(this.paused ? stages.length - 1 : 0);
        this.setPaused(this.paused);
    }

    update(index) {
        this.stage = index;
        const stage = stages[index];
        const complete = index === stages.length - 1;
        this.container.dataset.previewState = complete ? "complete" : "working";
        this.progress.update({
            activeStep: index,
            title: stage.title,
            state: complete ? "complete" : "loading",
        });
        this.accountStatus.textContent = stage.accountStatus;
    }

    setPaused(paused) {
        this.paused = paused;
        this.control.textContent = paused ? "Reproducir" : "Pausar";
        this.container.dataset.previewPaused = String(paused);
        this.schedule();
    }

    stop = () => {
        window.clearTimeout(this.timer);
        this.timer = null;
    };

    schedule = () => {
        this.stop();
        if (this.paused || document.hidden || !this.inView) return;

        this.timer = window.setTimeout(() => {
            this.update((this.stage + 1) % stages.length);
            this.schedule();
        }, stages[this.stage].duration);
    };
}
