/**
 * Efectos visuales interactivos y coreografía de movimiento de la landing page:
 * - Barra superior de progreso de lectura
 * - Cabecera dinámica al desplazarse
 * - Iluminación interactiva (spotlight) que sigue el cursor sobre tarjetas
 * - Inclinación 3D sutil en el escaparate principal del hero
 * - Revelación escalonada al entrar en pantalla y contadores animados
 * Respeta prefers-reduced-motion en todo momento.
 * Ciclo explícito: constructor -> render() -> update() -> destroy().
 */

export default class MotionEffects {
    constructor() {
        this.progressBar = null;
        this.header = null;
        this.revealObserver = null;
        this.counterObserver = null;
        this.cleanupHandlers = [];
        this.scrollFrame = null;
        this.reducedMotion = false;
    }

    render() {
        if (typeof window === "undefined" || typeof document === "undefined") return;
        this.destroy();

        this.reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;

        this.header = document.querySelector(".header, .guide-header");
        this.installScrollProgress();
        this.installRevealCascade();
        this.installCounters();

        if (!this.reducedMotion) {
            this.installCardSpotlight();
            this.installStageTilt();
        }

        this.update();
    }

    installScrollProgress() {
        const bar = document.createElement("div");
        bar.className = "pf-scroll-progress";
        bar.setAttribute("aria-hidden", "true");
        document.body.prepend(bar);
        this.progressBar = bar;

        const onScroll = () => {
            if (this.scrollFrame !== null) return;
            this.scrollFrame = window.requestAnimationFrame(() => {
                this.scrollFrame = null;
                this.update();
            });
        };

        window.addEventListener("scroll", onScroll, { passive: true });
        window.addEventListener("resize", onScroll, { passive: true });
        this.cleanupHandlers.push(() => {
            window.removeEventListener("scroll", onScroll);
            window.removeEventListener("resize", onScroll);
        });
    }

    update() {
        if (typeof window === "undefined" || typeof document === "undefined") return;
        const scrollY = window.scrollY || 0;
        const maxScroll = Math.max(
            1,
            document.documentElement.scrollHeight - window.innerHeight
        );
        const ratio = Math.max(0, Math.min(1, scrollY / maxScroll));

        if (this.progressBar) {
            this.progressBar.style.transform = `scaleX(${ratio.toFixed(4)})`;
        }
        if (this.header) {
            this.header.classList.toggle("header--scrolled", scrollY > 24);
        }
    }

    installCardSpotlight() {
        const selector =
            ".blockCard, .benefits article, .services__grid article, .decision-feature-grid article, .confidenceGrid article, .hero__metric, .pf-signal-card, .info-tile, .decision-card, .security-state-grid article, .popup-example-grid article";
        const cards = document.querySelectorAll(selector);

        for (let i = 0; i < cards.length; i += 1) {
            const card = cards[i];
            card.classList.add("pf-spotlight");

            const onMove = (event) => {
                const rect = card.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                const x = ((event.clientX - rect.left) / rect.width) * 100;
                const y = ((event.clientY - rect.top) / rect.height) * 100;
                card.style.setProperty("--mx", `${x.toFixed(1)}%`);
                card.style.setProperty("--my", `${y.toFixed(1)}%`);
            };

            const onLeave = () => {
                card.style.removeProperty("--mx");
                card.style.removeProperty("--my");
            };

            card.addEventListener("pointermove", onMove);
            card.addEventListener("pointerleave", onLeave);
            this.cleanupHandlers.push(() => {
                card.removeEventListener("pointermove", onMove);
                card.removeEventListener("pointerleave", onLeave);
            });
        }
    }

