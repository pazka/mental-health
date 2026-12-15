#!/usr/bin/env node
/**
 * Evals of the model step: for each blank form of a private dataset, the real production path
 * (store upload → pages drawn by pdf.js in a browser → server/generate.js with Claude) builds a model,
 * which is compared with the form's reference model (eval/compare.js). See eval/README.md.
 *
 *   npm run build
 *   ANTHROPIC_API_KEY=… node eval/run.mjs --data ~/mh-eval [--only form-a,form-b] [--examples 2] [--concurrency 2]
 *   node eval/run.mjs --data ~/mh-eval --reference-only     # checks the dataset itself, no API call
 *   node eval/run.mjs --data ~/mh-eval --dry-run            # the whole pipeline, Claude replaced by the reference
 *
 * Dataset (never in the repository): <data>/<form>/blank.pdf (or .png/.jpg) and reference.json,
 * optional hint.txt. Reports go to <data>/reports/<time>/ (report.json, report.md, <form>.model.json,
 * <form>.blocks.json: the PDF's text blocks sent with the pages).
 */
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createStore } from "../server/store.js";
import { joinBlocks, printedIn } from "../dist/textblocks.js";
import { THRESHOLDS, compare, sameWords } from "./compare.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const { values: args } = parseArgs({
  options: {
    data: { type: "string", default: process.env.EVAL_DATA },
    only: { type: "string" },
    examples: { type: "string", default: "2" },
    concurrency: { type: "string", default: "2" },
    runs: { type: "string", default: "50" },
    "reference-only": { type: "boolean", default: false },
    // the whole pipeline with a stand-in for Claude that answers the reference model in pixels:
    // checks rendering, pixel → point conversion and the comparison, without any API call
    "dry-run": { type: "boolean", default: false },
  },
});
if (!args.data) {
  console.error("usage: node eval/run.mjs --data <dataset dir> [--only a,b] [--examples n] [--concurrency n] [--reference-only]");
  process.exit(2);
}
const dataDir = await realpath(resolve(args.data)).catch(() => {
  console.error(`dataset folder not found: ${args.data}`);
  process.exit(2);
});
const realRoot = await realpath(root);
if (`${dataDir}/`.toLowerCase().startsWith(`${realRoot}/`.toLowerCase())) {
  console.error("the dataset must stay outside the repository (CLAUDE.md: never commit a form)");
  process.exit(2);
}
const { validateModel } = await import(join(dist, "model.js"));

