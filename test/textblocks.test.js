// Printed text of a page in blocks (public/textblocks.js), on made-up text items (CLAUDE.md: synthetic only).
import assert from "node:assert/strict";
import { test } from "node:test";

import { blockRefs, blocksFromItems, joinBlocks, printedBlocks, printedIn } from "../public/textblocks.js";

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
  assert.equal(joinBlocks(["1 Votre jour"], 1), "Votre jour", "a number without a dot, before a capital");
  assert.equal(joinBlocks(["1 fois par jour"], 1), "1 fois par jour", "a number that is part of the text");
  assert.equal(joinBlocks(["A quel âge ?"], "A"), "A quel âge ?", "a letter without punctuation is a word");
  assert.equal(joinBlocks(["Fatigue -", "épuisement"]), "Fatigue - épuisement");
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

test("printedIn: a missing first word is not a printed number; a cut at the end of a line or two merged questions are caught", () => {
  const page = [
    { text: "Je plie mes chemises le soir.", x: 100, y: 100, h: 20 },
    { text: "Il pleut sur le balcon.", x: 100, y: 140, h: 20 },
    { text: "A. Le chat dort.", x: 100, y: 180, h: 20 },
    { text: "IV. Le chien court.", x: 100, y: 220, h: 20 },
    { text: "7. Je range les assiettes", x: 100, y: 260, h: 20 },
    { text: "(et les verres) avant le dîner.", x: 140, y: 285, h: 20 },
    { text: "8. Je lave la voiture", x: 100, y: 320, h: 20 },
    { text: "le dimanche.", x: 140, y: 345, h: 20 },
    { text: "9. Je lis.", x: 100, y: 380, h: 20 },
  ];
  for (const t of ["plie mes chemises le soir.", "pleut sur le balcon.", "chat dort.", "Je range les assiettes", "Je lave la voiture", "Je lave la voiture le dimanche. 9. Je lis."]) {
    assert.equal(printedIn(t, page), false, t);
  }
  for (const t of ["Je plie mes chemises le soir.", "Le chat dort.", "Le chien court.", "Je range les assiettes (et les verres) avant le dîner.", "Je lave la voiture le dimanche.", "Je lis."]) {
    assert.equal(printedIn(t, page), true, t);
  }
});

test("printedIn: only the line below on the same page can go on with the text", () => {
  const two = [
    { id: "p0b0", text: "Je lis le soir.", x: 100, y: 100, h: 20 },
    { id: "p1b0", text: "de la page suivante", x: 100, y: 110, h: 20 },
  ];
  assert.equal(printedIn("Je lis le soir.", two), true);
  const apart = [
    { id: "p0b0", text: "1.", x: 60, y: 100, h: 20 },
    { id: "p0b1", text: "Je lis le soir.", x: 100, y: 100, h: 20 },
    { id: "p0b2", text: "2.", x: 60, y: 130, h: 20 },
    { id: "p0b3", text: "j'écris le matin.", x: 100, y: 130, h: 20 },
  ];
  assert.equal(printedIn("Je lis le soir.", apart), true, "the next question's number printed apart");
  apart.splice(2, 1);
  assert.equal(printedIn("Je lis le soir.", apart), false, "without it, the line goes on");
});

test("printedIn: repeated blocks do not make it slow", () => {
  const blocks = ["0", "0 0", "0 0 0", "0 0 0 0"].map((text) => ({ text }));
  const started = Date.now();
  assert.equal(printedIn(`${"0 ".repeat(200)}1`, blocks), false);
  assert.ok(Date.now() - started < 1000);
});

test("printedBlocks: the blocks a text is printed in, in order", () => {
  const page = [
    { id: "p0b0", text: "1. Je range les assiettes", x: 100, y: 100, h: 20 },
    { id: "p0b1", text: "Oui", x: 400, y: 100, h: 20 },
    { id: "p0b2", text: "avant le dîner.", x: 140, y: 125, h: 20 },
  ];
  assert.deepEqual(printedBlocks("Je range les assiettes avant le dîner.", page).map((b) => b.id), ["p0b0", "p0b2"]);
  assert.equal(printedBlocks("Je range les verres", page), null);
  assert.deepEqual(printedBlocks("", page), []);
  const twice = [
    { id: "p0b0", text: "Arrive tard.", x: 100, y: 100, h: 20 },
    { id: "p0b1", text: "Arrive tard.", x: 100, y: 600, h: 20 },
  ];
  assert.deepEqual(printedBlocks("Arrive tard.", twice, [], { page: 0, y: 590 }).map((b) => b.id), ["p0b1"], "the one at the question's place");
});
