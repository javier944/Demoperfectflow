const stepTime = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit", hour12: true });

/** Presenta las etapas de una sesión bancaria con el estado recibido de la pantalla. */
export class SessionProgress {
    constructor(steps) {
        this.container = document.createElement("section");
        this.container.className = "session-progress";
        this.container.setAttribute("aria-label", "Progreso de la sesión");

        const status = document.createElement("div");
        status.className = "session-progress__status";
        status.setAttribute("role", "status");
        status.setAttribute("aria-atomic", "true");
        this.title = document.createElement("h2");
        this.detail = document.createElement("p");
        status.append(this.title, this.detail);

        const list = document.createElement("ol");
        list.className = "session-progress__steps";
        list.setAttribute("role", "list");
        this.steps = steps.map((label) => {
            const item = document.createElement("li");
            const marker = document.createElement("span");
            marker.className = "session-progress__marker";
            marker.setAttribute("aria-hidden", "true");
            const description = document.createElement("span");
            description.className = "session-progress__step";
            description.textContent = label;
            const time = document.createElement("time");
            time.hidden = true;
            description.append(time);
            const state = document.createElement("span");
            state.className = "visually-hidden";
            item.append(marker, description, state);
            list.append(item);
            return { item, marker, state, time };
        });
        this.container.append(status, list);
    }

    render(container) {
        container.append(this.container);
    }

    update({ title, detail = "", activeStep, state = "ready" }) {
        const restarted = activeStep === 0 && this.activeStep > 0;
        this.activeStep = activeStep;
        this.container.dataset.state = state;
        if (this.title.textContent !== title) this.title.textContent = title;
        if (this.detail.textContent !== detail) this.detail.textContent = detail;
        this.detail.hidden = detail === "";
        this.steps.forEach((step, index) => {
            const completed = state === "complete" || index < activeStep;
            const current = !completed && index === activeStep;
            step.item.dataset.state = completed ? "complete" : current ? state : "upcoming";
            if (current) step.item.setAttribute("aria-current", "step");
            else step.item.removeAttribute("aria-current");
            const marker = completed ? "✓" : state === "error" && current ? "!" : "◷";
            if (step.marker.textContent !== marker) step.marker.textContent = marker;
            const description = completed ? " · completado" : "";
            if (step.state.textContent !== description) step.state.textContent = description;
            if (index === activeStep && (step.time.hidden || restarted)) {
                const reachedAt = new Date();
                step.time.dateTime = reachedAt.toISOString();
                step.time.textContent = stepTime.format(reachedAt);
                step.time.hidden = false;
            } else if (!completed && !current) {
                step.time.hidden = true;
            }
        });
    }
}
