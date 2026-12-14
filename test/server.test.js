import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { brotliCompressSync } from "node:zlib";

import { PDFDocument } from "../dist/vendor/pdf-lib.esm.min.js";
import { CSP, createApp } from "../server/app.js";
import { createSessions, hashPassword } from "../server/auth.js";
import { loadConfig } from "../server/config.js";
import { createLogger } from "../server/log.js";
import { loadStatic } from "../server/static.js";
import { createStore } from "../server/store.js";

let dir;
let data;
let server;
let base;
let sessions;
const BUNDLE = "console.log('bundle');".repeat(100);
const PASSWORD = "correct horse battery staple";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "mh-static-"));
  data = await mkdtemp(join(tmpdir(), "mh-data-"));
  await mkdir(join(dir, "vendor"));
  await writeFile(join(dir, "index.html"), '<!doctype html><script type="module" src="app.js"></script>');
  await writeFile(join(dir, "login.html"), "<!doctype html><title>login</title>");
  await writeFile(join(dir, "login.js"), "// login");
  await writeFile(join(dir, "styles.css"), "body{}");
  await writeFile(join(dir, "app.js"), BUNDLE);
  await writeFile(join(dir, "app.js.br"), brotliCompressSync(BUNDLE));
  await writeFile(join(dir, "vendor", "pdf-lib.esm.min.js"), "export {}");
  await writeFile(join(dir, ".env"), "SECRET=1");
  await writeFile(join(dir, "notes.unknownext"), "x");

  const config = loadConfig({
    APP_STATIC_DIR: dir,
    APP_DATA_DIR: data,
    APP_VERSION: "test",
    APP_PASSWORD_HASH: await hashPassword(PASSWORD, { N: 1024 }),
    APP_MAX_UPLOAD_MB: "1",
  });
  // the store needs the real pdf-lib (built dist/) to check uploads
  const store = createStore({ dataDir: data, staticDir: new URL("../dist", import.meta.url).pathname });
  await store.init();
  sessions = createSessions({ hours: 1 });
  const app = createApp({ config, staticFiles: await loadStatic(dir), log: createLogger("error"), store, sessions });
  server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true });
  await rm(data, { recursive: true, force: true });
});

const get = (path, headers = {}) => fetch(base + path, { headers, redirect: "manual" });
const SAME = { "x-requested-with": "fetch" };
let cookie;
async function login() {
  if (cookie) return cookie;
  const res = await fetch(`${base}/api/login`, { method: "POST", headers: SAME, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(res.status, 200);
  const set = res.headers.get("set-cookie");
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  cookie = set.split(";")[0];
  return cookie;
}
const authed = async (path, opts = {}) =>
  fetch(base + path, { ...opts, redirect: "manual", headers: { cookie: await login(), ...SAME, ...(opts.headers || {}) } });

async function syntheticPdf(pages = 1) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
  return Buffer.from(await doc.save());
}
/** A made-up two-question form: never a real questionnaire (CLAUDE.md). */
const MODEL = {
  title: "Formulaire synthétique",
  mark: "cross",
  scale: [{ v: 0, label: "Non" }, { v: 1, label: "Oui" }],
  groups: [{ title: "Partie A", items: [
    { id: "a1", n: 1, label: "Question un", page: 0, y: 100, opts: [{ x: 400 }, { x: 450 }] },
    { id: "a2", n: 2, label: "Question deux", page: 0, y: 120, opts: [{ x: 400 }, { x: 450 }] },
  ] }],
  scores: [{ id: "total", label: "Total", items: "all", agg: "sum", max: 2, out: [{ page: 0, x: 450, y: 160 }] }],
};

test("healthz reports the front-end, not just a live process", async () => {
  const res = await get("/healthz");
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.status, "ok");
  assert.equal(body.index, true);
  assert.equal(body.pdf_lib, true);
  assert.equal(body.version, "test");
  assert.equal(body.data_writable, true);
  assert.equal(body.login_configured, true);
  assert.equal(body.llm_configured, false);
  const head = await fetch(`${base}/healthz`, { method: "HEAD" });
  assert.equal(head.status, 200);
});

