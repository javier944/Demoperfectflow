/**
 * Catálogo único de reglas: la API entrega etiquetas, ayudas y efectos a todas las interfaces.
 * Las acciones no se eligen aquí. Cada comercio debe seleccionarlas en su Backoffice.
 */
export const riskActions = {
    allow: "Continuar",
    notify: "Avisar y continuar",
    review: "Solicitar revisión",
    reject: "Rechazar esta solicitud"
};

/** Mensaje público de cada acción; nunca expone el perfil de otra persona ni umbrales internos. */
export const riskSessionMessage = action => {
    const messages = {
        allow: "Puedes continuar. Comprobaremos la identidad y la cuenta antes de finalizar.",
        notify: "Tu solicitud puede continuar con las comprobaciones de identidad y cuenta pendientes.",
        review: "Recibimos tu solicitud. Necesitamos revisarla antes de continuar. No necesitas volver a enviarla. Si necesitas ayuda, contacta a Cuidado al Cliente del comercio.",
        reject: "Por el momento no podemos continuar con esta solicitud. Contacta a Cuidado al Cliente del comercio e indica la referencia de tu sesión."
    };
    return messages[action] || messages.review;
};

/** Describe condiciones, requisitos y ejemplos. Los ejemplos no activan reglas ni ejecutan pagos. */
import { riskComparisons, riskOperators } from "./riskOperators.js";

