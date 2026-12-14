/** mental-health server: `node server/main.js` (container: /app/server/main.js). */

import { createServer } from "node:http";

import { createApp } from "./app.js";
import { createSessions } from "./auth.js";
import { configNamesSet, loadConfig } from "./config.js";
import { createLogger, errField } from "./log.js";
import { loadStatic } from "./static.js";

const config = loadConfig();
const log = createLogger(config.logLevel, process.stdout, { version: config.version });

let staticFiles;
try {
  staticFiles = await loadStatic(config.staticDir);
} catch (err) {
  log.error("startup_failed", "the built front-end could not be loaded", errField(err));
  process.exit(1);
}

// the store imports dist/model.js: load it only once the built front-end is known to be there
const { createStore } = await import("./store.js");
const store = createStore({ dataDir: config.dataDir, staticDir: config.staticDir });
try {
  await store.init();
} catch (err) {
  log.error("startup_failed", "the data directory is not writable", errField(err));
  process.exit(1);
}
const sessions = createSessions({ hours: config.sessionHours });
let generator = null;
// a form left "generating" by a stop is marked as interrupted, with or without a key now
await store.recoverInterrupted().catch((err) => log.warn("recover_failed", "could not check interrupted runs", errField(err)));
if (config.anthropicKey) {
  // model generation (server/generate.js) runs only when the owner set ANTHROPIC_API_KEY
  try {
    const { createGenerator } = await import("./generate.js");
    generator = createGenerator({ config, store, log });
  } catch (err) {
    log.warn("llm_unavailable", "model generation is not available in this version", errField(err));
  }
}

const server = createServer(createApp({ config, staticFiles, log, store, sessions, generator }));
server.requestTimeout = 60 * 1000;
server.headersTimeout = 20 * 1000;
server.keepAliveTimeout = 65 * 1000;

server.listen(config.port, config.host, () =>
  log.info("startup", "listening", {
    port: config.port,
    data_dir: config.dataDir,
    login_configured: !!config.passwordHash,
    llm_configured: !!config.anthropicKey,
    static_files: staticFiles.size,
    log_level: config.logLevel,
    config: configNamesSet(),
  }),
);

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    const started = Date.now();
    log.info("shutdown", "stopping", { signal, uptime_s: Math.round(process.uptime()) });
    server.close(() => {
      log.debug("shutdown_done", "server closed", { dur_ms: Date.now() - started });
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