test("without a session: the app is the login page, everything else is hidden", async () => {
  const res = await get("/");
  assert.equal(res.status, 200);
  assert.match(await res.text(), /login/);
  // the same URL is the app once logged in: the login page must never be reused from a cache
  assert.equal(res.headers.get("cache-control"), "private, no-cache");
  assert.match(res.headers.get("vary"), /Cookie/);
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
  for (const path of ["/app.js", "/vendor/pdf-lib.esm.min.js", "/fill.js"]) {
    const r = await get(path);
    await r.arrayBuffer();
    assert.notEqual(r.status, 200, path);
  }
  for (const path of ["/login.html", "/login.js", "/styles.css"]) assert.equal((await get(path)).status, 200, path);
  const forms = await get("/api/forms");
  assert.equal(forms.status, 401);
  const up = await fetch(`${base}/api/forms`, { method: "POST", headers: { ...SAME, "content-type": "application/pdf" }, body: "x" });
  assert.equal(up.status, 401);
});

test("login: wrong password refused, then a brake from the 5th failure", async () => {
  const local = createSessions({ hours: 1, now: () => 0 });
  for (let i = 0; i < 4; i++) local.failed();
  assert.equal(local.lockedFor(), 0);
  local.failed();
  assert.equal(local.lockedFor(), 5000);
  local.succeeded();
  assert.equal(local.lockedFor(), 0);

  const res = await fetch(`${base}/api/login`, { method: "POST", headers: SAME, body: JSON.stringify({ password: "nope" }) });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("set-cookie"), null);
  sessions.succeeded(); // reset the shared brake for the other tests
});

test("login: parallel guesses cannot slip past the brake", async () => {
  const wrong = () => fetch(`${base}/api/login`, { method: "POST", headers: SAME, body: JSON.stringify({ password: "nope" }) });
  const statuses = (await Promise.all(Array.from({ length: 30 }, wrong))).map((r) => r.status);
  sessions.succeeded();
  // one check at a time, and the brake counts each one: no more than the 5 free tries get through
  assert.ok(statuses.filter((c) => c === 401).length <= 5, statuses.join(","));
  assert.ok(statuses.includes(429), statuses.join(","));
});

test("malformed input is a 400, never a 500", async () => {
  for (const body of ["null", "[]", '"x"', "{", '{"password":1}']) {
    const res = await fetch(`${base}/api/login`, { method: "POST", headers: SAME, body });
    assert.equal(res.status, 400, body);
  }
  const up = await authed("/api/forms", { method: "POST", headers: { "content-type": "application/pdf", "x-title": "%E0%A4%A" }, body: await syntheticPdf() });
  assert.equal(up.status, 400);
  for (const body of ["null", '{"forms":"ab"}', '{"forms":[{"pdf":null}]}', '{"forms":[]}', '{"forms":[{"pdf":"JVBERi0=","model":null}]}']) {
    const res = await authed("/api/import", { method: "POST", body });
    assert.equal(res.status, 400, body);
  }
  const { id } = await (await authed("/api/forms", { method: "POST", headers: { "content-type": "application/pdf" }, body: await syntheticPdf() })).json();
  assert.equal((await authed(`/api/forms/${id}`, { method: "PATCH", body: "null" })).status, 400);
  assert.equal((await authed(`/api/forms/${id}/model`, { method: "PUT", body: "null" })).status, 422);
});

test("login: a slow client cannot hold the login lock", async () => {
  const { connect } = await import("node:net");
  const sock = connect(Number(new URL(base).port), "127.0.0.1");
  await new Promise((r) => sock.once("connect", r));
  sock.write("POST /api/login HTTP/1.1\r\nHost: x\r\nX-Requested-With: fetch\r\nContent-Length: 200\r\n\r\n{\"pass");
  await new Promise((r) => setTimeout(r, 50));
  const res = await fetch(`${base}/api/login`, { method: "POST", headers: SAME, body: JSON.stringify({ password: PASSWORD }) });
  sock.destroy();
  assert.equal(res.status, 200);
});

test("a forged or expired cookie is not a session", async () => {
  const res = await get("/api/forms", { cookie: "mh_session=forged" });
  assert.equal(res.status, 401);
  const short = createSessions({ hours: 1, now: () => clock });
  let clock = 0;
  const t = short.create();
  assert.equal(short.valid(t), true);
  clock = 3600_001;
  assert.equal(short.valid(t), false);
});

