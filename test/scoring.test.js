/**
 * Generic scoring and model validation, on made-up forms only (never a real questionnaire: CLAUDE.md).
 * Needs `npm run build` first (reads dist/).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { allItems, validateModel } from "../dist/model.js";
import { computeScore, fr, score } from "../dist/scoring.js";

const item = (id, extra = {}) => ({ id, label: `Q ${id}`, page: 0, y: 100, opts: [{ x: 1 }, { x: 2 }, { x: 3 }, { x: 4 }], ...extra });
const MODEL = {
  title: "Synthétique",
  mark: "cross",
  scale: [0, 1, 2, 3].map((v) => ({ v, label: String(v) })),
  groups: [
    { title: "A", items: [item("a1"), item("a2"), item("a3")] },
    { title: "B", items: [item("b1"), item("b2", { multi: true })] },
  ],
  footer: { page: 0, x: 40, y: 800 },
};
const answers = (o) => new Map(Object.entries(o));

test("sum, mean, count, max and answered", () => {
  const a = answers({ a1: 3, a2: 1, b1: 2, b2: [0, 3] });
  const s = (def) => computeScore(MODEL, def, a);
  assert.deepEqual(s({ items: "all", agg: "sum" }), { value: 9, answered: 4, items: 5 });
  assert.equal(s({ items: ["a1", "a2", "a3"], agg: "mean" }).value, 2);
  assert.equal(s({ items: "all", agg: "count", countPoints: [2, 3] }).value, 3);
  assert.equal(s({ items: ["a1", "b1"], agg: "max" }).value, 3);
  assert.equal(s({ items: "all", agg: "answered" }).value, 4);
});

test("reversed items, points tables and excluded answers", () => {
  const a = answers({ a1: 0, a2: "na", a3: 3 });
  const rev = { 0: 3, 1: 2, 2: 1, 3: 0 };
  assert.equal(computeScore(MODEL, { items: ["a1", "a3"], agg: "sum", itemPoints: { a1: rev } }, a).value, 6);
  assert.deepEqual(computeScore(MODEL, { items: ["a1", "a2", "a3"], agg: "mean", exclude: ["na"] }, a), { value: 1.5, answered: 2, items: 3 });
  assert.equal(computeScore(MODEL, { items: ["a2"], agg: "sum", points: { na: 0 } }, a).value, 0);
});

test("a score that only applies to some answers (when)", () => {
  const def = { items: ["a2", "a3"], agg: "sum", when: { item: "a1", in: [1] } };
  assert.equal(computeScore(MODEL, def, answers({ a1: 0, a2: 2 })), null);
  assert.equal(computeScore(MODEL, def, answers({ a1: 1, a2: 2 })).value, 2);
});

test("summary, positioned texts and the footer line", () => {
  const model = {
    ...MODEL,
    scores: [
      { id: "t", label: "Total", items: "all", agg: "sum", max: 15, out: [{ page: 0, x: 500, y: 700 }, { page: 0, x: 500, y: 720, format: "answered" }] },
      { id: "m", label: "Moyenne A", items: ["a1", "a2", "a3"], agg: "mean", decimals: 1, out: [{ page: 0, x: 40, y: 740, template: "{label} : {value} ({answered}/{count})" }] },
      { id: "n", label: "Partie B", items: ["b1", "b2"], agg: "sum", max: 6 },
    ],
  };
  const { summary, texts } = score(model, answers({ a1: 1, a2: 2, b1: 3 }));
  assert.deepEqual(summary.map((r) => r.value), ["6 / 15 (3/5 répondus)", "1,5 (2/3 répondus)", "3 / 6 (1/2 répondus)"]);
  assert.deepEqual(texts.map((t) => t.text), ["6", "3", "Moyenne A : 1,5 (2/3)", "Scores calculés automatiquement : partie b 3 / 6"]);
  assert.equal(fr(2), "2");
  assert.equal(fr(1 / 3), "0,33");
});

test("validateModel accepts a good model and names what is wrong in a bad one", () => {
  assert.deepEqual(validateModel(MODEL, 1), []);
  assert.equal(allItems(MODEL).length, 5);
  const bad = structuredClone(MODEL);
  bad.groups[0].items[1].id = "a1";
  bad.groups[1].items[0].page = 4;
  bad.scores = [{ id: "x", label: "X", items: ["nope"], agg: "median" }];
  const errs = validateModel(bad, 2);
  assert.ok(errs.some((e) => /a1/.test(e)), errs.join("\n"));
  assert.ok(errs.some((e) => /page 4/.test(e)), errs.join("\n"));
  assert.ok(errs.some((e) => /median|agg/.test(e)), errs.join("\n"));
  assert.ok(errs.some((e) => /nope/.test(e)), errs.join("\n"));
  assert.ok(validateModel({}, 1).length > 0);
  assert.ok(validateModel(null, 1).length > 0);
  const intro = structuredClone(MODEL);
  intro.groups[0].intro = "Une consigne imprimée.";
  assert.deepEqual(validateModel(intro, 1), []);
  intro.groups[0].intro = 3;
  assert.ok(validateModel(intro, 1).some((e) => /intro/.test(e)));
});

test("validateModel refuses what would break the fill page or the PDF", () => {
  const base = { ...MODEL, fields: [{ key: "nom", label: "Nom", page: 0, x: 10, y: 10 }] };
  const cases = {
    "score without label": { scores: [{ id: "s", items: "all", agg: "sum" }] },
    "when without in": { scores: [{ id: "s", label: "S", items: "all", agg: "sum", when: { item: "a1" } }] },
    "count without countPoints": { scores: [{ id: "s", label: "S", items: "all", agg: "count" }] },
    "comment without position": { comment: { label: "Commentaire" } },
    "choice without v": { scale: [{ label: "un" }, { label: "deux" }, { label: "trois" }, { label: "quatre" }] },
    "field key with a quote": { fields: [{ key: 'a" onmouseover="x', label: "N", page: 0, x: 1, y: 1 }] },
    "item id with markup": { groups: [{ title: "A", items: [item("<b>")] }] },
    "free row without position": { groups: [{ title: "A", items: [item("a1", { free: true })] }] },
    "specify without position": { groups: [{ title: "A", items: [item("a1", { specify: {} })] }] },
    "out without y": { scores: [{ id: "s", label: "S", items: "all", agg: "sum", out: [{ page: 0, x: 1 }] }] },
    "footer off the PDF": { footer: { page: 3, x: 1, y: 1 } },
    "choice field with a numeric value": { fields: [{ key: "s", label: "S", type: "choice", page: 0, y: 5, choices: [{ v: 2, label: "Hiver", x: 1 }] }] },
  };
  assert.deepEqual(validateModel(base, 1), []);
  for (const [name, patch] of Object.entries(cases)) {
    assert.ok(validateModel({ ...base, ...patch }, 1).length > 0, name);
  }
});
