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
  for (const t of texts) s += !s ? t : /-$/.test(s) ? t : ` ${t}`;
  s = s.replace(/\s+/g, " ").trim();
  if (n !== undefined && n !== null && String(n) !== "") {
    const num = String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(`^${num}\\s*\\*?\\s*[.):-]?\\s+`), "");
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

// what may come before a text in its first block: a printed number ("12. ", "A. ", "6 * : ", "b) ")
// or a one-word heading ("Instructions : ")
const NUMBER_PREFIX = /^(?:[A-Za-z]?\d{0,3}[A-Za-z]?\s*\*?\s*[.):-]?|\p{L}+\s*:)\s*$/u;

/**
 * True when `text` is printed on the page as is: whole blocks one after the other (any order of
 * blocks, so answer columns between the lines do not matter), the first one possibly starting with
 * the question's printed number, the last one possibly ending with a lone "*" or with the answer
 * words printed on the question's line (`tails`: its choice labels, "Oui", "Non"). A text Claude
 * wrote itself is checked this way, so a reworded or cut question is caught.
 */
export function printedIn(text, blocks, tails = []) {
  const L = flat(text);
  if (!L) return true;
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
  const texts = [...new Set(blocks.map((b) => flat(b.text)).filter(Boolean))];
  const go = (pos, depth) => {
    if (depth > 40) return false;
    const rest = L.slice(pos);
    for (const full of texts) {
      const starts = [0];
      if (depth === 0) for (let k = 1; k < full.length; k++) if (full[k - 1] === " " && NUMBER_PREFIX.test(full.slice(0, k))) starts.push(k);
      for (const k of starts) {
        let s = full.slice(k);
        if (rest === s || rest === s.replace(/\s\*$/, "")) return true;
        if (ends.length && s.startsWith(`${rest} `) && tailOnly(s.slice(rest.length))) return true;
        if (!rest.startsWith(s)) continue;
        const next = pos + s.length;
        if (L[next] === " " && go(next + 1, depth + 1)) return true;
        if (s.endsWith("-") && go(next, depth + 1)) return true;
      }
    }
    return false;
  };
  return go(0, 0);
}
