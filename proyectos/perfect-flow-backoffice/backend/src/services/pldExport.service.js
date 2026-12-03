import PDFDocument from "pdfkit";
import JSZip from "jszip";
import { createHash } from "node:crypto";

const maxArchiveBytes = 128 * 1024 * 1024;
const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf", "video/mp4": "mp4", "video/webm": "webm" };
const labels = { documentType: "Tipo de identificación", documentIssuer: "Autoridad emisora", documentIdType: "Tipo de número documental", nationalitySource: "Evidencia de nacionalidad", matchesIne: "Domicilio coincide con INE", city: "Ciudad o población", confirmedAt: "Confirmado el", verified: "Verificado", legalName: "Nombre completo", nombres: "Nombre(s)", apellidoPaterno: "Apellido paterno", apellidoMaterno: "Apellido materno",
    fechaNacimiento: "Fecha de nacimiento", curp: "CURP", rfc: "RFC", expiryYear: "Vigencia", documentId: "Número de identificación",
    address: "Domicilio", street: "Calle", exteriorNumber: "Número exterior", interiorNumber: "Número interior", neighborhood: "Colonia",
    postalCode: "Código postal", municipality: "Municipio", state: "Estado", country: "País", raw: "Domicilio de identificación",
    countryOfBirth: "País de nacimiento", nationality: "Nacionalidad", occupation: "Actividad u ocupación", phone: "Teléfono", email: "Correo",
    addressConfirmed: "Domicilio confirmado", fundsOwnAndOnOwnBehalf: "Fondos propios y actúa por cuenta propia", knowsBeneficialOwner: "Conoce beneficiario controlador", beneficialOwnerInfoAvailable: "Dispone de datos del beneficiario", beneficialOwnerName: "Nombre del beneficiario", beneficialOwnerDetails: "Datos disponibles del beneficiario", reviewRequired: "Revisión requerida", reviewedBy: "Operador revisor", reviewedAt: "Fecha de revisión", reason: "Motivo", evidenceReference: "Referencia de evidencia revisada", dataAccurate: "Veracidad declarada",
    privacyNoticeAccepted: "Confirmación del aviso del casino", privacyNoticeAcceptanceSource: "Origen de confirmación del aviso", privacyNoticeVersion: "Versión del aviso (si fue informada)", signatureReference: "Referencia de aceptación",
    acceptedAt: "Fecha de aceptación", recordedAt: "Fecha de registro", recordedBy: "Operador", source: "Origen", satVerified: "RFC verificado ante SAT", pendingNextWithdrawal: "Pendiente para el siguiente retiro",
    verifiedAt: "Fecha de verificación", checkedAt: "Última comprobación", version: "Versión", status: "Estado",
    screening: "Consulta de listas", result: "Resultado", faceMatch: "Coincidencia facial", evidenceStatus: "Estado de evidencia" };
const states = { validated_ine: "INE validada", confirmed_ine: "Confirmado con INE", accepted: "Comprobante aceptado", rejected: "Comprobante rechazado", required: "Pendiente", withdrawal_portal: "Sesión de retiro", customer_confirmed_at_merchant: "El titular confirma aceptación previa con su casino", merchant_recorded: "Registrado por el comercio", verified: "Verificado", pending: "Pendiente", open: "En captura", verifying: "En proceso", failed: "No validado",
    unavailable: "No disponible", review: "Requiere revisión", incomplete: "Incompleto", not_evaluated: "No evaluado",
    complete: "Disponible", provider_evidence: "Evidencia del proveedor", pending_review: "Pendiente de revisión", accepted: "Aceptado", rejected: "Rechazado" };
const fileLabels = { address_proof: "Comprobante de domicilio", fiscal_certificate: "Constancia fiscal", curp_certificate: "Constancia CURP",
    beneficial_owner_declaration: "Constancia firmada de beneficiario controlador", beneficial_owner_identification: "Identificación del beneficiario controlador",
    representation_document: "Documento de representación", privacy_notice_evidence: "Evidencia de aviso de privacidad", other_identification: "Identificación adicional" };
const text = value => value === undefined || value === null || value === "" ? "Pendiente / no informado" : typeof value === "boolean" ? (value ? "Sí" : "No") : Object.hasOwn(states, value) ? states[value] : String(value);
const title = key => labels[key] || fileLabels[key] || key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
const cleanName = value => String(value || "evidencia").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 65);
const error = (status, code, message) => Object.assign(new Error(message), { status, code });

export function expedienteFiles(data) {
    const all = [...(data.documents || []), ...(data.identityAttempts || []).flatMap(attempt => attempt.files || [])];
    const distinct = new Map();
    for (const file of all) {
        if (!/^[a-f0-9]{64}$/i.test(file.storageId || "") || !extensions[file.mimeType])
            throw error(502, "PLD_EVIDENCE_INVALID", "El expediente contiene una referencia de evidencia inválida.");
        if (!distinct.has(file.storageId)) distinct.set(file.storageId, file);
    }
    if (distinct.size > 1000) throw error(413, "PLD_EXPORT_TOO_LARGE", "El expediente excede el límite de una exportación.");
    return [...distinct.values()];
}

