/**
 * Counts and totals of a form, driven by the form model's `scores` list (no form is hard-coded).
 * Numbers only: no threshold, no interpretation.
 *
 * A score:
 *   { id, label,
 *     items: "all" | [itemId…],          which items it reads (free rows without answer are skipped)
 *     agg: "sum" | "mean" | "count" | "max" | "answered",
 *     points: { "<value>": n },          value -> points for every item (default: the value if numeric)
 *     itemPoints: { "<itemId>": { "<value>": n } },   per-item override (reversed items, scoring keys)
 *     exclude: ["na"],                   values that count as "not answered" (default: non-numeric)
 *     countPoints: [2, 3],               agg "count": count items whose points are in this list
 *     when: { item, in: [values] },      the score only applies when that answer is one of these
 *     max, decimals,                      display: "value / max", rounding of means (default 2)
 *     out: [{ page, x, y, size?, align?, format?: "value" | "answered" | "text", template? }] }
 *   template placeholders: {value} {max} {answered} {count} {label}
 *
 * score(model, answers) -> { summary: [{ label, value }], texts: [{ page, x, y, text, size, align, wrap }] }
 * answers: Map itemId -> value, or an array of values for multi-choice items (highest points count).
 */

export const fr = (n, digits = 2) => (Number.isInteger(n) ? String(n) : n.toFixed(digits).replace(".", ","));

const itemsOf = (model) => model.groups.flatMap((g) => g.items);

function pointsFor(score, it, value) {
  const key = String(value);
  if (score.exclude?.map(String).includes(key)) return null;
  const per = score.itemPoints?.[it.id];
  if (per && key in per) return per[key];
  if (score.points && key in score.points) return score.points[key];
  return typeof value === "number" ? value : null;
}

export function computeScore(model, score, answers) {
  if (score.when) {
    const v = answers.get(score.when.item);
    if (!score.when.in.map(String).includes(String(v))) return null;
  }
  const all = itemsOf(model);
  const list = score.items === "all" || !score.items ? all : all.filter((it) => score.items.includes(it.id));
  let total = 0;
  let answered = 0;
  let max = null;
  let count = 0;
  for (const it of list) {
    const raw = answers.get(it.id);
    const vals = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
    const pts = vals.map((v) => pointsFor(score, it, v)).filter((p) => p !== null && p !== undefined);
    if (!pts.length) continue;
    const p = Math.max(...pts);
    answered += 1;
    total += p;
    max = max === null ? p : Math.max(max, p);
    if (score.countPoints?.includes(p)) count += 1;
  }
  const value =
    score.agg === "mean"
      ? answered ? total / answered : null
      : score.agg === "count"
        ? count
        : score.agg === "max"
          ? max
          : score.agg === "answered"
            ? answered
            : total;
  return { value, answered, items: list.length };
}

const fill = (template, vars) => template.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ""));

export function score(model, answers) {
  const summary = [];
  const texts = [];
  const footer = [];
  for (const s of model.scores || []) {
    const r = computeScore(model, s, answers);
    if (!r) continue;
    const shown = r.value === null ? "—" : fr(r.value, s.decimals ?? 2);
    const withMax = s.max !== undefined && r.value !== null ? `${shown} / ${s.max}` : shown;
    const vars = { value: shown, max: s.max ?? "", answered: r.answered, count: r.items, label: s.label };
    summary.push({ label: s.label, value: s.agg === "answered" ? shown : `${withMax}${r.items > 1 ? ` (${r.answered}/${r.items} répondus)` : ""}` });
    if (r.value === null) continue;
    if (!s.out?.length) {
      footer.push(`${s.label.toLowerCase()} ${withMax}`);
      continue;
    }
    for (const o of s.out) {
      const text = o.template ? fill(o.template, vars) : o.format === "answered" ? String(r.answered) : shown;
      texts.push({ page: o.page, x: o.x, y: o.y, text, size: o.size ?? 9, align: o.align, wrap: !!o.template });
    }
  }
  if (footer.length && model.footer) {
    texts.push({ ...model.footer, size: 8.5, wrap: true, text: `Scores calculés automatiquement : ${footer.join("  ·  ")}` });
  }
  return { summary, texts };
}
