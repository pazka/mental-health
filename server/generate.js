/**
 * The model step (owner decision 2026-12-14): Claude reads a blank form and writes its model
 * (steps, questions, answer values, how the counts are made, where each answer goes on the page).
 * That is the only thing the LLM does here: no answer ever reaches it, no interpretation is asked.
 *
 * The owner's browser draws each page with pdf.js at a size Claude reads without resizing and sends
 * the images; Claude answers positions in pixels of those images; they are turned into PDF points
 * here. Forms marked as examples give Claude the expected structure (their models, as JSON).
 *
 * Word for word (owner decision 2026-12-15): when the PDF holds its text, the browser sends it too,
 * in numbered blocks. Claude names the blocks of each question and group introduction ("@p0b12
 * @p0b13") instead of writing the text, and the text is copied here from the blocks (withText), so
 * no question is retyped or reworded. A text Claude still writes itself on such a page must be found
 * as is in the blocks (printedIn), else it goes back to Claude once; if it is still not, the model
 * is kept and the form says which questions to check. A scan has no blocks: Claude reads the image.
 */
import Anthropic from "@anthropic-ai/sdk";

import { MAX_PAGE_B64 } from "../dist/geometry.js";
import { validateModel } from "../dist/model.js";
import { MAX_BLOCK_CHARS, MAX_BLOCKS, blockRefs, joinBlocks, layoutProblem, printedBlocks } from "../dist/textblocks.js";

const MAX_PAGES = 12;
/** An error whose message is written for the owner and shown on the form. */
const shown = (message) => Object.assign(new Error(message), { shown: true });
const MAX_ROUNDS = 2; // one answer, then one correction with the validator's list of problems

const SYSTEM = `Tu transformes un formulaire papier vierge (questionnaire, échelle, inventaire) en un modèle JSON qui permet :
1. de le remplir à l'écran (étapes, questions, choix de réponse, champs d'en-tête) ;
2. de calculer les comptes et totaux que le formulaire demande lui-même ;
3. d'écrire les réponses sur le PDF d'origine aux bons endroits.

Règles :
- Recopie le texte MOT POUR MOT, tel qu'il est imprimé : chaque question ("label"), chaque choix et chaque paragraphe qui introduit un groupe de questions ("intro" du groupe : la consigne ou la phrase qui précède les questions ; elle peut inclure la légende des réponses imprimée juste après). Ne reformule pas, ne résume pas, n'abrège pas, ne corrige ni l'orthographe ni la ponctuation, ne traduis pas, n'ajoute rien. Garde les majuscules, les accents, la ponctuation et les mots entre parenthèses. Seuls les retours à la ligne dus à la mise en page deviennent des espaces, et le numéro imprimé de la question va dans "n", pas dans "label". N'invente rien.
- Comptes et totaux seulement, exactement comme le formulaire les décrit. Jamais de seuil, d'interprétation, de niveau de gravité ou de conseil, même si le formulaire en mentionne.
- Si le formulaire ne dit pas comment compter, ne mets pas de "scores".
- Texte imprimé en blocs : quand une page est accompagnée de ses blocs de texte (« p0b12 : texte »), tu ne recopies pas toi-même l'énoncé des questions ni les introductions de groupe : dans "label" (question) et "intro" (groupe), écris les identifiants des blocs qui les forment, dans l'ordre de lecture, chacun précédé de @ (par exemple "@p0b12 @p0b13"). Le serveur recopie le texte exact des blocs. Ne mets que les blocs de l'énoncé : pas ceux des choix de réponse, des colonnes ou des en-têtes ; un numéro de question au début du premier bloc est retiré automatiquement s'il est égal à "n". Si un énoncé n'existe dans aucun bloc (page scannée, texte dessiné), recopie-le mot pour mot. Les choix, champs et totaux s'écrivent toujours en texte.
- Positions : en PIXELS des images de pages fournies, origine en haut à gauche, x vers la droite, y vers le bas. "page" compte à partir de 0. Pour une case à cocher, donne le centre de la case. Pour un texte, x est le début de la ligne où écrire et y la ligne de base (le bas des lettres).
- Les tailles de police ("size") sont en points typographiques (8 à 11 en général).
- Les "id" et "key" n'utilisent que lettres, chiffres, - _ . : (par exemple "q1", "a12", "nom").

Format du modèle (JSON) :
{
  "version": 1, "title": "...", "subtitle"?: "...", "who"?: "qui le remplit", "goal"?: "à quoi il sert, en une phrase neutre", "minutes"?: nombre,
  "mark": "cross" | "circle" | "text",   // comment une réponse est marquée : croix dans une case, cercle autour d'un chiffre, ou chiffre écrit
  "scale"?: [{ "v": valeur, "label": "texte" }],   // choix communs à toutes les questions ; v est un nombre (points) ou un texte court
  "fields"?: [{ "key", "label", "page", "x", "y", "type"?: "text"|"date"|"choice"|"comb", "w"?: largeur, "size"?,
               "choices"?: [{ "v": "texte", "label", "x", "y"? }],   // type choice : une croix au choix
               "xs"?: [x de chaque case], "fmt"?: "ddmmyy" }],         // type comb : un caractère par case
  "groups": [{ "title": "étape", "intro"?: "paragraphe imprimé avant les questions du groupe, mot pour mot", "scale"?: [...],
               "items": [{ "id", "n"?: numéro imprimé, "label": "question", "page", "y",
                           "opts": [{ "x", "y"?, "w"? }],   // une position par choix, dans l'ordre des choix ("w" : largeur du chiffre à entourer)
                           "choices"?: [...],                // choix propres à cette question
                           "multi"?: true,                   // plusieurs choix possibles (le plus haut compte)
                           "free"?: { "x", "y" },            // ligne libre "autre : ..." dont l'intitulé est saisi
                           "specify"?: { "x", "y" } }] }],   // "si oui, précisez"
  "comment"?: { "label", "page", "x", "y", "w" },             // zone de commentaire libre
  "scores"?: [{ "id", "label", "items": "all" | [ids], "agg": "sum"|"mean"|"count"|"max"|"answered",
                "points"?: { "valeur": points }, "itemPoints"?: { "id": { "valeur": points } },   // items inversés, clés de cotation
                "exclude"?: ["na"], "countPoints"?: [points comptés], "when"?: { "item", "in": [valeurs] },
                "max"?: nombre, "decimals"?: 0..4,
                "out"?: [{ "page", "x", "y", "size"?, "align"?: "left"|"center"|"right", "format"?: "value"|"answered", "template"?: "{value} / {max}" }] }],
  "footer"?: { "page", "x", "y" }   // où écrire les comptes qui n'ont pas de place prévue sur le formulaire
}
Avec "mark": "text", chaque question a une seule position dans "opts" (où écrire la valeur).

Réponds avec le modèle seul, dans un bloc \`\`\`json.`;

