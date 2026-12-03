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
                    edge: "17",
                    firefox: "50",
                    chrome: "64",
                    safari: "11.1",
                },
                useBuiltIns: "entry",
                corejs: 3,
                // Webpack resuelve import/export durante el empaquetado.
                modules: false,
            },
        ],
    ],
};
