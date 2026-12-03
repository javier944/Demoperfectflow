import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Las pruebas de integración local encuentran el proyecto independiente del Demo; no lo incorporan al servidor operativo. */
export const demoProjectRoot = process.env.PF_DEMO_PROJECTS_ROOT ?
    pathToFileURL(resolve(process.env.PF_DEMO_PROJECTS_ROOT) + "/") :
    existsSync(new URL("../../../Demo/client-demo-backend/src/app.js", import.meta.url)) ?
        new URL("../../../", import.meta.url) : new URL("../../../../Demoperfectflow/proyectos/", import.meta.url);
export const demoProjectFile = file => new URL(file, demoProjectRoot);