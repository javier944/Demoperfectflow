import { element } from "./element.js";
export class ExportExcel {
    /** Inicializa ExportExcel con { text = "Exportar Excel", getFile }. Conserva button para sus métodos. */
    constructor({ text = "Exportar Excel", getFile }) {
        this.button = element("button", "button button--secondary", text);
        this.button.type = "button";
        this.button.addEventListener("click", () => getFile());
    }

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render(parent) {
        parent.appendChild(this.button);
    }
    /** Descarga el Excel recibido; la consulta y los filtros quedan visibles en cada reporte. */
    save(blob, fileName) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

}
