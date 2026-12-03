import ConnectionString from "mongodb-connection-string-url";
import mongoose from "mongoose";

export function demoLabTargetMatches(clientId) {
    const owner = process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID?.trim();
    if (owner && (owner !== "1" || clientId !== owner)) return false;
    const database = process.env.DEMO_LAB_RESET_DB_NAME?.trim();
    if (!clientId || clientId !== process.env.DEMO_LAB_RESET_CLIENT_ID?.trim() ||
        !database || mongoose.connection.name !== database) return false;
    try {
        const mongo = new ConnectionString(process.env.MONGO_URI);
        return decodeURIComponent(mongo.pathname.slice(1)) === database;
    } catch {
        return false;
    }
}

export function registeredDemoUsers(clientId, configured = process.env.DEMO_LAB_RESET_TEST_USER_IDS) {
    if (configured === undefined) return null;
    const ids = configured.split(",").map(id => id.trim());
    if (!demoLabTargetMatches(clientId) || ids.some(id => !/^pf-lab-[a-z0-9-]{1,80}$/.test(id))) return [];
    return [...new Set(ids)].sort();
}

export function isDedicatedDemoLab(clientId) {
    return process.env.DEMO_LAB_DEDICATED === "true" && demoLabTargetMatches(clientId);
}

export function isDemoLabUser(clientId, websiteUsernameId, configured) {
    const users = registeredDemoUsers(clientId, configured);
    return users ? users.includes(websiteUsernameId) : isDedicatedDemoLab(clientId);
}
