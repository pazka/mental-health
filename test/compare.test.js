// eval/compare.js on made-up forms (CLAUDE.md: never a real questionnaire).
import assert from "node:assert/strict";
import { test } from "node:test";

import { compare, matchItems, norm, similarity } from "../eval/compare.js";

const REF = () => ({
  version: 1,
  title: "Formulaire synthétique",
  mark: "cross",
  scale: [{ v: 0, label: "Jamais" }, { v: 1, label: "Parfois" }, { v: 2, label: "Souvent" }],
  groups: [{ title: "Partie A", items: [
    { id: "a1", n: 1, label: "Je range ma chambre le lundi.", page: 0, y: 100, opts: [{ x: 400 }, { x: 440 }, { x: 480 }] },
    { id: "a2", n: 2, label: "J’arrose les plantes du balcon.", page: 0, y: 130, opts: [{ x: 400 }, { x: 440 }, { x: 480 }] },
    { id: "a3", n: 3, label: "Je lis le journal au petit déjeuner.", page: 0, y: 160, opts: [{ x: 400 }, { x: 440 }, { x: 480 }] },
  ] }],
  scores: [
    { id: "total", label: "Total", items: "all", agg: "sum", itemPoints: { a3: { 0: 2, 1: 1, 2: 0 } } },
    { id: "nb", label: "Réponses", items: "all", agg: "answered" },
  ],
});

test("norm and similarity: case, accents, apostrophes and punctuation do not count", () => {
  assert.equal(norm("J’arrose  les PLANTES, du balcon !"), "j'arrose les plantes du balcon");
  assert.equal(similarity("Été", "ete"), 1);
  assert.ok(similarity("Je range ma chambre", "Je range sa chambre") > 0.9);
  assert.ok(similarity("Je range ma chambre", "Le chat dort") < 0.5);
  assert.equal(similarity("", "x"), 0);
});

test("the same model passes everything", () => {
  const r = compare(REF(), REF());
  assert.equal(r.pass, true);
  assert.deepEqual(
    { s: r.metrics.structure, w: r.metrics.wording, c: r.metrics.choices, t: r.metrics.totals, p: r.metrics.positions },
    { s: 1, w: 1, c: 1, t: 1, p: 1 },
  );
});

test("ids, small spelling differences and 3 pt offsets do not count", () => {
  const g = REF();
  g.groups[0].items.forEach((it, i) => {
    it.id = `q${i + 1}`;
    it.y += 3;
  });
  g.groups[0].items[1].label = "J'arrose les plantes du balcon";
  g.scores[0].itemPoints = { q3: { 0: 2, 1: 1, 2: 0 } };
  const r = compare(g, REF());
  assert.equal(r.pass, true, JSON.stringify(r.metrics));
});

test("a reversed item forgotten: totals differ", () => {
  const g = REF();
  delete g.scores[0].itemPoints;
  const r = compare(g, REF());
  assert.equal(r.pass, false);
  assert.ok(r.metrics.totals < 0.5);
  assert.ok(r.scores.diffs.length > 0);
});

test("choices worth 1 to 3 instead of 0 to 2: choices and totals fail", () => {
  const g = REF();
  g.scale = g.scale.map((c) => ({ ...c, v: c.v + 1 }));
  g.scores[0].itemPoints = { a3: { 1: 2, 2: 1, 3: 0 } };
  const r = compare(g, REF());
  assert.equal(r.metrics.choices, 0);
  assert.ok(r.metrics.totals < 0.5);
});

test("marks 10 pt off: positions fail, with the distances", () => {
  const g = REF();
  for (const it of g.groups[0].items) for (const o of it.opts) o.x += 10;
  const r = compare(g, REF());
  assert.equal(r.metrics.positions, 0);
  assert.equal(r.metrics.positionMedianPt, 10);
  assert.equal(r.pass, false);
});

test("a missing question: structure fails, the others are still matched by their text", () => {
  const g = REF();
  g.groups[0].items.splice(1, 1);
  const r = compare(g, REF());
  assert.equal(r.metrics.structure, 0);
  assert.equal(r.metrics.unmatched, 1);
  assert.deepEqual(r.items.map((i) => i.gen), ["a1", null, "a3"]);
});

test("matchItems: questions found by their text even when the order differs", () => {
  const ref = REF().groups[0].items;
  const gen = [ref[2], ref[0], ref[1]].map((it, i) => ({ ...it, id: `g${i}` }));
  assert.deepEqual(matchItems(gen, ref).map((m) => m.g), [1, 2, 0]);
});

test("another mark type: structure fails", () => {
  const r = compare({ ...REF(), mark: "circle" }, REF());
  assert.equal(r.metrics.structure, 0);
  assert.equal(r.pass, false);
});
