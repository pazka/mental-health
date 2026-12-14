import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { PDFDocument, StandardFonts, degrees } from "../dist/vendor/pdf-lib.esm.min.js";
import { createStore } from "../server/store.js";

let data;
let store;
before(async () => {
  data = await mkdtemp(join(tmpdir(), "mh-store-"));
  store = createStore({ dataDir: data, staticDir: new URL("../dist", import.meta.url).pathname });
  await store.init();
});
after(() => rm(data, { recursive: true, force: true }));

test("an upright PDF that starts at 0,0 is kept byte for byte", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([600, 800]);
  const bytes = Buffer.from(await doc.save());
  const meta = await store.create({ bytes, type: "application/pdf" });
  assert.ok((await store.source(meta.id)).equals(bytes));
});

test("turned pages and offset boxes are made upright at upload, at the size they are seen", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const cases = [[90, null, [800, 600]], [180, null, [600, 800]], [270, null, [800, 600]], [0, [50, 30, 500, 700], [500, 700]], [90, [20, 40, 500, 700], [700, 500]]];
  for (const [r, box] of cases) {
    const p = doc.addPage([600, 800]);
    p.drawText("x", { x: 100, y: 650, size: 20, font });
    if (box) {
      p.setMediaBox(...box);
      p.setCropBox(...box);
    }
    p.setRotation(degrees(r));
  }
  const meta = await store.create({ bytes: Buffer.from(await doc.save()), type: "application/pdf" });
  assert.equal(meta.pages, cases.length);
  const out = await PDFDocument.load(await store.source(meta.id));
  out.getPages().forEach((p, i) => {
    assert.equal(p.getRotation().angle, 0, `page ${i}`);
    const b = p.getCropBox();
    assert.deepEqual([b.x, b.y, b.width, b.height], [0, 0, ...cases[i][2]], `page ${i}`);
  });
});

test("made upright, the text stays where it is seen (pdf.js reading both)", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [r, box] of [[90, null], [180, null], [270, null], [0, [50, 30, 500, 700]], [90, [20, 40, 500, 700]]]) {
    const p = doc.addPage([600, 800]);
    p.drawText("MARK", { x: 100, y: 650, size: 20, font });
    p.drawText("ZED", { x: 400, y: 120, size: 20, font });
    if (box) {
      p.setMediaBox(...box);
      p.setCropBox(...box);
    }
    p.setRotation(degrees(r));
  }
  const bytes = Buffer.from(await doc.save());
  const meta = await store.create({ bytes, type: "application/pdf" });
  const seen = async (b) => {
    const d = await pdfjs.getDocument({ data: new Uint8Array(b), isEvalSupported: false, verbosity: 0, standardFontDataUrl: new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url).pathname }).promise;
    const out = [];
    for (let i = 1; i <= d.numPages; i++) {
      const pg = await d.getPage(i);
      const vp = pg.getViewport({ scale: 1 });
      const items = (await pg.getTextContent()).items.map((it) => [it.str, ...vp.convertToViewportPoint(it.transform[4], it.transform[5]).map(Math.round)]);
      out.push({ size: [Math.round(vp.width), Math.round(vp.height)], items });
    }
    await d.loadingTask.destroy();
    return out;
  };
  assert.deepEqual(await seen(await store.source(meta.id)), await seen(bytes));
});
