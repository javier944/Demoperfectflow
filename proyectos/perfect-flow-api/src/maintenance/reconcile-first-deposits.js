import "dotenv/config";
import mongoose from "mongoose";
import DepositTransaction from "../models/DepositTransaction.js";
import { reconcileFirstDeposit } from "../services/risk/firstDeposit.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";

/** Examina el historial por comercio y usuario. Con --apply repara únicamente las marcas y avisos faltantes. */
async function run() {
    if (!process.env.MONGO_URI) throw new Error("Configura la URI de PerfectFlow API.");
    const apply = process.argv.includes("--apply");
    const counters = { complete: 0, pending: 0, repaired: 0, missingProfile: 0, missingDeposit: 0 };
    await mongoose.connect(process.env.MONGO_URI, { autoIndex: false });
    try {
        const identities = DepositTransaction.aggregate([
            { $group: { _id: { clientId: "$clientId", websiteUsernameId: "$websiteUsernameId" } } },
        ])
            .allowDiskUse(true)
            .cursor({ batchSize: 100 });
        for await (const group of identities) {
            const result = apply
                ? await inTransaction((session) => reconcileFirstDeposit(group._id, session, true))
                : await reconcileFirstDeposit(group._id, null, false);
            counters[result]++;
        }
        console.log(apply ? "Resultado de la recuperación" : "Resultado de la consulta", counters);
    } finally {
        await mongoose.disconnect();
    }
}

await run();
