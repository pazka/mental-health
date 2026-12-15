/**
 * Forms on the data volume, one folder each:
 *   <dataDir>/forms/<id>/meta.json    { id, title, status, example, createdAt, updatedAt, pages, error? }
 *   <dataDir>/forms/<id>/source.pdf   the blank form (an uploaded PNG/JPEG is turned into a one-page PDF)
 *   <dataDir>/forms/<id>/model.json   the form model (public/model.js)
 * Writes go to a temporary file then rename, so a crash never leaves half a file.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { validateModel } from "../dist/model.js";

const ID = /^[a-f0-9]{12}$/;

export function createStore({ dataDir, staticDir }) {
  const root = join(dataDir, "forms");
  let pdfLib;
  const lib = async () => (pdfLib ??= await import(pathToFileURL(join(staticDir, "vendor", "pdf-lib.esm.min.js")).href));
  const dir = (id) => {
    if (!ID.test(id)) throw Object.assign(new Error("bad id"), { status: 404 });
    return join(root, id);
  };
  const atomic = async (path, data) => {
    const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, path);
  };
  const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

  /** PDF bytes from an upload: PDFs are checked (pdf-lib loads them), images become one page. */
  async function toPdf(bytes, type) {
    const { PDFDocument } = await lib();
    if (type === "application/pdf") {
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      // a PDF that needs redrawing and cannot be redrawn (e.g. protected) is refused: kept as is, its
      // marks would land in the wrong place
      const upright = await uprightPages(doc).catch((err) => {
        throw Object.assign(new Error("pdf_not_upright"), { status: 400, keep: true, cause: err });
      });
      return { pdf: upright ?? bytes, pages: doc.getPageCount(), redrawn: !!upright };
    }
    const doc = await PDFDocument.create();
    const img = type === "image/png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    // A4 portrait or landscape, the image fitted inside (scans are usually 150-300 dpi)
    const landscape = img.width > img.height;
    const [W, H] = landscape ? [842, 595] : [595, 842];
    const scale = Math.min(W / img.width, H / img.height);
    const page = doc.addPage([W, H]);
    page.drawImage(img, { x: 0, y: H - img.height * scale, width: img.width * scale, height: img.height * scale });
    return { pdf: Buffer.from(await doc.save()), pages: 1 };
  }

  /**
   * Form fields drawn into their page, field by field, so a redraw keeps their boxes and text. A
   * widget without an appearance (an empty signature field) or not shown on any page is skipped:
   * it shows nothing today either. pdf-lib's form.flatten() stops at the first such widget.
   */
  async function flattenFields(doc) {
    const { pushGraphicsState, popGraphicsState, translate, drawObject } = await lib();
    const form = doc.getForm();
    const fields = form.getFields();
    if (!fields.length) return;
    try {
      form.updateFieldAppearances();
    } catch {
      // the appearances already in the file are used
    }
    for (const field of fields) {
      for (const widget of field.acroField.getWidgets()) {
        try {
          const ref = doc.context.getObjectRef(widget.dict);
          const page = form.findWidgetPage(widget);
          // only what a viewer shows: the widget must be listed in its page's annotations
          if (!ref || !page.node.Annots()?.asArray().includes(ref)) continue;
          const key = page.node.newXObject("FlatWidget", form.findWidgetAppearanceRef(field, widget));
          const r = widget.getRectangle();
          page.pushOperators(pushGraphicsState(), translate(r.x, r.y), drawObject(key), popGraphicsState());
        } catch {
          // nothing to draw for this widget
        }
      }
    }
  }

  /**
   * Every position in a model is in points from the top-left of the page as it is seen. A page that
   * is turned (/Rotate), whose visible box does not start at 0,0, or whose visible box (crop box) is
   * smaller than its media box (public/fill.js writes in the media box) would put marks in the wrong
   * place, so such a PDF is redrawn once, at upload, with upright pages whose only box is the visible
   * one (each page drawn as is inside a new page of the size it is seen at). Form fields are flattened
   * first, so their boxes and printed text stay; other annotations (links, notes) are not kept.
   * PDFs that need nothing are kept byte for byte.
   */
  async function uprightPages(doc) {
    const { PDFDocument, degrees } = await lib();
    const pages = doc.getPages();
    const needs = (p) => {
      const c = p.getCropBox();
      const m = p.getMediaBox();
      const off = (a, b) => Math.abs(a - b) > 0.5; // sub-point differences change nothing visible
      return p.getRotation().angle % 360 !== 0 || off(c.x, 0) || off(c.y, 0) || off(c.width, m.width) || off(c.height, m.height);
    };
    if (!pages.some(needs)) return null;
    await flattenFields(doc);
    const out = await PDFDocument.create();
    for (const src of pages) {
      const { x, y, width: w, height: h } = src.getCropBox();
      const r = ((src.getRotation().angle % 360) + 360) % 360;
      const page = out.addPage(r % 180 ? [h, w] : [w, h]);
      if (!src.node.Contents()) continue; // an empty page stays empty (pdf-lib cannot embed it)
      const embedded = await out.embedPage(src, { left: x, bottom: y, right: x + w, top: y + h });
      // /Rotate turns the page clockwise when it is shown; drawPage turns counter-clockwise around (x, y)
      const at = { 0: [0, 0], 90: [0, w], 180: [w, h], 270: [h, 0] }[r] ?? [0, 0];
      page.drawPage(embedded, { x: at[0], y: at[1], width: w, height: h, rotate: degrees(-r) });
    }
    return Buffer.from(await out.save());
  }

  return {
    async init() {
      await mkdir(root, { recursive: true, mode: 0o700 });
    },
    async list() {
      const out = [];
      for (const ent of await readdir(root, { withFileTypes: true }).catch(() => [])) {
        if (!ent.isDirectory() || !ID.test(ent.name)) continue;
        const meta = await readJson(join(root, ent.name, "meta.json")).catch(() => null);
        if (!meta) continue;
        const model = meta.status === "ready" ? await readJson(join(root, ent.name, "model.json")).catch(() => null) : null;
        out.push({
          ...meta,
          subtitle: model?.subtitle,
          who: model?.who,
          goal: model?.goal,
          minutes: model?.minutes,
          questions: model ? model.groups.reduce((n, g) => n + g.items.filter((i) => !i.free).length, 0) : 0,
        });
      }
      return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
    async get(id) {
      const d = dir(id);
      const meta = await readJson(join(d, "meta.json")).catch(() => {
        throw Object.assign(new Error("not found"), { status: 404 });
      });
      const model = await readJson(join(d, "model.json")).catch(() => null);
      return { meta, model };
    },
    source: (id) => readFile(join(dir(id), "source.pdf")),
    async create({ bytes, type, title }) {
      const { pdf, pages, redrawn } = await toPdf(bytes, type).catch((err) => {
        if (err.keep) throw err;
        throw Object.assign(new Error("unreadable_file"), { status: 400, cause: err });
      });
      const id = randomBytes(6).toString("hex");
      const d = join(root, id);
      await mkdir(d, { mode: 0o700 });
      const now = new Date().toISOString();
      const meta = { id, title: title || "Formulaire sans titre", status: "uploaded", example: false, pages, createdAt: now, updatedAt: now };
      await atomic(join(d, "source.pdf"), pdf);
      await atomic(join(d, "meta.json"), JSON.stringify(meta));
      return redrawn ? { ...meta, redrawn } : meta; // redrawn: not stored, for the log
    },
    /** `warning`: shown on the form (the model step's texts to check), cleared by the next save. */
    async saveModel(id, model, warning) {
      const { meta } = await this.get(id);
      const errs = validateModel(model, meta.pages);
      if (errs.length) throw Object.assign(new Error("invalid model"), { status: 422, details: errs.slice(0, 30) });
      await atomic(join(dir(id), "model.json"), JSON.stringify(model));
      return this.updateMeta(id, { status: "ready", title: model.title, error: warning || undefined });
    },
    async updateMeta(id, patch) {
      const { meta } = await this.get(id);
      const next = { ...meta, ...patch, id, updatedAt: new Date().toISOString() };
      for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
      await atomic(join(dir(id), "meta.json"), JSON.stringify(next));
      return next;
    },
    async remove(id) {
      await this.get(id);
      await rm(dir(id), { recursive: true, force: true });
    },
    /** After a restart nothing is running: a form left "generating" is marked as interrupted. */
    async recoverInterrupted() {
      for (const f of await this.list()) {
        if (f.status === "generating") {
          const { model } = await this.get(f.id);
          await this.updateMeta(f.id, { status: model ? "ready" : "error", error: "Création interrompue (redémarrage du serveur). Relancez-la." });
        }
      }
    },
    /** Ready forms the owner marked as examples, for the LLM prompt: [{ meta, model }]. */
    async examples(limit = 3) {
      const ready = (await this.list()).filter((m) => m.example && m.status === "ready").slice(0, limit);
      return Promise.all(ready.map((m) => this.get(m.id)));
    },
  };
}
