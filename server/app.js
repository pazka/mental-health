/**
 * HTTP surface of mental-health.hosh.it, a private single-user tool:
 *   - public:  /healthz, the login page and what it needs, POST /api/login
 *   - behind the login (session cookie): the app, and the forms API (store.js) on the data volume
 * Answers to a form never reach the server: the browser fills the PDF itself.
 */

import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { COOKIE, parseCookies, verifyPassword } from "./auth.js";
import { errField } from "./log.js";
import { serveStatic } from "./static.js";

/** A request slower than this is logged at warn (AGENTS.md section 11). */
export const SLOW_MS = 1000;

/** Files a visitor without a session may load (the login page and its assets). */
const PUBLIC = new Set(["/login.html", "/login.js", "/styles.css", "/favicon.svg"]);
const UPLOAD_TYPES = new Set(["application/pdf", "image/png", "image/jpeg"]);

/** The edge's X-Request-Id when it is a plain token, else a new one. */
export function requestId(header) {
  const v = Array.isArray(header) ? header[0] : header;
  return typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v) ? v : randomUUID();
}

/** The route template of a path: never the raw path or its query string. */
export function routeOf(method, pathname, staticFiles) {
  if (pathname === undefined) return "(invalid)";
  if (pathname === "/healthz") return "/healthz";
  if (pathname.startsWith("/api/")) {
    return pathname
      .replace(/^\/api\/forms\/[a-f0-9]{12}/, "/api/forms/:id")
      .replace(/[^a-z/:_-]/gi, "")
      .slice(0, 60);
  }
  if (pathname === "/" || pathname === "/index.html") return "/";
  if (!staticFiles.has(pathname)) return "(not found)";
  return pathname.startsWith("/vendor/") ? "/vendor/*" : "/:file";
}

/** Everything is same-origin: no CDN, no third-party script, no framing, no inline code. */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "frame-src 'self' blob:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS = {
  "Content-Security-Policy": CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  // private tool: never indexed
  "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
};

function json(res, status, body, method = "GET") {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
  });
  res.end(method === "HEAD" ? undefined : data);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > limit) return reject(Object.assign(new Error("too large"), { status: 413 }));
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error("too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (what) => Object.assign(new Error(what), { status: 400 });

const parseJson = (buf) => {
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    throw Object.assign(new Error("bad json"), { status: 400 });
  }
};

