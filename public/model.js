/**
 * Form model: the JSON that describes one paper form (shared by the server, which validates what it
 * stores, and the browser). Coordinates are PDF points with a TOP-LEFT origin (y grows downwards).
 *
 * {
 *   version: 1, title, subtitle?, who?, goal?, minutes?,
 *   mark: "cross" | "circle" | "text",          how an answer is drawn
 *   circle?: { rx, ry },                          ellipse size for "circle" (else from opt.w)
 *   scale?: [{ v, label }],                       default answer choices
 *   (page numbers count from 0)
 *   fields?: [{ key, label, page, x, y, type?: "text"|"date"|"choice"|"comb", size?, w?, choices?, xs?, fmt? }],
 *   groups: [{ title, scale?, items: [{ id, n?, label, page, y, opts: [{ x, y?, w? }], choices?, multi?, free?, specify? }] }],
 *   comment?: { label, page, x, y, w },
 *   scores?: [...]  (see scoring.js),  footer?: { page, x, y }
 * }
 */

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isPos = (p) => isNum(p?.x) && isNum(p?.y ?? 0) && isNum(p?.page ?? 0);

/** Returns a list of problems (empty when the model is usable). pageCount: pages of the PDF. */
export function validateModel(m, pageCount = Infinity) {
  const errs = [];
  const page = (p, where) => {
    if (!Number.isInteger(p) || p < 0 || p >= pageCount) errs.push(`${where}: page ${p} hors du PDF`);
  };
  if (!m || typeof m !== "object") return ["le modèle n’est pas un objet JSON"];
  if (typeof m.title !== "string" || !m.title.trim()) errs.push("title manquant");
  if (!["cross", "circle", "text"].includes(m.mark)) errs.push("mark doit valoir cross, circle ou text");
  if (!Array.isArray(m.groups) || !m.groups.length) errs.push("groups vide");
  const ids = new Set();
  for (const [gi, g] of (m.groups || []).entries()) {
    if (!Array.isArray(g.items)) {
      errs.push(`groupe ${gi + 1} : items manquant`);
      continue;
    }
    for (const it of g.items) {
      const where = `question ${it?.id ?? "?"}`;
      if (typeof it?.id !== "string" || !it.id) {
        errs.push(`groupe ${gi + 1} : une question sans id`);
        continue;
      }
      if (ids.has(it.id)) errs.push(`${where} : id en double`);
      ids.add(it.id);
      page(it.page, where);
      if (!isNum(it.y) && !(it.opts || []).every((o) => isNum(o?.y))) errs.push(`${where} : y manquant`);
      const choices = it.choices || g.scale || m.scale;
      if (!Array.isArray(choices) || !choices.length) errs.push(`${where} : aucun choix de réponse`);
      if (!Array.isArray(it.opts) || !it.opts.every((o) => isNum(o?.x))) errs.push(`${where} : positions (opts) invalides`);
      else if (m.mark !== "text" && choices && it.opts.length !== choices.length) {
        errs.push(`${where} : ${it.opts.length} positions pour ${choices.length} choix`);
      }
    }
  }
  for (const f of m.fields || []) {
    page(f.page, `champ ${f.key}`);
    if (f.type === "comb" ? !Array.isArray(f.xs) : f.type === "choice" ? !Array.isArray(f.choices) : !isNum(f.x)) {
      errs.push(`champ ${f.key} : position invalide`);
    }
  }
  for (const s of m.scores || []) {
    if (!["sum", "mean", "count", "max", "answered"].includes(s.agg)) errs.push(`score ${s.id} : agg inconnu (${s.agg})`);
    if (s.items !== "all" && !(Array.isArray(s.items) && s.items.every((id) => ids.has(id)))) {
      const unknown = Array.isArray(s.items) ? s.items.filter((id) => !ids.has(id)).slice(0, 5).join(", ") : String(s.items);
      errs.push(`score ${s.id} : items inconnus (${unknown})`);
    }
    for (const o of s.out || []) if (!isPos(o)) errs.push(`score ${s.id} : position invalide`);
    for (const o of s.out || []) page(o.page ?? 0, `score ${s.id}`);
  }
  if (m.footer) page(m.footer.page, "footer");
  return errs;
}

export const allItems = (m) => m.groups.flatMap((g) => g.items);
