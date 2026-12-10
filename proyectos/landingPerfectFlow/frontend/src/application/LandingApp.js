import AlertPopup from "../components/AlertPopup.js";
import ExperienceShowcase from "../components/ExperienceShowcase.js";
import MotionEffects from "../components/MotionEffects.js";
import ContactForm from "./ContactForm.js";
import PortalAccess from "./PortalAccess.js";
import { getPortalBaseUrl } from "../portalApi.js";

/** Coordina menú, animaciones, efectos interactivos y componentes del inicio. */
export default class LandingApp {
    constructor() {
        this.LEADS_URL = getPortalBaseUrl() + "/leads";
        this.alertPopup = new AlertPopup();
        this.experienceShowcase = new ExperienceShowcase();
        this.motionEffects = new MotionEffects();
    }

    /**
     * Configura la interacción del menú para pantallas pequeñas.
     */
    configureMobileMenu = () => {
        const menuButton = document.querySelector(".menuButton");
        const mobileNav = document.querySelector(".mobileNav");
        if (!menuButton || !mobileNav) {
            return;
        }
        const setMenuOpen = (open) => {
            mobileNav.classList.toggle("open", open);
            menuButton.setAttribute("aria-expanded", String(open));
        };
        menuButton.addEventListener("click", () => setMenuOpen(!mobileNav.classList.contains("open")));
        document.addEventListener("keydown", (event) => {
            if (event.key !== "Escape" || !mobileNav.classList.contains("open")) return;
            setMenuOpen(false);
            menuButton.focus();
        });
        const links = mobileNav.querySelectorAll("a");
        for (let i = 0; i < links.length; i += 1) {
            links[i].addEventListener("click", () => setMenuOpen(false));
        }
    };

    /**
     * Activa las animaciones de las secciones cuando se cumplen sus condiciones.
     */
    configureSectionAnimations = () => {
        const sections = document.querySelectorAll(".section");
        if (typeof IntersectionObserver !== "function") {
            for (let i = 0; i < sections.length; i += 1) {
                sections[i].classList.add("visible");
            }
            return;
        }
        const observer = new IntersectionObserver(
            (entries) => {
                for (let i = 0; i < entries.length; i += 1) {
                    if (!entries[i].isIntersecting) {
                        continue;
                    }
                    entries[i].target.classList.add("visible");
                    observer.unobserve(entries[i].target);
                }
            },
            {
                threshold: 0.08,
            },
        );
        for (let i = 0; i < sections.length; i += 1) {
            observer.observe(sections[i]);
        }
    };

    /** Ajusta el marco al espacio que comparte el ciclo de retiro. */
    configureWithdrawalPreview() {
        const frame = document.querySelector("iframe.journey-preview");
        if (!frame || !("ResizeObserver" in window)) return;
        let preview = null;
        let resizeFrame = null;
        const observer = new ResizeObserver(() => {
            if (resizeFrame !== null) return;
            // Aplica el nuevo alto fuera de la entrega de notificaciones del observador.
            resizeFrame = window.requestAnimationFrame(() => {
                resizeFrame = null;
                if (!preview || !frame.isConnected || frame.contentDocument !== preview.ownerDocument) return;

                const height = Math.max(preview.scrollHeight, Math.ceil(preview.getBoundingClientRect().height));
                if (height !== frame.clientHeight) {
                    const border = frame.offsetHeight - frame.clientHeight;
                    frame.style.height = (height + border) + "px";
                }
            });
        });
        const observePreview = () => {
            const currentPreview = frame.contentDocument?.getElementById("withdrawalPreview") || null;
            if (currentPreview === preview) return;
            observer.disconnect();
            preview = currentPreview;
            if (preview) observer.observe(preview);
        };
        frame.addEventListener("load", observePreview);
        observePreview();
    }

    /** Vincula los eventos una sola vez; repetir el arranque no duplica solicitudes ni temporizadores. */
    start() {
        if (this.started) return;
        this.started = true;
        this.contact = new ContactForm({ LEADS_URL: this.LEADS_URL, alertPopup: this.alertPopup });
        this.portal = new PortalAccess({ alertPopup: this.alertPopup });
        this.experienceShowcase.render(document.querySelector("#experienceShowcase"));
        this.motionEffects.render();
        this.configureMobileMenu();
        this.configureWithdrawalPreview();
        this.configureSectionAnimations();
        this.contact.start();
        this.portal.start();
    }
}
