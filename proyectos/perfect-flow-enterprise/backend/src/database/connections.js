import mongoose from "mongoose";

// Los modelos se vinculan a su conexión antes de abrirla; no dependen de la conexión global.
export const adminConnection = mongoose.createConnection();
// Perfect Flow solo se consulta desde Enterprise/Backoffice. Requiere una credencial MongoDB con rol read.
export const sourceConnection = mongoose.createConnection();
export const landingConnection = mongoose.createConnection();
