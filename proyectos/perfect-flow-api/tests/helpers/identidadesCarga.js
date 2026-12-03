/** Casos fijos de regresión. El RFC esperado es un cálculo local con homoclave y dígito verificador. */
export const identidades = [
    { nombres: "ELENA", apellidoPaterno: "MORA", apellidoMaterno: "SOTO", fechaNacimiento: "1988-02-29", esperado: "MOSE8802298H1" },
    { nombres: "DIEGO", apellidoPaterno: "NAVA", apellidoMaterno: "LUNA", fechaNacimiento: "1991-11-08", esperado: "NALD911108TZ2" },
    { nombres: "INES", apellidoPaterno: "RUIZ", apellidoMaterno: "VEGA", fechaNacimiento: "1993-04-17", esperado: "RUVI930417SW1" },
    { nombres: "PABLO", apellidoPaterno: "SOLIS", apellidoMaterno: "RIVERA", fechaNacimiento: "1986-12-03", esperado: "SORP8612037Q3" },
];

/** Cada jugador recibe un identificador independiente, incluso si tiene un homónimo. */
export function datosDeCarga(index) {
    const person = identidades[index % identidades.length];
    return {
        websiteUsernameId: "regresion-" + (9401 + index),
        customerName: [person.nombres, person.apellidoPaterno, person.apellidoMaterno].join(" "),
        nombres: person.nombres,
        apellidoPaterno: person.apellidoPaterno,
        apellidoMaterno: person.apellidoMaterno,
        fechaNacimiento: person.fechaNacimiento,
    };
}
