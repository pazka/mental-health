/**
 * Draws the answers onto the official blank PDF, entirely in the browser (pdf-lib).
 * Spec coordinates are PDF points with a top-left origin; pdf-lib's origin is bottom-left.
 */
import { PDFDocument, StandardFonts, rgb } from "./vendor/pdf-lib.esm.min.js";

const INK = rgb(0.05, 0.18, 0.55);
const CROSS = 4.2;

/** Keep only characters the standard Helvetica font can encode (WinAnsi). */
function safeText(font, text) {
  let out = "";
  for (const ch of String(text).normalize("NFC")) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += ch === "’" || ch === "‘" ? "'" : "?";
    }
  }
  return out;
}

function wrap(font, text, size, width) {
  const lines = [];
  for (const para of String(text).split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(next, size) > width) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

export const formatDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso || "";
};

export async function fillPdf(spec, templateBytes, { answers, fields, extras }, scored) {
  const doc = await PDFDocument.load(templateBytes, { ignoreEncryption: true, updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const P = (i) => {
    const page = pages[i];
    const { height } = page.getSize();
    return { page, Y: (y) => height - y };
  };

  const text = (pi, x, y, value, { size = 10, align = "left", maxWidth } = {}) => {
    if (value === undefined || value === null || value === "") return;
    const { page, Y } = P(pi);
    let s = safeText(font, value);
    let sz = size;
    if (maxWidth) while (sz > 6 && font.widthOfTextAtSize(s, sz) > maxWidth) sz -= 0.5;
    const w = font.widthOfTextAtSize(s, sz);
    const dx = align === "center" ? -w / 2 : align === "right" ? -w : 0;
    page.drawText(s, { x: x + dx, y: Y(y), size: sz, font, color: INK });
  };
  const cross = (pi, x, y) => {
    const { page, Y } = P(pi);
    const yy = Y(y);
    const o = { thickness: 1.3, color: INK };
    page.drawLine({ start: { x: x - CROSS, y: yy - CROSS }, end: { x: x + CROSS, y: yy + CROSS }, ...o });
    page.drawLine({ start: { x: x - CROSS, y: yy + CROSS }, end: { x: x + CROSS, y: yy - CROSS }, ...o });
  };
  const circle = (pi, x, y, rx, ry) => {
    const { page, Y } = P(pi);
    page.drawEllipse({ x, y: Y(y), xScale: rx, yScale: ry, borderColor: INK, borderWidth: 1.2 });
  };

  // identity / header fields
  for (const f of spec.fields || []) {
    const v = fields[f.key];
    if (!v) continue;
    if (f.type === "choice") {
      // the page keeps answers as text: compare as text, so numeric values work too
      const c = f.choices.find((c) => String(c.v) === String(v));
      if (c) cross(f.page, c.x, c.y ?? f.y);
    } else if (f.type === "comb") {
      let s = v;
      if (f.fmt === "ddmmyy") {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
        s = m ? `${m[3]}${m[2]}${m[1].slice(2)}` : v.replace(/\D/g, "");
      }
      [...safeText(font, s.toUpperCase())].slice(0, f.xs.length).forEach((ch, i) => text(f.page, f.xs[i], f.y, ch, { size: 9, align: "center" }));
    } else {
      const value = f.type === "date" ? formatDate(v) : v;
      text(f.page, f.x, f.y, value, { size: f.size || 10, maxWidth: f.w || 220 });
    }
  }

  // answers
  for (const g of spec.groups) {
    const scale = g.scale || spec.scale;
    for (const it of g.items) {
      const choices = it.choices || scale;
      if (it.free && extras[`${it.id}:label`]) text(it.page, it.free.x, it.free.y, extras[`${it.id}:label`], { size: 8.5, maxWidth: 235 });
      if (it.specify && extras[`${it.id}:spec`]) text(it.page, it.specify.x, it.specify.y, extras[`${it.id}:spec`], { size: 10, maxWidth: 345 });
      const v = answers.get(it.id);
      if (v === undefined) continue;
      const vals = Array.isArray(v) ? v : [v];
      for (const val of vals) {
        if (spec.mark === "text") {
          const o = it.opts[0];
          text(it.page, o.x, (o.y ?? it.y) + 3.2, String(val), { size: 11, align: "center" });
          continue;
        }
        const idx = choices.findIndex((c) => c.v === val);
        const o = it.opts[idx];
        if (!o) continue;
        const y = o.y ?? it.y;
        if (spec.mark === "circle") {
          const rx = o.w ? o.w / 2 + 4 : spec.circle?.rx ?? 8;
          const ry = spec.circle?.ry ?? 7;
          circle(it.page, o.x, y, rx, ry);
        } else cross(it.page, o.x, y);
      }
    }
  }

  // free comment (a form's open question)
  if (spec.comment && extras.comment) {
    const c = spec.comment;
    const lines = wrap(font, safeText(font, extras.comment), 10, c.w);
    lines.slice(0, 30).forEach((line, i) => text(c.page, c.x, c.y + i * 13, line, { size: 10 }));
  }

  // computed counts / totals
  for (const t of scored.texts) {
    if (!t.wrap) {
      text(t.page, t.x, t.y, t.text, { size: t.size || 9, align: t.align });
      continue;
    }
    const width = pages[t.page].getSize().width - t.x - 36;
    wrap(font, safeText(font, t.text), t.size, width).forEach((line, i) => text(t.page, t.x, t.y + i * t.size * 1.35, line, { size: t.size }));
  }

  doc.setProducer("mental-health.hosh.it (rempli dans le navigateur)");
  return doc.save();
}
