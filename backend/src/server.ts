import { createApp } from "./api/app.js";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { createProductionServices } from "./services.js";

const services = await createProductionServices();
// Load the embedding model before accepting questions.
await services.embedder.embedQuery("warm up");
const server = createApp(services).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, "api listening");
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    logger.info("shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
