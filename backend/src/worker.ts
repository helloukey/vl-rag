import { mkdir } from "node:fs/promises";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { createProductionServices } from "./services.js";
import { runWorker } from "./worker/loop.js";

await mkdir(config.UPLOAD_TMP_DIR, { recursive: true });
const services = await createProductionServices();
await services.embedder.embedQuery("warm up");
const controller = new AbortController();
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    logger.info("worker stopping");
    controller.abort();
    setTimeout(() => process.exit(0), 30_000).unref();
  });
}
logger.info("worker started");
await runWorker(services, controller.signal);
process.exit(0);
