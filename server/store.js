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
      return { pdf: bytes, pages: doc.getPageCount() };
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
      const { pdf, pages } = await toPdf(bytes, type).catch((err) => {
        throw Object.assign(new Error("unreadable_file"), { status: 400, cause: err });
      });
      const id = randomBytes(6).toString("hex");
      const d = join(root, id);
      await mkdir(d, { mode: 0o700 });
      const now = new Date().toISOString();
      const meta = { id, title: title || "Formulaire sans titre", status: "uploaded", example: false, pages, createdAt: now, updatedAt: now };
      await atomic(join(d, "source.pdf"), pdf);
      await atomic(join(d, "meta.json"), JSON.stringify(meta));
      return meta;
    },
    async saveModel(id, model) {
      const { meta } = await this.get(id);
      const errs = validateModel(model, meta.pages);
      if (errs.length) throw Object.assign(new Error("invalid model"), { status: 422, details: errs.slice(0, 30) });
      await atomic(join(dir(id), "model.json"), JSON.stringify(model));
      return this.updateMeta(id, { status: "ready", title: model.title, error: undefined });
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
    /** Ready forms the owner marked as examples, for the LLM prompt: [{ meta, model, pdf }]. */
    async examples(limit = 3) {
      const ready = (await this.list()).filter((m) => m.example && m.status === "ready").slice(0, limit);
      return Promise.all(ready.map(async (m) => ({ ...(await this.get(m.id)), pdf: await this.source(m.id) })));
    },
  };
}
