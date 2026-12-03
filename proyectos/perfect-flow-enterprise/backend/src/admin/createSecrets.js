import { generateInfrastructureSecrets } from "../services/infrastructureSecrets.service.js";

try {
    const [environment, purpose = "all"] = process.argv.slice(2);
    const result = generateInfrastructureSecrets(environment, purpose);
    console.log("Entorno:", result.environment);
    console.log("Copia las claves en el entorno de destino. No se modificaron archivos ni bases de datos.");
    for (const [project, fields] of Object.entries(result.projects)) {
        console.log("\n# " + project + (environment === "production" ? " (Config Vars)" : "/.env"));
        for (const [key, value] of Object.entries(fields)) console.log(`${key}=${value}`);
    }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
