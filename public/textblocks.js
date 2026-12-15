/**
 * The printed text of a page, as the PDF itself holds it (owner decision 2026-12-15: questions and
 * group introductions are taken from the PDF's text, word for word; Claude only says which block is
 * what). Pure functions, no pdf.js here: pages.js turns pdf.js text items into the input below.
 *
 * A block is one line, or one part of a line when a wide gap splits it (a question and its
 * "oui / non" columns are two blocks). Positions are in pixels of the page image sent to Claude,
 * origin top left, y = baseline.
 */

export const MAX_BLOCKS = 1500; // per page; more is not a form (or not text worth sending)
export const MAX_BLOCK_CHARS = 400;

/**
 * Text items → blocks, in reading order (top to bottom, then left to right).
 * items: [{ str, x, y, w, h }] with x the start, y the baseline, w the width, h the font height.
 */
export function blocksFromItems(items, page) {
  const runs = items
    .filter((it) => it && typeof it.str === "string" && it.str.trim() && [it.x, it.y, it.w, it.h].every(Number.isFinite) && it.h > 0)
    .map((it) => ({ ...it, w: Math.max(0, it.w) }))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  // lines: runs whose baselines are within 40 % of the font height
  const lines = [];
  for (const r of runs) {
    const line = lines.find((l) => Math.abs(l.y - r.y) <= 0.4 * Math.min(l.h, r.h));
    if (line) {
      line.runs.push(r);
      line.h = Math.max(line.h, r.h);
    } else lines.push({ y: r.y, h: r.h, runs: [r] });
  }
  lines.sort((a, b) => a.y - b.y);
  const blocks = [];
  for (const line of lines) {
    line.runs.sort((a, b) => a.x - b.x);
    let cur = null;
    for (const r of line.runs) {
      const end = cur ? cur.x + cur.w : 0;
      const gap = cur ? r.x - end : 0;
      if (!cur || gap > 0.9 * line.h) {
        if (cur) blocks.push(cur);
        cur = { x: r.x, y: line.y, w: r.w, h: line.h, text: r.str };
        continue;
      }
      // a space where the PDF leaves a gap without writing one
      const glue = gap > 0.2 * line.h && !/\s$/.test(cur.text) && !/^\s/.test(r.str) ? " " : "";
      cur.text += glue + r.str;
      cur.w = Math.max(cur.w, r.x + r.w - cur.x);
    }
    if (cur) blocks.push(cur);
  }
  return blocks
    .map((b) => ({ ...b, text: b.text.replace(/\s+/g, " ").trim().slice(0, MAX_BLOCK_CHARS) }))
    .filter((b) => b.text)
    .slice(0, MAX_BLOCKS)
    .map((b, k) => ({ id: `p${page}b${k}`, x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h), text: b.text }));
}

const round = (n) => Math.round(n * 10) / 10;

/** "@p0b3 @p0b4" → those blocks' ids, or null when the text is not only block references. */
export function blockRefs(s) {
  if (typeof s !== "string" || !/^\s*(@p\d+b\d+\s*)+$/.test(s)) return null;
  return s.match(/p\d+b\d+/g);
}

/**
 * The text of blocks put together in order: a space between two blocks, none after a block that
 * ends with a hyphen ("A-t-" + "il"). The printed number of a question (`n`), when the first block
 * starts with it ("12.", "12)", "12 -", "A.", "6 * :"), is left out: it is shown apart. So is a lone
 * "*" at the end, a scoring mark some forms print after reversed questions, not a word.
 */
export function joinBlocks(texts, n) {
  let s = "";
  // no space after a hyphen that ends a word at the end of a line ("A-t-" + "il"); "Fatigue -" keeps one
  for (const t of texts) s += !s ? t : /\S-$/.test(s) ? t : ` ${t}`;
  s = s.replace(/\s+/g, " ").trim();
  if (n !== undefined && n !== null && String(n) !== "") {
    const num = String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // with its punctuation ("12.", "A)", "6 * :"); a number without any only before a capital ("1 Votre")
    s = s.replace(new RegExp(`^${num}\\s*\\*?\\s*[.):-]\\s+`), "");
    if (/^\d+$/.test(String(n))) s = s.replace(new RegExp(`^${num}\\s+(?=\\p{Lu})`, "u"), "");
  }
  return s.replace(/\s\*$/, "");
}

