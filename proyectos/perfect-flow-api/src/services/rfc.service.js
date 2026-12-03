/** Normaliza la identidad y calcula el RFC de persona física con validación de nombres y fecha de nacimiento. */
const PARTICULAS = new Set(["DE", "DEL", "LA", "LAS", "LOS", "Y", "MC", "MAC", "VON", "VAN", "MI"]);
const INCONVENIENTES = new Set(`
        BUEI BUEY CACA CACO CAGA CAGO CAKA CAKO COGE COJA COJE COJI COJO
        CULO FETO GUEY JOTO KACA KACO KAGA KAGO KOGE KOJO KAKA KULO
        MAME MAMO MEAR MEAS MEON MION MOCO MULA PEDA PEDO PENE PUTA
        PUTO QULO RATA RUIN
`.trim().split(/\s+/));
const VALORES_HOMONIMIA = {
    " ": "00",
    0: "00",
    1: "01",
    2: "02",
    3: "03",
    4: "04",
    5: "05",
    6: "06",
    7: "07",
    8: "08",
    9: "09",
    "&": "10",
    A: "11",
    B: "12",
    C: "13",
    D: "14",
    E: "15",
    F: "16",
    G: "17",
    H: "18",
    I: "19",
    J: "21",
    K: "22",
    L: "23",
    M: "24",
    N: "25",
    O: "26",
    P: "27",
    Q: "28",
    R: "29",
    S: "32",
    T: "33",
    U: "34",
    V: "35",
    W: "36",
    X: "37",
    Y: "38",
    Z: "39",
    Ñ: "40"
};
const SIMBOLOS_HOMONIMIA = "123456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const VALORES_VERIFICADOR = {
    ...Object.fromEntries(Array.from("0123456789").map((c, i) => [c, i])),
    ...Object.fromEntries(Array.from("ABCDEFGHIJKLMN").map((c, i) => [c, i + 10])),
    "&": 24,
    ...Object.fromEntries(Array.from("OPQRSTUVWXYZ").map((c, i) => [c, i + 25])),
    " ": 37,
    Ñ: 38
};
if (SIMBOLOS_HOMONIMIA.length !== 34) {
    throw new Error("La tabla de homonimia debe contener 34 símbolos");
}

/**
 * Normaliza el texto antes de calcular el RFC.
  */