export const riskRuleCatalog = () => [{
    id: "amountRatio",
    code: "amount_ratio",
    label: "Relación entre retiros y depósitos",
    group: "amount",
    description: "Evalúa qué proporción representan los retiros acumulados del cliente respecto de sus depósitos registrados. Incluye esta solicitud, otros retiros pendientes vigentes y los aprobados del periodo. Cada retiro se cuenta una sola vez.",
    example: "Ejemplo ilustrativo, independiente de tu configuración:\nDepósitos del periodo: $1,000.\nSolicitud actual: $1,000.\nOtros retiros pendientes vigentes: $500.\nRetiros aprobados del periodo, incluidos los pagados: $1,500.\nTotal de retiros: $3,000.\nProporción: $3,000 ÷ $1,000 = 3 veces.\nCon proporción ≥ 3 Y total ≥ $2,000 se cumplen ambas condiciones. Con la acción Revisar, la solicitud requiere revisión. Prueba tus propios valores en el simulador.",
    requires: "Depósitos mayores a cero y montos comparables. En una solicitud se incluye su importe; en el perfil se evalúan los acumulados disponibles. Esta relación no incluye ganancias ni certifica saldo disponible.",
    fields: [{
        key: "ratioMedium",
        label: "Proporción retiros / depósitos",
        min: 1,
        max: 100000
    }, {
        key: "minimumAmount",
        label: "Total de retiros acumulados",
        min: 0.01,
        max: 100000000,
        step: 0.01
    }]
}, {
    id: "sharedClabe",
    code: "shared_clabe",
    label: "CLABE compartida",
    group: "identity",
    description: "Cuenta usuarios distintos del mismo comercio relacionados con la CLABE seleccionada. Repetir depósitos del mismo usuario no aumenta el número.",
    example: "Una CLABE aparece en dos perfiles. Puedes avisar o solicitar revisión de titularidad.",
    requires: "CLABE seleccionada. Antes de seleccionarla se informa que falta ese dato.",
    fields: [{
        key: "sharedPlayers",
        label: "Desde cuántos usuarios distintos",
        min: 2,
        max: 1000
    }]
}, {
    id: "sharedRfc",
    code: "shared_rfc",
    label: "RFC recibido en otro perfil",
    group: "identity",
    description: "Compara RFC completos recibidos del comercio, el servicio bancario o el proveedor de identidad, dentro del comercio. Distingue los datos declarados de la evidencia corroborada. No utiliza CURP, valores genéricos ni homoclaves calculadas como prueba de identidad.",
    example: "El RFC recibido coincide con otro perfil: puede existir un usuario duplicado o datos que deban revisarse.",
    requires: "RFC recibido válido y procedencia registrada. Si falta evidencia se muestra sin evaluar.",
    fields: [{ key: "sharedRfcMinimum", label: "Perfiles adicionales con el mismo RFC", min: 1, max: 1000 }]
}, {
    id: "sharedDevice",
    code: "shared_device",
    label: "Dispositivo coincidente",
    group: "identity",
    description: "Detecta identificadores de dispositivo declarados en registro y depósitos de otros usuarios del mismo comercio y periodo. No utiliza una dirección MAC ni acredita identidad.",
    example: "Dos usuarios registran depósitos con el mismo identificador de aplicación; puede existir un dispositivo compartido y requiere contexto.",
    requires: "registrationDeviceId opcional en perfil y deviceId en depósitos; se cuentan perfiles distintos.",
    fields: [{ key: "sharedDeviceMinimum", label: "Perfiles adicionales con el mismo dispositivo", min: 1, max: 1000 }]
}, {
    id: "sharedIp",
    code: "shared_ip",
    label: "Dirección IP coincidente",
    group: "identity",
    description: "Detecta IP declarada por el comercio en registro o juego de otros usuarios del mismo comercio y periodo. Una red familiar, corporativa o móvil puede compartir IP; no prueba fraude.",
    example: "Varios perfiles depositan desde la misma red. La coincidencia es una señal auxiliar, no una identificación de la persona.",
    requires: "registrationIp opcional en perfil y gameIp (clientIp) en depósitos; se cuentan usuarios distintos en el periodo.",
    fields: [{ key: "sharedIpMinimum", label: "Perfiles adicionales con la misma IP", min: 1, max: 1000 }]
}, {
    id: "sharedMac",
    code: "shared_mac",
    label: "Dirección MAC coincidente",
    group: "identity",
    description: "Detecta una dirección MAC declarada por el comercio que coincide en el registro o los depósitos de perfiles distintos, dentro del mismo comercio y periodo. No identifica al titular ni demuestra fraude.",
    example: "Dos perfiles presentan la misma MAC. La coincidencia puede corresponder a un dispositivo compartido, una dirección aleatoria o un dato declarado incorrectamente.",
    requires: "registrationDeviceMac opcional en perfil y deviceMac opcional en depósitos; los navegadores no obtienen la MAC del dispositivo. Se cuentan perfiles distintos.",
    fields: [{ key: "sharedMacMinimum", label: "Perfiles adicionales con la misma MAC", min: 1, max: 1000 }]
}, {
    id: "requestFrequency",
    code: "request_velocity",
    label: "Muchas solicitudes de retiro",
    group: "activity",
    description: "Cuenta solicitudes diferentes, incluida la actual. Un doble clic o un reintento con la misma referencia no se cuenta otra vez.",
    example: "Cinco solicitudes distintas en quince minutos pueden generar la acción que selecciones.",
    requires: "Historial de sesiones. No necesita monto.",
    fields: [{
        key: "velocityCount",
        label: "Número de solicitudes",
        min: 2,
        max: 1000
    }, {
        key: "velocityMinutes",
        label: "En cuántos minutos",
        min: 1,
        max: 1440
    }]
}, {
    id: "quickWithdrawal",
    code: "quick_withdrawal",
    label: "Retiro poco después de depositar",
    group: "activity",
    description: "Detecta un retiro solicitado poco después del último depósito registrado. Esta secuencia por sí sola no demuestra fraude.",
    example: "El usuario deposita y solicita retirar tres minutos después. Puedes limitarte a recibir un aviso.",
    requires: "Fecha confiable del depósito y monto del retiro.",
    fields: [{
        key: "quickWithdrawalMinutes",
        label: "Minutos desde el depósito",
        min: 1,
        max: 1440
    }]
}, {
    id: "depositFrequency",
    code: "deposit_velocity",
    label: "Muchos depósitos en poco tiempo",
    group: "activity",
    description: "Considera depósitos distintos del usuario dentro de una ventana corta y un total mínimo. Una notificación duplicada no representa otro depósito.",
    example: "Seis depósitos en veinte minutos alcanzan $3,000. La señal describe la secuencia, no la intención del usuario.",
    requires: "Depósitos registrados con importe comparable y fecha.",
    fields: [{
        key: "depositCount",
        label: "Número de depósitos",
        min: 2,
        max: 1000
    }, {
        key: "depositWindowMinutes",
        label: "En cuántos minutos",
        min: 1,
        max: 1440
    }, {
        key: "depositTotalMinimum",
        label: "Total mínimo de esos depósitos",
        min: 0.01,
        max: 100000000,
        step: 0.01
    }]
}, {
    id: "unusualAmount",
    code: "historical_amount",
    label: "Monto diferente del habitual",
    group: "amount",
    description: "Compara el retiro con la mediana de retiros aprobados anteriormente del usuario. Solo se evalúa cuando existe el historial mínimo.",
    example: "La mediana de cinco retiros aprobados es $500; una solicitud de $5,000 equivale a diez veces.",
    requires: "withdrawalAmount y aprobaciones de PerfectFlow; no requiere confirmar pagos.",
    fields: [{
        key: "historyMinimum",
        label: "Aprobaciones anteriores necesarias",
        min: 3,
        max: 1000
    }, {
        key: "historyMultiplier",
        label: "Veces el monto habitual",
        min: 1,
        max: 1000
    }]
}, {
    id: "newAccountAmount",
    code: "new_account_amount",
    label: "Primera autorización o monto superior en una cuenta",
    group: "amount",
    description: "La solicitud supera el umbral y no hay una aprobación anterior equivalente en esta cuenta. Un importe mayor al máximo autorizado se evalúa nuevamente.",
    example: "Primera utilización de una CLABE para retirar 20,000. La verificación bancaria sigue siendo obligatoria.",
    requires: "CLABE elegida, monto e historial de aprobaciones conocido.",
    fields: [{
        key: "newAccountMinimum",
        label: "Monto mínimo de la solicitud",
        min: 0.01,
        max: 100000000,
        step: 0.01
    }]
}].map(definition => ({
    ...definition,
    operators: riskOperators,
    comparisons: riskComparisons[definition.id],
    fields: definition.fields.map(field => ({ ...field, operator: riskComparisons[definition.id]?.[field.key] || null })),
    combinations: Object.keys(riskComparisons[definition.id]).length > 1 ? ["and", "or"] : ["and"]
}));

/** Construye reglas sin acciones preseleccionadas para que el comercio decida expresamente. */
export const emptyRiskRules = () => {
    const rules = {};
    for (const rule of riskRuleCatalog()) rules[rule.id] = {
        enabled: false,
        action: null
    };
    return rules;
};
