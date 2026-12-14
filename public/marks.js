/**
 * The marks of a model, without any drawing: every point the model writes at (with how to read and
 * move it), and sample answers for a test PDF. Pure functions, used by the editor and the tests.
 */
import { allItems } from "./model.js";

const r1 = (n) => Math.round(n * 10) / 10;

/** Every point the model writes at, with how to read and move it. */
export function handles(model) {
  const out = [];
  const add = (kind, label, page, get, set, extra = {}) => out.push({ kind, label, page, get, set, ...extra });
  for (const f of model.fields || []) {
    if (f.type === "comb") {
      f.xs.forEach((x, i) =>
        add("field", `${f.label} · case ${i + 1}`, f.page, () => [f.xs[i], f.y], ([nx, ny]) => {
          f.xs[i] = nx;
          f.y = ny;
        }),
      );
    } else if (f.type === "choice") {
      for (const c of f.choices) {
        add("field", `${f.label} · ${c.label ?? c.v}`, f.page, () => [c.x, c.y ?? f.y], ([nx, ny]) => {
          c.x = nx;
          c.y = ny;
        });
      }
    } else {
      add("field", f.label, f.page, () => [f.x, f.y], ([nx, ny]) => {
        f.x = nx;
        f.y = ny;
      }, { text: true });
    }
  }
  for (const g of model.groups) {
    for (const it of g.items) {
      const choices = it.choices || g.scale || model.scale || [];
      it.opts.forEach((o, i) => {
        const name = `${it.n ?? it.id} · ${model.mark === "text" ? "réponse" : choices[i]?.label ?? i + 1}`;
        add("answer", name, it.page, () => [o.x, o.y ?? it.y], ([nx, ny]) => {
          o.x = nx;
          if (Math.abs(ny - it.y) < 0.05) delete o.y;
          else o.y = ny;
        }, {
          item: it,
          w: o.w,
          // shift-drag: the whole row moves by the same amount
          moveRow: (dx, dy) => {
            it.y = r1(it.y + dy);
            for (const p of it.opts) {
              p.x = r1(p.x + dx);
              if (p.y !== undefined) p.y = r1(p.y + dy);
            }
          },
        });
      });
      for (const key of ["free", "specify"]) {
        const p = it[key];
        if (p && typeof p === "object") {
          add("text", `${it.n ?? it.id} · ${key === "free" ? "intitulé libre" : "précision"}`, it.page, () => [p.x, p.y], ([nx, ny]) => {
            p.x = nx;
            p.y = ny;
          }, { text: true });
        }
      }
    }
  }
  if (model.comment) {
    const c = model.comment;
    add("text", "Commentaire", c.page, () => [c.x, c.y], ([nx, ny]) => {
      c.x = nx;
      c.y = ny;
    }, { text: true, w: c.w });
  }
  for (const s of model.scores || []) {
    (s.out || []).forEach((o) =>
      add("score", s.label, o.page, () => [o.x, o.y], ([nx, ny]) => {
        o.x = nx;
        o.y = ny;
      }, { text: true }),
    );
  }
  if (model.footer) {
    const f = model.footer;
    add("score", "Comptes sans place prévue", f.page, () => [f.x, f.y], ([nx, ny]) => {
      f.x = nx;
      f.y = ny;
    }, { text: true });
  }
  return out;
}

/** Answers that use every column in turn, to see each mark on a test PDF. */
export function sampleState(model) {
  const answers = new Map();
  let i = 0;
  for (const g of model.groups) {
    for (const it of g.items) {
      const choices = it.choices || g.scale || model.scale || [];
      if (choices.length) answers.set(it.id, choices[i++ % choices.length].v);
    }
  }
  const fields = {};
  for (const f of model.fields || []) {
    fields[f.key] = f.type === "date" || f.fmt === "ddmmyy" ? "2026-01-31" : f.type === "choice" ? String(f.choices[0].v) : f.type === "comb" ? "1234567890".slice(0, f.xs.length) : f.label;
  }
  const extras = { comment: model.comment ? "Commentaire d’essai." : "" };
  for (const it of allItems(model)) {
    if (it.free) extras[`${it.id}:label`] = "Intitulé d’essai";
    if (it.specify) extras[`${it.id}:spec`] = "Précision d’essai";
  }
  return { answers, fields, extras };
}
