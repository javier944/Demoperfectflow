import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

// Un resultado por comercio y mes. Permite reintentar solo los trabajos no terminados.
const billingMonthlyJobSchema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    month: {
        type: String,
        required: true
    },
    status: {
        type: String,
        required: true,
        enum: ["closed", "error"]
    },
    code: {
        type: String,
        default: null
    },
    message: {
        type: String,
        default: null
    },
    date: {
        type: String,
        required: true
    },
    time: {
        type: String,
        required: true
    }
}, {
    timestamps: true,
    versionKey: false,
    collection: "billingusdmonthlyjobs"
});
billingMonthlyJobSchema.index({
    clientId: 1,
    month: 1
}, {
    unique: true
});
export default adminConnection.model("BillingMonthlyJob", billingMonthlyJobSchema);
