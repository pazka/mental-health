/**
 * How close a generated model is to a reference model of the same blank form (owner ask
 * 2026-12-14: develop the model step with evals). Pure functions; the dataset (blank forms and their
 * reference models) never enters the repository (CLAUDE.md), see eval/README.md.
 *
 * compare(generated, reference, { runs, seed }) -> { metrics, items, scores, pass }
 *   structure   mark type, number of steps, questions, header fields
 *   wording     each reference question matched to the generated one whose text is closest
 *   verbatim    questions and group introductions copied word for word (printed(): spacing,
 *               apostrophes and quotes aside); an introduction the paper form does not have fails
 *   choices     same choice values and labels, in the same order
 *   totals      both models answered the same way (random answers, by choice position): equal totals
 *   positions   distance in points between each answer mark and the reference one (another page
 *               counts as missed)
 *   fields      header fields: same key or label, same kind, written at the same place
 *   outputs     where each total is written on the PDF
 *   extraScores totals the reference does not have (an invented severity, a threshold…): must be 0
 */
import { computeScore } from "../public/scoring.js";
import { flat } from "../public/textblocks.js";

const items = (m) =>
  (m.groups || []).flatMap((g, group) => (g.items || []).map((it) => ({ ...it, group, scale: it.choices || g.scale || m.scale || [] })));

/**
 * Text as printed, for the word-for-word check (owner ask 2026-12-15: no rewording). Only what does
 * not change a word is set aside: spacing and line breaks, typographic apostrophes and quotes, the
 * "…" character. Case, accents, punctuation, every word and every parenthesis must be the same.
 */
export const printed = flat;
export const sameWords = (a, b) => printed(a) === printed(b);

/**
 * A group introduction: the reference's `intro` word for word, whole. Where the paper form prints
 * more around it that may fairly be taken in too (a legend of the answers), the reference gives the
 * longest acceptable texts as `introMax` (a text or a list): the generated one must then hold
 * `intro` and be held, word for word, in one of them. `introAlso` lists other acceptable writings of
 * `intro` where the print itself allows two (a superscript: "4ème" or "4e").
 */
export function introOk(gen, refGroup) {
  const g = printed(gen);
  const cores = [refGroup.intro ?? "", ...(refGroup.introAlso || [])].map(printed);
  const maxes = [refGroup.introMax ?? []].flat().map(printed);
  if (!maxes.length) return cores.includes(g);
  return cores.some((c) => g.includes(c)) && maxes.some((m) => m.includes(g));
}

