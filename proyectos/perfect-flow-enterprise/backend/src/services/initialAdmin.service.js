import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import AdminUser from "../models/AdminUser.js";

/** Busca el administrador por rol y conserva las solicitudes públicas pendientes. */
export async function ensureAdministrator({
    model = AdminUser,
    preferredName = "admin",
    initialPassword
} = {}) {
    await model.init();
    for (let suffix = 0; suffix < 1000; suffix++) {
        const admin = await model.findOne({
            role: "admin"
        }).select("active").lean();
        if (admin) {
            if (!admin.active) {
                console.info("El administrador existente está inactivo.");
            }
            return;
        }
        const username = suffix === 0 ? preferredName : preferredName + "." + suffix;
        if (await model.exists({
            username
        })) {
            continue;
        }
        const password = initialPassword || randomBytes(24).toString("base64url");
        try {
            await model.create({
                username,
                role: "admin",
                active: true,
                registrationStatus: "approved",
                passwordHash: await bcrypt.hash(password, 12),
                tokenVersion: 0
            });
        } catch (error) {
            if (error.code === 11000) {
                continue;
            }
            throw error;
        }
        console.log("Usuario:", username);
        console.log("Contraseña:", password);
        console.log("Rol: admin");
        return;
    }
    throw new Error("No se encontró un nombre disponible para el primer administrador.");
}
