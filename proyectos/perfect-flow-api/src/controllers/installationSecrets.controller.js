/** Inspecciona los requisitos sin generar claves ni modificar archivos. */
export async function inspectInstallation(req, res) {
    try {
        const data = await req.installationService.inspect();
        const response = {
            success: true,
            code: "INSTALLATION_SECRETS_STATUS",
            message: "Requisitos de instalación consultados.",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        const locked = error.code === "EEXIST";
        const known = /^(Recupera |Valores distintos|Formato inválido:|La clave individual|Conflicto entre|Cambió |La base de instalación)/.test(error.message);
        const response = {
            success: false,
            code: locked ? "INSTALLATION_BUSY" : known ? "INSTALLATION_CONFLICT" : "INSTALLATION_CHECK_FAILED",
            message: locked ? "Hay otra instalación en curso. Consulta el estado antes de reintentar." : known ? error.message : "Revisa el acceso a MongoDB, los nombres de base y los permisos de los archivos.",
            data: error.installed || null,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(locked || known ? 409 : 503).json(response);
    }
}

/** La escritura requiere una petición manual autenticada en el canal local de instalación. */
export async function completeInstallation(req, res) {
    try {
        if (req.body !== undefined && (req.body === null || typeof req.body !== "object" || Array.isArray(req.body))) {
            const response = {
                success: false,
                code: "INSTALLATION_BODY_INVALID",
                message: "Envía un objeto vacío.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(400).json(response);
        }
        if (Object.keys(req.body || {}).length) {
            const response = {
                success: false,
                code: "INSTALLATION_BODY_INVALID",
                message: "Envía un objeto vacío. Los proyectos y claves se determinan en el servidor.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const data = await req.installationService.complete();
        const response = {
            success: true,
            code: "INSTALLATION_SECRETS_COMPLETE",
            message: "Requisitos de instalación completados.",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        const locked = error.code === "EEXIST";
        const known = /^(Recupera |Valores distintos|Formato inválido:|La clave individual|Conflicto entre|Cambió |La base de instalación)/.test(error.message);
        const response = {
            success: false,
            code: locked ? "INSTALLATION_BUSY" : known ? "INSTALLATION_CONFLICT" : "INSTALLATION_CHECK_FAILED",
            message: locked ? "Hay otra instalación en curso. Consulta el estado antes de reintentar." : known ? error.message : "Revisa el acceso a MongoDB, los nombres de base y los permisos de los archivos.",
            data: error.installed || null,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(locked || known ? 409 : 503).json(response);
    }
}