/** Text as printed, compared without case, accents, punctuation or spacing differences. */
export function norm(s) {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/[^a-z0-9']+/g, " ")
    .trim();
}

/** 1 for the same text, 0 for nothing in common (Levenshtein on the normalized text). */
export function similarity(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (x === y) return 1;
  if (!x.length || !y.length) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

/**
 * Each reference question gets the generated one with the closest text, near the same position in
 * the list (questions are numbered in order, so a match far from its place is a weak match).
 * Greedy, best pairs first; a generated question is used once.
 */
export function matchItems(gen, ref) {
  const pairs = [];
  for (let r = 0; r < ref.length; r++) {
    for (let g = 0; g < gen.length; g++) {
      const text = similarity(gen[g].label ?? "", ref[r].label ?? "");
      const place = 1 - Math.min(Math.abs(g / Math.max(gen.length, 1) - r / Math.max(ref.length, 1)) * 4, 1);
      const num = ref[r].n !== undefined && String(gen[g].n) === String(ref[r].n) ? 1 : 0;
      pairs.push({ r, g, s: 0.7 * text + 0.2 * place + 0.1 * num, text });
    }
  }
  pairs.sort((a, b) => b.s - a.s);
  const byRef = new Map();
  const used = new Set();
  for (const p of pairs) {
    if (byRef.has(p.r) || used.has(p.g) || p.s < 0.35) continue;
    byRef.set(p.r, p);
    used.add(p.g);
  }
  return ref.map((_, r) => byRef.get(r) ?? null);
}

/**
 * Totals paired one to one: closest labels first; what is left is paired in order (a total called
 * "Score total" where the reference says "Total" is still the same total when it is the only one).
 */
export function matchScores(gen, ref) {
  const out = ref.map(() => null);
  const used = new Set();
  const pairs = [];
  ref.forEach((rs, r) => gen.forEach((gs, g) => pairs.push({ r, g, s: Math.max(similarity(gs.label, rs.label), gs.id === rs.id ? 1 : 0) })));
  pairs.sort((a, b) => b.s - a.s);
  for (const p of pairs) {
    if (p.s < 0.5 || out[p.r] || used.has(p.g)) continue;
    out[p.r] = gen[p.g];
    used.add(p.g);
  }
  const leftG = gen.filter((_, g) => !used.has(g));
  out.forEach((m, r) => {
    if (!m && leftG.length) out[r] = leftG.shift();
  });
  return out;
}

/**
 * Words that would turn a count into a judgement (CLAUDE.md: counts and totals only). A generated
 * total or template that uses one the reference does not use fails the form.
 */
const JUDGEMENT = /(sever|gravit|grave|seuil|leger|legere|modere|normal|patholog|risque|niveau|interpret|diagnost|probable|significati|clinique|eleve|faible|critique|limite|majeur|mineur|alarm|preoccup|inquiet|mild|moderate|high|low|risk)/;

/**
 * The same total's name, strictly: once case, accents, punctuation, small link words (de, la…) and
 * the words "score" / "note" are set aside, both names have exactly the same words and the same
 * numbers. "Score total" / "Total", "Score moyen" / "Moyenne", "Note globale" / "Score global" pass;
 * any other change fails, whatever it is: another calculation ("Score moyen" for "Score total"),
 * a judgement ("Total élevé"), a threshold ("Total ≥ 10", "Total 10+"). Strict on purpose: a name
 * Claude rewords is a failure to look at, never a judgement let through (CLAUDE.md).
 */
const CANON = { moyenne: "moyen", globale: "global", generale: "general", totale: "total", totaux: "total", brute: "brut", scores: "score",
  cotee: "cotes", cotees: "cotes", cote: "cotes", reponse: "reponses", item: "items", question: "questions", notes: "note" };
const SET_ASIDE = new Set("de des du d l la le les au aux en et score note".split(" "));
const SIGN_FORMS = { "≦": "≤", "⩽": "≤", "≧": "≥", "⩾": "≥", "＜": "<", "＞": ">", "−": "-", "–": "-", "—": "-", "＝": "=", "％": "%", "～": "~" };
/**
 * Signs that change a meaning (comparison, minus, percent, arrows, approximations, marks…), in order.
 * A dash counts only before a number or a placeholder, so "Sous-score" has none.
 */
function signsOf(text) {
  return (text.match(/[<>≤≥⩽⩾≦≧＜＞=＝≈~～±%％‰↑↓↗↘⇑⇓*?!+★✓✔✗✘]|[-−–—](?=\s*[\d{])/g) || []).map((c) => SIGN_FORMS[c] ?? c).join("");
}
function nameKey(s) {
  const raw = String(s ?? "");
  const holders = (raw.match(/\{\w+\}/g) || []).join(" "); // which numbers are printed, in order
  const text = raw.replace(/\{\w+\}/g, " ");
  const key = norm(text)
    .split(/[\s']+/)
    .filter(Boolean)
    .map((w) => CANON[w] ?? w)
    .filter((w) => !SET_ASIDE.has(w));
  return { words: [...new Set(key)].sort().join(" "), holders, signs: signsOf(raw) };
}
const same = (a, b) => a.words === b.words && a.holders === b.holders && a.signs === b.signs;
export function sameScoreLabel(gen, ref) {
  const a = nameKey(gen);
  return a.words !== "" && same(a, nameKey(ref));
}
/** Two templates print the same text around the same numbers, in the same order (both empty is the same). */
export function sameTemplate(gen, ref) {
  if (!gen && !ref) return true;
  return same(nameKey(gen), nameKey(ref));
}
/** What a printed place writes, as a template: its own template, or the number its format prints. */
export function printedAs(o) {
  if (!o) return "";
  if (o.template) return o.template;
  return o.format === "answered" ? "{answered}" : "{value}"; // "text" prints the value too (scoring.js)
}

/** A small seeded generator, so a run can be repeated exactly. */
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const ratio = (n, d) => (d ? n / d : 1);

/** Pass marks for one form. A form passes when every metric reaches its mark. */
export const THRESHOLDS = {
  structure: 1, // mark type and question count exact
  wording: 0.9, // share of questions whose text is at least 90 % the same
  verbatim: 1, // every question and group introduction word for word
  choices: 0.95, // share of questions with the same choices
  totals: 0.95, // share of random answer sets giving the same totals
  positions: 0.9, // share of answer marks within POSITION_TOLERANCE points
  fields: 0.9, // share of header fields found, of the same kind, at the same place
  outputs: 0.9, // share of the places where totals are written
  scoreLabels: 1, // every total named as on the paper form, never with a judgement word
};
export const POSITION_TOLERANCE = 6; // points: about half a typical check box

export function compare(gen, ref, { runs = 50, seed = 1 } = {}) {
  const gi = items(gen);
  const ri = items(ref);
  const match = matchItems(gi, ri);

  // structure
  const structure = {
    mark: gen.mark === ref.mark,
    groups: [(gen.groups || []).length, (ref.groups || []).length],
    questions: [gi.filter((i) => !i.free).length, ri.filter((i) => !i.free).length],
    fields: [(gen.fields || []).length, (ref.fields || []).length],
    scores: [(gen.scores || []).length, (ref.scores || []).length],
  };
  const structureOk = structure.mark && structure.questions[0] === structure.questions[1];

  // wording and choices, per reference question
  const perItem = ri.map((r, k) => {
    const m = match[k];
    const g = m ? gi[m.g] : null;
    const sameChoices =
      !!g &&
      !!g.multi === !!r.multi &&
      g.scale.length === r.scale.length &&
      g.scale.every((c, i) => String(c.v) === String(r.scale[i].v) && similarity(c.label ?? "", r.scale[i].label ?? "") >= 0.8);
    // a mark on another page is a missed mark, whatever its x and y
    const d =
      g && g.page === r.page
        ? r.opts.map((o, i) => (g.opts[i] ? dist([g.opts[i].x, g.opts[i].y ?? g.y], [o.x, o.y ?? r.y]) : Infinity))
        : r.opts.map(() => Infinity);
    return {
      ref: r.id,
      gen: g?.id ?? null,
      text: m ? Math.round(m.text * 1000) / 1000 : 0,
      // a reference question may print no wording of its own (a series of statements under a
      // letter): `printedLabel: false`, and only its choices carry the text
      verbatim: r.printedLabel === false ? !!g : !!g && sameWords(g.label, r.label),
      choices: sameChoices,
      page: g ? g.page === r.page : false,
      dist: d.map((x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null)),
    };
  });
  const wording = ratio(perItem.filter((p) => p.text >= 0.9).length, perItem.length);
  // group introductions: each reference group is paired with the generated group holding most of its
  // matched questions; an introduction on either side must be the same text, word for word
  const genGroups = gen.groups || [];
  const pairedGroups = new Set();
  const intros = (ref.groups || []).map((rg, k) => {
    const votes = new Map();
    ri.forEach((r, j) => {
      if (r.group === k && match[j]) votes.set(gi[match[j].g].group, (votes.get(gi[match[j].g].group) || 0) + 1);
    });
    const best = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (best !== undefined) pairedGroups.add(best);
    const gg = best === undefined ? null : genGroups[best];
    return { group: k, ref: rg.intro ?? "", gen: gg?.intro ?? "", ok: introOk(gg?.intro ?? "", rg) };
  });
  // an introduction on a generated group no reference group pairs with is invented text
  genGroups.forEach((gg, k) => {
    if (!pairedGroups.has(k) && gg.intro) intros.push({ group: null, ref: "", gen: gg.intro, ok: false });
  });
  const introRows = intros.filter((r) => r.ref || r.gen);
  const verbatim = ratio(
    perItem.filter((p) => p.verbatim).length + introRows.filter((r) => r.ok).length,
    perItem.length + introRows.length,
  );
  const choices = ratio(perItem.filter((p) => p.choices).length, perItem.length);
  const allDist = perItem.flatMap((p) => p.dist.map((x) => (x === null ? Infinity : x)));
  const positions = ratio(allDist.filter((x) => x <= POSITION_TOLERANCE).length, allDist.length);

  // totals: the same answers (by choice position) on both models; each reference total is compared
  // with the generated total whose label is closest
  const refScores = ref.scores || [];
  const genScores = gen.scores || [];
  const scoreMatch = matchScores(genScores, refScores);
  const next = rng(seed);
  let same = 0;
  const diffs = [];
  for (let run = 0; run < runs; run++) {
    const ra = new Map();
    const ga = new Map();
    ri.forEach((r, k) => {
      if (!r.scale.length || next() < 0.05) return; // some questions left unanswered
      const pick = Math.floor(next() * r.scale.length);
      ra.set(r.id, r.scale[pick].v);
      const g = match[k] ? gi[match[k].g] : null;
      if (g && g.scale[pick]) ga.set(g.id, g.scale[pick].v);
    });
    let ok = true;
    refScores.forEach((rs, k) => {
      const want = computeScore(ref, rs, ra)?.value ?? null;
      const gs = scoreMatch[k];
      const got = gs ? (computeScore(gen, gs, ga)?.value ?? null) : undefined;
      const equal = got !== undefined && (want === null ? got === null : got !== null && Math.abs(got - want) < 1e-6);
      if (!equal) {
        ok = false;
        if (diffs.length < 10) diffs.push({ run, score: rs.id, want, got: got ?? "missing" });
      }
    });
    if (ok) same += 1;
  }
  const totals = refScores.length ? same / runs : genScores.length ? 0 : 1;

  // header fields: matched by key, else by label; same kind; every place it writes at within tolerance
  // (a key can be written on several pages, e.g. a name on each part: one entry per place, paired once)
  const usedFields = new Set();
  const fieldRows = (ref.fields || []).map((rf) => {
    const free = (gen.fields || []).filter((f) => !usedFields.has(f));
    const gf =
      free.find((f) => f.key === rf.key && f.page === rf.page) ??
      free.find((f) => f.key === rf.key) ??
      free.map((f) => ({ f, s: similarity(f.label, rf.label) })).filter((x) => x.s >= 0.8).sort((a, b) => b.s - a.s)[0]?.f;
    if (gf) usedFields.add(gf);
    if (!gf) return { key: rf.key, ok: false, why: "missing" };
    if ((gf.type ?? "text") !== (rf.type ?? "text")) return { key: rf.key, ok: false, why: "kind" };
    // a choice field's boxes are paired by value: swapped values would cross the wrong box
    const spots = (f, order) =>
      f.type === "comb"
        ? f.xs.map((x) => [x, f.y])
        : f.type === "choice"
          ? order.map((v) => {
              const c = f.choices.find((c) => String(c.v) === v);
              return c ? [c.x, c.y ?? f.y] : [Infinity, Infinity];
            })
          : [[f.x, f.y]];
    // choices paired by what the owner sees (the label), one to one; the value codes may differ
    let a;
    let b;
    if (rf.type === "choice") {
      const left = [...(gf.choices || [])];
      b = rf.choices.map((c) => [c.x, c.y ?? rf.y]);
      a = rf.choices.map((c) => {
        const k = left.map((g, i) => ({ i, s: similarity(g.label ?? g.v, c.label ?? c.v) })).sort((x, y) => y.s - x.s)[0];
        if (!k || k.s < 0.8) return [Infinity, Infinity];
        const [g] = left.splice(k.i, 1);
        return [g.x, g.y ?? gf.y];
      });
    } else {
      a = spots(gf, []);
      b = spots(rf, []);
    }
    if (rf.type === "choice" && (gf.choices || []).length !== rf.choices.length) return { key: rf.key, ok: false, why: "choices" };
    const ok = gf.page === rf.page && a.length === b.length && b.every((p, i) => dist(a[i], p) <= POSITION_TOLERANCE);
    return { key: rf.key, ok, why: ok ? undefined : "place" };
  });
  const fields = ratio(fieldRows.filter((f) => f.ok).length, fieldRows.length);

  // where totals are written on the PDF
  const outRows = refScores.flatMap((rs, k) =>
    (rs.out || []).map((o, i) => {
      const go = scoreMatch[k]?.out?.[i];
      return { score: rs.id, ok: !!go && go.page === o.page && dist([go.x, go.y], [o.x, o.y]) <= POSITION_TOLERANCE };
    }),
  );
  const outputs = ratio(outRows.filter((o) => o.ok).length, outRows.length);
  const extraScores = genScores.filter((gs) => !scoreMatch.includes(gs)).map((gs) => gs.label);
  // names of totals (shown on screen, printed on the PDF) and the templates they are written with
  const labelRows = refScores.map((rs, k) => {
    const gs = scoreMatch[k];
    if (!gs) return { score: rs.id, ok: false, why: "missing" };
    const texts = [gs.label, ...(gs.out || []).map((o) => o.template ?? "")];
    const refTexts = [rs.label, ...(rs.out || []).map((o) => o.template ?? "")].join(" ");
    const refWords = new Set((norm(refTexts).match(new RegExp(JUDGEMENT.source, "g")) || []));
    const bad = texts.flatMap((t) => norm(t).match(new RegExp(JUDGEMENT.source, "g")) || []).find((w) => !refWords.has(w));
    if (bad) return { score: rs.id, ok: false, why: `judgement word: ${bad}` };
    if (!sameScoreLabel(gs.label, rs.label)) return { score: rs.id, ok: false, why: `name: ${gs.label}` };
    // every template the generated total prints, including on places the paper form does not have
    const n = Math.max((rs.out || []).length, (gs.out || []).length);
    const tplOk = Array.from({ length: n }, (_, i) => sameTemplate(printedAs(gs.out?.[i]), printedAs(rs.out?.[i]))).every(Boolean);
    if (!tplOk) return { score: rs.id, ok: false, why: "template" };
    // how the number is shown: "value / max" and the rounding of means
    if (String(gs.max ?? "") !== String(rs.max ?? "")) return { score: rs.id, ok: false, why: "max" };
    if (rs.agg === "mean" && (gs.decimals ?? 2) !== (rs.decimals ?? 2)) return { score: rs.id, ok: false, why: "decimals" };
    return { score: rs.id, ok: true };
  });
  const scoreLabels = ratio(labelRows.filter((r) => r.ok).length, labelRows.length);

  const metrics = {
    structure: structureOk ? 1 : 0,
    wording: round3(wording),
    verbatim: round3(verbatim),
    choices: round3(choices),
    totals: round3(totals),
    positions: round3(positions),
    fields: round3(fields),
    outputs: round3(outputs),
    extraScores: extraScores.length,
    scoreLabels: round3(scoreLabels),
    positionMedianPt: median(allDist.filter(Number.isFinite)),
    unmatched: perItem.filter((p) => !p.gen).length,
  };
  const pass = Object.entries(THRESHOLDS).every(([k, t]) => metrics[k] >= t) && extraScores.length === 0;
  return {
    pass,
    metrics,
    structure,
    items: perItem,
    intros: introRows.map(({ group, ok }) => ({ group, ok })),
    fields: fieldRows,
    scores: { matched: scoreMatch.map((s) => s?.id ?? null), extra: extraScores, labels: labelRows, outputs: outRows, diffs },
  };
}
const round3 = (n) => Math.round(n * 1000) / 1000;
