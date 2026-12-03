import mongoose from "mongoose";
import { MONGODB_URI } from "./config.js";

/**
 * Abre la conexión de MongoDB antes de iniciar el servidor.
 */
export async function connectDatabase() {
    if (!/^mongodb(?:\+srv)?:\/\/[^/]+\/[^/?]+/.test(MONGODB_URI)) {
        throw new Error("Configura LANDING_MONGO_URI con la base de datos de la landing.");
    }
    await mongoose.connect(MONGODB_URI);
    console.log("Database is connected");
}