/* ---------- dataset ---------- */
const forms = [];
for (const ent of (await readdir(dataDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!ent.isDirectory() || ent.name === "reports") continue;
  const dir = join(dataDir, ent.name);
  const files = await readdir(dir);
  const blank = files.find((f) => /^blank\.(pdf|png|jpe?g)$/i.test(f));
  if (!blank || !files.includes("reference.json")) continue;
  forms.push({
    slug: ent.name,
    blank: join(dir, blank),
    type: { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" }[extname(blank).toLowerCase()],
    reference: await readFile(join(dir, "reference.json"), "utf8")
      .then(JSON.parse)
      .catch((err) => {
        console.error(`${ent.name}/reference.json is not valid JSON: ${err.message}`);
        process.exit(2);
      }),
    hint: files.includes("hint.txt") ? (await readFile(join(dir, "hint.txt"), "utf8")).trim() : undefined,
  });
}
const only = args.only?.split(",").map((s) => s.trim().toLowerCase());
const chosen = only ? forms.filter((f) => only.some((o) => f.slug.toLowerCase().includes(o))) : forms;
if (!chosen.length) {
  console.error(`no form found in ${dataDir} (expected <form>/blank.pdf + <form>/reference.json)`);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = join(dataDir, "reports", stamp);
await mkdir(outDir, { recursive: true });

/* ---------- reference only: the dataset is sound ---------- */
if (args["reference-only"]) {
  const rows = [];
  for (const f of chosen) {
    // a throwaway store, removed at once: it holds a copy of the form
    const tmp = await mkdtemp(join(tmpdir(), "mh-eval-"));
    const store = createStore({ dataDir: tmp, staticDir: dist });
    await store.init();
    let meta;
    try {
      meta = await store.create({ bytes: await readFile(f.blank), type: f.type });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    const problems = validateModel(f.reference, meta.pages);
    const self = compare(f.reference, f.reference, { runs: 10 });
    rows.push({ form: f.slug, pages: meta.pages, valid: !problems.length, problems: problems.slice(0, 5), selfCompare: self.pass });
  }
  await writeFile(join(outDir, "reference.json"), JSON.stringify(rows, null, 2));
  for (const r of rows) console.log(`${r.valid && r.selfCompare ? "ok  " : "FAIL"} ${r.form} (${r.pages} p.)${r.problems.length ? `: ${r.problems.join("; ")}` : ""}`);
  process.exit(rows.every((r) => r.valid && r.selfCompare) ? 0 : 1);
}

if (!process.env.ANTHROPIC_API_KEY && !args["dry-run"]) {
  console.error("ANTHROPIC_API_KEY is not set: the model step needs it (or run with --reference-only).");
  process.exit(2);
}
const { createGenerator, toPoints } = await import("../server/generate.js");

/** Stand-in for Claude (--dry-run): the reference model, positions turned back into pixels. */
function referenceClient(f) {
  return {
    beta: {
      messages: {
        stream: (params) => ({
          finalMessage: async () => {
            const sizes = params.messages[0].content.filter((c) => c.type === "text" && /^Page \d+ : image de/.test(c.text));
            const pages = sizes.map((c) => {
              const [, page, w] = /^Page (\d+) : image de (\d+)/.exec(c.text);
              return { page: +page, width: +w };
            });
            const inverse = pages.map((p) => ({ width: pageWidths[f.slug][p.page], pageWidth: p.width }));
            const model = toPoints(structuredClone(f.reference), inverse);
            asBlockRefs(model, blocksOf[f.slug], f.slug);
            return { content: [{ type: "text", text: "```json\n" + JSON.stringify(model) + "\n```" }], stop_reason: "end_turn", usage: { input_tokens: 0, output_tokens: 0 }, model: "dry-run" };
          },
        }),
      },
    },
  };
}
const pageWidths = {};
const blocksOf = {};
const coverage = {};

/**
 * Dry run: each question and group introduction the PDF's text blocks can give word for word is
 * answered as block references, as Claude is asked to, so the run goes through the same path
 * (references → text on the server); the others are written out, and counted as found when the
 * server's check finds them printed as is. Found / all is reported ("PDF text blocks").
 */
function asBlockRefs(model, pages, slug) {
  const all = (pages || []).flatMap((p) => (p.blocks || []).map((b) => ({ ...b, page: p.page })));
  const find = (text, n, page, y) => {
    const pool = page === undefined ? all : all.filter((b) => b.page === page || b.page === page + 1);
    // starting from the closest block first: a text printed twice is taken at its own place
    const order = [...pool.keys()];
    if (Number.isFinite(y)) order.sort((a, b) => (pool[a].page !== page) - (pool[b].page !== page) || Math.abs(pool[a].y - y) - Math.abs(pool[b].y - y));
    for (const i of order) {
      const start = pool[i];
      const seq = [start];
      if (sameWords(joinBlocks(seq.map((b) => b.text), n), text)) return seq;
      for (let j = i + 1; j < pool.length && seq.length < 12; j++) {
        const b = pool[j];
        const last = seq.at(-1);
        if (b.page === last.page && b.y - last.y > 3 * last.h) break;
        // the same column: starts near the first block's left edge (answer columns are skipped)
        if (b.x < start.x - 30 || b.x > start.x + 60) continue; // a hanging indent after the number is fine
        seq.push(b);
        const joined = joinBlocks(seq.map((x) => x.text), n);
        if (sameWords(joined, text)) return seq;
        if (!sameWords(text.slice(0, joined.length), joined) && joined.length > text.length) break;
      }
    }
    return null;
  };
  let found = 0;
  let total = 0;
  const missing = [];
  for (const g of model.groups) {
    if (g.intro) {
      total++;
      const seq = find(g.intro);
      if (seq) (g.intro = seq.map((b) => `@${b.id}`).join(" ")), found++;
      else if (all.length && printedIn(g.intro, all)) found++;
      else missing.push(`intro of ${g.title}`);
    }
    for (const it of g.items) {
      if (!it.label) continue; // a free row: its wording is typed by the person
      total++;
      const seq = find(it.label, it.n, it.page, it.y);
      if (seq) (it.label = seq.map((b) => `@${b.id}`).join(" ")), found++;
      // not as whole blocks (answer words on the same line): written out, checked by the server
      else if (all.length && printedIn(it.label, all.filter((b) => b.page === it.page || b.page === it.page + 1), (it.choices || g.scale || model.scale || []).map((c) => c.label))) found++;
      else missing.push(it.id);
    }
  }
  coverage[slug] = { found, total, missing };
}

/* ---------- pages drawn by pdf.js in a browser, exactly as the app does ---------- */
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".pfb": "application/octet-stream", ".html": "text/html" };
const page = `<!doctype html><meta charset="utf-8"><script type="module">
import { pagesForModel } from "/pages.js";
window.render = async (b64) => pagesForModel(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
window.ready = true;
</script>`;
const http = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (path === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page);
  const file = join(dist, path);
  if (!file.startsWith(dist)) return res.writeHead(404).end();
  try {
    res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream" }).end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => http.listen(0, "127.0.0.1", r));
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch();
async function renderPages(bytes) {
  const tab = await browser.newPage();
  try {
    await tab.goto(`http://127.0.0.1:${http.address().port}/`);
    await tab.waitForFunction(() => window.ready === true);
    return await tab.evaluate((b64) => window.render(b64), Buffer.from(bytes).toString("base64"));
  } finally {
    await tab.close();
  }
}

/* ---------- one form: a fresh store with the example forms, then the model step ---------- */
const nExamples = Number(args.examples);
const config = { anthropicKey: process.env.ANTHROPIC_API_KEY, llmModel: process.env.APP_LLM_MODEL || "claude-opus-5-5" };

async function evalForm(f) {
  const dir = await mkdtemp(join(tmpdir(), "mh-eval-"));
  const store = createStore({ dataDir: dir, staticDir: dist });
  await store.init();
  try {
    // examples: other forms of the dataset (never the one under test), as the owner marks them
    for (const e of forms.filter((x) => x.slug !== f.slug).slice(0, nExamples)) {
      const m = await store.create({ bytes: await readFile(e.blank), type: e.type });
      await store.saveModel(m.id, e.reference);
      await store.updateMeta(m.id, { example: true });
    }
    const meta = await store.create({ bytes: await readFile(f.blank), type: f.type });
    const pages = await renderPages(await store.source(meta.id));
    pageWidths[f.slug] = pages.map((p) => p.pageWidth);
    blocksOf[f.slug] = pages.map(({ page, blocks }) => ({ page, blocks }));
    let usage = {};
    const log = {
      info: (event, _msg, fields) => event === "model_generated" && (usage = fields),
      warn: (_e, _m, fields) => (usage.error = fields),
      error: () => {},
      debug: () => {},
    };
    const gen = createGenerator({ config, store, log, ...(args["dry-run"] ? { client: referenceClient(f) } : {}) });
    const started = Date.now();
    await gen.start(meta.id, { hint: f.hint, pages });
    let done;
    for (;;) {
      done = await store.get(meta.id);
      if (done.meta.status !== "generating" && !gen.busy(meta.id)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    if (!done.model || done.meta.status !== "ready") return { form: f.slug, error: done.meta.error || "no model", seconds };
    await writeFile(join(outDir, `${f.slug}.model.json`), JSON.stringify(done.model, null, 2));
    await writeFile(join(outDir, `${f.slug}.blocks.json`), JSON.stringify(blocksOf[f.slug], null, 1));
    const result = compare(done.model, f.reference, { runs: Number(args.runs) });
    const blocks = pages.reduce((n, p) => n + (p.blocks?.length || 0), 0);
    // the model step's warning (texts not found word for word in the PDF's text), if any
    return { form: f.slug, seconds, warning: done.meta.error, layout: usage.layout, rounds: usage.rounds, tokensIn: usage.tokens_in, tokensOut: usage.tokens_out, blocks, fromPdf: coverage[f.slug], ...result };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const results = [];
const queue = [...chosen];
await Promise.all(
  Array.from({ length: Math.max(1, Number(args.concurrency)) }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      process.stderr.write(`… ${f.slug}\n`);
      try {
        results.push(await evalForm(f));
      } catch (err) {
        results.push({ form: f.slug, error: String(err?.message || err) });
      }
      const r = results.at(-1);
      process.stderr.write(`${r.error ? "ERR " : r.pass ? "ok  " : "FAIL"} ${f.slug}${r.error ? `: ${r.error}` : ""}\n`);
    }
  }),
);
await browser.close();
http.close();
results.sort((a, b) => a.form.localeCompare(b.form));

/* ---------- report ---------- */
const pct = (n) => (n === undefined ? "–" : `${Math.round(n * 100)} %`);
const lines = [
  `# Model step evals, ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
  "",
  `Model ${args["dry-run"] ? "dry run (reference answered back)" : config.llmModel}, ${nExamples} example form(s), ${args.runs} answer sets per form. Pass marks: ${Object.entries(THRESHOLDS)
    .map(([k, v]) => `${k} ≥ ${pct(v)}`)
    .join(", ")}; positions within 6 pt; no total the reference does not have.`,
  "",
  "| Form | Result | Structure | Wording | Word for word | PDF text blocks | Choices | Totals | Positions | Fields | Total places | Total names | Extra totals | Median distance | Rounds | Tokens in/out | Time |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...results.map((r) =>
    r.error
      ? `| ${r.form} | error: ${r.error.slice(0, 80)} | | | | | | | | | | | | | | | ${r.seconds ?? ""} s |`
      : `| ${r.form} | ${r.pass ? "pass" : "**fail**"} | ${r.metrics.structure ? "ok" : `**${r.structure.questions[0]}/${r.structure.questions[1]} q, mark ${r.structure.mark ? "ok" : "differs"}**`} | ${pct(r.metrics.wording)} | ${pct(r.metrics.verbatim)} | ${r.blocks ? `${r.blocks}${r.fromPdf && args["dry-run"] ? ` (${r.fromPdf.found}/${r.fromPdf.total} texts)` : ""}` : "none (scan)"} | ${pct(r.metrics.choices)} | ${pct(r.metrics.totals)} | ${pct(r.metrics.positions)} | ${pct(r.metrics.fields)} | ${pct(r.metrics.outputs)} | ${r.metrics.scoreLabels === 1 ? "ok" : `**${r.scores.labels.filter((l) => !l.ok).map((l) => l.why).join("; ")}**`} | ${r.metrics.extraScores ? `**${r.scores.extra.join(", ")}**` : "none"} | ${r.metrics.positionMedianPt ?? "–"} pt | ${r.rounds ?? ""} | ${r.tokensIn ?? ""}/${r.tokensOut ?? ""} | ${r.seconds} s |`,
  ),
  "",
  `Passed: ${results.filter((r) => r.pass).length} / ${results.length}.`,
];
await writeFile(join(outDir, "report.json"), JSON.stringify(results, null, 2));
await writeFile(join(outDir, "report.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
console.log(`\nDetails: ${outDir}`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
