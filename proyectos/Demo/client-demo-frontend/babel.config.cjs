/**
 * Configuración Babel.
 * Mantiene los objetivos y módulos de compilación definidos por el proyecto.
 */
module.exports = {
    presets: [
        [
            "@babel/preset-env",
            {
                targets: {
                    chrome: "90",
                    firefox: "88",
                    edge: "90",
                    safari: "14",
                },
                modules: false,
                useBuiltIns: "usage",
                corejs: 3,
            },
        ],
    ],
};
