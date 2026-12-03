/** Carga módulos reales en un contexto DOM controlado. No extrae ni copia funciones del producto. */
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { transformSync } = require("@babel/core");
const presetEnv = require("@babel/preset-env");
export const moduleLoader = (context) => {
    const sandbox = vm.createContext(context);
    const cache = new Map();
    const load = (filename) => {
        const resolved = path.resolve(filename);
        if (resolved.endsWith(".css")) return {};
        if (cache.has(resolved)) return cache.get(resolved).exports;
        const module = { exports: {} };
        cache.set(resolved, module);
        const source = readFileSync(resolved, "utf8");
        const { code } = transformSync(source, {
            filename: resolved,
            babelrc: false,
            configFile: false,
            presets: [[presetEnv, { targets: { node: "24" }, modules: "commonjs" }]],
        });
        const compiled = vm.runInContext(`(function(require,module,exports){${code}\n})`, sandbox, {
            filename: resolved,
        });
        compiled(
            (specifier) => {
                if (!specifier.startsWith("."))
                    throw new Error(`Dependencia no simulada: ${specifier}`);
                return load(path.resolve(path.dirname(resolved), specifier));
            },
            module,
            module.exports,
        );
        return module.exports;
    };
    return load;
};
