/** Environment-only configuration (box contract rule 6). Secrets (the password hash and the
 *  Anthropic key) come from the owner-written env file; every other value has a box default. */

import { fileURLToPath } from "node:url";

function positive(env, name, fallback) {
  if (!Number.isInteger(fallback) || fallback <= 0) throw new Error(`${name}: bad default ${fallback}`);
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

/** The variables this server reads. The startup line lists the ones that are set, never their values. */
export const CONFIG_NAMES = [
  "APP_PORT", "APP_HOST", "APP_STATIC_DIR", "APP_DATA_DIR", "APP_LOG_LEVEL", "LOG_LEVEL", "APP_VERSION",
  "APP_PASSWORD_HASH", "APP_SESSION_HOURS", "APP_MAX_UPLOAD_MB", "APP_MAX_IMPORT_MB", "ANTHROPIC_API_KEY", "APP_LLM_MODEL",
];

export function configNamesSet(env = process.env) {
  return CONFIG_NAMES.filter((n) => env[n] !== undefined && env[n] !== "");
}

export function loadConfig(env = process.env) {
  const hash = env.APP_PASSWORD_HASH || "";
  if (hash && !/^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(hash)) {
    throw new Error("APP_PASSWORD_HASH is not a scrypt hash (run scripts/set-password.sh)");
  }
  return {
    port: positive(env, "APP_PORT", 8000),
    host: env.APP_HOST || "0.0.0.0",
    staticDir: env.APP_STATIC_DIR || fileURLToPath(new URL("../dist", import.meta.url)),
    dataDir: env.APP_DATA_DIR || "/data",
    logLevel: env.APP_LOG_LEVEL || env.LOG_LEVEL || "info",
    version: env.APP_VERSION || "dev",
    passwordHash: hash,
    sessionHours: positive(env, "APP_SESSION_HOURS", 12),
    // memory: the container has 256 MB; an upload is held in memory, then loaded by pdf-lib
    maxUploadBytes: positive(env, "APP_MAX_UPLOAD_MB", 25) * 1024 * 1024,
    // an import pack is JSON with base64 PDFs: buffer + string + parsed copy + decoded PDFs
    maxImportBytes: positive(env, "APP_MAX_IMPORT_MB", 32) * 1024 * 1024,
    // page images sent for the model step; with one run at a time this keeps the peak well under 256 MB
    maxGenerateBytes: positive(env, "APP_MAX_GENERATE_MB", 16) * 1024 * 1024,
    anthropicKey: env.ANTHROPIC_API_KEY || "",
    llmModel: env.APP_LLM_MODEL || "claude-opus-5-5",
  };
}
