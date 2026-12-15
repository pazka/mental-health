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
 *     (a "choice" field's choices: [{ v: text, label, x, y? }]; the page keeps field answers as text)
 *   groups: [{ title, intro?, scale?, items: [{ id, n?, label, page, y, opts: [{ x, y?, w? }], choices?, multi?, free?, specify? }] }],
 *   comment?: { label, page, x, y, w },
 *   scores?: [...]  (see scoring.js),  footer?: { page, x, y }
 * }
 */

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isStr = (v) => typeof v === "string" && v.trim() !== "";
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isVal = (v) => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 40);
/** ids and keys end up in HTML attributes and in answer maps: letters, digits, - _ . : only */
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const AGGS = ["sum", "mean", "count", "max", "answered"];

/** Returns a list of problems (empty when the model is usable). pageCount: pages of the PDF. */
export function validateModel(m, pageCount = Infinity) {
  const errs = [];
  const page = (p, where) => {
    if (!Number.isInteger(p) || p < 0 || p >= pageCount) errs.push(`${where} : page ${p} hors du PDF`);
  };
  /** a point on the PDF: { page, x, y } (+ number-only extras such as w, size) */
  const pos = (p, where, extra = []) => {
    if (!isObj(p)) return errs.push(`${where} : position manquante`);
    page(p.page, where);
    if (!isNum(p.x) || !isNum(p.y)) errs.push(`${where} : x/y invalides`);
    for (const k of extra) if (!isNum(p[k])) errs.push(`${where} : ${k} invalide`);
    if (p.size !== undefined && !isNum(p.size)) errs.push(`${where} : size invalide`);
  };
  const choiceList = (list, where) => {
    if (!Array.isArray(list) || !list.length) return errs.push(`${where} : aucun choix de réponse`);
    const seen = new Set();
    for (const c of list) {
      if (!isObj(c) || !isVal(c.v) || typeof c.label !== "string") {
        errs.push(`${where} : un choix sans v (nombre ou texte court) ou sans label`);
        continue;
      }
      if (seen.has(String(c.v))) errs.push(`${where} : valeur ${c.v} en double`);
      seen.add(String(c.v));
    }
  };
  if (!isObj(m)) return ["le modèle n’est pas un objet JSON"];
  if (!isStr(m.title)) errs.push("title manquant");
  for (const k of ["subtitle", "who", "goal"]) if (m[k] !== undefined && typeof m[k] !== "string") errs.push(`${k} doit être un texte`);
  if (m.minutes !== undefined && !isNum(m.minutes)) errs.push("minutes doit être un nombre");
  if (!["cross", "circle", "text"].includes(m.mark)) errs.push("mark doit valoir cross, circle ou text");
  if (m.circle !== undefined && !(isObj(m.circle) && isNum(m.circle.rx) && isNum(m.circle.ry))) errs.push("circle : rx/ry invalides");
  if (m.scale !== undefined) choiceList(m.scale, "scale");
  if (!Array.isArray(m.groups) || !m.groups.length) errs.push("groups vide");
  const ids = new Set();
  for (const [gi, g] of (Array.isArray(m.groups) ? m.groups : []).entries()) {
    if (!isObj(g) || !Array.isArray(g.items)) {
      errs.push(`groupe ${gi + 1} : items manquant`);
      continue;
    }
    if (typeof g.title !== "string") errs.push(`groupe ${gi + 1} : title manquant`);
    if (g.intro !== undefined && typeof g.intro !== "string") errs.push(`groupe ${gi + 1} : intro doit être un texte`);
    if (g.scale !== undefined) choiceList(g.scale, `groupe ${gi + 1}`);
    for (const it of g.items) {
      if (!isObj(it) || typeof it.id !== "string" || !SAFE_ID.test(it.id)) {
        errs.push(`groupe ${gi + 1} : une question sans id valide (lettres, chiffres, - _ . :)`);
        continue;
      }
      const where = `question ${it.id}`;
      if (ids.has(it.id)) errs.push(`${where} : id en double`);
      ids.add(it.id);
      if (!it.free && typeof it.label !== "string") errs.push(`${where} : label manquant`);
      page(it.page, where);
      const choices = it.choices ?? g.scale ?? m.scale;
      if (it.choices !== undefined) choiceList(it.choices, where);
      else if (!Array.isArray(choices) || !choices.length) errs.push(`${where} : aucun choix de réponse`);
      if (!Array.isArray(it.opts) || !it.opts.length || !it.opts.every((o) => isObj(o) && isNum(o.x) && (o.y === undefined || isNum(o.y)) && (o.w === undefined || isNum(o.w)))) {
        errs.push(`${where} : positions (opts) invalides`);
      } else {
        if (!isNum(it.y) && !it.opts.every((o) => isNum(o.y))) errs.push(`${where} : y manquant`);
        if (m.mark !== "text" && Array.isArray(choices) && it.opts.length !== choices.length) {
          errs.push(`${where} : ${it.opts.length} positions pour ${choices.length} choix`);
        }
      }
      for (const k of ["free", "specify"]) {
        if (it[k] === undefined || it[k] === false) continue;
        if (!isObj(it[k]) || !isNum(it[k].x) || !isNum(it[k].y)) errs.push(`${where} : ${k} x/y invalides`);
      }
    }
  }
  const keys = new Set();
  for (const f of Array.isArray(m.fields) ? m.fields : m.fields === undefined ? [] : [null]) {
    if (!isObj(f) || typeof f.key !== "string" || !SAFE_ID.test(f.key)) {
      errs.push("un champ sans key valide (lettres, chiffres, - _ . :)");
      continue;
    }
    const where = `champ ${f.key}`;
    if (typeof f.label !== "string") errs.push(`${where} : label manquant`);
    const type = f.type ?? "text";
    if (!["text", "date", "choice", "comb"].includes(type)) errs.push(`${where} : type inconnu (${type})`);
    // the same key may appear several times (copied onto several pages): only the first is asked
    keys.add(f.key);
    if (type === "comb") {
      page(f.page, where);
      if (!isNum(f.y) || !Array.isArray(f.xs) || !f.xs.length || !f.xs.every(isNum)) errs.push(`${where} : cases (xs) invalides`);
    } else if (type === "choice") {
      page(f.page, where);
      if (!Array.isArray(f.choices) || !f.choices.length || !f.choices.every((c) => isObj(c) && typeof c.v === "string" && c.v.length <= 40 && typeof c.label === "string" && isNum(c.x) && isNum(c.y ?? f.y))) {
        errs.push(`${where} : choix invalides (v en texte, label, x, y)`);
      }
    } else pos(f, where);
    if (f.w != null && !isNum(f.w)) errs.push(`${where} : w invalide`);
  }
  if (m.comment !== undefined) {
    pos(m.comment, "comment", ["w"]);
    if (typeof m.comment?.label !== "string") errs.push("comment : label manquant");
  }
  const scores = Array.isArray(m.scores) ? m.scores : m.scores === undefined ? [] : [null];
  for (const s of scores) {
    if (!isObj(s) || !isStr(s.label)) {
      errs.push("un score sans label");
      continue;
    }
    const where = `score ${s.id ?? s.label}`;
    if (!AGGS.includes(s.agg)) errs.push(`${where} : agg inconnu (${s.agg})`);
    if (s.items !== "all" && !(Array.isArray(s.items) && s.items.every((id) => ids.has(id)))) {
      const unknown = Array.isArray(s.items) ? s.items.filter((id) => !ids.has(id)).slice(0, 5).join(", ") : String(s.items);
      errs.push(`${where} : items inconnus (${unknown})`);
    }
    for (const k of ["points", "itemPoints"]) if (s[k] !== undefined && !isObj(s[k])) errs.push(`${where} : ${k} doit être un objet`);
    if (isObj(s.itemPoints)) for (const [id, t] of Object.entries(s.itemPoints)) if (!ids.has(id) || !isObj(t)) errs.push(`${where} : itemPoints ${id} invalide`);
    if (s.exclude !== undefined && !Array.isArray(s.exclude)) errs.push(`${where} : exclude doit être une liste`);
    if (s.countPoints !== undefined && !(Array.isArray(s.countPoints) && s.countPoints.every(isNum))) errs.push(`${where} : countPoints invalide`);
    if (s.agg === "count" && !Array.isArray(s.countPoints)) errs.push(`${where} : agg count sans countPoints`);
    if (s.when !== undefined && !(isObj(s.when) && ids.has(s.when.item) && Array.isArray(s.when.in))) errs.push(`${where} : when invalide (item, in)`);
    if (s.max !== undefined && !isNum(s.max)) errs.push(`${where} : max invalide`);
    if (s.decimals !== undefined && !(Number.isInteger(s.decimals) && s.decimals >= 0 && s.decimals <= 4)) errs.push(`${where} : decimals invalide`);
    if (s.out !== undefined && !Array.isArray(s.out)) errs.push(`${where} : out doit être une liste`);
    for (const o of Array.isArray(s.out) ? s.out : []) {
      pos(o, where);
      if (o?.template !== undefined && typeof o.template !== "string") errs.push(`${where} : template invalide`);
    }
  }
  if (m.footer !== undefined) pos(m.footer, "footer");
  return errs;
}

export const allItems = (m) => m.groups.flatMap((g) => g.items);