export const expedienteChecklist = data => [
    ["Identificación oficial y prueba de vida", data.identity?.verified ? "Verificada; revisar evidencia" : "Pendiente"],
    ["CURP y documentación fiscal", data.fiscal?.verified ? "RFC verificado; revisar constancias cuando correspondan" : data.fiscal?.pendingNextWithdrawal ? "Consulta SAT pendiente para el siguiente retiro" : "RFC pendiente de confirmación"],
    ["Datos y domicilio", data.profileRecorded ? "Registrados; confirmar soporte" : "Pendientes"],
    ["Confirmación del domicilio", data.domicile?.status === "confirmed_ine" ? "Confirmado por el titular; reutiliza la INE" : data.domicile?.status === "accepted" ? "Comprobante revisado" : data.domicile?.status === "pending_review" ? "Comprobante pendiente de revisión" : "Pendiente o requiere revisión"],
    ["Constancia de beneficiario controlador", data.documents?.some(d => d.type === "beneficial_owner_declaration" && d.status === "accepted") ? "Documento registrado y revisado" : "Verificar constancia firmada"],
    ["Propiedad de los recursos y actuación por cuenta propia", data.declarations?.fundsOwnAndOnOwnBehalf === true ? "Declaración afirmativa registrada" : data.declarations?.fundsOwnAndOnOwnBehalf === false ? "Declaración negativa registrada; revisar evidencia" : "Pendiente"],
    ["Revisión documentada de declaraciones", ({ recorded:"Declaraciones registradas", review_pending:"Pendiente de revisión", review_rejected:"Requiere corrección o nueva revisión", review_accepted:"Revisión aceptada" })[data.declarationsStatus] || "Pendiente"],
    ["Identificación de beneficiario controlador", data.declarations?.knowsBeneficialOwner === true ? "Identificar cuando el titular disponga de información" : "Según declaración y situación aplicable"],
    ["Aviso de privacidad", data.declarations?.privacyNoticeAccepted ? (data.declarations.privacyNoticeAcceptanceSource === "customer_confirmed_at_merchant" ? "Titular confirma aceptación previa con el casino" : "Aceptación registrada") : "Pendiente"],
    ["Actividad vulnerable", "México · Juegos con apuesta por internet · LFPIORPI, artículo 17, fracción I"],
    ["Identificación previa", "El casino debe integrar el expediente antes de realizar la actividad vulnerable cuando corresponda; la regla de retiro no sustituye esa obligación."],
    ["Operaciones de juego", "Complementar depósitos y retiros observados con apuestas, premios y demás operaciones financieras del casino; los datos de pagos no acreditan el historial completo de juego."],
    ["Umbrales y avisos", "Identificación: 325 UMA; aviso: 645 UMA, según operaciones y acumulación aplicables. No son límites exclusivos de retiro. Verificar valor vigente y registro del aviso."],
    ["Monitoreo y revisión regulatoria", "Complementar con perfil transaccional, riesgo, listas y PEP, y seguimiento de avisos. Este PDF no certifica cumplimiento ni es un aviso oficial."]
];