/** Pixel positions of the model → PDF points, page by page (k = points per pixel of that page). */
export function toPoints(model, pages) {
  const k = (p) => {
    const pg = pages[p];
    return pg ? pg.pageWidth / pg.width : 1;
  };
  const pos = (o, page = o?.page, keys = ["x", "y", "w"]) => {
    if (!o || typeof o !== "object") return;
    const f = k(page ?? 0);
    for (const key of keys) if (typeof o[key] === "number") o[key] = round(o[key] * f);
    if (Array.isArray(o.xs)) o.xs = o.xs.map((x) => (typeof x === "number" ? round(x * f) : x));
  };
  for (const f of model.fields || []) {
    pos(f);
    for (const c of f.choices || []) pos(c, f.page, ["x", "y"]);
  }
  for (const g of model.groups || []) {
    for (const it of g.items || []) {
      const f = k(it.page ?? 0);
      if (typeof it.y === "number") it.y = round(it.y * f);
      for (const o of it.opts || []) pos(o, it.page);
      for (const key of ["free", "specify"]) if (it[key] && typeof it[key] === "object") pos(it[key], it.page, ["x", "y"]);
    }
  }
  if (model.comment) pos(model.comment);
  for (const s of model.scores || []) for (const o of s.out || []) pos(o);
  if (model.footer) pos(model.footer);
  if (model.circle) pos(model.circle, 0, ["rx", "ry"]);
  return model;
}
const round = (n) => Math.round(n * 10) / 10;

