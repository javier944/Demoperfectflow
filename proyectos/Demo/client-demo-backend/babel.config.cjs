/**
 * Babel para el backend. Conserva los módulos ES nativos y top-level await.
 * En desarrollo Node ejecuta los archivos directamente; Babel transpila build/.
 */
module.exports = {
    presets: [["@babel/preset-env", {
        targets: { node: "current" },
        modules: false
    }]]
};
