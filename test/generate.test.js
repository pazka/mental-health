// The model step with a fake Claude client: no network, no real form (CLAUDE.md: synthetic forms only).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { PDFDocument } from "../dist/vendor/pdf-lib.esm.min.js";
import Anthropic from "@anthropic-ai/sdk";

import { checkPages, createGenerator, extractJson, toPoints, withText } from "../server/generate.js";
import { createLogger } from "../server/log.js";
import { createStore } from "../server/store.js";

let data;
let store;
const config = { llmModel: "claude-opus-5-5", anthropicKey: "" };
const log = createLogger("error");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

before(async () => {
  data = await mkdtemp(join(tmpdir(), "mh-gen-"));
  store = createStore({ dataDir: data, staticDir: new URL("../dist", import.meta.url).pathname });
  await store.init();
});
after(() => rm(data, { recursive: true, force: true }));

async function newForm(pages = 1) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([600, 800]);
  return store.create({ bytes: Buffer.from(await doc.save()), type: "application/pdf", title: "Synthétique" });
}
// pages drawn at twice the PDF size: 1 pixel = 0.5 point
const pagesFor = (n) => Array.from({ length: n }, (_, i) => ({ page: i, type: "png", data: PNG, width: 1200, height: 1600, pageWidth: 600, pageHeight: 800 }));

/** A made-up two-question form, positions in pixels of 1200 px wide pages. */
const PIXEL_MODEL = () => ({
  version: 1,
  title: "Formulaire synthétique",
  mark: "cross",
  scale: [{ v: 0, label: "Non" }, { v: 1, label: "Oui" }],
  fields: [{ key: "nom", label: "Nom", page: 0, x: 200, y: 100 }],
  groups: [{ title: "Partie A", items: [
    { id: "a1", n: 1, label: "Question un", page: 0, y: 400, opts: [{ x: 800 }, { x: 900 }] },
    { id: "a2", n: 2, label: "Question deux", page: 0, y: 440, opts: [{ x: 800 }, { x: 900, y: 450 }] },
  ] }],
  scores: [{ id: "total", label: "Total", items: "all", agg: "sum", out: [{ page: 0, x: 900, y: 600 }] }],
});

const answer = (text, extra = {}) => ({ content: [{ type: "thinking", thinking: "" }, { type: "text", text }], stop_reason: "end_turn", model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 5 }, ...extra });
const fence = (obj) => "Voici le modèle.\n```json\n" + JSON.stringify(obj) + "\n```";

