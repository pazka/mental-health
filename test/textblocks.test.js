// Printed text of a page in blocks (public/textblocks.js), on made-up text items (CLAUDE.md: synthetic only).
import assert from "node:assert/strict";
import { test } from "node:test";

import { blockRefs, blocksFromItems, joinBlocks, printedIn } from "../public/textblocks.js";

const run = (str, x, y, w, h = 20) => ({ str, x, y, w, h });

test("blocksFromItems: lines top to bottom, runs of a line joined, a wide gap splits the line", () => {
  const blocks = blocksFromItems(
    [
      run("Oui", 900, 402, 40), // the answer column, on the question's line (baseline 2 px lower)
      run("1. Je range ma", 100, 400, 150),
      run("chambre le lundi.", 255, 400, 170), // 5 px gap: same word run, a space added
      run("Consigne : cochez une case.", 100, 300, 300),
      run("Non", 1000, 401, 40),
      run("   ", 500, 500, 10),
    ],
    0,
  );
  assert.deepEqual(
    blocks.map((b) => [b.id, b.text]),
    [
      ["p0b0", "Consigne : cochez une case."],
      ["p0b1", "1. Je range ma chambre le lundi."],
      ["p0b2", "Oui"],
      ["p0b3", "Non"],
    ],
  );
  assert.equal(blocks[1].x, 100);
  assert.equal(blocks[1].w, 325);
});

test("blocksFromItems: no space added where the runs touch, spaces of the PDF kept once", () => {
  const blocks = blocksFromItems([run("J’arr", 100, 100, 50), run("ose les ", 150, 100, 80), run(" plantes", 231, 100, 80)], 2);
  assert.deepEqual(blocks.map((b) => [b.id, b.text]), [["p2b0", "J’arrose les plantes"]]);
});

test("blockRefs: only a list of @ references counts", () => {
  assert.deepEqual(blockRefs("@p0b12 @p0b13"), ["p0b12", "p0b13"]);
  assert.deepEqual(blockRefs(" @p1b2 "), ["p1b2"]);
  for (const s of ["Je range ma chambre", "@p0b1 et la suite", "p0b1", "", undefined, 3]) assert.equal(blockRefs(s), null, String(s));
});

test("joinBlocks: one space between blocks, none after a hyphen, the printed number left out", () => {
  assert.equal(joinBlocks(["1. Je range ma chambre", "le lundi."], 1), "Je range ma chambre le lundi.");
  assert.equal(joinBlocks(["12) A-t-", "il/elle déjà parlé ?"], 12), "A-t-il/elle déjà parlé ?");
  assert.equal(joinBlocks(["A. Je ne range pas"], "A"), "Je ne range pas");
  assert.equal(joinBlocks(["12 kilos de pommes"], 1), "12 kilos de pommes", "another number stays");
  assert.equal(joinBlocks(["1 jour sur 2"], 1), "jour sur 2", "the printed number, even without a dot");
  assert.equal(joinBlocks(["Consigne :", "cochez."]), "Consigne : cochez.");
  assert.equal(joinBlocks(["6 * : Je bois du thé."], 6), "Je bois du thé.");
  assert.equal(joinBlocks(["Je plie souvent", "mes chemises *"], 3), "Je plie souvent mes chemises", "a final scoring mark");
});

test("printedIn: whole blocks in a row, the printed number and a final * aside; a cut or reworded text is not printed", () => {
  const blocks = [
    { text: "3. Je plie souvent mes chemises avant de les" },
    { text: "Oui" },
    { text: "ranger *" },
    { text: "12) A-t-" },
    { text: "il/elle parlé ?" },
    { text: "Consigne : « cochez »." },
  ];
  for (const t of ["Je plie souvent mes chemises avant de les ranger", "Je plie souvent mes chemises avant de les ranger *", "A-t-il/elle parlé ?", "Consigne : \"cochez\".", "Oui"]) {
    assert.equal(printedIn(t, blocks), true, t);
  }
  for (const t of ["Je plie souvent mes chemises", "Je plie mes chemises avant de les ranger", "souvent mes chemises avant de les ranger", "Je plie souvent mes chemises avant de les ranger.", "A-t-il parlé ?", "Consigne : cochez."]) {
    assert.equal(printedIn(t, blocks), false, t);
  }
  assert.equal(printedIn("", blocks), true);
  assert.equal(printedIn("Voici la liste.", [{ text: "Instructions : Voici la liste." }]), true, "a one-word heading before");
  assert.equal(printedIn("la liste.", [{ text: "Voici la liste." }]), false);
  // answer words printed at the end of the question's line
  const line = [{ text: "5. Était-il content ? Oui Non" }];
  assert.equal(printedIn("Était-il content ?", line), false, "without the question's choices");
  assert.equal(printedIn("Était-il content ?", line, ["Oui", "Non"]), true);
  assert.equal(printedIn("Était-il", line, ["Oui", "Non"]), false, "cut before the answer words");
});
