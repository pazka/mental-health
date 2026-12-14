// The PDF filler on a synthetic form (no real questionnaire is ever in the repo): every mark kind,
// header fields, computed texts; the result must reload with the same page count.
import assert from "node:assert/strict";
import { test } from "node:test";

import { PDFDocument } from "../dist/vendor/pdf-lib.esm.min.js";
import { fillPdf, formatDate } from "../dist/fill.js";

async function blank(pages = 2) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
  return doc.save();
}

const spec = (mark) => ({
  mark,
  scale: [{ v: 0, label: "Non" }, { v: 1, label: "Oui" }],
  fields: [
    { key: "nom", label: "Nom", page: 0, x: 60, y: 60 },
    { key: "date", label: "Date", type: "date", page: 0, x: 300, y: 60 },
    { key: "sexe", label: "Sexe", type: "choice", page: 0, y: 80, choices: [{ v: "F", x: 60 }, { v: "M", x: 90 }] },
    { key: "code", label: "Code", type: "comb", page: 1, y: 40, xs: [60, 72, 84] },
  ],
  groups: [{ title: "G", items: [
    { id: "1", n: 1, label: "Q1", page: 0, y: 120, opts: mark === "text" ? [{ x: 400 }] : [{ x: 300 }, { x: 350, w: 20 }] },
    { id: "2", n: 2, label: "Q2", page: 1, y: 140, multi: true, opts: mark === "text" ? [{ x: 400 }] : [{ x: 300, y: 141 }, { x: 350 }] },
  ] }],
  comment: { page: 1, x: 60, y: 300, w: 400 },
});

for (const mark of ["cross", "circle", "text"]) {
  test(`fill with ${mark} marks`, async () => {
    const answers = new Map([["1", 1], ["2", [0, 1]]]);
    const out = await fillPdf(spec(mark), await blank(), {
      answers,
      fields: { nom: "Ève Œdipe ✓", date: "2026-12-14", sexe: "F", code: "abc" },
      extras: { comment: "é ".repeat(300) },
    }, { texts: [{ page: 1, x: 60, y: 700, size: 8.5, wrap: true, text: "Total : 3 ".repeat(40) }] });
    const doc = await PDFDocument.load(out);
    assert.equal(doc.getPageCount(), 2);
  });
}

test("dates are written the French way", () => {
  assert.equal(formatDate("2026-12-14"), "14/12/2026");
  assert.equal(formatDate("hier"), "hier");
});

test("choice fields: numeric values and per-choice y are drawn", async () => {
  const s = {
    mark: "cross",
    scale: [{ v: 0, label: "Non" }, { v: 1, label: "Oui" }],
    fields: [{ key: "saison", label: "Saison", type: "choice", page: 0, choices: [{ v: 1, label: "Été", x: 60, y: 90 }, { v: 2, label: "Hiver", x: 90, y: 90 }] }],
    groups: [{ title: "G", items: [{ id: "1", label: "Q1", page: 0, y: 120, opts: [{ x: 300 }, { x: 350 }] }] }],
  };
  const fill = async (value) => fillPdf(s, await blank(1), { answers: new Map(), fields: { saison: value }, extras: {} }, { texts: [] });
  const picked = await fill("2"); // the page keeps the answer as text
  const none = await fill("");
  // a cross was drawn: the page content grew
  const content = async (bytes) => (await PDFDocument.load(bytes)).getPage(0).node.Contents() ? bytes.length : 0;
  assert.ok((await content(picked)) > (await content(none)), "no cross for a numeric choice");
});
