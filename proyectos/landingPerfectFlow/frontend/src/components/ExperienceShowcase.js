/**
 * Escaparate visual interactivo y animado de la experiencia Perfect Flow.
 * Presenta en lenguaje comercial cómo vive el usuario final cada verificación.
 * Ciclo explícito: constructor -> render(container) -> update(scenarioId) -> destroy().
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const EXPERIENCE_SCENARIOS = [
    {
        id: "identidad",
        tabLabel: "Identidad y Biometría",
        badge: "Experiencia en segundos",
        title: "Confirmación real frente a la cámara, sin fricción",
        description:
            "Tu cliente presenta su identificación oficial y realiza una validación facial guiada en vivo. En segundos sabes que es una persona real, evitando suplantaciones desde el primer contacto.",
        highlights: [
            "Guía visual clara paso a paso desde móvil o escritorio",
            "Detección instantánea de persona real frente a la cámara",
            "Comparación automática entre el documento y el rostro en vivo"
        ],
        stageKind: "biometric",
        stageTitle: "Verificación facial en vivo",
        stageStatus: "Identidad confirmada",
        stageSteps: [
            { label: "Identificación legible", detail: "Datos confirmados con claridad" },
            { label: "Prueba de vida en cámara", detail: "Movimiento natural verificado" },
            { label: "Coincidencia de titular", detail: "Documento y rostro concuerdan" }
        ]
    },
    {
        id: "cumplimiento",
        tabLabel: "Expediente y Respaldo",
        badge: "Orden y tranquilidad",
        title: "Expediente digital completo, listo para cualquier revisión",
        description:
            "Reúne identidad, comprobante de domicilio y declaraciones del titular en un solo espacio resguardado, siempre organizado por cliente y disponible cuando tu equipo lo necesite.",
        highlights: [
            "Resguardo ordenado por cliente sin carpetas dispersas",
            "Evidencia completa lista para auditorías y cumplimiento",
            "Control por etapas para solicitar solo lo necesario en cada nivel"
        ],
        stageKind: "vault",
        stageTitle: "Expediente digital protegido",
        stageStatus: "Expediente completo",
        stageSteps: [
            { label: "Identidad del titular", detail: "Verificada y vigente" },
            { label: "Comprobante de domicilio", detail: "Asociado al mismo perfil" },
            { label: "Resguardo seguro", detail: "Historial completo y consultable" }
        ]
    },
    {
        id: "retiros",
        tabLabel: "Cuentas y Retiros",
        badge: "Protección antes de pagar",
        title: "Cada retiro sale solo a la cuenta verificada del titular",
        description:
            "Antes de aprobar un retiro, Perfect Flow confirma que la cuenta bancaria pertenece a tu cliente y aplica las reglas de protección de tu negocio sin frenar a los buenos usuarios.",
        highlights: [
            "Validación de titularidad antes de habilitar la cuenta",
            "Reutilización inteligente de cuentas ya confirmadas",
            "Visibilidad total para tu equipo mientras el pago sigue en tus manos"
        ],
        stageKind: "withdrawal",
        stageTitle: "Protección inteligente de retiro",
        stageStatus: "Cuenta lista para retiro",
        stageSteps: [
            { label: "Titularidad bancaria", detail: "Nombre y cuenta confirmados" },
            { label: "Reglas de protección", detail: "Evaluación preventiva en tiempo real" },
            { label: "Aprobación clara", detail: "Tu cliente avanza sin incertidumbre" }
        ]
    }
];

function createSvgElement(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
        node.setAttribute(key, String(value));
    }
    return node;
}

function buildStageVisual(kind) {
    const visual = document.createElement("div");
    visual.className = `pf-exp-visual pf-exp-visual--${kind}`;
    visual.setAttribute("aria-hidden", "true");

    if (kind === "biometric") {
        const orbitOuter = document.createElement("span");
        orbitOuter.className = "pf-bio__orbit pf-bio__orbit--outer";
        const orbitInner = document.createElement("span");
        orbitInner.className = "pf-bio__orbit pf-bio__orbit--inner";
        const pulse = document.createElement("span");
        pulse.className = "pf-bio__pulse";
        const beam = document.createElement("span");
        beam.className = "pf-bio__beam";

        const svg = createSvgElement("svg", { viewBox: "0 0 120 120", class: "pf-bio__svg" });
        svg.append(
            createSvgElement("path", { d: "M24 40 V24 H40" }),
            createSvgElement("path", { d: "M96 40 V24 H80" }),
            createSvgElement("path", { d: "M24 80 V96 H40" }),
            createSvgElement("path", { d: "M96 80 V96 H80" }),
            createSvgElement("circle", { cx: "60", cy: "48", r: "16" }),
            createSvgElement("path", { d: "M35 88 C38 72 48 66 60 66 C72 66 82 72 85 88" })
        );

        visual.append(pulse, orbitOuter, orbitInner, svg, beam);
        return visual;
    }

    if (kind === "vault") {
        const layers = [
            { title: "Identidad", tag: "Confirmada" },
            { title: "Domicilio", tag: "Validado" },
            { title: "Resguardo", tag: "Activo" }
        ];
        const stack = document.createElement("div");
        stack.className = "pf-vault__stack";
        for (let i = 0; i < layers.length; i += 1) {
            const layer = document.createElement("div");
            layer.className = "pf-vault__layer";
            layer.style.setProperty("--layer-index", String(i));

            const dot = document.createElement("span");
            dot.className = "pf-vault__dot";
            const label = document.createElement("strong");
            label.textContent = layers[i].title;
            const status = document.createElement("em");
            status.textContent = layers[i].tag;

            layer.append(dot, label, status);
            stack.appendChild(layer);
        }

        const shield = document.createElement("div");
        shield.className = "pf-vault__shield";
        const svg = createSvgElement("svg", { viewBox: "0 0 24 24" });
        svg.append(
            createSvgElement("path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" }),
            createSvgElement("path", { d: "m9 12 2 2 4-4" })
        );
        shield.appendChild(svg);

        visual.append(stack, shield);
        return visual;
    }

    const card = document.createElement("div");
    card.className = "pf-payout__card";

    const shimmer = document.createElement("span");
    shimmer.className = "pf-payout__shimmer";

    const cardTop = document.createElement("div");
    cardTop.className = "pf-payout__top";
    const chip = document.createElement("span");
    chip.className = "pf-payout__chip";
    const pill = document.createElement("span");
    pill.className = "pf-payout__pill";
    pill.textContent = "Titular verificado";
    cardTop.append(chip, pill);

    const cardHolder = document.createElement("strong");
    cardHolder.className = "pf-payout__holder";
    cardHolder.textContent = "Cuenta personal confirmada";

    const cardMeta = document.createElement("span");
    cardMeta.className = "pf-payout__meta";
    cardMeta.textContent = "Terminación •••• 2941";

    const track = document.createElement("div");
    track.className = "pf-payout__track";
    const bar = document.createElement("span");
    bar.className = "pf-payout__progress";
    track.appendChild(bar);

    card.append(shimmer, cardTop, cardHolder, cardMeta, track);
    visual.appendChild(card);
    return visual;
}

export default class ExperienceShowcase {
    constructor({ scenarios = EXPERIENCE_SCENARIOS, autoAdvanceMs = 6500 } = {}) {
        this.scenarios = Array.isArray(scenarios) && scenarios.length > 0 ? scenarios : EXPERIENCE_SCENARIOS;
        this.autoAdvanceMs = Number(autoAdvanceMs) > 0 ? Number(autoAdvanceMs) : 0;
        this.activeId = this.scenarios[0].id;
        this.container = null;
        this.root = null;
        this.tabButtons = new Map();
        this.badgeNode = null;
        this.titleNode = null;
        this.descriptionNode = null;
        this.highlightsNode = null;
        this.stageHost = null;
        this.stageTitleNode = null;
        this.stageStatusNode = null;
        this.stageStepsNode = null;
        this.timerId = null;
        this.paused = false;
        this.boundPause = null;
        this.boundResume = null;
    }

    render(container) {
        if (!container) return null;
        this.destroy();
        this.container = container;
        container.textContent = "";

        const root = document.createElement("div");
        root.className = "pf-experience";
        root.style.setProperty("--exp-cycle-ms", `${this.autoAdvanceMs || 6500}ms`);

        const tabs = document.createElement("div");
        tabs.className = "pf-experience__tabs";
        tabs.setAttribute("role", "tablist");
        tabs.setAttribute("aria-label", "Experiencias de Perfect Flow");

        this.tabButtons.clear();
        for (let i = 0; i < this.scenarios.length; i += 1) {
            const scenario = this.scenarios[i];
            const button = document.createElement("button");
            button.type = "button";
            button.className = "pf-experience__tab";
            button.setAttribute("role", "tab");
            button.dataset.scenario = scenario.id;

            const indexTag = document.createElement("span");
            indexTag.className = "pf-experience__tabIndex";
            indexTag.textContent = `0${i + 1}`;

            const label = document.createElement("span");
            label.className = "pf-experience__tabLabel";
            label.textContent = scenario.tabLabel;

            const meter = document.createElement("span");
            meter.className = "pf-experience__tabMeter";
            meter.setAttribute("aria-hidden", "true");

            button.append(indexTag, label, meter);
            button.addEventListener("click", () => {
                this.paused = true;
                this.stopAutoAdvance();
                this.update(scenario.id);
            });
            button.addEventListener("keydown", (event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                event.preventDefault();
                const delta = event.key === "ArrowRight" ? 1 : -1;
                const nextIndex = (i + delta + this.scenarios.length) % this.scenarios.length;
                const nextScenario = this.scenarios[nextIndex];
                this.paused = true;
                this.stopAutoAdvance();
                this.update(nextScenario.id);
                this.tabButtons.get(nextScenario.id)?.focus();
            });

            this.tabButtons.set(scenario.id, button);
            tabs.appendChild(button);
        }

        const panel = document.createElement("div");
        panel.className = "pf-experience__panel";
        panel.setAttribute("role", "tabpanel");

        const copyCol = document.createElement("div");
        copyCol.className = "pf-experience__copy";

        this.badgeNode = document.createElement("span");
        this.badgeNode.className = "pf-experience__badge";

        this.titleNode = document.createElement("h3");
        this.titleNode.className = "pf-experience__title";

        this.descriptionNode = document.createElement("p");
        this.descriptionNode.className = "pf-experience__desc";

        this.highlightsNode = document.createElement("ul");
        this.highlightsNode.className = "pf-experience__highlights";

        const actionLink = document.createElement("a");
        actionLink.className = "pf-experience__cta";
        actionLink.href = "#contacto";
        actionLink.textContent = "Ver cómo encaja en tu operación →";

        copyCol.append(
            this.badgeNode,
            this.titleNode,
            this.descriptionNode,
            this.highlightsNode,
            actionLink
        );

        const stageCol = document.createElement("div");
        stageCol.className = "pf-experience__stage";

        const stageHeader = document.createElement("div");
        stageHeader.className = "pf-experience__stageHead";

        this.stageTitleNode = document.createElement("strong");
        this.stageTitleNode.className = "pf-experience__stageTitle";

        this.stageStatusNode = document.createElement("span");
        this.stageStatusNode.className = "pf-experience__stageStatus";

        stageHeader.append(this.stageTitleNode, this.stageStatusNode);

        this.stageHost = document.createElement("div");
        this.stageHost.className = "pf-experience__stageVisual";

        this.stageStepsNode = document.createElement("ol");
        this.stageStepsNode.className = "pf-experience__stageSteps";

        stageCol.append(stageHeader, this.stageHost, this.stageStepsNode);
        panel.append(copyCol, stageCol);
        root.append(tabs, panel);

        this.boundPause = () => this.stopAutoAdvance();
        this.boundResume = () => {
            if (!this.paused) this.startAutoAdvance();
        };
        root.addEventListener("mouseenter", this.boundPause);
        root.addEventListener("mouseleave", this.boundResume);
        root.addEventListener("focusin", this.boundPause);
        root.addEventListener("focusout", this.boundResume);

        this.root = root;
        container.appendChild(root);
        this.update(this.activeId);
        this.startAutoAdvance();
        return root;
    }

    update(scenarioId) {
        const scenario = this.scenarios.find((item) => item.id === scenarioId) || this.scenarios[0];
        if (!scenario || !this.root) return;
        this.activeId = scenario.id;
        this.root.dataset.activeScenario = scenario.id;

        for (const [id, button] of this.tabButtons.entries()) {
            const isSelected = id === scenario.id;
            button.classList.toggle("pf-experience__tab--active", isSelected);
            button.setAttribute("aria-selected", String(isSelected));
            button.setAttribute("tabindex", isSelected ? "0" : "-1");
        }

        this.badgeNode.textContent = scenario.badge;
        this.titleNode.textContent = scenario.title;
        this.descriptionNode.textContent = scenario.description;

        this.highlightsNode.textContent = "";
        for (const text of scenario.highlights) {
            const item = document.createElement("li");
            item.textContent = text;
            this.highlightsNode.appendChild(item);
        }

        this.stageTitleNode.textContent = scenario.stageTitle;
        this.stageStatusNode.textContent = scenario.stageStatus;

        this.stageHost.textContent = "";
        this.stageHost.appendChild(buildStageVisual(scenario.stageKind));

        this.stageStepsNode.textContent = "";
        for (let i = 0; i < scenario.stageSteps.length; i += 1) {
            const step = scenario.stageSteps[i];
            const li = document.createElement("li");
            li.className = "pf-experience__step";
            li.style.setProperty("--step-delay", `${i * 140}ms`);

            const bullet = document.createElement("span");
            bullet.className = "pf-experience__stepMark";
            bullet.textContent = "✓";

            const body = document.createElement("div");
            const strong = document.createElement("strong");
            strong.textContent = step.label;
            const small = document.createElement("small");
            small.textContent = step.detail;
            body.append(strong, small);

            li.append(bullet, body);
            this.stageStepsNode.appendChild(li);
        }
    }

    startAutoAdvance() {
        this.stopAutoAdvance();
        if (this.paused || this.autoAdvanceMs <= 0 || this.scenarios.length < 2) return;
        const reduced =
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (reduced) return;

        this.timerId = setInterval(() => {
            const currentIdx = this.scenarios.findIndex((item) => item.id === this.activeId);
            const next = this.scenarios[(currentIdx + 1) % this.scenarios.length];
            this.update(next.id);
        }, this.autoAdvanceMs);
    }

    stopAutoAdvance() {
        if (this.timerId !== null) {
            clearInterval(this.timerId);
            this.timerId = null;
        }
    }

    destroy() {
        this.stopAutoAdvance();
        if (this.root && this.boundPause) {
            this.root.removeEventListener("mouseenter", this.boundPause);
            this.root.removeEventListener("mouseleave", this.boundResume);
            this.root.removeEventListener("focusin", this.boundPause);
            this.root.removeEventListener("focusout", this.boundResume);
        }
        if (this.container) {
            this.container.textContent = "";
        }
        this.root = null;
        this.tabButtons.clear();
    }
}