test("writes from another site are refused (CSRF)", async () => {
  const res = await fetch(`${base}/api/forms`, {
    method: "POST",
    headers: { cookie: await login(), origin: "https://evil.example", "content-type": "application/pdf" },
    body: await syntheticPdf(),
  });
  assert.equal(res.status, 403);
  const noOrigin = await fetch(`${base}/api/logout`, { method: "POST", headers: { cookie: await login() } });
  assert.equal(noOrigin.status, 403);
});

test("forms: upload, model, example, list, source, delete (synthetic form only)", async () => {
  const pdf = await syntheticPdf(2);
  const up = await authed("/api/forms", { method: "POST", headers: { "content-type": "application/pdf", "x-title": encodeURIComponent("Essai é") }, body: pdf });
  assert.equal(up.status, 201);
  const meta = await up.json();
  assert.match(meta.id, /^[a-f0-9]{12}$/);
  assert.equal(meta.pages, 2);
  assert.equal(meta.status, "uploaded");
  assert.equal(meta.title, "Essai é");

  const bad = await authed(`/api/forms/${meta.id}/model`, { method: "PUT", body: JSON.stringify({ ...MODEL, groups: [] }) });
  assert.equal(bad.status, 422);
  assert.ok((await bad.json()).details.length);
  const outOfRange = structuredClone(MODEL);
  outOfRange.groups[0].items[0].page = 2; // pages count from 0: a 2-page PDF has pages 0 and 1
  assert.equal((await authed(`/api/forms/${meta.id}/model`, { method: "PUT", body: JSON.stringify(outOfRange) })).status, 422);

  const ok = await authed(`/api/forms/${meta.id}/model`, { method: "PUT", body: JSON.stringify(MODEL) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).status, "ready");
  assert.equal((await authed(`/api/forms/${meta.id}`, { method: "PATCH", body: JSON.stringify({ example: true }) })).status, 200);

  const { forms } = await (await authed("/api/forms")).json();
  const listed = forms.find((f) => f.id === meta.id);
  assert.equal(listed.questions, 2);
  assert.equal(listed.example, true);
  assert.equal(listed.title, MODEL.title);

  const src = await authed(`/api/forms/${meta.id}/source`);
  assert.equal(src.headers.get("content-type"), "application/pdf");
  assert.match(src.headers.get("cache-control"), /no-store/);
  assert.equal(Buffer.compare(Buffer.from(await src.arrayBuffer()), pdf), 0);

  assert.equal((await authed(`/api/forms/${meta.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await authed(`/api/forms/${meta.id}`)).status, 404);
});

test("uploads: images become a PDF page; other types, junk and big files are refused", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR4nGP4z8DAwMDAxMDAAAAeBQEC3DLX1AAAAABJRU5ErkJggg==",
    "base64",
  );
  const img = await authed("/api/forms", { method: "POST", headers: { "content-type": "image/png" }, body: png });
  assert.equal(img.status, 201);
  const meta = await img.json();
  assert.equal(meta.pages, 1);
  const doc = await PDFDocument.load(Buffer.from(await (await authed(`/api/forms/${meta.id}/source`)).arrayBuffer()));
  assert.deepEqual(Object.values(doc.getPage(0).getSize()), [595, 842]);

  assert.equal((await authed("/api/forms", { method: "POST", headers: { "content-type": "text/html" }, body: "<p>" })).status, 415);
  assert.equal((await authed("/api/forms", { method: "POST", headers: { "content-type": "application/pdf" }, body: "not a pdf" })).status, 400);
  const big = await authed("/api/forms", { method: "POST", headers: { "content-type": "application/pdf" }, body: Buffer.alloc(1024 * 1024 + 10) });
  assert.equal(big.status, 413);
  assert.equal((await authed("/api/forms/zzz")).status, 404);
  assert.equal((await authed("/api/forms/0123456789ab/../../etc")).status, 404);
});

test("import: a pack of synthetic forms", async () => {
  const pdf = (await syntheticPdf()).toString("base64");
  const res = await authed("/api/import", { method: "POST", body: JSON.stringify({ forms: [{ model: MODEL, pdf, example: true }, { model: { title: "x" }, pdf }] }) });
  assert.equal(res.status, 201);
  const { created } = await res.json();
  assert.equal(created.length, 2);
  const [a, b] = await Promise.all(created.map(async (id) => (await (await authed(`/api/forms/${id}`)).json()).meta));
  assert.equal(a.status, "ready", a.error);
  assert.equal(a.example, true);
  assert.equal(b.status, "error");
});

test("import is all or nothing: one unreadable PDF leaves no form behind", async () => {
  const before = (await (await authed("/api/forms")).json()).forms.length;
  const pdf = (await syntheticPdf()).toString("base64");
  const res = await authed("/api/import", { method: "POST", body: JSON.stringify({ forms: [{ model: MODEL, pdf }, { model: MODEL, pdf: Buffer.from("not a pdf").toString("base64") }] }) });
  assert.equal(res.status, 400);
  assert.equal((await (await authed("/api/forms")).json()).forms.length, before);
});

test("generation is refused when no LLM key is configured", async () => {
  const pdf = await syntheticPdf();
  const { id } = await (await authed("/api/forms", { method: "POST", headers: { "content-type": "application/pdf" }, body: pdf })).json();
  assert.equal((await authed(`/api/forms/${id}/generate`, { method: "POST", body: "{}" })).status, 503);
});

test("logout ends the session", async () => {
  const c = await login();
  const res = await authed("/api/logout", { method: "POST" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await get("/api/forms", { cookie: c })).status, 401);
  cookie = undefined;
});

test("index.html: strict CSP, security headers, revalidated", async () => {
  const res = await get("/", { cookie: await login() });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.equal(res.headers.get("content-security-policy"), CSP);
  assert.match(CSP, /script-src 'self'(;|$)/);
  assert.match(CSP, /connect-src 'self'(;|$)/);
  assert.doesNotMatch(CSP, /unsafe-inline|unsafe-eval/);
  assert.match(CSP, /frame-ancestors 'none'/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(res.headers.get("cache-control"), "private, no-cache");
});

test("app module: brotli when accepted, identity otherwise, revalidated hourly", async () => {
  const c = await login();
  const br = await get("/app.js", { "accept-encoding": "gzip, br", cookie: c });
  assert.equal(br.status, 200);
  assert.equal(br.headers.get("content-encoding"), "br");
  assert.equal(br.headers.get("cache-control"), "private, max-age=3600");
  assert.equal(await br.text(), BUNDLE); // fetch inflates it

  const plain = await get("/app.js", { "accept-encoding": "identity", cookie: c });
  assert.equal(plain.headers.get("content-encoding"), null);
  assert.equal(await plain.text(), BUNDLE);
  assert.notEqual(plain.headers.get("etag"), br.headers.get("etag"));
});

test("pinned pdf-lib is immutable", async () => {
  const c = await login();
  const lib = await get("/vendor/pdf-lib.esm.min.js", { cookie: c });
  assert.match(lib.headers.get("cache-control"), /immutable/);
  assert.equal((await get("/index.html", { cookie: c })).headers.get("cache-control"), "private, no-cache");
});

test("conditional GET answers 304", async () => {
  const c = await login();
  const first = await get("/app.js", { "accept-encoding": "identity", cookie: c });
  await first.arrayBuffer();
  const again = await get("/app.js", {
    "accept-encoding": "identity",
    cookie: c,
    "if-none-match": first.headers.get("etag"),
  });
  assert.equal(again.status, 304);
});

test("only files that were built are served: no dotfiles, traversal or listings", async () => {
  for (const path of [
    "/.env",
    "/notes.unknownext",
    "/app.js.br",
    "/vendor/",
    "/%2e%2e/%2e%2e/etc/passwd",
    "/vendor/..%2f..%2findex.html",
    "/server/main.js",
  ]) {
    const res = await get(path, { cookie: await login() });
    await res.arrayBuffer();
    assert.equal(res.status, 404, path);
  }
});

test("pages cannot be written: only the API takes writes", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await fetch(`${base}/`, { method, body: "x", headers: { cookie: await login() } });
    await res.arrayBuffer();
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
  }
});

test("config rejects nonsense", () => {
  assert.throws(() => loadConfig({ APP_PORT: "abc" }), /APP_PORT/);
  assert.equal(loadConfig({}).port, 8000);
  assert.throws(() => loadConfig({ APP_PASSWORD_HASH: "plaintext" }), /APP_PASSWORD_HASH/);
  const defaults = loadConfig({});
  assert.equal(defaults.maxUploadBytes, 25 * 1024 * 1024);
  assert.equal(defaults.maxImportBytes, 32 * 1024 * 1024);
  assert.equal(defaults.sessionHours, 12);
  assert.throws(() => loadConfig({ APP_MAX_UPLOAD_MB: "lots" }), /APP_MAX_UPLOAD_MB/);
});
