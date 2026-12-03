import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectInstallationSecrets, prepareLocal, writePrivateFile } from "../installation/prepare-local.js";

/** Reutiliza las reglas del instalador. La consulta y la escritura tienen entradas separadas. */
export class InstallationSecretsService {
    constructor(api = fileURLToPath(new URL("../../", import.meta.url)), options = {}) {
        this.api = path.resolve(api);
        this.base = path.dirname(this.api);
        this.templates = path.join(this.api, "requisitos");
        this.options = options;
    }
    /** Consulta qué requisitos de instalación ya existen y cuáles faltan para cada proyecto. */
    inspect() {
        return inspectInstallationSecrets(this.base, this.templates, this.options);
    }
    /** Completa los requisitos pendientes y devuelve los resultados agrupados por proyecto. */
    async complete() {
        const stateDir = path.join(this.api, ".perfectflow-installation");
        fs.mkdirSync(stateDir, {
            recursive: true,
            mode: 0o700
        });
        const lock = path.join(stateDir, "preparing.lock");
        const fd = fs.openSync(lock, "wx", 0o600);
        const result = {
            created: [],
            copied: [],
            administrator: null
        };
        try {
            const settings = Object.assign({}, this.options, {
                onlyMissing: true,
                onInstalled: (project, entries) => {
                    for (const entry of entries) result[entry.action].push({
                        project,
                        key: entry.key,
                        value: entry.value
                    });
                },
                deliver: groups => {
                    if (groups.administrador) result.administrator = groups.administrador;
                }
            });
            const {
                report
            } = await prepareLocal(this.base, this.templates, settings);
            result.projects = report.projects;
            result.adminStatus = report.administrator;
            const statusFile = path.join(stateDir, "status.json");
            if (result.created.length || result.copied.length || result.administrator) writePrivateFile(statusFile, JSON.stringify(report, null, 2));
            return result;
        } catch (error) {
            // Una escritura ya confirmada debe poder recogerse aunque falle una tarea posterior.
            if (result.created.length || result.copied.length || result.administrator) error.installed = result;
            throw error;
        } finally {
            fs.closeSync(fd);
            fs.unlinkSync(lock);
        }
    }
}