export const normalizarTexto = valor => {
    return String(valor ?? "").toUpperCase().replace(/Ñ/g, "\uE000").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\uE000/g, "Ñ").replace(/[’‘`´]/g, "'").replace(/\bMA\.(?=\s|$)/g, "MARIA").replace(/\s+/g, " ").trim();
};

/**
 * Comprueba el contenido del campo requerido por el cálculo de RFC.
  */
const validarCampo = (valor, nombre, obligatorio = true) => {
    if (!obligatorio && (valor === null || valor === undefined || valor === "")) {
        return "";
    }
    if (typeof valor !== "string" || !valor.trim()) {
        const error = new Error(`${nombre} debe ser un texto no vacío`);
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    if (valor.length > 150) {
        const error = new Error(`${nombre} no puede superar 150 caracteres`);
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    if (!/^[\p{L}\p{M}\s.'’‘`´-]+$/u.test(valor)) {
        const error = new Error(`${nombre} contiene caracteres no admitidos`);
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    if (!/[\p{L}]/u.test(valor)) {
        const error = new Error(`${nombre} debe contener letras`);
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    return valor.trim();
};

/**
 * Valida la fecha de nacimiento utilizada para formar el RFC.
  */
export const validarFechaNacimiento = valor => {
    if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
        const error = new Error("fechaNacimiento debe tener formato YYYY-MM-DD");
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    const [anio, mes, dia] = valor.split("-").map(Number);
    const fecha = new Date(Date.UTC(anio, mes - 1, dia));
    if (anio < 1800 || fecha.getUTCFullYear() !== anio || fecha.getUTCMonth() !== mes - 1 || fecha.getUTCDate() !== dia) {
        const error = new Error("La fecha de nacimiento no existe o no es admitida");
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    if (fecha.getTime() > Date.now()) {
        const error = new Error("La fecha de nacimiento no puede ser futura");
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    return valor.slice(2, 4) + valor.slice(5, 7) + valor.slice(8, 10);
};

/**
 * Separa el nombre en palabras después de aplicar la normalización.
  */
const obtenerPalabras = texto => {
    return normalizarTexto(texto).replace(/([A-ZÑ])'(?=[A-ZÑ])/g, "$1").replace(/[^A-ZÑ\s]/g, " ").split(/\s+/).filter(palabra => palabra && !PARTICULAS.has(palabra));
};

/**
 * Selecciona el nombre que interviene en la formación del RFC.
  */
export const obtenerNombrePrincipal = nombres => {
    const palabras = obtenerPalabras(nombres);
    if (palabras.length > 1 && ["JOSE", "MARIA"].includes(palabras[0])) {
        return palabras[1];
    }
    return palabras[0] ?? "";
};

/**
 * Forma la parte inicial del RFC con los nombres y la fecha de nacimiento.
  */
export const calcularRfcBase = datos => {
    const paterno = obtenerPalabras(datos.apellidoPaterno)[0] ?? "";
    const materno = obtenerPalabras(datos.apellidoMaterno)[0] ?? "";
    const nombre = obtenerNombrePrincipal(datos.nombres);
    if (!paterno || !nombre) {
        const error = new Error("No se identificó un apellido o nombre válido");
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    let letras;
    if (!materno) {
        letras = paterno.slice(0, 2) + nombre.slice(0, 2);
    } else if (paterno.length <= 2) {
        letras = paterno[0] + materno[0] + nombre.slice(0, 2);
    } else {
        const vocal = paterno.slice(1).match(/[AEIOU]/)?.[0] ?? "X";
        letras = paterno[0] + vocal + materno[0] + nombre[0];
    }
    letras = letras.padEnd(4, "X");
    if (INCONVENIENTES.has(letras)) {
        letras = letras.slice(0, 3) + "X";
    }
    return letras + validarFechaNacimiento(datos.fechaNacimiento);
};

// Para homonimia se usa el nombre completo, no se eliminan partículas.
// El anexo VI contempla apóstrofe y punto cuando aparecen aislados.

/**
 * Prepara los caracteres utilizados en el cálculo de la homoclave.
  */
const prepararParaHomonimia = datos => {
    return [datos.apellidoPaterno, datos.apellidoMaterno, datos.nombres].filter(Boolean).map(normalizarTexto).join(" ").split(/\s+/).map(palabra => {
        if (palabra === "'" || palabra === "´") {
            return "APOSTROFE";
        }
        if (palabra === ".") {
            return "PUNTO";
        }
        return palabra.replace(/[^A-ZÑ0-9&]/g, "");
    }).filter(Boolean).join(" ");
};

/**
 * Calcula la homoclave con el algoritmo existente.
  */
export const calcularHomoclave = datos => {
    const nombre = prepararParaHomonimia(datos);
    let numeros = "0";
    for (const caracter of nombre) {
        const valor = VALORES_HOMONIMIA[caracter];
        if (valor === undefined) {
            const error = new Error(`Carácter no admitido en homonimia: ${caracter}`);
            error.status = 400;
            error.code = "RFC_INVALID_DATA";
            throw error;
        }
        numeros += valor;
    }
    let suma = 0;
    for (let i = 0; i < numeros.length - 1; i++) {
        suma += Number(numeros.slice(i, i + 2)) * Number(numeros[i + 1]);
    }
    const ultimasTres = suma % 1000;
    const cociente = Math.floor(ultimasTres / 34);
    const residuo = ultimasTres % 34;
    return SIMBOLOS_HOMONIMIA[cociente] + SIMBOLOS_HOMONIMIA[residuo];
};

/**
 * Calcula el dígito verificador del RFC generado.
  */
export const calcularDigitoVerificador = rfcParcial => {
    if (typeof rfcParcial !== "string" || !/^[A-ZÑ&]{4}\d{6}[A-Z0-9]{2}$/.test(rfcParcial)) {
        const error = new Error("El RFC parcial debe tener 12 caracteres válidos");
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    let suma = 0;
    for (let i = 0; i < rfcParcial.length; i++) {
        suma += VALORES_VERIFICADOR[rfcParcial[i]] * (13 - i);
    }
    const residuo = suma % 11;
    if (residuo === 0) {
        return "0";
    }
    if (residuo === 1) {
        return "A";
    }
    return String(11 - residuo);
};

/**
 * Coordina las validaciones y el cálculo de las partes del RFC.
  */
export const generarRfc = datos => {
    if (!datos || typeof datos !== "object" || datos instanceof Array) {
        const error = new Error("Debes proporcionar los datos de la persona");
        error.status = 400;
        error.code = "RFC_INVALID_DATA";
        throw error;
    }
    const persona = {
        nombres: validarCampo(datos.nombres, "nombres"),
        apellidoPaterno: validarCampo(datos.apellidoPaterno, "apellidoPaterno"),
        apellidoMaterno: validarCampo(datos.apellidoMaterno, "apellidoMaterno", false),
        fechaNacimiento: datos.fechaNacimiento
    };
    const rfcBase = calcularRfcBase(persona);
    const homoclave = calcularHomoclave(persona);
    const digitoVerificador = calcularDigitoVerificador(rfcBase + homoclave);
    return {
        rfcBase,
        homoclave,
        digitoVerificador,
        rfc: rfcBase + homoclave + digitoVerificador
    };
};