export function buildExpedientePdf(data, { clientId, operator, generatedAt = new Date() } = {}) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true, info: { Title: "Perfect Flow | Expediente PLD", Author: "Perfect Flow" } });
        const chunks = [];
        doc.on("data", chunk => chunks.push(chunk)); doc.on("error", reject); doc.on("end", () => resolve(Buffer.concat(chunks)));
        const navy = "#172136", pink = "#A91561", muted = "#53647B", light = "#F0F3F8", width = 505;
        const header = () => {
            doc.rect(0, 0, doc.page.width, 79).fill(navy);
            doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(21).text("PERFECT FLOW", 45, 23);
            doc.font("Helvetica").fontSize(9).text("IDENTIFICACIÓN Y CUMPLIMIENTO  /  CONFIDENCIAL", 45, 52);
            doc.rect(0, 77, doc.page.width, 3).fill(pink); doc.y = 99;
        };
        header(); doc.on("pageAdded", header);
        const space = amount => { if (doc.y + amount > doc.page.height - 60) doc.addPage(); };
        const section = label => { space(49); doc.moveDown(.35); const y=doc.y; doc.rect(45,y,width,23).fill(light); doc.fillColor(pink).font("Helvetica-Bold").fontSize(11).text(label,55,y+6,{width:width-20});doc.y=y+30; };
        const row = (label, value) => {
            space(35);doc.fillColor(muted).font("Helvetica-Bold").fontSize(9).text(label,45,doc.y,{width});
            doc.fillColor(navy).font("Helvetica").fontSize(10).text(text(value),45,doc.y+2,{width});doc.moveDown(.45);
        };
        const fields = (value, prefix="") => {
            if (!value || typeof value !== "object") return row(prefix || "Estado", value);
            for (const [key, item] of Object.entries(value)) {
                const label=prefix ? prefix+" / "+title(key) : title(key);
                if (item && typeof item === "object" && !Array.isArray(item)) fields(item,label);
                else if (Array.isArray(item)) { if(!item.length) row(label,"Sin registros"); else item.forEach((entry,index)=>fields(entry,label+" "+(index+1))); }
                else row(label,item);
            }
        };
        doc.fillColor(navy).font("Helvetica-Bold").fontSize(26).text("Expediente PLD",45,doc.y);
        doc.fillColor(muted).font("Helvetica").fontSize(11).text("Juegos con apuesta por internet · México | Resumen documental y evidencias disponibles");doc.moveDown(.8);
        row("Comercio / usuario",String(clientId||"")+" / "+String(data.websiteUsernameId||""));
        row("Generado por / fecha",String(operator||"")+" / "+generatedAt.toLocaleString("es-MX",{timeZone:"America/Mexico_City"}));
        section("01  Estado del expediente"); for(const [label,value] of expedienteChecklist(data)) row(label,value);
        section("02  Identidad oficial"); fields(data.identityData); fields({ status: data.identity?.status, result: data.identity?.result, faceMatch: data.identity?.faceMatch, evidenceStatus: data.identity?.evidenceStatus, checkedAt: data.identity?.checkedAt });
        section("03  Datos fiscales"); fields(data.fiscalData || data.fiscal);
        section("04  Datos declarados y domicilio"); fields(data.profile); fields(data.domicile, "Domicilio confirmado");
        section("05  Declaraciones del titular"); fields(data.declarations); fields(data.declarationsReview || {status:data.declarationsStatus}, "Revisión documentada");
        section("06  Consentimiento y validación"); fields(data.consent);
        section("07  Actividad y monitoreo"); fields(data.operationalActivity);
        section("08  Inventario de archivos"); const files=expedienteFiles(data);
        if(!files.length) row("Evidencias","Sin archivos archivados");
        files.forEach((file,index)=>row(String(index+1).padStart(2,"0")+" · "+title(file.type||"evidencia"),text(file.status)+" | "+file.mimeType+" | "+(file.size ? Math.round(file.size/1024)+" KiB" : "Tamaño no informado")+" | "+file.storageId));
        const range=doc.bufferedPageRange();
        for(let i=0;i<range.count;i++){doc.switchToPage(i+range.start);doc.fillColor(muted).font("Helvetica").fontSize(8).text("Documento confidencial · Perfect Flow · "+(i+1)+" / "+range.count,45,doc.page.height-55,{width,align:"right",lineBreak:false});}
        doc.end();
    });
}

export async function buildExpedienteZip(data, options, readFile) {
    const files=expedienteFiles(data);
    const declared=files.reduce((sum,file)=>sum+(Number(file.size)||0),0);
    if(declared>maxArchiveBytes) throw error(413,"PLD_EXPORT_TOO_LARGE","El expediente excede los 128 MiB de una exportación; descarga archivos individuales.");
    const zip=new JSZip();
    zip.file("Expediente-PLD.pdf",await buildExpedientePdf(data,options));
    zip.file("expediente.json",JSON.stringify(data,null,2));
    let total=0; const manifest=[];
    for(const [index,file] of files.entries()){
        const result=await readFile(file.storageId);
        if(result?.mimeType!==file.mimeType || typeof result.content!=="string") throw error(502,"PLD_EVIDENCE_INVALID","No se pudo confirmar un archivo del expediente.");
        const bytes=Buffer.from(result.content,"base64");
        if(bytes.toString("base64")!==result.content || !bytes.length || (file.size && bytes.length!==file.size)) throw error(502,"PLD_EVIDENCE_INVALID","Un archivo no coincide con su referencia.");
        total+=bytes.length;
        if(total>maxArchiveBytes) throw error(413,"PLD_EXPORT_TOO_LARGE","El expediente excede el tamaño máximo de exportación.");
        const filename="evidencias/"+String(index+1).padStart(3,"0")+"-"+cleanName(file.type)+"-"+file.storageId.slice(0,12)+"."+extensions[file.mimeType];
        zip.file(filename,bytes);manifest.push({filename,storageId:file.storageId,mimeType:file.mimeType,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});
    }
    zip.file("inventario.json",JSON.stringify({generatedAt:options.generatedAt||new Date(),files:manifest,complete:true},null,2));
    return zip.generateAsync({type:"nodebuffer",compression:"STORE"});
}
