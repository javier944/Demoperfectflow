/**
 * OpenCV.js local, versionado y sin evaluación dinámica en los portales.
 * La adaptación se aplica al recurso de salida, nunca a node_modules.
 * Emscripten: libembind.js y libemval.js (DYNAMIC_EXECUTION=0).
 */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { gzipSync } = require("node:zlib");

const expectedHash = "b873c8211421da7b9bf41ae157a923f05a46a0b8d3e5904c44c6f3ad6d39a1bd";
const asset = "opencv-5.0.0.js";

function replaceSection(source, start, end, replacement) {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first);
    if (first === -1 || last === -1) {
        throw new Error("OpenCV: revisa los límites de la adaptación CSP.");
    }
    return source.slice(0, first) + replacement + source.slice(last);
}

function writeOpenCVAsset(destination) {
    const original = require.resolve("@techstark/opencv-js");
    const bytes = fs.readFileSync(original);
    if (createHash("sha256").update(bytes).digest("hex") !== expectedHash) {
        throw new Error("OpenCV: cambió la compilación versionada; revisa su compatibilidad CSP.");
    }
    // Invocadores Embind equivalentes a los de compilación sin DYNAMIC_EXECUTION.
    // Conservan la adaptación de tipos, retorno y destructores del módulo WASM,
    // pero no generan código JavaScript a partir de cadenas.
    let source = replaceSection(bytes.toString("utf8"), "function createJsInvoker(", "var heap32VectorToArray=", `
function craftInvokerFunction(humanName, argTypes, classType, cppInvokerFunc, cppTargetFunc, isAsync) {
    if (argTypes.length < 2) throwBindingError("Invalid argument types");
    const instanceMethod = argTypes[1] !== null && classType !== null;
    const needsStack = usesDestructorStack(argTypes);
    return createNamedFunction(humanName, function(...values) {
        const destructors = needsStack ? [] : null;
        const wired = [];
        const start = instanceMethod ? 1 : 2;
        for (let i = start; i < argTypes.length; i++) {
            wired.push(argTypes[i].toWireType(destructors, i === 1 ? this : values[i - 2]));
        }
        const finish = result => {
            if (needsStack) runDestructors(destructors);
            else wired.forEach((value, index) => {
                const destroy = argTypes[start + index].destructorFunction;
                if (destroy !== null) destroy(value);
            });
            if (!argTypes[0].isVoid) return argTypes[0].fromWireType(result);
        };
        const result = cppInvokerFunc(cppTargetFunc, ...wired);
        return isAsync ? Promise.resolve(result).then(finish) : finish(result);
    });
}
`);
    source = replaceSection(source, "var __emval_create_invoker=", "var __emval_get_property=", `
var __emval_create_invoker = (argCount, argTypesPtr, kind) => {
    const [returnType, ...parameters] = emval_lookupTypes(argCount, argTypesPtr);
    const readParameters = parameters.map(type => type.readValueFromPointer.bind(type));
    const returnWire = returnType.toWireType.bind(returnType);
    const invoke = (handle, methodName, destructorsRef, args) => {
        const values = readParameters.map((read, index) => read(args + index * 8));
        let result;
        switch (kind) {
            case 0: result = Emval.toValue(handle)(...values); break;
            case 1: result = Emval.toValue(handle)[getStringOrSymbol(methodName)](...values); break;
            case 2: result = Reflect.construct(Emval.toValue(handle), values); break;
            case 3: result = values[0]; break;
            default: throw new Error("Invalid emval invoker");
        }
        if (!returnType.isVoid) return emval_returnValue(returnWire, destructorsRef, result);
    };
    return emval_addMethodCaller(createNamedFunction("emvalInvoker", invoke));
};
`);
    if (/\bnew Function\s*\(|\beval\s*\(/.test(source)) {
        throw new Error("OpenCV: la salida contiene evaluación dinámica.");
    }
    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(path.join(destination, asset), source, "utf8");
    fs.writeFileSync(path.join(destination, asset + ".gz"), gzipSync(source, { level: 6 }));
    fs.copyFileSync(path.join(path.dirname(original), "../LICENSE"), path.join(destination, "opencv-LICENSE.txt"));
}

module.exports = { asset, writeOpenCVAsset };
