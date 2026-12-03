import { API_URL } from "../config.js";
import { formatField } from "../utils/ReportFields.js";
import { Headers } from "../components/Headers.js";
import { chart, groupValues, chartGrid } from "../utils/ChartPresentation.js";
import { element } from "../components/element.js";
import { Inputs } from "../components/Inputs.js";

/** Gráfica usuarios activos e inactivos de la pantalla administrativa. */
function UsuariosActivosEInactivosChart(series, note = "") { return chart("Usuarios activos e inactivos", series, note); }

/** Agrupa usuarios por rol con los registros recibidos. */
function UsuariosPorRolChart(rows) { return chart("Usuarios por rol", groupValues(rows, row => formatField(row.role, "role"), row => 1), "Datos de la consulta actual."); }

// El idioma solo cambia la presentación: conserva valores de formularios y cuerpos enviados.

/**
    * Administra formularios de usuarios y permisos visibles para el rol autenticado.
    * Las funciones de evento son campos flecha para conservar la instancia al pasarlas al DOM.
    * @param {Object} options Contenedor, sesión y acciones explícitas que necesita esta pantalla.
    */
export default class UsersView {
    constructor({
        mainContent,
        setTitle,
        alertModal,
        showError,
    }) {
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.alertModal = alertModal;
        this.showError = showError;
    }
    /**
        * Construye la pantalla de usuarios y sus acciones permitidas.
        */
    renderUsers = async () => {
        this.mainContent.replaceChildren();
        this.setTitle("Usuarios", "Registro, búsqueda, edición, contraseñas y permisos administrativos.");
        const roles = ["admin", "moderator", "auditor", "user", "marketing", "systems"];
        const createForm = element("form", "adminForm users__form");
        const newUsernameClass = new Inputs({
            id: "newUsername",
            labelTextContent: "Usuario"
        });
        const newPasswordClass = new Inputs({
            id: "newPassword",
            type: "password",
            labelTextContent: "Contraseña (mínimo 14 caracteres)"
        });
        const newRoleClass = new Inputs({
            id: "newRole",
            labelTextContent: "Rol",
            options: roles.map(role => ({
                value: role,
                text: role
            }))
        });
        newUsernameClass.render(createForm);
        newPasswordClass.render(createForm);
        newRoleClass.render(createForm);
        const createButton = element("button", "button button--primary", "Registrar usuario");
        createButton.type = "submit";
        createForm.appendChild(createButton);
        createForm.addEventListener("submit", async event => {
            event.preventDefault();
            createButton.disabled = true;
            try {
                const username = newUsernameClass.input.value.trim();
                const password = newPasswordClass.input.value;
                const role = newRoleClass.input.value;
                const _httpResponse = await fetch(API_URL + "/api/users", {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        username,
                        password,
                        role
                    }),
                    signal: AbortSignal.timeout(20000)
                });
                const _responseData = await _httpResponse.json();
                if (!_httpResponse.ok) {
                    const error = new Error(_responseData.message || "No fue posible completar la operación.");
                    error.status = _httpResponse.status;
                    error.code = _responseData.code;
                    error.requestId = _responseData.requestId || _httpResponse.headers.get("x-request-id");
                    error.upstreamRequestId = _responseData.upstreamRequestId;
                    throw error;
                }
                if (!_responseData || _responseData.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                this.alertModal.open("Usuario creado correctamente.");
                await this.renderUsers();
            } catch (error) {
                this.showError(error);
            } finally {
                createButton.disabled = false;
            }
        });
        this.mainContent.appendChild(createForm);
        try {
            const _httpResponse2 = await fetch(API_URL + "/api/users/quota", {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const _responseData2 = await _httpResponse2.json();
            if (!_httpResponse2.ok) {
                const error = new Error(_responseData2.message || "No fue posible completar la operación.");
                error.status = _httpResponse2.status;
                error.code = _responseData2.code;
                error.requestId = _responseData2.requestId || _httpResponse2.headers.get("x-request-id");
                error.upstreamRequestId = _responseData2.upstreamRequestId;
                throw error;
            }
            if (!_responseData2 || _responseData2.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
            const quota = _responseData2;
            const limit = quota.data?.maxActiveUsers;
            this.mainContent.appendChild(element("p", "infoText", `Usuarios activos: ${quota.data?.activeUsers ?? 0} / ${limit ?? "Sin límite"}` + (quota.data?.enforcementEnabled ? " · Cuota aplicada por Enterprise." : " · Cuota no activada en este Backoffice.")));
            if (quota.data?.enforcementEnabled && limit !== null && quota.data.activeUsers >= limit) {
                createButton.disabled = true;
            }
        } catch (error) {
            this.mainContent.appendChild(element("p", "infoText", `No fue posible consultar la cuota de usuarios: ${error.message}`));
        }
        const searchForm = element("form", "users__filters");
        const search = new Inputs({
            id: "usersSearch",
            labelTextContent: "Buscar usuario"
        });
        const roleFilter = new Inputs({
            id: "usersRole",
            labelTextContent: "Rol",
            options: [{
                value: "",
                text: "Todos"
            }].concat(Array.from(roles.map(role => ({
                value: role,
                text: role
            }))))
        });
        const statusFilter = new Inputs({
            id: "usersStatus",
            labelTextContent: "Estado",
            options: [{
                value: "",
                text: "Todos"
            }, {
                value: "active",
                text: "Activo"
            }, {
                value: "inactive",
                text: "Inactivo"
            }]
        });
        const searchButton = element("button", "button button--primary", "Buscar");
        searchButton.type = "submit";
        searchForm.append(search.container, roleFilter.container, statusFilter.container, searchButton);
        this.mainContent.appendChild(searchForm);
        const results = element("div", "users__results");
        this.mainContent.appendChild(results);
        /**
            * Consulta los usuarios y actualiza los resultados visibles.
            */
        const loadUsers = async () => {
            const query = new URLSearchParams();
            if (search.input.value.trim()) query.set("search", search.input.value.trim());
            if (roleFilter.input.value.trim()) query.set("role", roleFilter.input.value.trim());
            if (statusFilter.input.value.trim()) query.set("status", statusFilter.input.value.trim());
            query.set("limit", "100");
            const _httpResponse3 = await fetch(API_URL + `/api/users${query ? `?${query}` : ""}`, {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const _responseData3 = await _httpResponse3.json();
            if (!_httpResponse3.ok) {
                const error = new Error(_responseData3.message || "No fue posible completar la operación.");
                error.status = _httpResponse3.status;
                error.code = _responseData3.code;
                error.requestId = _responseData3.requestId || _httpResponse3.headers.get("x-request-id");
                error.upstreamRequestId = _responseData3.upstreamRequestId;
                throw error;
            }
            if (!_responseData3 || _responseData3.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
            const response = _responseData3;
            const users = response.data?.users ?? [];
            results.replaceChildren();
            results.appendChild(chartGrid(UsuariosPorRolChart(users), UsuariosActivosEInactivosChart([{
                label: "Activos",
                total: users.filter(item => item.active).length
            }, {
                label: "Inactivos",
                total: users.filter(item => !item.active).length
            }], "Solo los usuarios obtenidos en esta consulta.")));
            results.appendChild(this.renderUsersTable(users));
            const cards = element("div", "users__cards");
            users.forEach(user => {
                const card = element("article", "users__card");
                card.appendChild(element("h3", "users__name", user.username));
                card.appendChild(element("p", "users__meta", `Rol: ${user.role} | ${user.active ? "Activo" : "Inactivo"}`));
                if (user.role === "superadmin") {
                    card.appendChild(element("p", "infoText", "Cuenta principal creada desde Enterprise. No se edita desde Backoffice."));
                    cards.appendChild(card);
                    return;
                }
                const form = element("form", "users__edit-form");
                const roleInput = new Inputs({
                    id: `role-${user.id}`,
                    labelTextContent: "Rol",
                    options: roles.map(role => ({
                        value: role,
                        text: role
                    }))
                });
                roleInput.input.value = user.role;
                const activeInput = new Inputs({
                    id: `active-${user.id}`,
                    labelTextContent: "Estado",
                    options: [{
                        value: "true",
                        text: "Activo"
                    }, {
                        value: "false",
                        text: "Inactivo"
                    }]
                });
                activeInput.input.value = String(user.active);
                const save = element("button", "button button--primary", "Guardar cambios");
                save.type = "submit";
                form.append(roleInput.container, activeInput.container, save);
                form.addEventListener("submit", async event => {
                    event.preventDefault();
                    save.disabled = true;
                    try {
                        const _httpResponse4 = await fetch(API_URL + `/api/users/${user.id}`, {
                            method: "PATCH",
                            headers: {
                                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                "Content-Type": "application/json"
                            },
                            body: JSON.stringify({
                                role: roleInput.input.value,
                                active: activeInput.input.value === "true"
                            }),
                            signal: AbortSignal.timeout(20000)
                        });
                        const _responseData4 = await _httpResponse4.json();
                        if (!_httpResponse4.ok) {
                            const error = new Error(_responseData4.message || "No fue posible completar la operación.");
                            error.status = _httpResponse4.status;
                            error.code = _responseData4.code;
                            error.requestId = _responseData4.requestId || _httpResponse4.headers.get("x-request-id");
                            error.upstreamRequestId = _responseData4.upstreamRequestId;
                            throw error;
                        }
                        if (!_responseData4 || _responseData4.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                        this.alertModal.open("Usuario actualizado correctamente.");
                        await loadUsers();
                    } catch (error) {
                        this.showError(error);
                    } finally {
                        save.disabled = false;
                    }
                });
                const passwordForm = element("form", "users__password-form");
                const passwordInput = new Inputs({
                    id: `password-${user.id}`,
                    type: "password",
                    labelTextContent: "Nueva contraseña (mínimo 14 caracteres)"
                });
                const passwordButton = element("button", "button button--secondary", "Restablecer contraseña");
                passwordButton.type = "submit";
                passwordForm.append(passwordInput.container, passwordButton);
                passwordForm.addEventListener("submit", async event => {
                    event.preventDefault();
                    passwordButton.disabled = true;
                    try {
                        const _httpResponse5 = await fetch(API_URL + `/api/users/${user.id}/password`, {
                            method: "PATCH",
                            headers: {
                                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                "Content-Type": "application/json"
                            },
                            body: JSON.stringify({
                                password: passwordInput.input.value
                            }),
                            signal: AbortSignal.timeout(20000)
                        });
                        const _responseData5 = await _httpResponse5.json();
                        if (!_httpResponse5.ok) {
                            const error = new Error(_responseData5.message || "No fue posible completar la operación.");
                            error.status = _httpResponse5.status;
                            error.code = _responseData5.code;
                            error.requestId = _responseData5.requestId || _httpResponse5.headers.get("x-request-id");
                            error.upstreamRequestId = _responseData5.upstreamRequestId;
                            throw error;
                        }
                        if (!_responseData5 || _responseData5.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                        passwordInput.input.value = "";
                        this.alertModal.open("Contraseña actualizada. Las sesiones anteriores fueron invalidadas.");
                    } catch (error) {
                        this.showError(error);
                    } finally {
                        passwordButton.disabled = false;
                    }
                });
                const resetForm = element("form", "users__password-form");
                const reason = element("textarea");
                reason.placeholder = "Motivo para remover el autenticador";
                reason.setAttribute("aria-label", "Motivo de remoción MFA");
                reason.minLength = 10;
                reason.maxLength = 500;
                reason.required = true;
                const reset = element("button", "button button--secondary", "Remover autenticador");
                reset.type = "submit";
                resetForm.append(reason, reset);
                resetForm.onsubmit = async event => {
                    event.preventDefault();
                    if (reset.disabled || !resetForm.reportValidity()) return;
                    reset.disabled = true;
                    try {
                        const _httpResponse6 = await fetch(API_URL + `/api/users/${user.id}/mfa/reset`, {
                            method: "POST",
                            headers: {
                                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                "Content-Type": "application/json"
                            },
                            body: JSON.stringify({
                                reason: reason.value
                            }),
                            signal: AbortSignal.timeout(20000)
                        });
                        const _responseData6 = await _httpResponse6.json();
                        if (!_httpResponse6.ok) {
                            const error = new Error(_responseData6.message || "No fue posible completar la operación.");
                            error.status = _httpResponse6.status;
                            error.code = _responseData6.code;
                            error.requestId = _responseData6.requestId || _httpResponse6.headers.get("x-request-id");
                            error.upstreamRequestId = _responseData6.upstreamRequestId;
                            throw error;
                        }
                        if (!_responseData6 || _responseData6.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                        const response = _responseData6;
                        this.alertModal.open(response.message);
                        await loadUsers();
                    } catch (error) {
                        this.showError(error);
                    } finally {
                        reset.disabled = false;
                    }
                };
                card.append(form, passwordForm, resetForm);
                cards.appendChild(card);
            });
            results.appendChild(cards);
        };
        searchForm.addEventListener("submit", async event => {
            event.preventDefault();
            try {
                await loadUsers();
            } catch (error) {
                this.showError(error);
            }
        });
        try {
            await loadUsers();
        } catch (error) {
            this.showError(error);
        }
    };
    /* Presenta las columnas explícitas de UsersTable con texto seguro. */
    renderUsersTable(rows) {
        const wrapper = document.createElement("div");
        wrapper.className = "report__table-container";
        const table = document.createElement("table");
        table.className = "report__table";
        const heading = table.createTHead().insertRow();
        const headers = ["Usuario", "Rol", "Activo", "Fecha de creación"];
        headers.forEach(text => new Headers(text).render(heading));
        const body = table.createTBody();
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 4;
            cell.className = "report__empty";
            cell.textContent = "Sin registros para esta consulta.";
        }
        for (const item of rows) {
            const row = body.insertRow();
            const usernameCell = row.insertCell();
            usernameCell.className = "data__row";
            usernameCell.textContent = formatField(item.username, "username");
            const roleCell = row.insertCell();
            roleCell.className = "data__row";
            roleCell.textContent = formatField(item.role, "role");
            const activeCell = row.insertCell();
            activeCell.className = "data__row";
            activeCell.textContent = formatField(item.active, "active");
            const createdAtCell = row.insertCell();
            createdAtCell.className = "data__row";
            createdAtCell.textContent = formatField(item.createdAt, "createdAt");
        }
        wrapper.appendChild(table);
        return wrapper;
    }
}
