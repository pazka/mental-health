/**
 * The model step (owner decision 2026-12-14): Claude reads a blank form and writes its model
 * (steps, questions, answer values, how the counts are made, where each answer goes on the page).
 * That is the only thing the LLM does here: no answer ever reaches it, no interpretation is asked.
 *
 * The owner's browser draws each page with pdf.js at a size Claude reads without resizing and sends
 * the images; Claude answers positions in pixels of those images; they are turned into PDF points
 * here. Forms marked as examples give Claude the expected structure (their models, as JSON).
 */
import Anthropic from "@anthropic-ai/sdk";

import { MAX_PAGE_B64 } from "../dist/geometry.js";
import { validateModel } from "../dist/model.js";

const MAX_PAGES = 12;
/** An error whose message is written for the owner and shown on the form. */
const shown = (message) => Object.assign(new Error(message), { shown: true });
const MAX_ROUNDS = 2; // one answer, then one correction with the validator's list of problems

const SYSTEM = `Tu transformes un formulaire papier vierge (questionnaire, échelle, inventaire) en un modèle JSON qui permet :
1. de le remplir à l'écran (étapes, questions, choix de réponse, champs d'en-tête) ;
2. de calculer les comptes et totaux que le formulaire demande lui-même ;
3. d'écrire les réponses sur le PDF d'origine aux bons endroits.

Règles :
- Recopie les intitulés tels qu'ils sont imprimés (questions, choix, consignes utiles). N'invente rien.
- Comptes et totaux seulement, exactement comme le formulaire les décrit. Jamais de seuil, d'interprétation, de niveau de gravité ou de conseil, même si le formulaire en mentionne.
- Si le formulaire ne dit pas comment compter, ne mets pas de "scores".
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
  "groups": [{ "title": "étape", "scale"?: [...],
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
      [p.width, p.height, p.pageWidth, p.pageHeight].every((n) => typeof n === "number" && n > 0 && n < 10000),
  );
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
      try {
        model = toPoints(extractJson(text), pages);
        problems = validateModel(model, meta.pages);
      } catch {
        problems = ["la réponse ne contient pas de JSON lisible"];
      }
      if (!problems.length) {
        await store.saveModel(id, model);
        log.info("model_generated", "model generated", { rounds: round, pages: pages.length, tokens_in: usage.input, tokens_out: usage.output, dur_ms: Date.now() - started, served_by: msg.model });
        return;
      }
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
