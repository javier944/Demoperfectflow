import "dotenv/config";
import { inspectConnections } from "./installation-health.js";

const results = await inspectConnections();
for (const [project, state] of Object.entries(results)) {
    console.info(project, state);
    if (!state.endsWith("comprobada")) process.exitCode = 1;
}