/** The JSON in Claude's answer: the last ```json block, else the outermost braces. */
export function extractJson(text) {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  const raw = blocks.length ? blocks[blocks.length - 1][1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(raw);
}

/**
 * Question labels and group introductions written as block references ("@p0b12 @p0b13") get the
 * blocks' text, word for word. Returns the model, the problems (unknown block, block of another
 * page than the question's), the texts written out that the page's blocks do not hold as is
 * (`unprinted`, question ids or "intro N") and the texts whose blocks are cut, skip a line or run
 * into another question (`layout`, { name, why }), the same checks for both ways of giving a text.
 */
export function withText(model, pages) {
  const byId = new Map(pages.flatMap((p) => (p.blocks || []).map((b) => [b.id, { ...b, page: p.page }])));
  const problems = [];
  const unprinted = [];
  const layout = [];
  const near = (page) => pages.filter((p) => page === undefined || p.page === page || p.page === page + 1).flatMap((p) => p.blocks || []);
  // each block belongs to one text: a question that takes the next one's blocks merges two questions
  const owner = new Map();
  const claim = (ids, name, where) => {
    for (const id of ids) {
      const other = owner.get(id);
      if (other && other !== name) problems.push(`${where} : le bloc ${id} est déjà pris par ${other} (deux textes réunis ?)`);
      else owner.set(id, name);
    }
  };
  const resolve = (s, where, page, n, name, tails = [], place = null) => {
    const ids = blockRefs(s);
    if (!ids) {
      const blocks = near(page);
      if (!blocks.length || !s.trim()) return s;
      const used = printedBlocks(s, blocks, tails, place, { question: !/^intro /.test(name) });
      if (used) claim(used.map((b) => b.id).filter(Boolean), name, where);
      else unprinted.push(name);
      return s;
    }
    if (ids.every((id) => byId.has(id))) {
      claim(ids, name, where);
      const why = layoutProblem(ids.map((id) => byId.get(id)), near(page), { question: !/^intro /.test(name) });
      if (why) layout.push({ name, why });
    }
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) {
      problems.push(`${where} : bloc inconnu ${missing.slice(0, 3).join(", ")}`);
      return s;
    }
    if (page !== undefined && ids.some((id) => byId.get(id).page !== page && byId.get(id).page !== page + 1)) {
      problems.push(`${where} : blocs d'une autre page que la question (page ${page})`);
    }
    return joinBlocks(ids.map((id) => byId.get(id).text), n);
  };
  // block references belong in question labels and introductions only: elsewhere they would stay
  // as "@p0b3" on the screen and the PDF
  const misplaced = (s, where) => {
    if (typeof s === "string" && /@p\d+b\d+/.test(s)) problems.push(`${where} : les références de blocs (@pXbY) ne vont que dans "label" des questions et "intro" des groupes ; écris ce texte`);
  };
  const choiceLists = [model?.scale, ...(Array.isArray(model?.groups) ? model.groups.flatMap((g) => [g?.scale, ...(Array.isArray(g?.items) ? g.items.map((it) => it?.choices) : [])]) : [])];
  for (const list of choiceLists) for (const c of Array.isArray(list) ? list : []) misplaced(c?.label, `choix « ${String(c?.label).slice(0, 40)} »`);
  for (const f of Array.isArray(model?.fields) ? model.fields : []) {
    misplaced(f?.label, `champ ${f?.key ?? "?"}`);
    for (const c of Array.isArray(f?.choices) ? f.choices : []) misplaced(c?.label, `champ ${f?.key ?? "?"}, choix`);
  }
  for (const s of Array.isArray(model?.scores) ? model.scores : []) misplaced(s?.label, `total ${s?.id ?? "?"}`);
  for (const key of ["title", "subtitle", "who", "goal"]) misplaced(model?.[key], key);
  if (model?.comment) misplaced(model.comment.label, "commentaire");
  for (const [gi, g] of (Array.isArray(model?.groups) ? model.groups : []).entries()) {
    if (!g || typeof g !== "object") continue;
    misplaced(g.title, `groupe ${gi + 1}, titre`);
    if (typeof g.intro === "string") g.intro = resolve(g.intro, `groupe ${gi + 1}, intro`, undefined, undefined, `intro ${gi + 1}`);
    for (const it of Array.isArray(g.items) ? g.items : []) {
      if (!it || typeof it.label !== "string") continue;
      const choices = [it.choices, g.scale, model.scale].find(Array.isArray) || [];
      const tails = choices.map((c) => (c && typeof c.label === "string" ? c.label : "")).filter(Boolean);
      it.label = resolve(it.label, `question ${it.id ?? "?"}`, it.page, it.n, String(it.id ?? "?"), tails, { page: it.page, y: it.y });
    }
  }
  return { model, problems, unprinted, layout };
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAGIC = { png: "iVBORw0KGgo", jpeg: "/9j/" }; // base64 of the PNG and JPEG signatures

/** Checks what the browser sends: one PNG or JPEG per page of the form, in order, with sizes. */
export function checkPages(pages, pageCount) {
  if (!Array.isArray(pages) || pages.length !== pageCount || pages.length > MAX_PAGES) return false;
  return pages.every(
    (p, i) =>
      p &&
      p.page === i &&
      Object.hasOwn(MAGIC, p.type) &&
      typeof p.data === "string" &&
      p.data.length <= MAX_PAGE_B64 &&
      p.data.startsWith(MAGIC[p.type]) &&
      B64.test(p.data) &&
      [p.width, p.height, p.pageWidth, p.pageHeight].every((n) => typeof n === "number" && n > 0 && n < 10000) &&
      okBlocks(p.blocks, i),
  );
}

/** Text blocks of page i: optional; ids of that page, short texts, sane numbers. */
function okBlocks(blocks, i) {
  if (blocks === undefined) return true;
  if (!Array.isArray(blocks) || blocks.length > MAX_BLOCKS) return false;
  const ids = new Set();
  return blocks.every((b) => {
    const ok =
      b &&
      typeof b.id === "string" &&
      new RegExp(`^p${i}b\\d{1,4}$`).test(b.id) &&
      !ids.has(b.id) &&
      typeof b.text === "string" &&
      b.text.length > 0 &&
      b.text.length <= MAX_BLOCK_CHARS &&
      [b.x, b.y, b.w, b.h].every((n) => typeof n === "number" && Number.isFinite(n) && n > -10000 && n < 10000);
    ids.add(b?.id);
    return ok;
  });
}

export function createGenerator({ config, store, log, client = new Anthropic({ apiKey: config.anthropicKey, timeout: 15 * 60 * 1000, maxRetries: 1 }) }) {
  const running = new Set();

  async function examples() {
    const list = await store.examples(2);
    return list.map(({ meta, model }) => ({ title: meta.title, model }));
  }

  async function run(id, { hint, pages }) {
    const started = Date.now();
    const { meta } = await store.get(id);
    const ex = await examples();
    const content = [];
    for (const e of ex) {
      content.push({
        type: "text",
        text: `Exemple d'un autre formulaire déjà modélisé (« ${e.title} »). Attention : ses positions sont en points PDF, pas en pixels ; il montre seulement la structure attendue.\n\`\`\`json\n${JSON.stringify(e.model)}\n\`\`\``,
      });
    }
    for (const p of pages) {
      content.push({ type: "text", text: `Page ${p.page} : image de ${p.width} × ${p.height} pixels.` });
      content.push({ type: "image", source: { type: "base64", media_type: `image/${p.type}`, data: p.data } });
      if (p.blocks?.length) {
        content.push({
          type: "text",
          text: `Texte imprimé de la page ${p.page}, en blocs (id [x, y de la ligne de base, en pixels] : texte) :\n${p.blocks.map((b) => `${b.id} [${Math.round(b.x)}, ${Math.round(b.y)}] : ${b.text}`).join("\n")}`,
        });
      }
    }
    content.push({
      type: "text",
      text: `Formulaire à modéliser : « ${meta.title} », ${pages.length} page(s).${hint ? `\nPrécision du propriétaire : ${hint}` : ""}\nDonne son modèle JSON, positions en pixels de ces images.`,
    });
    const messages = [{ role: "user", content }];
    const usage = { input: 0, output: 0 };
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const stream = client.beta.messages.stream({
        model: config.llmModel,
        max_tokens: 64000,
        thinking: { type: "adaptive" },
        output_config: { effort: "high" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: SYSTEM,
        messages,
      });
      const msg = await stream.finalMessage();
      usage.input += msg.usage?.input_tokens ?? 0;
      usage.output += msg.usage?.output_tokens ?? 0;
      if (msg.stop_reason === "refusal") throw shown("Claude a refusé de lire ce formulaire.");
      if (msg.stop_reason === "max_tokens") throw shown("La réponse de Claude était trop longue (formulaire trop grand ?).");
      const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      let model;
      let problems;
      let unprinted = [];
      let layout = [];
      try {
        const resolved = withText(extractJson(text), pages);
        model = toPoints(resolved.model, pages);
        problems = [...resolved.problems, ...validateModel(model, meta.pages)];
        unprinted = resolved.unprinted;
        layout = resolved.layout;
      } catch {
        problems = ["la réponse ne contient pas de JSON lisible"];
      }
      // a text not found as printed goes back once; after that the model is kept, with a warning
      const toCheck = [...unprinted, ...layout.map((l) => l.name)];
      if (!problems.length && (!toCheck.length || round === MAX_ROUNDS)) {
        // the warning is written with the model, in one step (the form never shows "ready" without it)
        const warning = toCheck.length
          ? `Modèle créé, mais ${toCheck.length} texte(s) ne se retrouvent pas mot pour mot dans le texte du PDF : ${toCheck.slice(0, 12).join(", ")}${toCheck.length > 12 ? "…" : ""}. Vérifie-les avec le formulaire original.`
          : undefined;
        await store.saveModel(id, model, warning);
        log.info("model_generated", "model generated", { rounds: round, pages: pages.length, tokens_in: usage.input, tokens_out: usage.output, dur_ms: Date.now() - started, served_by: msg.model, unprinted: toCheck.length, layout: layout.slice(0, 20).map((l) => `${l.name}: ${l.why}`) });
        return;
      }
      problems.push(
        ...unprinted.map((u) => `${/^intro /.test(u) ? `groupe ${u.slice(6)}, intro` : `question ${u}`} : ce texte ne se trouve pas tel quel dans les blocs imprimés ; donne ses blocs (@pXbY) ou recopie-le exactement`),
        ...layout.map((l) => `${/^intro /.test(l.name) ? `groupe ${l.name.slice(6)}, intro` : `question ${l.name}`} : ses blocs ${l.why} ; donne tous les blocs de ce texte, et seulement eux`),
      );
      if (round === MAX_ROUNDS) throw shown(`Modèle incomplet : ${problems.slice(0, 8).join(" ; ")}`);
      // second round: the same conversation, Claude's whole answer kept as is, plus the problems
      messages.push({ role: "assistant", content: msg.content });
      messages.push({
        role: "user",
        content: `Le modèle a ces problèmes :\n- ${problems.slice(0, 30).join("\n- ")}\nCorrige-les et redonne le modèle complet (positions toujours en pixels des images).`,
      });
    }
  }

  return {
    enabled: true,
    /** Starts the model step in the background; the form shows "generating" until it ends. */
    async start(id, { hint, pages }) {
      const { meta } = await store.get(id);
      // one run at a time on the whole server: page images and Claude's answer stay in memory for
      // the length of the call, and the container has 256 MB
      if (running.size) throw Object.assign(new Error(running.has(id) ? "already_running" : "busy"), { status: 409 });
      if (!checkPages(pages, meta.pages)) throw Object.assign(new Error("bad_pages"), { status: 400 });
      running.add(id);
      let next;
      try {
        next = await store.updateMeta(id, { status: "generating", error: undefined });
      } catch (err) {
        running.delete(id);
        throw err;
      }
      run(id, { hint, pages })
        .catch(async (err) => {
          log.warn("model_failed", "model step failed", { err_type: err?.constructor?.name, status: err?.status });
          const message = err?.shown
            ? String(err.message).slice(0, 500)
            : err instanceof Anthropic.APIError
              ? `Erreur de l'API (${err.status ?? "réseau"}).`
              : "Erreur inattendue pendant la création du modèle (voir les journaux du serveur).";
          // keep an earlier model if there was one
          const { model } = await store.get(id).catch(() => ({}));
          await store.updateMeta(id, { status: model ? "ready" : "error", error: message }).catch(() => {});
        })
        .finally(() => running.delete(id));
      return next;
    },
    /** While a run goes on: why a new one is refused ("already_running" for this form, else "busy"). */
    busy: (id) => (running.size ? (running.has(id) ? "already_running" : "busy") : null),
    /** After a restart nothing is running (also done without a key: server/main.js). */
    recover: () => store.recoverInterrupted(),
  };
}
