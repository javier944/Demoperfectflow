/**
 * Definición geométrica de zonas de interés (ROI) sobre una fotografía de INE
 * ya rectificada por OpenCV (relación de aspecto estándar 1.586:1, modelos D/E/F/G/H).
 * Permite ejecutar OCR dedicado por campo eliminando ruido del retrato y patrones de fondo.
 */

export const INE_FRONT_ROIS = Object.freeze({
    NOMBRE: Object.freeze({ x: 0.27, y: 0.16, width: 0.50, height: 0.24, whitelist: null }),
    DOMICILIO: Object.freeze({ x: 0.27, y: 0.37, width: 0.56, height: 0.22, whitelist: null }),
    CURP: Object.freeze({ x: 0.27, y: 0.56, width: 0.48, height: 0.18, whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 " }),
    FECHA_NACIMIENTO: Object.freeze({ x: 0.27, y: 0.48, width: 0.48, height: 0.22, whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/-.: " }),
    VIGENCIA: Object.freeze({ x: 0.50, y: 0.68, width: 0.48, height: 0.24, whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-: " }),
    DATOS_COMPLETOS: Object.freeze({ x: 0.24, y: 0.10, width: 0.74, height: 0.86, whitelist: null })
});

export const INE_BACK_ROIS = Object.freeze({
    MRZ_BAND: Object.freeze({ x: 0.02, y: 0.54, width: 0.96, height: 0.44, whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<" }),
    MRZ_BAND_TOP_FLIP: Object.freeze({ x: 0.02, y: 0.02, width: 0.96, height: 0.44, whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<" }),
    CIC_ID_BAND: Object.freeze({ x: 0.02, y: 0.38, width: 0.96, height: 0.58, whitelist: null })
});

/** Convierte una caja ROI fraccional a coordenadas enteras acotadas dentro de (width, height). */
export function resolveIneRoiRect(roi, width, height) {
    if (!roi || !Number.isFinite(width) || !Number.isFinite(height) || width < 64 || height < 48) return null;
    const left = Math.max(0, Math.min(width - 1, Math.floor(roi.x * width)));
    const top = Math.max(0, Math.min(height - 1, Math.floor(roi.y * height)));
    const rectW = Math.max(1, Math.min(width - left, Math.floor(roi.width * width)));
    const rectH = Math.max(1, Math.min(height - top, Math.floor(roi.height * height)));
    return { left, top, width: rectW, height: rectH };
}

/** Devuelve el catálogo completo de rectángulos ROI para frente o reverso. */
export function extractIneRoiRects(side, width, height) {
    const template = side === "back" || side === "backImage" ? INE_BACK_ROIS : INE_FRONT_ROIS;
    const out = {};
    for (const [name, roi] of Object.entries(template)) {
        const rect = resolveIneRoiRect(roi, width, height);
        if (rect) out[name] = { ...rect, whitelist: roi.whitelist };
    }
    return out;
}
