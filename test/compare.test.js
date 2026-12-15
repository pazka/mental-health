// eval/compare.js on made-up forms (CLAUDE.md: never a real questionnaire).
import assert from "node:assert/strict";
import { test } from "node:test";

import { compare, matchItems, norm, printed, sameScoreLabel, sameTemplate, sameWords, similarity } from "../eval/compare.js";

const REF = () => ({
  version: 1,
  title: "Formulaire synthétique",
  mark: "cross",
  scale: [{ v: 0, label: "Jamais" }, { v: 1, label: "Parfois" }, { v: 2, label: "Souvent" }],
  groups: [{ title: "Partie A", intro: "Pour chaque phrase, cochez la case qui ressemble le plus à votre semaine (une seule case).", items: [
    { id: "a1", n: 1, label: "Je range ma chambre le lundi.", page: 0, y: 100, opts: [{ x: 400 }, { x: 440 }, { x: 480 }] },
    { id: "a2", n: 2, label: "J’arrose les plantes du balcon.", page: 0, y: 130, opts: [{ x: 400 }, { x: 440 }, { x: 480 }] },
    { id: "a3", n: 3, label: "Je lis le journal au petit déjeuner.", page: 0, y: 160, opts: [{ x: 400 }, { x: 440 }, { x: 480 }] },
  ] }],
  fields: [
    { key: "nom", label: "Nom", page: 0, x: 80, y: 40 },
    { key: "date", label: "Date", page: 0, type: "comb", xs: [300, 312, 324], y: 40 },
  ],
  scores: [
    { id: "total", label: "Total", items: "all", agg: "sum", itemPoints: { a3: { 0: 2, 1: 1, 2: 0 } }, out: [{ page: 0, x: 480, y: 200 }] },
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

test("ids and 3 pt offsets do not count; a missing full stop is close wording but not word for word", () => {
  const g = REF();
  g.groups[0].items.forEach((it, i) => {
    it.id = `q${i + 1}`;
    it.y += 3;
  });
  g.groups[0].items[1].label = "J'arrose les plantes du balcon";
  g.scores[0].itemPoints = { q3: { 0: 2, 1: 1, 2: 0 } };
  let r = compare(g, REF());
  assert.equal(r.metrics.wording, 1);
  assert.equal(r.metrics.verbatim < 1, true);
  assert.equal(r.pass, false, "word for word since 2026-12-15");
  g.groups[0].items[1].label = "J'arrose les plantes du balcon.";
  r = compare(g, REF());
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

test("a question moved to another page at the same x and y: positions fail", () => {
  const g = REF();
  g.groups[0].items[0].page = 1;
  const r = compare(g, REF());
  assert.ok(r.metrics.positions < 0.9);
  assert.equal(r.pass, false);
});

test("header fields removed, or written elsewhere: fields fail", () => {
  const none = REF();
  delete none.fields;
  assert.equal(compare(none, REF()).metrics.fields, 0);
  const moved = REF();
  moved.fields[1].xs = [300, 330, 360];
  const r = compare(moved, REF());
  assert.equal(r.metrics.fields, 0.5);
  assert.equal(r.pass, false);
  assert.deepEqual(r.fields.map((f) => f.ok), [true, false]);
});

test("a total written 500 pt away on the PDF: outputs fail", () => {
  const g = REF();
  g.scores[0].out[0].y += 500;
  const r = compare(g, REF());
  assert.equal(r.metrics.outputs, 0);
  assert.equal(r.pass, false);
});

test("multi-choice dropped: choices fail", () => {
  const ref = REF();
  ref.groups[0].items[0].multi = true;
  const r = compare(REF(), ref);
  assert.ok(r.metrics.choices < 0.95);
});

test("an invented total (not on the paper form) fails, even next to correct ones", () => {
  const g = REF();
  g.scores.push({ id: "sev", label: "Sévérité", items: "all", agg: "max" });
  const r = compare(g, REF());
  assert.equal(r.metrics.extraScores, 1);
  assert.deepEqual(r.scores.extra, ["Sévérité"]);
  assert.equal(r.pass, false);
});

test("a total with another name is still the same total; totals are paired one to one", () => {
  const g = REF();
  g.scores = [{ ...g.scores[0], id: "t", label: "Score total" }, { ...g.scores[1], id: "n", label: "Les réponses" }];
  const r = compare(g, REF());
  assert.deepEqual(r.scores.matched, ["t", "n"]);
  assert.equal(r.metrics.totals, 1);
  assert.equal(r.pass, true, JSON.stringify(r.metrics));
});

test("a field key written on two pages is paired once per page", () => {
  const ref = REF();
  ref.fields.push({ key: "nom", label: "Nom", page: 1, x: 80, y: 40 });
  const r = compare(structuredClone(ref), ref);
  assert.equal(r.metrics.fields, 1);
});

test("a total renamed or written with a judgement fails, even with the same calculation", () => {
  const renamed = REF();
  renamed.scores[0].label = "Score de gravité";
  assert.equal(compare(renamed, REF()).metrics.scoreLabels, 0.5);
  assert.equal(compare(renamed, REF()).pass, false);
  const replaced = REF();
  replaced.scores[1].label = "Sévérité";
  const r = compare(replaced, REF());
  assert.equal(r.pass, false);
  assert.match(r.scores.labels[1].why, /judgement/);
  const tpl = REF();
  tpl.scores[0].out[0].template = "{value} — sévère";
  assert.equal(compare(tpl, REF()).pass, false);
  // a judgement word the paper form itself prints is not counted against
  const ref = REF();
  ref.scores[0].label = "Total de gravité";
  const same = REF();
  same.scores[0].label = "Total gravité";
  assert.equal(compare(same, ref).metrics.scoreLabels, 1);
});

test("a choice header field with its values swapped fails", () => {
  const ref = REF();
  ref.fields.push({ key: "genre", label: "Genre", page: 0, type: "choice", y: 60, choices: [{ v: "F", label: "Femme", x: 100 }, { v: "H", label: "Homme", x: 160 }] });
  assert.equal(compare(structuredClone(ref), ref).metrics.fields, 1);
  const swapped = structuredClone(ref);
  swapped.fields[2].choices = [{ v: "H", label: "Homme", x: 100 }, { v: "F", label: "Femme", x: 160 }];
  const r = compare(swapped, ref);
  assert.ok(r.metrics.fields < 1);
  assert.equal(r.pass, false);
});

test("total names: only case, accents, punctuation, link words and score/note may differ", () => {
  for (const [g, r] of [["Score total", "Total"], ["Total", "Score total"], ["Score moyen", "Moyenne"], ["Note globale", "Score global"], ["TOTAL :", "Total"], ["Total des réponses", "Total réponses"]]) {
    assert.equal(sameScoreLabel(g, r), true, `${g} / ${r}`);
  }
  for (const g of ["Total élevé", "Total anormal", "Total (dépression)", "Total critique", "Total limite", "Total faible", "Total majeur", "Total alarmant", "Total préoccupant", "Total moderate", "Total high risk", "Total : mild", "Score de gravité"]) {
    assert.equal(sameScoreLabel(g, "Total"), false, g);
  }
});

test("each judgement word is checked on its own", () => {
  const ref = REF();
  ref.scores[0].label = "Score de risque";
  const g = structuredClone(ref);
  g.scores[0].label = "Score de risque sévère";
  assert.equal(compare(g, ref).pass, false);
});

test("choice header fields: paired by label; other value codes with the same labels and places pass", () => {
  const ref = REF();
  ref.fields.push({ key: "genre", label: "Genre", page: 0, type: "choice", y: 60, choices: [{ v: "F", label: "Femme", x: 100 }, { v: "H", label: "Homme", x: 160 }] });
  const codes = structuredClone(ref);
  codes.fields[2].choices = [{ v: "1", label: "Femme", x: 100 }, { v: "2", label: "Homme", x: 160 }];
  assert.equal(compare(codes, ref).metrics.fields, 1);
  const labels = structuredClone(ref);
  labels.fields[2].choices = [{ v: "F", label: "Homme", x: 100 }, { v: "H", label: "Femme", x: 160 }];
  assert.ok(compare(labels, ref).metrics.fields < 1);
});

test("total names: another calculation, another part, any number or sign fails", () => {
  for (const [g, r] of [
    ["Moyenne", "Total"], ["Nombre de réponses", "Total"], ["Score", "Total"], ["Points", "Total"], ["Réponses", "Total"], ["Total", "Réponses"],
    ["Score moyen", "Score total"], ["Total moyen", "Total"], ["Moyenne totale", "Total"], ["Note moyenne", "Note totale"], ["Nombre total", "Score total"],
    ["Nombre total de réponses", "Total"], ["Total des réponses", "Nombre de réponses"], ["Score des réponses", "Score total"],
    ["Sous-score B", "Sous-score A"], ["Score partie b", "Score partie a"], ["Items cotés 0 ou 1", "Items cotés 2 ou 3"], ["Score sur 10", "Score sur 63"],
    ["Total ≥ 10", "Total"], ["Total > 10", "Total"], ["Total ≧ 10", "Total"], ["Total ＞ 10", "Total"], ["Total 10+", "Total"], ["Total 10 et plus", "Total"],
    ["Total sous 10", "Total"], ["Total 10", "Total"], ["Total (10)", "Total"], ["Total (pire)", "Total"],
  ]) assert.equal(sameScoreLabel(g, r), false, `${g} / ${r}`);
});

test("templates: a threshold or an added word fails; an added printed place with a template fails", () => {
  const ref = "Score total de l’échelle : {value} points";
  assert.equal(sameTemplate("Score total de l'echelle : {value} points", ref), true);
  for (const g of [`${ref} ≥ 10`, `${ref} (> 9)`, `${ref} (fort)`, "Score total de l’échelle : {value} pts, haut"]) assert.equal(sameTemplate(g, ref), false, g);
  const g = REF();
  g.scores[1].out = [{ page: 0, x: 480, y: 220, template: "{value} ≥ 2" }];
  assert.equal(compare(g, REF()).pass, false);
});

test("templates and printed places: the number printed, its order, every sign and its rounding must match", () => {
  const ref = "Score total : {value} points";
  for (const g of ["Score total : {answered} points", "Score total : {max} points", "Score total : points", "Score total : {value}/{max} points"]) {
    assert.equal(sameTemplate(g, ref), false, g);
  }
  assert.equal(sameTemplate("{max} / {value}", "{value} / {max}"), false);
  assert.equal(sameTemplate("{value} / {max}", "{value}/{max}"), true);
  assert.equal(sameScoreLabel("Total ≤ 10", "Total ≥ 10"), false);
  assert.equal(sameScoreLabel("Total ≧ 10", "Total ≥ 10"), true);
  assert.equal(sameScoreLabel("Écart -10", "Écart 10"), false);
  assert.equal(sameScoreLabel("Sous-score A", "Sous score A"), true);
  for (const s of ["↑", "≈", "%", "*", "?", "="]) assert.equal(sameScoreLabel(`Total ${s}`, "Total"), false, s);
  for (const g of ["Score total : -{value} points", "Score total : −{value} points", "Score total : –{value} points", "Score total : — {value} points"]) {
    assert.equal(sameTemplate(g, ref), false, g);
  }
  assert.equal(sameScoreLabel("Total –10", "Total 10"), false);
  assert.equal(sameScoreLabel("Total (0–63)", "Total (0-63)"), true);
  for (const s of ["↗", "⇑", "~", "‰", "!", "★", "✓"]) assert.equal(sameScoreLabel(`Total ${s}10`, "Total 10"), false, s);

  const answered = REF();
  answered.scores[0].out[0].format = "answered";
  assert.equal(compare(answered, REF()).pass, false, "prints the answered count instead of the value");
  const extra = REF();
  extra.scores[0].out.push({ page: 0, x: 300, y: 600 });
  assert.equal(compare(extra, REF()).pass, false, "an added printed place without a template");
  const text = REF();
  text.scores[0].out[0].format = "text";
  text.scores[0].max = "6";
  const six = REF();
  six.scores[0].max = 6;
  assert.equal(compare(text, six).pass, true, "format text prints the value; max 6 is \"6\"");
  const max = REF();
  max.scores[0].max = 99;
  assert.equal(compare(max, REF()).pass, false, "another maximum");
  const mean = () => ({ ...REF(), scores: [{ id: "m", label: "Moyenne", items: "all", agg: "mean", decimals: 1 }] });
  const g = mean();
  g.scores[0].decimals = 2;
  assert.equal(compare(g, mean()).pass, false, "another rounding");
  assert.equal(compare(mean(), mean()).pass, true);
});

test("two totals whose names are swapped fail, even with the right calculations", () => {
  const g = REF();
  [g.scores[0].label, g.scores[1].label] = [g.scores[1].label, g.scores[0].label];
  const r = compare(g, REF());
  assert.equal(r.pass, false);
  const both = REF();
  both.scores[1].label = "Total";
  assert.equal(compare(both, REF()).pass, false);
});

test("word for word: only spacing, line breaks, typographic apostrophes and quotes may differ", () => {
  assert.equal(sameWords("J’arrose  les plantes\ndu balcon.", "J'arrose les plantes du balcon."), true);
  assert.equal(sameWords("« Jamais »", '"Jamais"'), true);
  assert.equal(sameWords("Et ensuite…", "Et ensuite..."), true);
  assert.equal(printed("  a\t b "), "a b");
  for (const g of [
    "j’arrose les plantes du balcon.", // case
    "J’arrose les plantes du balcon", // punctuation
    "J’arose les plantes du balcon.", // spelling
    "J’arrose les plantes sur le balcon.", // a word
    "J’arrose les plantes (du balcon).", // parentheses
    "J’arrose mes plantes du balcon.", // reworded
    "2. J’arrose les plantes du balcon.", // printed number kept in the text
  ]) assert.equal(sameWords(g, "J’arrose les plantes du balcon."), false, g);
});

test("verbatim metric: one reworded question, a changed, missing or invented introduction fail the form", () => {
  assert.equal(compare(REF(), REF()).metrics.verbatim, 1);
  const spacing = REF();
  spacing.groups[0].items[1].label = "J'arrose  les plantes\ndu balcon.";
  spacing.groups[0].intro = spacing.groups[0].intro.replace("(une seule case)", "(une  seule\ncase)");
  assert.equal(compare(spacing, REF()).pass, true);

  const reworded = REF();
  reworded.groups[0].items[0].label = "Je range sa chambre le lundi.";
  let r = compare(reworded, REF());
  assert.equal(r.pass, false);
  assert.equal(r.metrics.wording, 1, "close enough for the wording metric, not word for word");
  assert.deepEqual(r.items.map((i) => i.verbatim), [false, true, true]);

  const intro = REF();
  intro.groups[0].intro = "Cochez la case qui ressemble le plus à votre semaine.";
  assert.equal(compare(intro, REF()).pass, false, "a summarised introduction");
  const none = REF();
  delete none.groups[0].intro;
  assert.equal(compare(none, REF()).pass, false, "a missing introduction");
  const plain = () => {
    const m = REF();
    delete m.groups[0].intro;
    return m;
  };
  r = compare(REF(), plain());
  assert.equal(r.pass, false, "an introduction the paper form does not have");
  const split = plain();
  split.groups = [{ title: "A", items: split.groups[0].items.slice(0, 2) }, { title: "B", intro: "Texte inventé.", items: split.groups[0].items.slice(2) }];
  r = compare(split, plain());
  assert.equal(r.metrics.verbatim < 1, true, "an introduction on an extra group");
});

test("introductions: the reference's intro whole; with introMax, anything between the two", () => {
  const max = () => {
    const m = REF();
    m.groups[0].introMax = `${m.groups[0].intro} Jamais : pas une fois. Souvent : plus de trois fois.`;
    return m;
  };
  const g = max();
  delete g.groups[0].introMax;
  assert.equal(compare(g, max()).metrics.verbatim, 1, "just the intro");
  g.groups[0].intro = max().groups[0].introMax;
  assert.equal(compare(g, max()).metrics.verbatim, 1, "the longest");
  g.groups[0].intro = `${REF().groups[0].intro} Jamais : pas une fois.`;
  assert.equal(compare(g, max()).metrics.verbatim, 1, "in between");
  g.groups[0].intro = `${REF().groups[0].intro} Jamais : aucune fois.`;
  assert.equal(compare(g, max()).metrics.verbatim < 1, true, "reworded legend");
  g.groups[0].intro = "Pour chaque phrase, cochez la case qui ressemble le plus à votre semaine.";
  assert.equal(compare(g, max()).metrics.verbatim < 1, true, "a cut intro");
  g.groups[0].intro = `${REF().groups[0].intro} Jamais : pas une fois.`;
  assert.equal(compare(g, REF()).metrics.verbatim < 1, true, "no introMax: exactly the intro");
  const also = REF();
  also.groups[0].intro = "Pensez à votre 4ème anniversaire.";
  also.groups[0].introAlso = ["Pensez à votre 4e anniversaire."];
  for (const [text, ok] of [["Pensez à votre 4e anniversaire.", true], ["Pensez à votre 4ème anniversaire.", true], ["Pensez à votre quatrième anniversaire.", false]]) {
    const x = REF();
    x.groups[0].intro = text;
    assert.equal(compare(x, also).metrics.verbatim === 1, ok, text);
  }
  const list = max();
  list.groups[0].introMax = [list.groups[0].introMax, `Consignes : ${REF().groups[0].intro}`];
  const x = REF();
  x.groups[0].intro = `Consignes : ${REF().groups[0].intro}`;
  assert.equal(compare(x, list).metrics.verbatim, 1, "one of the longest texts");
});

test("a question with no printed wording of its own (printedLabel: false) is not checked word for word", () => {
  const ref = REF();
  ref.groups[0].items[0].printedLabel = false;
  const g = REF();
  g.groups[0].items[0].label = "Je range ma chambre le lundi (série A)";
  assert.equal(compare(g, ref).metrics.verbatim, 1);
});