    installStageTilt() {
        const stage = document.querySelector(".hero__stage");
        if (!stage) return;

        const onMove = (event) => {
            const rect = stage.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const nx = (event.clientX - rect.left) / rect.width - 0.5;
            const ny = (event.clientY - rect.top) / rect.height - 0.5;
            stage.style.setProperty("--tilt-x", `${(-ny * 6).toFixed(2)}deg`);
            stage.style.setProperty("--tilt-y", `${(nx * 7).toFixed(2)}deg`);
        };

        const onLeave = () => {
            stage.style.setProperty("--tilt-x", "0deg");
            stage.style.setProperty("--tilt-y", "0deg");
        };

        stage.addEventListener("pointermove", onMove);
        stage.addEventListener("pointerleave", onLeave);
        this.cleanupHandlers.push(() => {
            stage.removeEventListener("pointermove", onMove);
            stage.removeEventListener("pointerleave", onLeave);
        });
    }

    installRevealCascade() {
        const items = document.querySelectorAll("[data-reveal]");
        if (items.length === 0) return;

        if (this.reducedMotion || typeof IntersectionObserver !== "function") {
            for (let i = 0; i < items.length; i += 1) {
                items[i].classList.add("is-revealed");
            }
            return;
        }

        const observer = new IntersectionObserver(
            (entries) => {
                for (let i = 0; i < entries.length; i += 1) {
                    if (!entries[i].isIntersecting) continue;
                    entries[i].target.classList.add("is-revealed");
                    observer.unobserve(entries[i].target);
                }
            },
            { threshold: 0.12, rootMargin: "0px 0px -36px 0px" }
        );

        for (let i = 0; i < items.length; i += 1) {
            const item = items[i];
            const delayIndex = Number(item.dataset.revealDelay || 0);
            if (delayIndex > 0) {
                item.style.setProperty("--reveal-delay", `${Math.min(delayIndex, 8) * 80}ms`);
            }
            observer.observe(item);
        }
        this.revealObserver = observer;
    }

    installCounters() {
        const counters = document.querySelectorAll("[data-count-to]");
        if (counters.length === 0) return;

        const formatFinal = (node) => {
            const prefix = node.dataset.countPrefix || "";
            const suffix = node.dataset.countSuffix || "";
            const target = Number(node.dataset.countTo || 0);
            node.textContent = `${prefix}${target}${suffix}`;
        };

        const animateNode = (node) => {
            if (this.reducedMotion || typeof window.requestAnimationFrame !== "function") {
                formatFinal(node);
                return;
            }
            const prefix = node.dataset.countPrefix || "";
            const suffix = node.dataset.countSuffix || "";
            const target = Number(node.dataset.countTo || 0);
            const duration = 900;
            const start = performance.now();

            const tick = (now) => {
                const elapsed = Math.min(1, (now - start) / duration);
                const eased = 1 - Math.pow(1 - elapsed, 3);
                const current = Math.round(target * eased);
                node.textContent = `${prefix}${current}${suffix}`;
                if (elapsed < 1) {
                    window.requestAnimationFrame(tick);
                } else {
                    formatFinal(node);
                }
            };
            window.requestAnimationFrame(tick);
        };

        if (typeof IntersectionObserver !== "function") {
            for (let i = 0; i < counters.length; i += 1) animateNode(counters[i]);
            return;
        }

        const observer = new IntersectionObserver(
            (entries) => {
                for (let i = 0; i < entries.length; i += 1) {
                    if (!entries[i].isIntersecting) continue;
                    animateNode(entries[i].target);
                    observer.unobserve(entries[i].target);
                }
            },
            { threshold: 0.35 }
        );

        for (let i = 0; i < counters.length; i += 1) observer.observe(counters[i]);
        this.counterObserver = observer;
    }

    destroy() {
        if (this.scrollFrame !== null && typeof window !== "undefined") {
            window.cancelAnimationFrame(this.scrollFrame);
            this.scrollFrame = null;
        }
        for (const fn of this.cleanupHandlers) fn();
        this.cleanupHandlers = [];
        if (this.revealObserver) {
            this.revealObserver.disconnect();
            this.revealObserver = null;
        }
        if (this.counterObserver) {
            this.counterObserver.disconnect();
            this.counterObserver = null;
        }
        if (this.progressBar && this.progressBar.parentNode) {
            this.progressBar.parentNode.removeChild(this.progressBar);
            this.progressBar = null;
        }
    }
}