/** Text as compared for "word for word": spacing, typographic apostrophes and quotes, "…" aside. */
export function flat(s) {
  return String(s ?? "")
    .normalize("NFC")
    .replace(/[’‘`´]/g, "'")
    .replace(/[«»“”„]/g, '"')
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .replace(/" /g, '"')
    .replace(/ "/g, '"')
    .trim();
}

// what may come before a text in its first block: a printed number ("12. ", "12 ", "6 * : ", "3a)"),
// a letter or roman numeral with its punctuation ("A. ", "b) ", "IV. "), or a one-word heading
// ("Instructions : "). Never a word alone: "Je" or "Le" is part of the text.
const NUMBER_PREFIX = /^(?:\d{1,3}[a-z]?\s*\*?\s*[.):-]?|[A-Za-z]\s*[.)]|[IVXivx]{1,5}\s*[.)]|\p{L}{3,}\s*:)\s*$/u;
// a block that starts another question ("4. ", "12) "): a text running into it merges two questions
const STARTS_QUESTION = /^\d{1,3}\s*\*?\s*[.):]\s/; // also "7 : ", "6 * : "
const NUMBER_ALONE = /^(?:\d{1,3}[a-z]?|[A-Za-z]|[IVXivx]{1,5})\s*\*?\s*[.):-]?$/;
// a line that goes on with the sentence above it
const GOES_ON = /^[\p{Ll}(]/u;

/** Blocks with what the checks below use: flat text and page (from the id "p<page>b<k>"). */
function prepare(blocks) {
  return blocks.map((b) => ({ ...b, flat: flat(b.text), page: /^p(\d+)b/.exec(b.id ?? "")?.[1] })).filter((b) => b.flat);
}
const placed = (b) => [b.x, b.y, b.h].every(Number.isFinite);
const column = (first, n) => n.x >= first.x - 30 && n.x <= first.x + 60; // a hanging indent is fine
// a line that starts a question with its number printed apart, to its left ("2." then the text)
const numbered = (list, n) =>
  list.some((m) => m !== n && m.page === n.page && placed(m) && Math.abs(m.y - n.y) < 0.4 * n.h && m.x < n.x - 10 && NUMBER_ALONE.test(m.flat));

/**
 * What is wrong with taking these blocks, in this order, as one text (a question when `question`),
 * or null, worded to follow "ses blocs" in the correction sent to Claude. A question must not start
 * on a line that goes on with the sentence above it (its first line left out). The text must not stop where the next line of its column goes on with the sentence (lower
 * case or "(" first), must not leave out a line of its column between two of its blocks, and must
 * not run into another question: a block starting with a number ("4. "), a line whose number is
 * printed apart, or, for a question, a line starting with a capital after a line that does not end a
 * sentence (two unnumbered questions one under the other).
 */
export function layoutProblem(seq, blocks, { question = false } = {}) {
  const list = prepare(blocks);
  const used = seq.map((s) => list.find((b) => (s.id !== undefined ? b.id === s.id : b.text === s.text)) ?? { ...s, flat: flat(s.text) });
  if (!used.length) return null;
  // the question's own number given as a block of its own ("1" then the text on the same line)
  const lead = NUMBER_ALONE.test(used[0].flat) ? 1 : 0;
  const first = used[lead] ?? used[0];
  const firstLine = (b) => placed(b) && placed(used[0]) && b.page === used[0].page && Math.abs(b.y - used[0].y) < 0.4 * b.h;
  for (let i = 1; i < used.length; i++) {
    const b = used[i];
    if (STARTS_QUESTION.test(b.flat) || (placed(b) && !firstLine(b) && numbered(list, b))) return "vont jusque dans la question suivante";
    const before = used[i - 1];
    if (question && i > lead && /^\p{Lu}/u.test(b.flat) && !/[.?!:;…»"]$/.test(before.flat)) return "réunissent deux lignes qui commencent chacune une question";
    if (placed(b) && placed(before) && b.page === before.page && b.y > before.y + 0.4 * b.h) {
      const skipped = list.some((n) => placed(n) && n.page === b.page && !used.includes(n) && n.y > before.y + 0.4 * b.h && n.y < b.y - 0.4 * b.h && column(first, n) && !NUMBER_ALONE.test(n.flat));
      if (skipped) return "sautent une ligne";
    }
  }
  // nor start on a line that goes on with the sentence above it (its first line left out): lower case
  // or "(" first, no number of its own, and a line above it in its column
  if (question && placed(first) && !lead && GOES_ON.test(first.flat) && !numbered(list, first)) {
    const above = list.some((n) => placed(n) && !used.includes(n) && n.page === first.page && n.y < first.y - 0.4 * first.h && first.y - n.y <= 2.2 * first.h && column(n, first) && !NUMBER_ALONE.test(n.flat));
    if (above) return "commencent au milieu d'une phrase (la ligne au-dessus la commence)";
  }
  const last = used.at(-1);
  if (placed(last) && placed(first)) {
    const goesOn = list.some(
      (n) => placed(n) && !used.includes(n) && n.page === last.page && n.y > last.y + 0.4 * last.h && n.y - last.y <= 2.2 * last.h && column(first, n) && GOES_ON.test(n.flat) && !numbered(list, n),
    );
    if (goesOn) return "s'arrêtent avant la fin de la phrase (la ligne suivante la continue)";
  }
  return null;
}

/**
 * True when `text` is printed on the page as is: whole blocks one after the other (any order of
 * blocks, so answer columns between the lines do not matter), the first one possibly starting with
 * the question's printed number, the last one possibly ending with a lone "*" or with the answer
 * words printed on the question's line (`tails`: its choice labels, "Oui", "Non"), and the blocks
 * passing layoutProblem. A text Claude wrote itself is checked this way, so a reworded, cut or merged
 * question is caught.
 */
export function printedIn(text, blocks, tails = [], options = {}) {
  return printedBlocks(text, blocks, tails, null, options) !== null;
}

/**
 * The blocks `text` is printed in (see printedIn), in order, or null when it is not printed as is.
 * `near` ({ page, y }, the question's place in pixels) makes the closest blocks tried first, so a
 * text printed twice (the same question in two parts) is found at its own place.
 */
export function printedBlocks(text, blocks, tails = [], near = null, { question = true } = {}) {
  const L = flat(text);
  if (!L) return [];
  const ends = tails.map(flat).filter(Boolean);
  // what may follow the text at the end of its last block: answer words, in any number
  const tailOnly = (rest) => {
    let r = rest.trim();
    for (let guard = 0; r && guard < 10; guard++) {
      const w = ends.find((t) => r === t || r.startsWith(`${t} `));
      if (!w) return false;
      r = r.slice(w.length).trim();
    }
    return !r;
  };
  const list = prepare(blocks);
  if (near && Number.isFinite(near.y)) {
    const far = (b) => (b.page !== undefined && Number(b.page) !== near.page ? 1e6 : 0) + (Number.isFinite(b.y) ? Math.abs(b.y - near.y) : 1e5);
    list.sort((a, b) => far(a) - far(b));
  }
  const failed = new Set(); // positions already tried (depth > 0): every path from there fails
  const go = (pos, depth) => {
    if (depth > 60 || (depth && failed.has(pos))) return null;
    const rest = L.slice(pos);
    for (const b of list) {
      if (depth && STARTS_QUESTION.test(b.flat)) continue;
      const full = b.flat;
      const starts = [0];
      if (depth === 0) for (let k = 1; k < full.length; k++) if (full[k - 1] === " " && NUMBER_PREFIX.test(full.slice(0, k))) starts.push(k);
      for (const k of starts) {
        const s = full.slice(k);
        if (rest === s || rest === s.replace(/\s\*$/, "")) return [b];
        if (ends.length && s.startsWith(`${rest} `) && tailOnly(s.slice(rest.length))) return [b];
        if (!rest.startsWith(s)) continue;
        const next = pos + s.length;
        const after = (L[next] === " " && go(next + 1, depth + 1)) || (s.endsWith("-") && go(next, depth + 1));
        if (after) return [b, ...after];
      }
    }
    if (depth) failed.add(pos);
    return null;
  };
  const path = go(0, 0);
  if (!path) return null;
  const seq = path.map(({ flat: _f, page: _p, ...b }) => b);
  return layoutProblem(seq, blocks, { question }) ? null : seq;
}
