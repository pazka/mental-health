/**
 * Capability smoke (DEPLOY.md §3), run INSIDE the container after every deploy
 * (hosh-deploy POST_DEPLOY; non-zero exit = automatic rollback) and in CI:
 *
 *   node /app/server/smoke.js http://127.0.0.1:8000
 *
 * Proves the front-end can load, not just that something answers: the page with its strict CSP and
 * noindex, the PDF filler and pdf-lib (precompressed), 404 on sources, and that the server accepts
 * nothing but reads. One JSON line per check.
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
  return `files=${health.files} version=${health.version}`;
});

await check("page + strict CSP", async () => {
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
});

await check("pdf filler + pdf-lib (brotli)", async () => {
  for (const p of ["/fill.js", "/vendor/pdf-lib.esm.min.js"]) {
    const { res, body } = await get(p, { "accept-encoding": "br" });
    expect(res.status === 200 && body.length > 500, `${p} -> ${res.status}`);
    expect(/javascript/.test(res.headers.get("content-type") || ""), `${p} type ${res.headers.get("content-type")}`);
    expect(res.headers.get("content-encoding") === "br", `${p} encoding ${res.headers.get("content-encoding")}`);
  }
});

await check("dotfiles, sources and listings 404", async () => {
  for (const p of ["/.env", "/.git/config", "/server/main.js", "/package.json", "/../etc/passwd", "/vendor/"]) {
    const { res } = await get(p);
    expect(res.status === 404, `${p} -> ${res.status}`);
  }
});

await check("read-only server", async () => {
  for (const method of ["POST", "PUT", "DELETE"]) {
    const res = await fetch(`${base}/`, { method, body: method === "DELETE" ? undefined : "x" });
    await res.arrayBuffer();
    expect(res.status === 405, `${method} / -> ${res.status}`);
  }
});

console.log(JSON.stringify({ summary: failed ? "FAIL" : "PASS", failed }));
process.exitCode = failed ? 1 : 0;
