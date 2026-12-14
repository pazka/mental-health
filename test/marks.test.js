// The editor's marks on a made-up form (CLAUDE.md: never a real questionnaire).
import assert from "node:assert/strict";
import { test } from "node:test";

import { handles, sampleState } from "../dist/marks.js";
import { validateModel } from "../dist/model.js";

const MODEL = () => ({
  version: 1,
  title: "Formulaire synthétique",
  mark: "cross",
  scale: [{ v: 0, label: "Non" }, { v: 1, label: "Oui" }],
  fields: [
    { key: "nom", label: "Nom", page: 0, x: 100, y: 50 },
    { key: "ne", label: "Né le", page: 0, type: "comb", xs: [300, 315, 330], y: 50 },
    { key: "sexe", label: "Sexe", page: 0, type: "choice", y: 70, choices: [{ v: "F", label: "F", x: 300 }, { v: "M", label: "M", x: 340, y: 72 }] },
  ],
  groups: [{ title: "Partie A", items: [
    { id: "a1", n: 1, label: "Question un", page: 0, y: 200, opts: [{ x: 400 }, { x: 450 }] },
    { id: "a2", n: 2, label: "Question deux", page: 1, y: 220, opts: [{ x: 400 }, { x: 450, y: 225 }], specify: { x: 100, y: 240 } },
    { id: "a3", label: "Autre", page: 1, y: 260, opts: [{ x: 400 }, { x: 450 }], free: { x: 100, y: 260 } },
  ] }],
  comment: { label: "Commentaire", page: 1, x: 60, y: 400, w: 400 },
  scores: [{ id: "total", label: "Total", items: "all", agg: "sum", out: [{ page: 1, x: 450, y: 500 }] }],
  footer: { page: 1, x: 60, y: 780 },
});

test("handles: one per place the model writes at, on the right page", () => {
  const m = MODEL();
  assert.deepEqual(validateModel(m, 2), []);
  const list = handles(m);
  const count = (kind) => list.filter((h) => h.kind === kind).length;
  assert.equal(count("field"), 1 + 3 + 2);
  assert.equal(count("answer"), 6);
  assert.equal(count("text"), 3); // specify, free, comment
  assert.ok(count("score") >= 2); // the total and the footer
  for (const h of list) assert.ok([0, 1].includes(h.page), h.label);
  // a choice without its own y uses the field's
  assert.deepEqual(list.find((h) => h.label === "Sexe · F").get(), [300, 70]);
  assert.deepEqual(list.find((h) => h.label === "Sexe · M").get(), [340, 72]);
});

test("handles: moving a mark writes back into the model, and it stays valid", () => {
  const m = MODEL();
  const list = handles(m);
  list.find((h) => h.label === "Né le · case 2").set([316, 51]);
  assert.deepEqual(m.fields[1].xs, [300, 316, 330]);
  assert.equal(m.fields[1].y, 51);
  // an answer moved off its row keeps its own y; moved back, the row's y is used again
  const a1yes = list.find((h) => h.kind === "answer" && h.item.id === "a1" && h.label.endsWith("Oui"));
  a1yes.set([452, 203]);
  assert.deepEqual(m.groups[0].items[0].opts[1], { x: 452, y: 203 });
  a1yes.set([452, 200]);
  assert.deepEqual(m.groups[0].items[0].opts[1], { x: 452 });
  list.find((h) => h.label.startsWith("Commentaire")).set([61, 401]);
  assert.deepEqual([m.comment.x, m.comment.y], [61, 401]);
  assert.deepEqual(validateModel(m, 2), []);
});

test("moveRow: Shift + drag moves the whole row, own y included", () => {
  const m = MODEL();
  const h = handles(m).find((x) => x.kind === "answer" && x.item.id === "a2");
  h.moveRow(5, -2);
  assert.equal(m.groups[0].items[1].y, 218);
  assert.deepEqual(m.groups[0].items[1].opts, [{ x: 405 }, { x: 455, y: 223 }]);
});

test("sampleState: every column used in turn, every field and extra filled", () => {
  const st = sampleState(MODEL());
  assert.deepEqual([...st.answers.values()], [0, 1, 0]);
  assert.equal(st.fields.nom, "Nom");
  assert.equal(st.fields.ne, "123");
  assert.equal(st.fields.sexe, "F");
  assert.ok(st.extras.comment);
  assert.ok(st.extras["a2:spec"]);
  assert.ok(st.extras["a3:label"]);
});
