/**
 * Logging standard (hosh-management AGENTS.md section 11): the real server, started as the image
 * starts it (`node server/main.js`), writes one JSON object per line with the standard fields. These
 * tests read its stdout: the startup line, the shutdown line, and an error line (a start without the
 * built front-end). Needs `npm run build` first, as `npm test` in CI.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../server/main.js", import.meta.url));
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

let dataDir;
before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mh-log-"));
});
after(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Starts main.js; `lines` holds every stdout line parsed as JSON (a line that is not JSON fails). */
function start(env) {
  const child = spawn(process.execPath, [MAIN], {
    env: { PATH: process.env.PATH, APP_HOST: "127.0.0.1", APP_DATA_DIR: dataDir, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = [];
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 1);
      lines.push(JSON.parse(raw));
    }
  });
  child.stderr.resume();
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, lines, exited };
}

async function waitFor(lines, event, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const line = lines.find((l) => l.event === event);
    if (line) return line;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`no "${event}" line in ${ms} ms; got ${JSON.stringify(lines)}`);
}

function assertStandard(line, level, event) {
  assert.match(line.ts, TS, "ts is UTC ISO 8601 with ms");
  assert.equal(line.level, level);
  assert.equal(line.service, "mental-health");
  assert.equal(line.version, "v9.9.9-test");
  assert.equal(line.event, event);
  assert.equal(typeof line.msg, "string");
  assert.ok(line.msg.length > 0);
}

test("startup and shutdown lines: standard fields, config names without their values", async () => {
  const port = await freePort();
  const { child, lines, exited } = start({ APP_PORT: String(port), APP_VERSION: "v9.9.9-test", APP_SESSION_HOURS: "7" });
  try {
    const up = await waitFor(lines, "startup");
    assertStandard(up, "info", "startup");
    assert.equal(up.port, port);
    assert.equal(up.data_dir, dataDir);
    assert.equal(up.login_configured, false);
    assert.equal(up.llm_configured, false);
    assert.ok(up.static_files > 0, "the built front-end was loaded");
    assert.equal(up.log_level, "info");
    assert.ok(up.config.includes("APP_SESSION_HOURS") && up.config.includes("APP_VERSION"), "config lists the names that are set");
    assert.ok(!JSON.stringify(up).includes('"7"'), "no config value is logged");
    // /healthz is logged at debug only, so a request adds no line at info
    const before = lines.length;
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    child.kill("SIGTERM");
    const down = await waitFor(lines, "shutdown");
    assertStandard(down, "info", "shutdown");
    assert.equal(down.signal, "SIGTERM");
    assert.equal(await exited, 0);
    assert.deepEqual(lines.slice(before).map((l) => l.event), ["shutdown"], "a /healthz request was logged at info");
  } finally {
    child.kill("SIGKILL");
  }
});

test("error line: a start without the built front-end says so with err and exits 1", async () => {
  const missing = join(dataDir, "no-dist-here");
  const { lines, exited } = start({ APP_PORT: String(await freePort()), APP_VERSION: "v9.9.9-test", APP_STATIC_DIR: missing });
  assert.equal(await exited, 1);
  const line = await waitFor(lines, "startup_failed", 1000);
  assertStandard(line, "error", "startup_failed");
  assert.equal(typeof line.err.type, "string");
  assert.equal(typeof line.err.message, "string");
  assert.equal(typeof line.err.stack, "string");
  assert.ok(!lines.some((l) => l.event === "startup"), "no startup line after a failed start");
});