export function createApp({ config, staticFiles, log, store, sessions, generator, now = () => performance.now() }) {
  let loginBusy = false;
  let generateBody = false;
  const llm = () => !!generator?.enabled;
  const secureCookie = (req) => req.headers["x-forwarded-proto"] === "https";

  /** Same-origin check for every write: the browser sends Origin on POST/PUT/PATCH/DELETE. */
  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    if (!origin) return req.headers["x-requested-with"] === "fetch";
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

  async function healthz() {
    // proves the app can serve its pages AND write to its data volume
    const probe = join(config.dataDir, ".healthz");
    let dataWritable = false;
    try {
      await writeFile(probe, String(Date.now()));
      await rm(probe, { force: true });
      dataWritable = true;
    } catch {}
    const forms = await store.list().then((l) => l.length).catch(() => -1);
    return {
      status: dataWritable && staticFiles.has("/index.html") ? "ok" : "degraded",
      version: config.version,
      files: staticFiles.size,
      index: staticFiles.has("/index.html"),
      pdf_lib: staticFiles.has("/vendor/pdf-lib.esm.min.js"),
      data_writable: dataWritable,
      forms,
      login_configured: !!config.passwordHash,
      llm_configured: llm(),
      uptime_s: Math.round(process.uptime()),
    };
  }

  async function api(req, res, pathname, authed) {
    const m = req.method;
    if (pathname === "/api/login" && m === "POST") {
      if (!config.passwordHash) return json(res, 503, { error: "login_not_configured" });
      // one password check at a time: parallel guesses cannot slip past the brake while scrypt runs
      // the body is read BEFORE taking the lock, so a slow client cannot hold it; between the check
      // and setting the lock there is no await
      const body = parseJson(await readBody(req, 4096));
      const password = isObj(body) && typeof body.password === "string" ? body.password : null;
      if (password === null) return json(res, 400, { error: "bad_body" });
      const wait = sessions.lockedFor();
      if (wait || loginBusy) return json(res, 429, { error: "locked", retry_s: Math.max(1, Math.ceil(wait / 1000)) });
      loginBusy = true;
      try {
        if (!(await verifyPassword(password, config.passwordHash))) {
          sessions.failed();
          log.warn("login_failed", "wrong password");
          return json(res, 401, { error: "bad_password" });
        }
        sessions.succeeded();
        res.setHeader("Set-Cookie", sessions.cookie(sessions.create(), secureCookie(req)));
        log.info("login", "owner logged in");
        return json(res, 200, { ok: true });
      } finally {
        loginBusy = false;
      }
    }
    if (!authed) return json(res, 401, { error: "login_required" });
    if (pathname === "/api/logout" && m === "POST") {
      sessions.destroy(parseCookies(req.headers.cookie)[COOKIE]);
      res.setHeader("Set-Cookie", sessions.clearCookie(secureCookie(req)));
      return json(res, 200, { ok: true });
    }
    if (pathname === "/api/session" && m === "GET") return json(res, 200, { ok: true, llm: llm() });
    if (pathname === "/api/forms" && m === "GET") return json(res, 200, { forms: await store.list() });
    if (pathname === "/api/forms" && m === "POST") {
      const type = String(req.headers["content-type"] || "").split(";")[0].trim();
      if (!UPLOAD_TYPES.has(type)) return json(res, 415, { error: "pdf_png_or_jpeg_only" });
      let title;
      try {
        title = decodeURIComponent(String(req.headers["x-title"] || "")).slice(0, 200);
      } catch {
        throw bad("bad_title");
      }
      const meta = await store.create({ bytes: await readBody(req, config.maxUploadBytes), type, title });
      log.info("form_uploaded", "form uploaded", { pages: meta.pages, type, redrawn: !!meta.redrawn });
      return json(res, 201, meta);
    }
    if (pathname === "/api/import" && m === "POST") {
      // a pack exported by an earlier install or prepared offline: { forms: [{ model, pdf (base64), example }] }
      const pack = parseJson(await readBody(req, config.maxImportBytes));
      const list = isObj(pack) && Array.isArray(pack.forms) ? pack.forms : null;
      if (!list || !list.length || list.length > 100) throw bad("bad_pack");
      if (!list.every((f) => isObj(f) && typeof f.pdf === "string" && f.pdf.length && isObj(f.model))) throw bad("bad_pack");
      const created = [];
      // all or nothing: if one PDF is unreadable, the forms already created by this pack are removed
      try {
        for (const f of list) {
          const meta = await store.create({ bytes: Buffer.from(f.pdf, "base64"), type: "application/pdf", title: String(f.model.title ?? "").slice(0, 200) });
          // a pack model is positioned on the PDF as it was: a redraw (turned or cropped pages) may move it
          if (meta.redrawn) log.warn("form_redrawn", "imported PDF was made upright: check its positions in the editor", { pages: meta.pages });
          try {
            await store.saveModel(meta.id, f.model);
            await store.updateMeta(meta.id, { example: f.example === true });
          } catch (err) {
            await store.updateMeta(meta.id, { status: "error", error: (err.details || [err.message]).join("; ").slice(0, 500) });
          }
          created.push(meta.id);
        }
      } catch (err) {
        await Promise.all(created.map((id) => store.remove(id).catch(() => {})));
        throw err;
      }
      log.info("forms_imported", "pack imported", { count: created.length });
      return json(res, 201, { created });
    }
    const fm = /^\/api\/forms\/([a-f0-9]{12})(\/(source|model|generate))?$/.exec(pathname);
    if (!fm) return json(res, 404, { error: "not_found" });
    const [, id, , sub] = fm;
    if (!sub && m === "GET") return json(res, 200, await store.get(id));
    if (!sub && m === "PATCH") {
      const body = parseJson(await readBody(req, 4096));
      if (!isObj(body)) throw bad("bad_body");
      const patch = {};
      if (typeof body.example === "boolean") patch.example = body.example;
      if (typeof body.title === "string" && body.title.trim()) patch.title = body.title.trim().slice(0, 200);
      return json(res, 200, await store.updateMeta(id, patch));
    }
    if (!sub && m === "DELETE") {
      await store.remove(id);
      log.info("form_deleted", "form deleted");
      return json(res, 200, { ok: true });
    }
    if (sub === "source" && (m === "GET" || m === "HEAD")) {
      const pdf = await store.source(id);
      res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": pdf.length, "Cache-Control": "private, no-store" });
      return res.end(m === "HEAD" ? undefined : pdf);
    }
    if (sub === "model" && m === "PUT") {
      const body = parseJson(await readBody(req, 2 * 1024 * 1024));
      // a model loaded during a run would be overwritten silently when the run ends
      if ((await store.get(id)).meta.status === "generating") return json(res, 409, { error: "generating" });
      const meta = await store.saveModel(id, body);
      return json(res, 200, meta);
    }
    if (sub === "generate" && m === "POST") {
      if (!llm()) return json(res, 503, { error: "llm_not_configured" });
      // one run at a time server-wide (memory), refused before the body is read; `generateBody`
      // covers the time a body is being read, before the run itself marks the server busy
      const busy = generator.busy(id) ?? (generateBody ? "busy" : null);
      if (busy) return json(res, 409, { error: busy });
      generateBody = true;
      let meta;
      try {
        // the page images drawn by the owner's browser (see public/pages.js)
        const body = parseJson(await readBody(req, config.maxGenerateBytes));
        if (!isObj(body)) throw bad("bad_body");
        const hint = typeof body.hint === "string" ? body.hint.slice(0, 2000) : undefined;
        meta = await generator.start(id, { hint, pages: body.pages });
      } finally {
        generateBody = false; // from here the run itself (if any) keeps the server busy
      }
      return json(res, 202, meta);
    }
    return json(res, 405, { error: "method_not_allowed" });
  }

  return async function handle(req, res) {
    const start = now();
    const reqId = requestId(req.headers["x-request-id"]);
    res.setHeader("X-Request-Id", reqId);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);

    let pathname;
    try {
      pathname = new URL(req.url, "http://local").pathname;
    } catch {
      pathname = undefined;
    }
    let route = "(invalid)";
    let failure = null;
    // Requests are not logged at info (Traefik has them): only a 5xx, a slow answer, and /healthz never
    // above debug, whatever its status (the container healthcheck calls it every 30 s).
    res.on("close", () => {
      const durMs = Math.round(now() - start);
      const fields = { req_id: reqId, method: req.method, route, status: res.statusCode, dur_ms: durMs };
      if (!res.writableFinished) fields.aborted = true;
      const extra = failure ? errField(failure, [req.url, pathname]) : {};
      const event = failure ? "request_failed" : "http";
      if (route === "/healthz") log.debug(event, "healthz", { ...fields, ...extra });
      else if (res.statusCode >= 500 && res.statusCode !== 503) log.error(event, "server error", { ...fields, ...extra });
      else if (durMs > SLOW_MS && !route.endsWith("/generate")) log.warn("http", "slow request", fields);
      else log.debug("http", "request", fields);
    });

    try {
      route = routeOf(req.method, pathname, staticFiles);
      if (pathname === undefined) return json(res, 400, { error: "bad_url" });
      const authed = sessions.valid(parseCookies(req.headers.cookie)[COOKIE]);

      if (pathname === "/healthz") {
        if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method_not_allowed" });
        return json(res, 200, await healthz(), req.method);
      }
      if (pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) return json(res, 403, { error: "cross_origin" });
        return await api(req, res, pathname, authed);
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        return json(res, 405, { error: "method_not_allowed" });
      }
      const onReadError = (err) =>
        log.error("static_read_failed", "a built file could not be read", { req_id: reqId, method: req.method, route, ...errField(err, [req.url, pathname]) });
      if (!authed && !PUBLIC.has(pathname)) {
        // the app itself is behind the login: pages go to the login page, anything else is a 404
        if (pathname === "/" || pathname === "/index.html") return serveStatic(staticFiles, req, res, "/login.html", onReadError);
        return json(res, 404, { error: "not_found" }, req.method);
      }
      if (!serveStatic(staticFiles, req, res, pathname, onReadError)) json(res, 404, { error: "not_found" }, req.method);
    } catch (err) {
      if (err.status && err.status < 500) {
        if (err.cause) log.warn("request_refused", "request refused", { req_id: reqId, route, error: err.message, ...errField(err.cause, [req.url, pathname]) });
        if (!res.headersSent) json(res, err.status, { error: err.message, ...(err.details ? { details: err.details } : {}) });
        return;
      }
      failure = err;
      if (!res.headersSent) json(res, 500, { error: "internal" }, req.method);
      else res.destroy();
    }
  };
}