function fakeClient(replies) {
  const calls = [];
  return {
    calls,
    beta: { messages: { stream(params) {
      calls.push(structuredClone(params));
      const r = replies[Math.min(calls.length - 1, replies.length - 1)];
      return { finalMessage: async () => (r instanceof Error ? Promise.reject(r) : r) };
    } } },
  };
}
async function settle(id) {
  for (let i = 0; i < 200; i++) {
    const { meta } = await store.get(id);
    if (meta.status !== "generating") return store.get(id);
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("still generating");
}

test("toPoints: every position scaled by the page's points per pixel", () => {
  const m = toPoints(PIXEL_MODEL(), pagesFor(1));
  assert.deepEqual(m.fields[0], { key: "nom", label: "Nom", page: 0, x: 100, y: 50 });
  assert.equal(m.groups[0].items[0].y, 200);
  assert.deepEqual(m.groups[0].items[1].opts, [{ x: 400 }, { x: 450, y: 225 }]);
  assert.deepEqual(m.scores[0].out[0], { page: 0, x: 450, y: 300 });
  // per page: a second page drawn at another size has its own factor
  const two = { ...PIXEL_MODEL(), fields: [{ key: "d", label: "D", page: 1, type: "comb", xs: [300, 330], y: 90 }] };
  toPoints(two, [pagesFor(1)[0], { page: 1, type: "png", data: PNG, width: 600, height: 800, pageWidth: 600, pageHeight: 800 }]);
  assert.deepEqual(two.fields[0].xs, [300, 330]);
  assert.equal(two.fields[0].y, 90);
});

test("extractJson: last fenced block, or the outer braces", () => {
  assert.deepEqual(extractJson('a\n```json\n{"a":1}\n```\nb\n```json\n{"b":2}\n```'), { b: 2 });
  assert.deepEqual(extractJson('Le modèle : {"c": {"d": 3}} voilà'), { c: { d: 3 } });
  assert.throws(() => extractJson("pas de JSON"));
});

test("checkPages: one PNG per page, in order, with sane sizes", () => {
  assert.equal(checkPages(pagesFor(2), 2), true);
  assert.equal(checkPages(pagesFor(2), 3), false);
  assert.equal(checkPages(pagesFor(13), 13), false);
  assert.equal(checkPages("x", 1), false);
  assert.equal(checkPages([{ ...pagesFor(1)[0], page: 1 }], 1), false);
  assert.equal(checkPages([{ ...pagesFor(1)[0], data: "<svg>" }], 1), false);
  // JPEG accepted; the signature must match the type; base64 checked to the end; size capped
  assert.equal(checkPages([{ ...pagesFor(1)[0], type: "jpeg", data: "/9j/4AAQSkZJRg==" }], 1), true);
  assert.equal(checkPages([{ ...pagesFor(1)[0], type: "jpeg" }], 1), false);
  assert.equal(checkPages([{ ...pagesFor(1)[0], type: "gif" }], 1), false);
  assert.equal(checkPages([{ ...pagesFor(1)[0], data: PNG + "A".repeat(300) + "<script>" }], 1), false);
  assert.equal(checkPages([{ ...pagesFor(1)[0], data: PNG.slice(0, -2) + "A".repeat(4_500_001) }], 1), false);
  assert.equal(checkPages([{ ...pagesFor(1)[0], width: 0 }], 1), false);
  assert.equal(checkPages([{ ...pagesFor(1)[0], height: "10" }], 1), false);
});

test("a good first answer is saved in points; the request is the documented one", async () => {
  const meta = await newForm();
  const client = fakeClient([answer(fence(PIXEL_MODEL()))]);
  const gen = createGenerator({ config, store, log, client });
  const started = await gen.start(meta.id, { hint: "deux questions", pages: pagesFor(1) });
  assert.equal(started.status, "generating");
  const { meta: done, model } = await settle(meta.id);
  assert.equal(done.status, "ready");
  assert.equal(model.groups[0].items[0].opts[0].x, 400);
  assert.equal(client.calls.length, 1);
  const p = client.calls[0];
  assert.equal(p.model, "claude-opus-5-5");
  assert.deepEqual(p.thinking, { type: "adaptive" });
  assert.equal(p.fallbacks, "default");
  const content = p.messages[0].content;
  const images = content.filter((c) => c.type === "image");
  assert.equal(images.length, 1);
  assert.equal(images[0].source.media_type, "image/png");
  assert.match(content.at(-1).text, /deux questions/);
  // word for word (owner ask 2026-12-15): questions and group introductions, no rewording
  assert.match(p.system, /MOT POUR MOT/);
  assert.match(p.system, /"intro"/);
  assert.match(p.system, /Ne reformule pas/);
});

test("a model with problems gets one correction round, Claude's answer kept as is", async () => {
  const meta = await newForm();
  const broken = PIXEL_MODEL();
  delete broken.groups;
  const client = fakeClient([answer(fence(broken)), answer(fence(PIXEL_MODEL()))]);
  const gen = createGenerator({ config, store, log, client });
  await gen.start(meta.id, { pages: pagesFor(1) });
  const { meta: done } = await settle(meta.id);
  assert.equal(done.status, "ready");
  assert.equal(client.calls.length, 2);
  const second = client.calls[1].messages;
  assert.equal(second.length, 3);
  assert.equal(second[1].role, "assistant");
  assert.equal(second[1].content[0].type, "thinking");
  assert.match(second[2].content, /problèmes/);
});

test("two bad answers: the form shows the error, no model is saved", async () => {
  const meta = await newForm();
  const client = fakeClient([answer("rien d'utile")]);
  const gen = createGenerator({ config, store, log, client });
  await gen.start(meta.id, { pages: pagesFor(1) });
  const { meta: done, model } = await settle(meta.id);
  assert.equal(done.status, "error");
  assert.match(done.error, /Modèle incomplet/);
  assert.equal(model, null);
  assert.equal(client.calls.length, 2);
});

test("refusal and max_tokens stop at once; an earlier model is kept", async () => {
  const meta = await newForm();
  const ok = createGenerator({ config, store, log, client: fakeClient([answer(fence(PIXEL_MODEL()))]) });
  await ok.start(meta.id, { pages: pagesFor(1) });
  await settle(meta.id);

  for (const [stop, msg] of [["refusal", /refusé/], ["max_tokens", /trop longue/]]) {
    const client = fakeClient([answer("", { stop_reason: stop })]);
    const gen = createGenerator({ config, store, log, client });
    await gen.start(meta.id, { pages: pagesFor(1) });
    const { meta: done, model } = await settle(meta.id);
    assert.equal(client.calls.length, 1);
    assert.equal(done.status, "ready", "the earlier model stays usable");
    assert.match(done.error, msg);
    assert.ok(model);
  }
});

test("examples: only ready forms marked as example, as JSON in points", async () => {
  const ex = await newForm();
  await store.saveModel(ex.id, toPoints(PIXEL_MODEL(), pagesFor(1)));
  await store.updateMeta(ex.id, { example: true });
  const meta = await newForm();
  const client = fakeClient([answer(fence(PIXEL_MODEL()))]);
  await createGenerator({ config, store, log, client }).start(meta.id, { pages: pagesFor(1) });
  await settle(meta.id);
  const texts = client.calls[0].messages[0].content.filter((c) => c.type === "text").map((c) => c.text);
  assert.equal(texts.filter((t) => t.startsWith("Exemple")).length, 1);
  assert.match(texts[0], /points PDF/);
  await store.updateMeta(ex.id, { example: false });
});

test("start: 409 while running, 400 on pages that do not match the form", async () => {
  const meta = await newForm(2);
  let release;
  const gate = new Promise((r) => (release = r));
  const client = { beta: { messages: { stream: () => ({ finalMessage: async () => { await gate; return answer(fence({ ...PIXEL_MODEL() })); } }) } } };
  const gen = createGenerator({ config, store, log, client });
  await assert.rejects(gen.start(meta.id, { pages: pagesFor(1) }), (e) => e.status === 400);
  await gen.start(meta.id, { pages: pagesFor(2) });
  await assert.rejects(gen.start(meta.id, { pages: pagesFor(2) }), (e) => e.status === 409);
  release();
  const { meta: done } = await settle(meta.id);
  assert.equal(done.status, "ready");
});

test("network errors end in a short message, never the raw error", async () => {
  const meta = await newForm();
  const gen = createGenerator({ config, store, log, client: fakeClient([new Error("socket hang up")]) });
  await gen.start(meta.id, { pages: pagesFor(1) });
  const { meta: done } = await settle(meta.id);
  assert.equal(done.status, "error");
  assert.doesNotMatch(done.error, /socket/);
  assert.match(done.error, /inattendue/);
});

test("an API error shows its status only", async () => {
  const meta = await newForm();
  const apiErr = new Anthropic.APIError(529, { type: "error", error: { type: "overloaded_error", message: "secret detail" } }, "secret detail", new Headers());
  const gen = createGenerator({ config, store, log, client: fakeClient([apiErr]) });
  await gen.start(meta.id, { pages: pagesFor(1) });
  const { meta: done } = await settle(meta.id);
  assert.equal(done.status, "error");
  assert.equal(done.error, "Erreur de l'API (529).");
});

test("one run at a time on the whole server", async () => {
  const a = await newForm();
  const b = await newForm();
  let release;
  const gate = new Promise((r) => (release = r));
  const client = { beta: { messages: { stream: () => ({ finalMessage: async () => { await gate; return answer(fence(PIXEL_MODEL())); } }) } } };
  const gen = createGenerator({ config, store, log, client });
  await gen.start(a.id, { pages: pagesFor(1) });
  assert.equal(gen.busy(b.id), "busy");
  assert.equal(gen.busy(a.id), "already_running");
  await assert.rejects(gen.start(b.id, { pages: pagesFor(1) }), (e) => e.status === 409 && e.message === "busy");
  release();
  await settle(a.id);
  // the slot is freed once the run's last write is done, a moment after the status shows "ready"
  for (let i = 0; i < 200 && gen.busy(b.id); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(gen.busy(b.id), null);
  await gen.start(b.id, { pages: pagesFor(1) });
  assert.equal((await settle(b.id)).meta.status, "ready");
});

test("recover: a form left generating by a restart is marked interrupted (no key needed)", async () => {
  const meta = await newForm();
  await store.updateMeta(meta.id, { status: "generating" });
  await store.recoverInterrupted();
  const { meta: after } = await store.get(meta.id);
  assert.equal(after.status, "error");
  assert.match(after.error, /interrompue/);
});

test("route: POST /generate answers 202, then 409 while running, 400 on bad pages or body", async () => {
  const { createServer } = await import("node:http");
  const { createApp } = await import("../server/app.js");
  const { createSessions, hashPassword } = await import("../server/auth.js");
  const { loadConfig } = await import("../server/config.js");
  const { loadStatic } = await import("../server/static.js");
  const PASSWORD = "correct horse battery staple";
  const cfg = loadConfig({ APP_STATIC_DIR: new URL("../dist", import.meta.url).pathname, APP_DATA_DIR: data, APP_VERSION: "test", APP_PASSWORD_HASH: await hashPassword(PASSWORD, { N: 1024 }) });
  let release;
  const gate = new Promise((r) => (release = r));
  const client = { beta: { messages: { stream: () => ({ finalMessage: async () => { await gate; return answer(fence(PIXEL_MODEL())); } }) } } };
  const generator = createGenerator({ config, store, log, client });
  const server = createServer(createApp({ config: cfg, staticFiles: await loadStatic(cfg.staticDir), log, store, sessions: createSessions({ hours: 1 }), generator }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const SAME = { "x-requested-with": "fetch" };
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: SAME, body: JSON.stringify({ password: PASSWORD }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const post = (id, body) => fetch(`${base}/api/forms/${id}/generate`, { method: "POST", headers: { cookie, ...SAME }, body });
    const meta = await newForm();
    // while one body is still arriving, a second request is refused before its body is read
    const { request } = await import("node:http");
    const slow = request(`${base}/api/forms/${meta.id}/generate`, { method: "POST", headers: { cookie, ...SAME, "content-length": 1000 } });
    slow.on("error", () => {});
    slow.write("{");
    await new Promise((r) => setTimeout(r, 100));
    const early = await post((await newForm()).id, "{}");
    assert.equal(early.status, 409);
    assert.equal((await early.json()).error, "busy");
    slow.destroy();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await post(meta.id, "[]")).status, 400);
    assert.equal((await post(meta.id, JSON.stringify({ pages: pagesFor(2) }))).status, 400);
    const ok = await post(meta.id, JSON.stringify({ hint: "x".repeat(5000), pages: pagesFor(1) }));
    assert.equal(ok.status, 202);
    assert.equal((await ok.json()).status, "generating");
    assert.equal((await post(meta.id, JSON.stringify({ pages: pagesFor(1) }))).status, 409);
    // another form: refused before its body is read (memory), even a body over the limit
    const other = await newForm();
    const busy = await post(other.id, "x".repeat(17 * 1024 * 1024));
    assert.equal(busy.status, 409);
    assert.equal((await busy.json()).error, "busy");
    // loading a model during the run would be overwritten when it ends: refused
    const put = await fetch(`${base}/api/forms/${meta.id}/model`, { method: "PUT", headers: { cookie, ...SAME }, body: JSON.stringify(PIXEL_MODEL()) });
    assert.equal(put.status, 409);
    // without a session nothing is reachable
    assert.equal((await fetch(`${base}/api/forms/${meta.id}/generate`, { method: "POST", headers: SAME, body: "{}" })).status, 401);
    release();
    assert.equal((await settle(meta.id)).meta.status, "ready");
  } finally {
    release();
    await new Promise((r) => server.close(r));
  }
});

// word for word (owner decision 2026-12-15): the PDF's text in blocks, Claude names the blocks
const BLOCKS = [
  { id: "p0b0", x: 100, y: 300, w: 300, h: 20, text: "Pour chaque phrase, cochez une case." },
  { id: "p0b1", x: 100, y: 400, w: 300, h: 20, text: "1. Je range ma chambre" },
  { id: "p0b2", x: 120, y: 425, w: 300, h: 20, text: "le lundi." },
  { id: "p0b3", x: 100, y: 440, w: 300, h: 20, text: "2. J’arrose les plantes." },
];
const withBlocks = () => pagesFor(1).map((p) => ({ ...p, blocks: structuredClone(BLOCKS) }));
const REFS_MODEL = () => {
  const m = PIXEL_MODEL();
  m.groups[0].intro = "@p0b0";
  m.groups[0].items[0].label = "@p0b1 @p0b2";
  m.groups[0].items[1].label = "@p0b3";
  return m;
};

test("withText: references become the blocks' text, word for word; text written by Claude stays", () => {
  const { model, problems } = withText(REFS_MODEL(), withBlocks());
  assert.deepEqual(problems, []);
  assert.equal(model.groups[0].intro, "Pour chaque phrase, cochez une case.");
  assert.deepEqual(model.groups[0].items.map((i) => i.label), ["Je range ma chambre le lundi.", "J’arrose les plantes."]);
  const typed = PIXEL_MODEL();
  assert.equal(withText(typed, withBlocks()).model.groups[0].items[0].label, "Question un");
  const bad = REFS_MODEL();
  bad.groups[0].items[0].label = "@p0b1 @p0b99";
  bad.groups[0].intro = "@p3b0";
  let r = withText(bad, withBlocks());
  assert.equal(r.problems.length, 2);
  assert.match(r.problems.join(" "), /p0b99/);
  assert.match(r.problems.join(" "), /p3b0/);
  const elsewhere = PIXEL_MODEL();
  elsewhere.scale[0].label = "@p0b1";
  elsewhere.fields[0].label = "@p0b0";
  elsewhere.groups[0].title = "@p0b2";
  elsewhere.scores[0].label = "Total @p0b3";
  r = withText(elsewhere, withBlocks());
  assert.equal(r.problems.length, 4, r.problems.join("\n"));
  assert.ok(r.problems.every((p) => /ne vont que dans/.test(p)));
  // two questions merged: the second one's block is taken twice
  const merged = REFS_MODEL();
  merged.groups[0].items[0].label = "Je range ma chambre le lundi. J’arrose les plantes.";
  r = withText(merged, withBlocks());
  assert.deepEqual(r.unprinted, ["a1"], "runs into the block of numbered question 2");
  const shared = REFS_MODEL();
  shared.groups[0].items[1].label = "@p0b2";
  assert.match(withText(shared, withBlocks()).problems.join(" "), /bloc p0b2 est déjà pris par a1/);
  // the same wording printed in two parts: each question takes the copy at its own place
  const pages = withBlocks();
  pages[0].blocks.push({ id: "p0b4", x: 100, y: 900, w: 300, h: 20, text: "2. J’arrose les plantes." });
  const again = PIXEL_MODEL();
  again.groups[0].items[0].label = "Je range ma chambre le lundi.";
  again.groups[0].items[1].label = "J’arrose les plantes.";
  again.groups[0].items.push({ ...again.groups[0].items[1], id: "a3", n: 2, y: 900, label: "J’arrose les plantes." });
  r = withText(again, pages);
  assert.deepEqual([r.problems, r.unprinted], [[], []]);
});

test("checkPages: text blocks are optional, of their own page, short and well formed", () => {
  assert.equal(checkPages(withBlocks(), 1), true);
  assert.equal(checkPages(pagesFor(1).map((p) => ({ ...p, blocks: [] })), 1), true);
  const cases = [
    (b) => (b[0].id = "p1b0"), // another page's id
    (b) => (b[1].id = "p0b0"), // twice the same id
    (b) => (b[0].text = ""),
    (b) => (b[0].text = "x".repeat(401)),
    (b) => (b[0].x = "100"),
    (b) => (b[0].y = Infinity),
    (b) => b.push(null),
  ];
  for (const change of cases) {
    const pages = withBlocks();
    change(pages[0].blocks);
    assert.equal(checkPages(pages, 1), false, change.toString());
  }
  assert.equal(checkPages(pagesFor(1).map((p) => ({ ...p, blocks: "texte" })), 1), false);
  assert.equal(checkPages(pagesFor(1).map((p) => ({ ...p, blocks: Array.from({ length: 1501 }, (_, k) => ({ ...BLOCKS[0], id: `p0b${k}` })) })), 1), false);
});

test("the blocks are sent with their page; the saved model has the printed text; an unknown block gets a correction round", async () => {
  const meta = await newForm();
  const bad = REFS_MODEL();
  bad.groups[0].items[1].label = "@p0b42";
  const client = fakeClient([answer(fence(bad)), answer(fence(REFS_MODEL()))]);
  const gen = createGenerator({ config, store, log, client });
  await gen.start(meta.id, { pages: withBlocks() });
  const { meta: done, model } = await settle(meta.id);
  assert.equal(done.status, "ready");
  assert.equal(client.calls.length, 2);
  const texts = client.calls[0].messages[0].content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  assert.match(texts, /p0b1 \[100, 400\] : 1\. Je range ma chambre/);
  assert.match(client.calls[1].messages.at(-1).content, /bloc inconnu p0b42/);
  assert.equal(model.groups[0].intro, "Pour chaque phrase, cochez une case.");
  assert.equal(model.groups[0].items[0].label, "Je range ma chambre le lundi.");
  assert.match(client.calls[0].system, /@p0b12 @p0b13/);
});

test("a text Claude writes on a page with blocks must be printed as is: one correction, then kept with a warning", async () => {
  const meta = await newForm();
  const typed = REFS_MODEL();
  typed.groups[0].items[0].label = "Je range ma chambre le lundi."; // as printed: fine
  typed.groups[0].items[1].label = "J’arrose mes plantes."; // reworded
  const client = fakeClient([answer(fence(typed))]);
  const gen = createGenerator({ config, store, log, client });
  await gen.start(meta.id, { pages: withBlocks() });
  const { meta: done, model } = await settle(meta.id);
  assert.equal(client.calls.length, 2, "sent back once");
  assert.match(client.calls[1].messages.at(-1).content, /question a2 : ce texte ne se trouve pas tel quel/);
  assert.doesNotMatch(client.calls[1].messages.at(-1).content, /question a1/);
  assert.equal(done.status, "ready");
  assert.equal(model.groups[0].items[1].label, "J’arrose mes plantes.");
  assert.match(done.error, /1 texte\(s\) ne se retrouvent pas mot pour mot.*a2/);
});

test("pages without blocks (a scan): the text Claude writes is kept, no check", async () => {
  const meta = await newForm();
  const client = fakeClient([answer(fence(PIXEL_MODEL()))]);
  const gen = createGenerator({ config, store, log, client });
  await gen.start(meta.id, { pages: pagesFor(1) });
  const { meta: done } = await settle(meta.id);
  assert.equal(client.calls.length, 1);
  assert.equal(done.error, undefined);
});

test("block references get the same checks: a cut, a skipped line or two questions run together go back, then a warning", () => {
  const pages = pagesFor(1).map((p) => ({
    ...p,
    blocks: [
      { id: "p0b0", x: 100, y: 400, w: 300, h: 20, text: "1. Je range ma chambre" },
      { id: "p0b1", x: 120, y: 425, w: 300, h: 20, text: "et mon bureau" },
      { id: "p0b2", x: 120, y: 450, w: 300, h: 20, text: "le lundi." },
      { id: "p0b3", x: 100, y: 480, w: 300, h: 20, text: "2. J’arrose les plantes." },
      { id: "p0b4", x: 100, y: 520, w: 300, h: 20, text: "Je lis le journal" },
      { id: "p0b5", x: 100, y: 545, w: 300, h: 20, text: "Je lave la voiture" },
    ],
  }));
  const check = (a1, a2 = "@p0b3") => {
    const m = PIXEL_MODEL();
    m.groups[0].items[0].label = a1;
    m.groups[0].items[1].label = a2;
    return withText(m, pages);
  };
  assert.deepEqual(check("@p0b0 @p0b1 @p0b2").layout, []);
  // the number printed apart, given as the first block
  const apart = structuredClone(pages);
  apart[0].blocks.push({ id: "p0b6", x: 60, y: 600, w: 10, h: 20, text: "3" }, { id: "p0b7", x: 100, y: 600, w: 300, h: 20, text: "Je dors." });
  const m3 = PIXEL_MODEL();
  m3.groups[0].items = [{ ...m3.groups[0].items[0], n: 3, y: 600, label: "@p0b6 @p0b7" }];
  const r3 = withText(m3, apart);
  assert.deepEqual([r3.layout, r3.model.groups[0].items[0].label], [[], "Je dors."]);
  assert.match(check("@p0b0").layout[0]?.why ?? "", /s'arrêtent avant la fin/, "cut at a line end");
  assert.match(check("@p0b0 @p0b2").layout[0]?.why ?? "", /sautent une ligne/, "a middle line left out");
  assert.match(check("@p0b0 @p0b1 @p0b2 @p0b3", "@p0b4").layout[0]?.why ?? "", /question suivante/, "into numbered question 2");
  assert.match(check("@p0b0 @p0b1 @p0b2", "@p0b4 @p0b5").layout[0]?.why ?? "", /deux lignes qui commencent/, "two unnumbered questions");
  const colon = structuredClone(pages);
  colon[0].blocks.push({ id: "p0b6", x: 100, y: 570, w: 300, h: 20, text: "Je dors (la nuit)" }, { id: "p0b7", x: 100, y: 595, w: 300, h: 20, text: "7 : Je mange." });
  const mc = PIXEL_MODEL();
  mc.groups[0].items = [{ ...mc.groups[0].items[0], y: 570, label: "@p0b6 @p0b7" }];
  assert.match(withText(mc, colon).layout[0]?.why ?? "", /question suivante/, "into \"7 : \"");
  mc.groups[0].items[0].label = "@p0b6 @p0b5";
  assert.ok(withText(mc, colon).layout.length, "a line ending with ) then a capital");
  // the same, written out by Claude
  assert.match(check("@p0b1 @p0b2").layout[0]?.why ?? "", /commencent au milieu/, "first line left out");
  assert.match(check("@p0b2").layout[0]?.why ?? "", /commencent au milieu/, "last line alone");
  assert.deepEqual(check("et mon bureau le lundi.").unprinted, ["a1"], "typed, first line left out");
  assert.deepEqual(check("Je range ma chambre et mon bureau le lundi.").unprinted, []);
  for (const typed of ["Je range ma chambre", "Je range ma chambre le lundi.", "Je range ma chambre et mon bureau"]) {
    assert.deepEqual(check(typed).unprinted, ["a1"], typed);
  }
  assert.deepEqual(check("Je range ma chambre et mon bureau le lundi.", "Je lis le journal Je lave la voiture").unprinted, ["a2"]);
});

test("the whole step on a layout problem: sent back with the reason, then kept with the warning; a later save clears it", async () => {
  const meta = await newForm();
  const pages = withBlocks();
  const cut = REFS_MODEL();
  cut.groups[0].items[0].label = "@p0b1"; // its second line p0b2 left out
  const client = fakeClient([answer(fence(cut))]);
  const gen = createGenerator({ config, store, log, client });
  await gen.start(meta.id, { pages });
  const { meta: done, model } = await settle(meta.id);
  assert.equal(client.calls.length, 2);
  assert.match(client.calls[1].messages.at(-1).content, /question a1 : ses blocs s'arrêtent avant la fin de la phrase/);
  assert.equal(done.status, "ready");
  assert.match(done.error, /1 texte\(s\).*a1/);
  assert.equal(model.groups[0].items[0].label, "Je range ma chambre");
  model.groups[0].items[0].label = "Je range ma chambre le lundi.";
  const saved = await store.saveModel(meta.id, model);
  assert.equal(saved.error, undefined, "the owner's fix clears the warning");
});
