/**
 * Selector interactivo "¿Qué vas a integrar hoy?" para la documentación de Perfect Flow.
 * Diferencia claramente lo que programa el backend del comercio (2-4 llamadas) frente a lo
 * que Perfect Flow ejecuta automáticamente dentro de sus sesiones.
 * Ciclo explícito: constructor -> render(container) -> update(scenarioId) -> destroy().
 */

const INTEGRATION_SCENARIOS = [
    {
        id: "kyc",
        label: "1. Solo Sesión KYC",
        tag: "Bloque 1 · Identidad",
        headline: "3 pasos: crea la sesión, abre el portal y consulta el resultado.",
        summary:
            "Ideal para altas o verificaciones de identidad sin crear expediente PLD. Tu backend nunca toca imágenes, cámara ni proveedores.",
        merchantCalls: [
            {
                step: "01",
                method: "POST",
                path: "/api/v1/accounts/profile",
                note: "Al registrarse el cliente: envía phone, email y registrationIp (obligatorios).",
                endpointId: "perfil"
            },
            {
                step: "02",
                method: "POST",
                path: "/api/v1/kyc-sessions",
                note: "Crea la Sesión KYC (hereda plantilla Básico, Biométrico u Oficial de Enterprise) y devuelve portalUrl.",
                endpointId: "sesion-kyc-crear"
            },
            {
                step: "03",
                method: "UI + GET",
                path: "Abrir portalUrl -> GET resultado",
                note: "Abre el popup/iframe y consulta el estado final desde tu backend.",
                endpointId: "sesion-kyc-crear"
            }
        ],
        perfectFlowHandles: [
            "Captura móvil/escritorio guiada de identificación con control de nitidez y reflejos",
            "Lectura automática del documento y verificación de consistencia de datos dentro de la sesión",
            "Prueba de vida activa y anti-spoofing en cámara frontal + comparación facial 1:1",
            "Cotejo automático de titularidad y facturación única según configuración en Enterprise"
        ]
    },
    {
        id: "kyc_pld",
        label: "2. KYC + Expediente PLD",
        tag: "Bloque 2 · Cumplimiento",
        headline: "Expediente regulatorio completo gestionado dentro de la sesión.",
        summary:
            "Cuando tu operación requiere comprobante de domicilio, declaraciones del titular y custodia cifrada auditable.",
        merchantCalls: [
            {
                step: "01",
                method: "POST",
                path: "/api/v1/accounts/profile",
                note: "Al registrarse: envía contacto y registrationIp (obligatoria e inmutable).",
                endpointId: "perfil"
            },
            {
                step: "02",
                method: "POST",
                path: "/api/v1/kyc/session",
                note: "Abre sesión de identidad y expediente PLD; devuelve la URL segura del portal.",
                endpointId: "kyc"
            },
            {
                step: "03",
                method: "GET",
                path: "/api/v1/customers/:websiteUsernameId/kyc-status",
                note: "Consulta el estado consolidado del cliente y sus requisitos PLD vigentes.",
                endpointId: "estado-kyc"
            }
        ],
        perfectFlowHandles: [
            "Identidad biométrica, verificación oficial y comprobante de domicilio en una sola experiencia",
            "Verificación automática de titularidad y consistencia documental dentro del flujo",
            "Custodia cifrada independiente por comercio lista para consulta desde Backoffice",
            "Reutilización de expediente vigente en retiros posteriores sin pedirlo otra vez"
        ]
    },
    {
        id: "retiros",
        label: "3. Depósitos, Validación y Retiros",
        tag: "Bloque 3 · Flujo financiero",
        headline: "Tu backend reporta depósito y pago; Perfect Flow controla identidad, banco y riesgo.",
        summary:
            "Único flujo con pasos backend-a-backend (depósito y validación bancaria), rematado con el portal guiado de retiro.",
        merchantCalls: [
            {
                step: "01",
                method: "POST",
                path: "/api/v1/accounts/profile",
                note: "En el registro del jugador: envía phone, email y registrationIp (obligatorios).",
                endpointId: "perfil"
            },
            {
                step: "02",
                method: "POST",
                path: "/api/v1/deposits",
                note: "En cada depósito: envía transactionId, amount, confirmedData y gameIp (obligatorios).",
                endpointId: "depositos"
            },
            {
                step: "03",
                method: "POST",
                path: "/api/v1/accounts/verified o /accounts/validation",
                note: "confirmedData: true certifica sin consulta externa; false inicia validación bancaria.",
                endpointId: "cuenta-validar"
            },
            {
                step: "04",
                method: "POST + GET",
                path: "/api/v1/withdrawals/session",
                note: "En cada retiro: envía gameIp (obligatoria) y abre withdrawalUrl; luego consulta GET /:sessionId para recibir la cuenta seleccionada en account y confirma el pago.",
                endpointId: "retiro-iniciar"
            }
        ],
        perfectFlowHandles: [
            "Reevaluación de KYC, RFC, titularidad bancaria y cuentas compartidas antes de autorizar",
            "Evaluación automática de las reglas de riesgo que configuraste en Backoffice (incluyendo IP compartida)",
            "Confirmación fiscal o verificación PLD/adicional pendiente dentro de la misma ventana",
            "Prevención de doble cobro reutilizando cuentas ya verificadas y evidencia vigente"
        ]
    }
];

