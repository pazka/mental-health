/**
 * Capability smoke (DEPLOY.md §3), run INSIDE the container after every deploy
 * (hosh-deploy POST_DEPLOY; non-zero exit = automatic rollback) and in CI:
 *
 *   node /app/server/smoke.js http://127.0.0.1:8000
 *
 * Proves the app can work, not just that something answers: data volume writable, the login page
 * with its strict CSP and noindex, the app and the forms API hidden without a session, cross-site
 * writes refused, 404 on sources. One JSON line per check. (No login here: the smoke never sees the
 * owner's password.) With SMOKE_PASSWORD set (CI only, throwaway hash), it also logs in and runs a
 * write round-trip on the data volume: upload a made-up PDF, save a model, read it back, delete it.
 */

const base = (process.argv[2] || `http://127.0.0.1:${process.env.APP_PORT || 8000}`).replace(/\/$/, "");
let failed = 0;

async function check(name, fn) {
  try {
    const detail = await fn();
    console.log(JSON.stringify({ check: name, ok: true, ...(detail ? { detail } : {}) }));
  } catch (err) {
    failed += 1;
    console.log(JSON.stringify({ check: name, ok: false, detail: err?.message || String(err) }));
  }
}

function expect(cond, message) {
  if (!cond) throw new Error(message);
}

const get = async (path, headers = {}) => {
  const res = await fetch(base + path, { redirect: "manual", headers });
  const body = Buffer.from(await res.arrayBuffer());
  return { res, body, text: body.toString("utf8") };
};

let health = {};
await check("healthz", async () => {
  const { res, text } = await get("/healthz");
  health = JSON.parse(text);
  expect(res.status === 200 && health.status === "ok" && health.index === true && health.pdf_lib === true, `${res.status} ${text}`);
  expect(health.data_writable === true, "data volume not writable");
  return `files=${health.files} forms=${health.forms} login=${health.login_configured} llm=${health.llm_configured} version=${health.version}`;
});

await check("login page + strict CSP", async () => {
  const r = await get("/");
  const csp = r.res.headers.get("content-security-policy") || "";
  expect(r.res.status === 200 && /text\/html/.test(r.res.headers.get("content-type")), `status ${r.res.status}`);
  for (const d of ["default-src 'self'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "form-action 'none'"]) {
    expect(csp.includes(d), `CSP lacks ${d}: ${csp}`);
  }
  expect(!csp.includes("unsafe-inline") && !csp.includes("unsafe-eval"), `CSP allows inline/eval: ${csp}`);
  expect(r.res.headers.get("x-content-type-options") === "nosniff", "nosniff missing");
  expect(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(r.text), "inline script in index.html");
  expect(!/https?:\/\//.test(r.text.replace(/<!--[\s\S]*?-->/g, "")), "absolute URL in index.html (CDN?)");
  expect(/noindex/.test(r.res.headers.get("x-robots-tag") || ""), "X-Robots-Tag noindex missing");
  expect(/login\.js/.test(r.text), "/ without a session is not the login page");
});

await check("login assets (brotli)", async () => {
  for (const p of ["/login.js", "/styles.css"]) {
    const { res, body } = await get(p, { "accept-encoding": "br" });
    expect(res.status === 200 && body.length > 100, `${p} -> ${res.status}`);
    expect(res.headers.get("content-encoding") === "br", `${p} encoding ${res.headers.get("content-encoding")}`);
  }
});

await check("app and forms hidden without a session", async () => {
  for (const p of ["/app.js", "/fill.js", "/vendor/pdf-lib.esm.min.js"]) {
    const { res } = await get(p);
    expect(res.status === 404, `${p} -> ${res.status}`);
  }
  const { res } = await get("/api/forms");
  expect(res.status === 401, `/api/forms -> ${res.status}`);
});

await check("dotfiles, sources and listings 404", async () => {
  for (const p of ["/.env", "/.git/config", "/server/main.js", "/package.json", "/../etc/passwd", "/vendor/"]) {
    const { res } = await get(p);
    expect(res.status === 404, `${p} -> ${res.status}`);
  }
});

await check("writes: pages refuse them, cross-site API writes refused", async () => {
  for (const method of ["POST", "PUT", "DELETE"]) {
    const res = await fetch(`${base}/`, { method, body: method === "DELETE" ? undefined : "x" });
    await res.arrayBuffer();
    expect(res.status === 405, `${method} / -> ${res.status}`);
  }
  const res = await fetch(`${base}/api/forms`, { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/pdf" }, body: "x" });
  await res.arrayBuffer();
  expect(res.status === 403, `cross-site POST /api/forms -> ${res.status}`);
});

if (process.env.SMOKE_PASSWORD) {
  await check("logged-in round-trip on /data", async () => {
    const H = { "x-requested-with": "fetch" };
    const call = async (path, opts = {}) => {
      const res = await fetch(base + path, { ...opts, headers: { ...H, ...(cookie ? { cookie } : {}), ...(opts.headers || {}) } });
      const body = Buffer.from(await res.arrayBuffer());
      return { res, body, json: () => JSON.parse(body.toString("utf8")) };
    };
    let cookie;
    const login = await call("/api/login", { method: "POST", body: JSON.stringify({ password: process.env.SMOKE_PASSWORD }) });
    expect(login.res.status === 200, `login -> ${login.res.status}`);
    cookie = (login.res.headers.get("set-cookie") || "").split(";")[0];
    const app = await call("/app.js");
    expect(app.res.status === 200, `/app.js with a session -> ${app.res.status}`);
    const { PDFDocument } = await import(new URL("../dist/vendor/pdf-lib.esm.min.js", import.meta.url).href);
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    const pdf = Buffer.from(await doc.save());
    const up = await call("/api/forms", { method: "POST", headers: { "content-type": "application/pdf", "x-title": "smoke" }, body: pdf });
    expect(up.res.status === 201, `upload -> ${up.res.status} ${up.body}`);
    const { id } = up.json();
    try {
      const model = {
        title: "smoke",
        mark: "cross",
        scale: [{ v: 0, label: "non" }, { v: 1, label: "oui" }],
        groups: [{ title: "A", items: [{ id: "q1", label: "q", page: 0, y: 100, opts: [{ x: 100 }, { x: 150 }] }] }],
      };
      const put = await call(`/api/forms/${id}/model`, { method: "PUT", body: JSON.stringify(model) });
      expect(put.res.status === 200 && put.json().status === "ready", `model -> ${put.res.status} ${put.body}`);
      const src = await call(`/api/forms/${id}/source`);
      expect(src.res.status === 200 && Buffer.compare(src.body, pdf) === 0, `source -> ${src.res.status}`);
    } finally {
      const del = await call(`/api/forms/${id}`, { method: "DELETE" });
      expect(del.res.status === 200, `delete -> ${del.res.status}`);
    }
    const out = await call("/api/logout", { method: "POST" });
    expect(out.res.status === 200, `logout -> ${out.res.status}`);
    return "upload, model, source, delete";
  });
}

console.log(JSON.stringify({ summary: failed ? "FAIL" : "PASS", failed }));
process.exitCode = failed ? 1 : 0;
