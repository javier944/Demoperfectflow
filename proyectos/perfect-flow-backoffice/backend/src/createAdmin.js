import "dotenv/config";
import bcrypt from "bcryptjs";
import { adminConnection } from "./database/connections.js";
import AdminUser from "./models/AdminUser.js";
import { ADMIN_URI } from "./config/index.js";
const username = (process.env.INITIAL_ADMIN_USERNAME || "admin").trim().toLowerCase();
const password = process.env.INITIAL_ADMIN_PASSWORD || "";
if (!ADMIN_URI || !/^[a-z0-9._-]{3,60}$/.test(username) || password.length < 14) {
    throw new Error("Configura BACKOFFICE_MONGO_URI, INITIAL_ADMIN_USERNAME e INITIAL_ADMIN_PASSWORD de mínimo 14 caracteres.");
}
await adminConnection.openUri(ADMIN_URI);
try {
    await AdminUser.init();
    const existing = await AdminUser.findOne({
        username
    });
    if (existing) {
        throw new Error("El administrador ya existe. No se sobrescribe su contraseña.");
    }
    await AdminUser.create({
        username,
        passwordHash: await bcrypt.hash(password, 12),
        role: "admin",
        tokenVersion: 0,
        active: true,
        createdAt: new Date(),
        updatedAt: new Date()
    });
    console.log("Administrador inicial creado correctamente:", username);
} finally {
    await adminConnection.close();
}