export default class GuideQuickstart {
    constructor({ onSelectEndpoint = null } = {}) {
        this.onSelectEndpoint = onSelectEndpoint;
        this.activeId = INTEGRATION_SCENARIOS[0].id;
        this.container = null;
        this.root = null;
        this.tabs = new Map();
        this.tagNode = null;
        this.headlineNode = null;
        this.summaryNode = null;
        this.callsList = null;
        this.pfList = null;
    }

    render(container) {
        if (!container) return null;
        this.destroy();
        this.container = container;
        container.textContent = "";

        const root = document.createElement("div");
        root.className = "pf-quickstart";

        const tabBar = document.createElement("div");
        tabBar.className = "pf-quickstart__tabs";
        tabBar.setAttribute("role", "tablist");
        tabBar.setAttribute("aria-label", "Escenarios de integración");

        this.tabs.clear();
        for (const scenario of INTEGRATION_SCENARIOS) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "pf-quickstart__tab";
            btn.setAttribute("role", "tab");
            btn.dataset.scenario = scenario.id;
            btn.textContent = scenario.label;
            btn.addEventListener("click", () => this.update(scenario.id));
            this.tabs.set(scenario.id, btn);
            tabBar.appendChild(btn);
        }

        const body = document.createElement("div");
        body.className = "pf-quickstart__body";

        const intro = document.createElement("div");
        intro.className = "pf-quickstart__intro";
        this.tagNode = document.createElement("span");
        this.tagNode.className = "pf-quickstart__tag";
        this.headlineNode = document.createElement("h3");
        this.summaryNode = document.createElement("p");
        intro.append(this.tagNode, this.headlineNode, this.summaryNode);

        const cols = document.createElement("div");
        cols.className = "pf-quickstart__columns";

        const leftCol = document.createElement("div");
        leftCol.className = "pf-quickstart__col";
        const leftTitle = document.createElement("h4");
        leftTitle.textContent = "Lo que programa tu backend";
        this.callsList = document.createElement("ol");
        this.callsList.className = "pf-quickstart__calls";
        leftCol.append(leftTitle, this.callsList);

        const rightCol = document.createElement("div");
        rightCol.className = "pf-quickstart__col pf-quickstart__col--pf";
        const rightTitle = document.createElement("h4");
        rightTitle.textContent = "Lo que resuelve Perfect Flow automáticamente";
        this.pfList = document.createElement("ul");
        this.pfList.className = "pf-quickstart__pfList";
        rightCol.append(rightTitle, this.pfList);

        cols.append(leftCol, rightCol);
        body.append(intro, cols);
        root.append(tabBar, body);

        this.root = root;
        container.appendChild(root);
        this.update(this.activeId);
        return root;
    }

    update(scenarioId) {
        const scenario =
            INTEGRATION_SCENARIOS.find((item) => item.id === scenarioId) ||
            INTEGRATION_SCENARIOS[0];
        if (!scenario || !this.root) return;
        this.activeId = scenario.id;
        this.root.dataset.activeScenario = scenario.id;

        for (const [id, btn] of this.tabs.entries()) {
            const active = id === scenario.id;
            btn.classList.toggle("pf-quickstart__tab--active", active);
            btn.setAttribute("aria-selected", String(active));
        }

        this.tagNode.textContent = scenario.tag;
        this.headlineNode.textContent = scenario.headline;
        this.summaryNode.textContent = scenario.summary;

        this.callsList.textContent = "";
        for (const call of scenario.merchantCalls) {
            const li = document.createElement("li");
            li.className = "pf-quickstart__call";

            const top = document.createElement("div");
            top.className = "pf-quickstart__callTop";
            const badge = document.createElement("span");
            badge.className = "pf-quickstart__stepNum";
            badge.textContent = call.step;
            const method = document.createElement("span");
            method.className = "pf-quickstart__method";
            method.textContent = call.method;
            const path = document.createElement("code");
            path.textContent = call.path;
            top.append(badge, method, path);

            const note = document.createElement("p");
            note.textContent = call.note;

            const link = document.createElement("button");
            link.type = "button";
            link.className = "pf-quickstart__jump";
            link.textContent = "Ver contrato, cURL y campos →";
            link.addEventListener("click", () => {
                if (typeof this.onSelectEndpoint === "function") {
                    this.onSelectEndpoint(call.endpointId);
                }
            });

            li.append(top, note, link);
            this.callsList.appendChild(li);
        }

        this.pfList.textContent = "";
        for (const text of scenario.perfectFlowHandles) {
            const li = document.createElement("li");
            li.textContent = text;
            this.pfList.appendChild(li);
        }
    }

    destroy() {
        if (this.container) {
            this.container.textContent = "";
        }
        this.root = null;
        this.tabs.clear();
    }
}
