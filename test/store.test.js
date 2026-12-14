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

test("a crop box smaller than the media box, at 0,0, is redrawn to the visible box", async () => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([600, 800]);
  p.setCropBox(0, 0, 600, 700);
  const meta = await store.create({ bytes: Buffer.from(await doc.save()), type: "application/pdf" });
  const page = (await PDFDocument.load(await store.source(meta.id))).getPage(0);
  assert.deepEqual(page.getSize(), { width: 600, height: 700 });
  const b = page.getCropBox();
  assert.deepEqual([b.x, b.y, b.width, b.height], [0, 0, 600, 700]);
});

test("form fields of a redrawn PDF are flattened: their text stays on the page", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await PDFDocument.create();
  const p = doc.addPage([600, 800]);
  const field = doc.getForm().createTextField("nom");
  field.setText("ABCXYZ");
  field.addToPage(p, { x: 100, y: 600, width: 200, height: 30 });
  p.setRotation(degrees(90));
  const meta = await store.create({ bytes: Buffer.from(await doc.save()), type: "application/pdf" });
  const d = await pdfjs.getDocument({ data: new Uint8Array(await store.source(meta.id)), isEvalSupported: false, verbosity: 0, standardFontDataUrl: new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url).pathname }).promise;
  const pg = await d.getPage(1);
  assert.equal(pg.rotate, 0);
  const text = (await pg.getTextContent()).items.map((i) => i.str).join("");
  assert.match(text, /ABCXYZ/);
  await d.loadingTask.destroy();
});

test("a turned PDF that cannot be redrawn (protected) is refused, never kept turned", async () => {
  // synthetic one-page PDF, /Rotate 90, AES owner password (made with pypdf), no form content
  const bytes = Buffer.from("JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwovUGFnZXMgMiAwIFIKPj4KZW5kb2JqCjIgMCBvYmoKPDwKL1R5cGUgL1BhZ2VzCi9LaWRzIFsgMyAwIFIgXQovQ291bnQgMQo+PgplbmRvYmoKMyAwIG9iago8PAovVHlwZSAvUGFnZQovUGFyZW50IDIgMCBSCi9SZXNvdXJjZXMgPDwKL0ZvbnQgPDwKL0hlbHZldGljYS03MDk4NDgwNzg5IDQgMCBSCj4+Ci9YT2JqZWN0IDw8Cj4+Ci9FeHRHU3RhdGUgPDwKPj4KPj4KL01lZGlhQm94IFsgMCAwIDYwMCA4MDAgXQovQW5ub3RzIFsgXQovQ29udGVudHMgWyA1IDAgUiBdCi9Sb3RhdGUgOTAKPj4KZW5kb2JqCjQgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL1N1YnR5cGUgL1R5cGUxCi9CYXNlRm9udCAvSGVsdmV0aWNhCi9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTEyCj4+CnN0cmVhbQpC19A4TI34vnfJVnnwRGHkXef25gOupLHMGq39UHaAFiOpI/fpP0ohYvk4pv4Qc5Hb/9Ymx96ddj8GxXR9qGpU+EnrdxwRoGPtlLAoXbO5Qv1zbGu6ORCyNvQ1zLqtKLPPuygdbTVMwNwXH+pGCVdGCmVuZHN0cmVhbQplbmRvYmoKNiAwIG9iago8PAovUHJvZHVjZXIgPDVkZjJjNWYwMTViYWE5YTEzNGJmM2FlY2UzNDY4OWY3YmRjYjBiNWIyNTg3NjliZDcwNDcwMzU0MWY2YmVlM2Y0MWY1NTUyZDJmM2RmNTk4NzY2N2YyZDI5Njk1MWVhMGFiZWFjY2FmMzdmNTE3ZWIyMjk3YjNmYzYzNTMxNjQ3ODQwN2E4NjliYzY2YWY3YzcyYWNhZjJiMTkxOGFkNTBjMWUyZDIxNTk5YzVjYTM5NGRkODRmOGVjNDA5YmU5YzExMTYzZTA3NTE1NGFhNTBiNGUzNjQyNmY5ZWZlYjVjPgovTW9kRGF0ZSA8MjI0OWRmMDMwOTkxOGY1ZjdlNDk4NmI1ZWViM2YxYzBiYmYwMmI5NmVhYmI5NzFlMzI2MzMxM2EyYTY3MjUzZjU2NjI4ZDkxNzdhZDY4NDE5NGFkYjVjZWU0MWFmYzBjPgovQ3JlYXRvciA8YzcwYmJhZjcwMDhiZDdkOGM4OTJiZGE3MmFkZWY2YzIzNDMzY2NkODNiMDQ0ZDUwY2IxOGU4YjBlOTM4NTk2NmNlZjgwYjYwYzQyYjJmYzQwNWU1YjZhY2FlMWRiZTNiYzkwNGU3NjczNDg4M2RhNDYyMmI5MWYzMjYxZTA3MTVjNDJkOWJkNDkxOGM0NGZiNmYzN2YwZTVmZDg5NmM2NThjYWVlODRiZTk4M2VjMjA2YjQ4YWM0MWFjNzNkNmNlMjE2OWNjZDlhMGU0N2Q2YjkzZTVkMjQzZWE1OGQ0NWQ+Ci9DcmVhdGlvbkRhdGUgPDhiZWI5YjYyMDMxZTNmNDc2ZDZkMzNkNTBiZGIwOTdiZTc5OTQ3ODdhOThmM2M4NjY2Mjk1NWQwMDE3Y2Q4YWQ0NzBjMjg3YTVkNDdmZmU2OGQ5OWZlM2NlZWQwNGUxMD4KPj4KZW5kb2JqCjcgMCBvYmoKPDwKL1YgNAovUiA0Ci9MZW5ndGggMTI4Ci9QIDQyOTQ5NjcyOTIKL0ZpbHRlciAvU3RhbmRhcmQKL08gPDU2NmZhODczZWUzM2M3OTdjZDNiOTA0ZmRhZGY4MTRhZmEzNGRmOWEzOGY2ZWQ0MWI5ODRlMmM2ZGEyYWE2ZjU+Ci9VIDxhMzJkZGUxOWEzMzdlZjBmMjlkM2Y4OWIzZjJhN2ZhODI4YmY0ZTVlNGU3NThhNDE2NDAwNGU1NmZmZmEwMTA4PgovQ0YgPDwKL1N0ZENGIDw8Ci9BdXRoRXZlbnQgL0RvY09wZW4KL0NGTSAvQUVTVjIKL0xlbmd0aCAxNgo+Pgo+PgovU3RtRiAvU3RkQ0YKL1N0ckYgL1N0ZENGCj4+CmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA2NCAwMDAwMCBuIAowMDAwMDAwMTIzIDAwMDAwIG4gCjAwMDAwMDAzMjggMDAwMDAgbiAKMDAwMDAwMDQyNSAwMDAwMCBuIAowMDAwMDAwNjA5IDAwMDAwIG4gCjAwMDAwMDEzMjQgMDAwMDAgbiAKdHJhaWxlcgo8PAovU2l6ZSA4Ci9Sb290IDEgMCBSCi9JbmZvIDYgMCBSCi9JRCBbIDwzNjY0MzI2MjMwMzYzNTM3MzgzNzM4MzAzOTYzMzk2MTYyNjQzNDY1MzgzNTMyMzAzMjY0Mzg2MjM0NjY2MTM3PiA8MzY2NDMyNjIzMDM2MzUzNzM4MzczODMwMzk2MzM5NjE2MjY0MzQ2NTM4MzUzMjMwMzI2NDM4NjIzNDY2NjEzNz4gXQovRW5jcnlwdCA3IDAgUgo+PgpzdGFydHhyZWYKMTYzMQolJUVPRgo=", "base64");
  await assert.rejects(store.create({ bytes, type: "application/pdf" }), (e) => e.status === 400 && e.message === "pdf_not_upright");
});

