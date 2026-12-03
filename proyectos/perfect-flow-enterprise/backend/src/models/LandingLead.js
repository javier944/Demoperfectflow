/** Contacto capturado por la landing y consultado desde Enterprise. */
import { Schema } from "mongoose";
import { landingConnection } from "../database/connections.js";
import { readOnly } from "./readOnly.js";
const leadSchema = new Schema({
    name: {
        type: String,
        required: true,
        trim: true,
        minlength: 2,
        maxlength: 120
    },
    email: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
        maxlength: 254
    },
    mobile: {
        type: String,
        required: true,
        trim: true,
        maxlength: 25
    },
    message: {
        type: String,
        required: true,
        trim: true,
        minlength: 10,
        maxlength: 2000
    }
}, {
    timestamps: true,
    versionKey: false
});
leadSchema.index({
    createdAt: -1,
    _id: -1
});
leadSchema.plugin(readOnly);
export default landingConnection.model("LandingLead", leadSchema, "leads");
