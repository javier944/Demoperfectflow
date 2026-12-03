/**
 * Valida el campo de texto opcional con sus restricciones existentes.
  */
export const optionalText = (value, field, maxLength = 200) => {
    if (value === undefined || value === null || value === "") {
        return null;
    }
    if (typeof value !== "string" || value.trim().length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) {
        const error = new Error(`${field} debe ser texto de hasta ${maxLength} caracteres.`);
        error.status = 400;
        error.code = "INVALID_FIELD";
        error.details = {
            field
        };
        throw error;
    }
    return value.trim() || null;
};

/**
 * Exige un campo de texto válido para continuar.
  */
export const requiredText = (value, field, maxLength = 200) => {
    const text = optionalText(value, field, maxLength);
    if (!text) {
        const error = new Error(`${field} es requerido.`);
        error.status = 400;
        error.code = "REQUIRED_FIELD";
        error.details = {
            field
        };
        throw error;
    }
    return text;
};

/**
 * Valida el formato de CLABE requerido por la operación.
  */
export const clabeNumber = value => {
    const number = requiredText(value, "clabe", 18);
    if (!/^\d{18}$/.test(number)) {
        const error = new Error("La CLABE debe contener exactamente 18 números.");
        error.status = 400;
        error.code = "INVALID_CLABE";
        throw error;
    }
    return number;
};

/**
 * Valida el identificador recibido antes de utilizarlo en una consulta.
  */
export const identifier = (value, field) => {
    const text = requiredText(value, field, 128);
    if (!/^[A-Za-z0-9_-]+$/.test(text)) {
        const error = new Error(`${field} contiene caracteres no permitidos.`);
        error.status = 400;
        error.code = "INVALID_IDENTIFIER";
        error.details = {
            field
        };
        throw error;
    }
    return text;
};

/**
 * Valida el número de página solicitado.
  */
export const pageNumber = (value, fallback, maximum) => {
    if (value === undefined) {
        return fallback;
    }
    if (typeof value !== "string" || !/^[1-9]\d{0,5}$/.test(value) || Number(value) > maximum) {
        const error = new Error(`La paginación requiere un entero entre 1 y ${maximum}.`);
        error.status = 400;
        error.code = "INVALID_PAGINATION";
        throw error;
    }
    return Number(value);
};

/**
 * Valida la estructura JSON de la solicitud antes de procesarla.
  */
export const validateJsonBody = (req, res, next) => {
    try {
        if (!["POST", "PUT", "PATCH"].includes(req.method)) {
            return next();
        }
        if (!req.is("application/json")) {
            const response = {
                success: false,
                code: "JSON_REQUIRED",
                message: "Envía Content-Type: application/json.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(415).json(response);
        }
        if (!req.body || typeof req.body !== "object" || req.body instanceof Array) {
            const response = {
                success: false,
                code: "INVALID_BODY",
                message: "El body debe ser un objeto JSON.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }

        /**
        * Recorre los valores anidados para comprobar la estructura recibida.
          */
        const visit = (value, depth = 0) => {
            if (depth > 12) {
                const error = new Error("El body contiene demasiados niveles.");
                error.status = 400;
                error.code = "INVALID_BODY";
                throw error;
            }
            if (!value || typeof value !== "object") {
                return;
            }
            for (const [key, child] of Object.entries(value)) {
                if (key.startsWith("$") || key.includes(".") || ["__proto__", "constructor", "prototype"].includes(key)) {
                    const error = new Error("El body contiene un nombre de campo no permitido.");
                    error.status = 400;
                    error.code = "UNSAFE_FIELD";
                    throw error;
                }
                visit(child, depth + 1);
            }
        };
        visit(req.body);
        next();
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