test("a field without appearance (empty signature) does not block the redraw; hidden widgets stay hidden", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { PDFName } = await import("../dist/vendor/pdf-lib.esm.min.js");
  const doc = await PDFDocument.create();
  const p = doc.addPage([600, 800]);
  const form = doc.getForm();
  const shown = form.createTextField("shown");
  shown.setText("VISIBLE1");
  shown.addToPage(p, { x: 100, y: 600, width: 200, height: 30 });
  const sig = form.createTextField("sig");
  sig.addToPage(p, { x: 100, y: 500, width: 200, height: 30 });
  form.updateFieldAppearances();
  // an empty signature field: /FT /Sig, no appearance
  sig.acroField.dict.set(PDFName.of("FT"), PDFName.of("Sig"));
  for (const w of sig.acroField.getWidgets()) w.dict.delete(PDFName.of("AP"));
  // a widget whose page does not list it: viewers do not show it
  const hidden = form.createTextField("hidden");
  hidden.setText("HIDDEN1");
  hidden.addToPage(p, { x: 100, y: 400, width: 200, height: 30 });
  form.updateFieldAppearances();
  const hiddenRef = doc.context.getObjectRef(hidden.acroField.getWidgets()[0].dict);
  const annots = p.node.Annots();
  annots.remove(annots.asArray().indexOf(hiddenRef));
  p.setRotation(degrees(90));
  const bytes = Buffer.from(await doc.save({ updateFieldAppearances: false }));
  // what pdf-lib's own flatten does with it
  await assert.rejects(async () => (await PDFDocument.load(bytes)).getForm().flatten(), /Unexpected N type/);
  const meta = await store.create({ bytes, type: "application/pdf" });
  const d = await pdfjs.getDocument({ data: new Uint8Array(await store.source(meta.id)), isEvalSupported: false, verbosity: 0, standardFontDataUrl: new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url).pathname }).promise;
  const text = (await (await d.getPage(1)).getTextContent()).items.map((i) => i.str).join("");
  assert.match(text, /VISIBLE1/);
  assert.doesNotMatch(text, /HIDDEN1/);
  await d.loadingTask.destroy();
});

test("a box differing by less than half a point is kept byte for byte", async () => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([595.28, 841.89]);
  p.setCropBox(0, 0, 595.2, 841.8);
  const bytes = Buffer.from(await doc.save());
  const meta = await store.create({ bytes, type: "application/pdf" });
  assert.ok((await store.source(meta.id)).equals(bytes));
});
