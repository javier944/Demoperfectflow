const timeFormat = new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit", hour12: true });

/** Presenta etapas y permite actualizar la etapa activa sin reconstruir el diálogo. */
export default class SessionProgress {
    constructor({ steps, heading, vertical = false }) {
        this.steps = steps;
        this.heading = heading; this.vertical = vertical;
    }

    render(container) {
        const section = document.createElement("section");
        section.className = "session-progress" + (this.vertical ? " session-progress--vertical" : "");

        const heading = document.createElement("h3");
        heading.className = "session-progress__heading";
        heading.textContent = this.heading;

        this.status = document.createElement("p");
        this.status.className = "session-progress__status";
        this.status.setAttribute("role", "status");

        const list = document.createElement("ol");
        list.className = "session-progress__steps";
        this.rows = this.steps.map(step => {
            const row = document.createElement("li");
            const indicator = document.createElement("span");
            indicator.className = "session-progress__indicator";
            indicator.setAttribute("aria-hidden", "true");
            const detail = document.createElement("div");
            const label = document.createElement("span");
            label.className = "session-progress__label";
            label.textContent = step;
            const time = document.createElement("time");
            time.className = "session-progress__time";
            time.hidden = true;
            detail.append(label, time);
            row.append(indicator, detail);
            list.append(row);
            return { row, indicator, time };
        });

        section.append(heading, this.status, list);
        container.replaceChildren(section);
        this.element = section;
    }

    update(activeStep, message = this.steps[activeStep] || "", { showCurrent = true } = {}) {
        if (!this.element) return;
        const timestamp = new Date();
        for (const [index, { row, indicator, time }] of this.rows.entries()) {
            const done = index < activeStep;
            const current = showCurrent && index === activeStep;
            row.dataset.state = done ? "done" : current ? "current" : "pending";
            if (current) row.setAttribute("aria-current", "step");
            else row.removeAttribute("aria-current");
            indicator.textContent = done ? "\u2713" : "";
            if (!done && !current) time.removeAttribute("datetime");
            else if (!time.hasAttribute("datetime")) {
                time.dateTime = timestamp.toISOString();
                time.textContent = timeFormat.format(timestamp);
            }
            time.hidden = !done && !current;
        }
        this.status.textContent = message;
        this.status.hidden = !message;
    }

    reset() {
        this.update(-1);
    }

    setBusy(busy) {
        if (this.element) this.element.classList.toggle("session-progress--busy", busy);
    }
}
