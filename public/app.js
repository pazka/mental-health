/**
 * mental-health.hosh.it (private, one account): the owner's forms, stored on the server.
 * Filling happens in this page only: answers live in memory, the PDF is filled here and downloaded.
 * Answers are never sent to the server, never stored, never given to the LLM.
 */
import { fillPdf } from "./fill.js";
import { mountEditor } from "./editor.js";
import { mountOriginal } from "./original.js";
import { pagesForModel } from "./pages.js";
import { allItems } from "./model.js";
import { score } from "./scoring.js";

const app = document.getElementById("app");
const forms = new Map(); // id -> { meta, model } (cache for this page)
const sources = new Map(); // id -> ArrayBuffer of the blank PDF
const states = new Map(); // id -> { answers: Map, fields: {}, extras: {} } (memory only)
let session = { llm: false };
let editor = null;
let skipRoute = false; // the open position editor, if any (unsaved moves warn before leaving)
let original = null; // the original-form panel of the open fill page

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const STATUS = { uploaded: "sans modèle", generating: "génération en cours", ready: "prêt", error: "erreur" };

function stateFor(id) {
  if (!states.has(id)) states.set(id, { answers: new Map(), fields: {}, extras: {} });
  return states.get(id);
}
const hasAnswers = () => [...states.values()].some((s) => s.answers.size || Object.values(s.extras).some(Boolean));

window.addEventListener("beforeunload", (e) => {
  if (hasAnswers() || editor?.isDirty()) e.preventDefault();
});

/** fetch on the API; a lost session goes back to the login page. */
async function api(path, { method = "GET", body, headers = {}, raw = false } = {}) {
  const res = await fetch(`/api/${path}`, {
    method,
    body,
    headers: { "X-Requested-With": "fetch", ...(body && typeof body === "string" ? { "Content-Type": "application/json" } : {}), ...headers },
  });
  if (res.status === 401) {
    location.replace("/login.html");
    throw new Error("login required");
  }
  if (raw) {
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `${path}: ${res.status}`), { data, status: res.status });
  return data;
}

async function loadForm(id, fresh = false) {
  if (fresh || !forms.has(id)) forms.set(id, await api(`forms/${id}`));
  return forms.get(id);
}
async function loadSource(id) {
  if (!sources.has(id)) sources.set(id, await (await api(`forms/${id}/source`, { raw: true })).arrayBuffer());
  return sources.get(id);
}
const fileName = (title) => title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "formulaire";
function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/* ---------------- home: the owner's forms ---------------- */

async function renderHome() {
  document.title = "Mes formulaires";
  app.innerHTML = `<p class="loading">Chargement…</p>`;
  const { forms: list } = await api("forms");
  const cards = list
    .map((f) =>
      f.status === "ready"
        ? `
      <a class="card" href="#/q/${esc(f.id)}">
        <div class="card-head">
          <h2>${esc(f.title)}</h2>
          ${f.subtitle ? `<p class="sub">${esc(f.subtitle)}</p>` : ""}
        </div>
        ${f.who ? `<p class="who">${esc(f.who)}</p>` : ""}
        ${f.goal ? `<p class="goal">${esc(f.goal)}</p>` : ""}
        <p class="meta"><span>${f.questions} questions</span>${f.minutes ? `<span>≈ ${esc(f.minutes)} min</span>` : ""}${f.example ? "<span>exemple</span>" : ""}</p>
        <span class="cta">Remplir <span aria-hidden="true">→</span></span>
      </a>`
        : `
      <a class="card pending" href="#/f/${esc(f.id)}">
        <div class="card-head"><h2>${esc(f.title)}</h2></div>
        <p><span class="badge ${esc(f.status)}">${esc(STATUS[f.status] || f.status)}</span></p>
        <p class="meta"><span>${f.pages} page${f.pages > 1 ? "s" : ""}</span></p>
        <span class="cta">Ouvrir <span aria-hidden="true">→</span></span>
      </a>`,
    )
    .join("");
  app.innerHTML = `
    <section class="hero">
      <h1>Mes formulaires</h1>
      <p>Ajoutez un formulaire papier (PDF, PNG ou JPEG) : son modèle (questions, cases, comptes) est créé une fois,
      puis vous le remplissez à l’écran et téléchargez le PDF rempli. Les réponses ne quittent pas ce navigateur.</p>
    </section>
    <div class="toolbar">
      <a class="button" href="#/new">Ajouter un formulaire</a>
      <label class="button">Importer un pack (.json)<input type="file" accept="application/json,.json" id="import" hidden></label>
      <span class="spacer"></span>
      <span class="hint" id="import-status"></span>
    </div>
    ${list.length ? `<section class="cards" aria-label="Formulaires">${cards}</section>` : `<p class="hint">Aucun formulaire pour l’instant.</p>`}`;
  document.getElementById("import").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const out = document.getElementById("import-status");
    out.textContent = "Import…";
    try {
      const { created } = await api("import", { method: "POST", body: await file.text() });
      out.textContent = `${created.length} formulaire(s) importé(s).`;
      forms.clear();
      setTimeout(route, 600);
    } catch (err) {
      out.textContent =
        err.message === "pdf_not_upright"
          ? "Import impossible : un PDF du paquet a des pages tournées ou recadrées et ne peut pas être redressé (protégé ?)."
          : `Import impossible (${err.message}).`;
    }
  });
  window.scrollTo(0, 0);
}

/* ---------------- upload ---------------- */

function renderNew() {
  document.title = "Ajouter un formulaire";
  app.innerHTML = `
    <nav class="crumbs"><a href="#/">← Mes formulaires</a></nav>
    <header class="form-head"><h1>Ajouter un formulaire</h1>
      <p>Le formulaire vierge est envoyé sur le serveur, dans votre espace privé. Une image devient un PDF d’une page.</p></header>
    <form id="upload" class="panel">
      <div class="fields">
        <label class="field wide"><span>Nom du formulaire</span><input type="text" name="title" maxlength="200" required></label>
        <label class="field wide"><span>Fichier (PDF, PNG ou JPEG)</span><input type="file" name="file" accept="application/pdf,image/png,image/jpeg" required></label>
      </div>
      <p class="error" id="error" role="alert"></p>
      <div class="actions"><button type="submit" class="primary">Envoyer</button></div>
    </form>`;
  const form = document.getElementById("upload");
  form.file.addEventListener("change", () => {
    if (!form.title.value && form.file.files[0]) form.title.value = form.file.files[0].name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = form.file.files[0];
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      const meta = await api("forms", {
        method: "POST",
        body: file,
        headers: { "Content-Type": file.type, "X-Title": encodeURIComponent(form.title.value.trim()) },
      });
      location.hash = `#/f/${meta.id}`;
    } catch (err) {
      document.getElementById("error").textContent =
        err.status === 413 ? "Fichier trop gros." : err.status === 415 ? "Seuls PDF, PNG et JPEG sont acceptés." : err.message === "pdf_not_upright" ? "Ce PDF a des pages tournées ou recadrées et ne peut pas être redressé (protégé ?). Enregistrez-le de nouveau (Imprimer en PDF) puis renvoyez-le." : `Envoi impossible (${err.message}).`;
      button.disabled = false;
    }
  });
}

/* ---------------- one form: status, model, example, delete ---------------- */

let poll;
async function renderDetails(id) {
  clearTimeout(poll);
  app.innerHTML = `<p class="loading">Chargement…</p>`;
  const { meta, model } = await loadForm(id, true);
  document.title = `${meta.title} · détails`;
  const ready = meta.status === "ready";
  app.innerHTML = `
    <nav class="crumbs"><a href="#/">← Mes formulaires</a></nav>
    <header class="form-head"><h1>${esc(meta.title)}</h1>
      <p><span class="badge ${esc(meta.status)}">${esc(STATUS[meta.status] || meta.status)}</span></p></header>
    ${ready ? `<div class="toolbar"><a class="button" href="#/q/${esc(id)}">Remplir ce formulaire →</a></div>` : ""}
    <section class="panel">
      <h2>Formulaire</h2>
      <dl>
        <dt>Pages</dt><dd>${meta.pages}</dd>
        <dt>Ajouté le</dt><dd>${esc(new Date(meta.createdAt).toLocaleString("fr-FR"))}</dd>
        ${model ? `<dt>Questions</dt><dd>${allItems(model).filter((i) => !i.free).length}</dd><dt>Comptes</dt><dd>${(model.scores || []).map((s) => esc(s.label)).join(", ") || "aucun"}</dd>` : ""}
      </dl>
      ${meta.status === "generating" ? `<p class="hint">Claude lit le formulaire : cela prend en général une à trois minutes. Cette page se met à jour seule.</p>` : ""}
      ${meta.error ? `<p class="error">${esc(meta.error)}</p>` : ""}
      <div class="actions">
        <button type="button" class="ghost" data-act="source">Voir le PDF vierge</button>
        <label class="check"><input type="checkbox" data-act="example" ${meta.example ? "checked" : ""} ${ready ? "" : "disabled"}>
          Servir d’exemple pour créer les modèles des prochains formulaires</label>
      </div>
    </section>
    <section class="panel">
      <h2>Modèle</h2>
      <p class="hint">Le modèle décrit les étapes, les questions, où cocher sur le PDF et comment compter. ${session.llm ? "Il peut être créé automatiquement à partir du PDF." : "La création automatique n’est pas configurée sur ce serveur : chargez un modèle JSON."}</p>
      ${session.llm ? `<label class="field wide"><span>Précision pour Claude (facultatif) : ce qu’il doit savoir pour lire ce formulaire</span>
        <textarea id="hint" rows="2" maxlength="2000" placeholder="Ex. : la colonne « N/A » ne compte pas dans le total."></textarea></label>` : ""}
      <div class="actions">
        ${session.llm ? `<button type="button" class="primary" data-act="generate" ${meta.status === "generating" ? "disabled" : ""}>${meta.status === "generating" ? "Création en cours…" : model ? "Recréer le modèle" : "Créer le modèle"}</button>` : ""}
        ${model ? `<a class="button" href="#/e/${esc(id)}">Vérifier et corriger les positions</a>` : ""}
        <label class="button">Charger un modèle (.json)<input type="file" accept="application/json,.json" data-act="model" hidden></label>
        ${model ? `<button type="button" class="ghost" data-act="export">Télécharger le modèle</button>` : ""}
      </div>
      <p class="error" id="model-error" role="alert"></p>
    </section>
    <section class="panel">
      <h2>Supprimer</h2>
      <p class="hint">Efface du serveur le PDF vierge et son modèle.</p>
      <div class="actions"><button type="button" class="danger" data-act="delete">Supprimer ce formulaire</button></div>
    </section>`;
  const err = document.getElementById("model-error");
  app.querySelector('[data-act="source"]').addEventListener("click", async () => {
    const url = URL.createObjectURL(new Blob([await loadSource(id)], { type: "application/pdf" }));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  });
  app.querySelector('[data-act="example"]').addEventListener("change", async (e) => {
    await api(`forms/${id}`, { method: "PATCH", body: JSON.stringify({ example: e.target.checked }) });
  });
  app.querySelector('[data-act="generate"]')?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    e.target.textContent = "Préparation des pages…";
    try {
      // the pages are drawn here, at a size Claude reads as is (public/pages.js)
      const pages = await pagesForModel(await loadSource(id));
      const hint = document.getElementById("hint")?.value.trim() || undefined;
      e.target.textContent = "Envoi…";
      await api(`forms/${id}/generate`, { method: "POST", body: JSON.stringify({ hint, pages }) });
      renderDetails(id);
    } catch (x) {
      const why = {
        busy: "une autre création est en cours, réessayez quand elle sera finie",
        already_running: "elle est déjà en cours",
        "too large": "les pages sont trop lourdes ensemble",
        bad_pages: "les images des pages n'ont pas pu être préparées",
      }[x.message] ?? x.message;
      err.textContent = `Création impossible : ${why}.`;
      e.target.disabled = false;
      e.target.textContent = model ? "Recréer le modèle" : "Créer le modèle";
    }
  });
  app.querySelector('[data-act="model"]').addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      await api(`forms/${id}/model`, { method: "PUT", body: await file.text() });
      sources.delete(id);
      renderDetails(id);
    } catch (x) {
      err.innerHTML = `Modèle refusé : ${esc(x.message === "generating" ? "une création de modèle est en cours, attendez sa fin" : x.message)}${x.data?.details ? `<pre>${esc(x.data.details.join("\n"))}</pre>` : ""}`;
    }
  });
  app.querySelector('[data-act="export"]')?.addEventListener("click", () =>
    save(new Blob([JSON.stringify(model, null, 2)], { type: "application/json" }), `${fileName(meta.title)}-modele.json`),
  );
  app.querySelector('[data-act="delete"]').addEventListener("click", async () => {
    if (!confirm(`Supprimer « ${meta.title} » du serveur ?`)) return;
    await api(`forms/${id}`, { method: "DELETE" });
    forms.delete(id);
    sources.delete(id);
    states.delete(id);
    location.hash = "#/";
  });
  if (meta.status === "generating") poll = setTimeout(() => location.hash === `#/f/${id}` && renderDetails(id), 4000);
  window.scrollTo(0, 0);
}

/* ---------------- form page ---------------- */

function fieldInput(f, st) {
  const v = st.fields[f.key] ?? (f.type === "date" || (f.type === "comb" && f.fmt === "ddmmyy") ? today() : "");
  st.fields[f.key] = v;
  if (f.type === "choice") {
    return `<fieldset class="field choice"><legend>${esc(f.label)}</legend>${f.choices
      .map(
        (c) =>
          `<label class="pill"><input type="radio" name="field:${esc(f.key)}" value="${esc(c.v)}" ${String(v) === String(c.v) ? "checked" : ""}><span>${esc(c.label)}</span></label>`,
      )
      .join("")}</fieldset>`;
  }
  const type = f.type === "date" || f.fmt === "ddmmyy" ? "date" : "text";
  const max = f.type === "comb" && f.fmt !== "ddmmyy" ? `maxlength="${f.xs.length}"` : "";
  return `<label class="field"><span>${esc(f.label)}</span><input type="${type}" name="field:${esc(f.key)}" value="${esc(v)}" ${max} autocomplete="off"></label>`;
}

function itemBlock(spec, g, it, st, index) {
  const choices = it.choices || g.scale || spec.scale;
  const v = st.answers.get(it.id);
  const num = it.n ?? "";
  const multi = !!it.multi;
  const opts = choices
    .map((c) => {
      const checked = multi ? Array.isArray(v) && v.includes(c.v) : v === c.v;
      const text = it.choices ? `<b>${esc(c.v)}</b> ${esc(c.label)}` : esc(c.label);
      return `<label class="${it.choices ? "opt-row" : "pill"}"><input type="${multi ? "checkbox" : "radio"}" name="q:${esc(it.id)}" value="${esc(JSON.stringify(c.v))}" ${checked ? "checked" : ""}><span>${text}</span></label>`;
    })
    .join("");
  const label = it.free
    ? `<input class="free-label" type="text" name="label:${esc(it.id)}" value="${esc(st.extras[`${it.id}:label`] || "")}" placeholder="Autre difficulté (facultatif)" aria-label="Autre difficulté">`
    : `<span class="q-text">${esc(it.label)}</span>`;
  const specify = it.specify
    ? `<label class="field specify"><span>Si oui, précisez</span><input type="text" name="spec:${esc(it.id)}" value="${esc(st.extras[`${it.id}:spec`] || "")}"></label>`
    : "";
  return `
    <fieldset class="item ${v !== undefined && !(Array.isArray(v) && !v.length) ? "done" : ""}" id="item-${esc(it.id)}" data-index="${index}">
      <legend>${num !== "" ? `<span class="q-num">${esc(num)}</span>` : ""}${label}</legend>
      <button type="button" class="q-orig" data-orig-page="${esc(it.page)}" data-orig-y="${esc(it.y ?? it.opts?.[0]?.y ?? "")}" title="Voir cette question sur le formulaire original" aria-label="Voir la question ${esc(num || it.id)} sur le formulaire original, page ${esc(it.page + 1)}">p. ${esc(it.page + 1)}</button>
      <div class="opts ${it.choices ? "stack" : ""} n${choices.length}">${opts}</div>
      ${multi ? '<p class="hint">Vous pouvez en choisir plusieurs ; le chiffre le plus élevé compte.</p>' : ""}
      ${specify}
    </fieldset>`;
}

function progress(spec, st) {
  const list = allItems(spec).filter((it) => !it.free);
  const done = list.filter((it) => {
    const v = st.answers.get(it.id);
    return v !== undefined && !(Array.isArray(v) && !v.length);
  }).length;
  return { done, total: list.length };
}

function renderSummary(spec, st) {
  const box = document.getElementById("summary");
  if (!box) return;
  const { summary } = score(spec, st.answers);
  box.innerHTML = summary.map((s) => `<div class="row"><dt>${esc(s.label)}</dt><dd>${esc(s.value)}</dd></div>`).join("");
  const { done, total } = progress(spec, st);
  for (const el of document.querySelectorAll("[data-progress]")) el.textContent = `${done} / ${total}`;
  const bar = document.querySelector(".bar > i");
  if (bar) bar.style.width = `${total ? (100 * done) / total : 0}%`;
  const missing = document.getElementById("missing");
  if (missing) {
    missing.innerHTML =
      done < total
        ? `${total - done} question${total - done > 1 ? "s" : ""} sans réponse : vous pouvez quand même télécharger le PDF. <a href="#" data-goto-missing>Aller à la première</a>`
        : "Toutes les questions ont une réponse.";
  }
}

async function renderForm(id) {
  app.innerHTML = `<p class="loading">Chargement…</p>`;
  const { meta: info, model: spec } = await loadForm(id);
  if (info.status !== "ready" || !spec) {
    location.replace(`#/f/${id}`);
    return;
  }
  const meta = { title: spec.title, subtitle: spec.subtitle || "", who: spec.who || "", goal: spec.goal || "" };
  const st = stateFor(id);
  document.title = `${meta.title} · Mes formulaires`;
  let index = 0;
  const groups = spec.groups
    .map(
      (g) => `
      <section class="group">
        <h2>${esc(g.title)}</h2>
        ${g.intro ? `<p class="group-intro">${esc(g.intro)}</p>` : ""}
        ${g.items.map((it) => itemBlock(spec, g, it, st, index++)).join("")}
      </section>`,
    )
    .join("");
  const fields = (spec.fields || []).filter((f, i, a) => a.findIndex((x) => x.key === f.key) === i);
  const comment = spec.comment
    ? `<section class="group"><h2>Commentaires</h2><label class="field wide"><span>${esc(spec.comment.label)}</span>
        <textarea name="comment" rows="6">${esc(st.extras.comment || "")}</textarea></label></section>`
    : "";
  app.innerHTML = `
    <nav class="crumbs"><a href="#/">← Mes formulaires</a> · <a href="#/f/${esc(id)}">Détails du formulaire</a></nav>
    <header class="form-head">
      <h1>${esc(meta.title)} <small>${esc(meta.subtitle)}</small></h1>
      <p class="who">${esc(meta.who)}</p>
      <p>${esc(meta.goal)}</p>
      <p><button type="button" class="ghost small" data-original>Voir le formulaire original</button></p>
    </header>
    <form id="qform" autocomplete="off" novalidate>
      ${fields.length ? `<section class="group ident"><h2>Informations du formulaire <small>(facultatif, recopiées sur le PDF)</small></h2><div class="fields">${fields.map((f) => fieldInput(f, st)).join("")}</div></section>` : ""}
      ${groups}
      ${comment}
      <section class="group result" id="result">
        <h2>Comptes et totaux</h2>
        <p class="hint">Calculés à partir de vos réponses, comme demandé sur le formulaire. Ils sont aussi reportés sur le PDF.</p>
        <dl id="summary" class="summary"></dl>
        <p id="missing" class="hint"></p>
        <div class="actions">
          <button type="button" class="primary" data-download>Télécharger le PDF rempli</button>
          <button type="button" class="ghost" data-reset>Effacer mes réponses</button>
        </div>
        <p class="hint">Le PDF est créé dans votre navigateur : aucune réponse n’est envoyée.</p>
      </section>
    </form>
    <div class="dock" role="status">
      <span class="bar" aria-hidden="true"><i></i></span>
      <span><span data-progress></span> réponses</span>
      <button type="button" class="primary small" data-download>Télécharger le PDF</button>
    </div>`;
  window.scrollTo(0, 0);
  renderSummary(spec, st);

  const form = document.getElementById("qform");
  original?.destroy();
  original = mountOriginal({ title: meta.title, sourceUrl: `/api/forms/${encodeURIComponent(id)}/source`, loadSource: () => loadSource(id) });
  app.querySelector("[data-original]").addEventListener("click", () => original.open(0));
  form.addEventListener("click", (e) => {
    const b = e.target.closest("[data-orig-page]");
    if (b) original.open(+b.dataset.origPage, b.dataset.origY === "" ? undefined : +b.dataset.origY);
  });
  form.addEventListener("input", (e) => onInput(e, spec, st));
  form.addEventListener("change", (e) => onInput(e, spec, st));
  app.querySelectorAll("[data-download]").forEach((b) => b.addEventListener("click", () => download(id, spec, meta, st, b)));
  app.querySelector("[data-reset]").addEventListener("click", () => {
    if (!confirm("Effacer toutes les réponses de ce questionnaire ?")) return;
    states.delete(id);
    renderForm(id);
  });
}

function onInput(e, spec, st) {
  const el = e.target;
  const name = el.name || "";
  if (name.startsWith("field:")) {
    if (el.type === "radio" && !el.checked) return;
    st.fields[name.slice(6)] = el.value;
  } else if (name.startsWith("label:")) st.extras[`${name.slice(6)}:label`] = el.value;
  else if (name.startsWith("spec:")) st.extras[`${name.slice(5)}:spec`] = el.value;
  else if (name === "comment") st.extras.comment = el.value;
  else if (name.startsWith("q:") && e.type === "change") {
    const id = name.slice(2);
    const value = JSON.parse(el.value);
    if (el.type === "checkbox") {
      const cur = new Set(st.answers.get(id) || []);
      el.checked ? cur.add(value) : cur.delete(value);
      cur.size ? st.answers.set(id, [...cur].sort()) : st.answers.delete(id);
    } else st.answers.set(id, value);
    const box = el.closest("fieldset.item");
    const v = st.answers.get(id);
    box.classList.toggle("done", v !== undefined);
    // gently move on to the next unanswered question (single choice only)
    if (el.type === "radio" && e.isTrusted) {
      const next = box.parentElement.querySelector(`fieldset.item[data-index="${+box.dataset.index + 1}"]`) ||
        box.closest("section").nextElementSibling?.querySelector("fieldset.item");
      if (next && !next.classList.contains("done") && matchMedia("(prefers-reduced-motion: no-preference)").matches) {
        const r = next.getBoundingClientRect();
        if (r.bottom > innerHeight - 90) window.scrollBy({ top: r.top - innerHeight * 0.35, behavior: "smooth" });
      }
    }
  } else return;
  renderSummary(spec, st);
}

function onGotoMissing(e) {
  if (!e.target.matches("[data-goto-missing]")) return;
  e.preventDefault();
  const first = document.querySelector("fieldset.item:not(.done) input");
  const it = first?.closest("fieldset.item");
  if (it) {
    it.scrollIntoView({ behavior: "smooth", block: "center" });
    first.focus({ preventScroll: true });
  }
}
app.addEventListener("click", onGotoMissing);

async function download(id, spec, meta, st, button) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Préparation du PDF…";
  try {
    const bytes = await loadSource(id);
    const out = await fillPdf(spec, bytes.slice(0), st, score(spec, st.answers));
    save(new Blob([out], { type: "application/pdf" }), `${fileName(meta.title)}-rempli-${today()}.pdf`);
  } catch (err) {
    console.error(err);
    alert("Le PDF n’a pas pu être créé. Réessayez, ou essayez un autre navigateur.");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

/* ---------------- position editor ---------------- */

async function renderEditor(id) {
  app.innerHTML = `<p class="loading">Chargement…</p>`;
  const { meta, model } = await loadForm(id, true);
  if (!model) {
    location.replace(`#/f/${id}`);
    return;
  }
  document.title = `${meta.title} · positions`;
  app.innerHTML = `
    <nav class="crumbs"><a href="#/f/${esc(id)}">← Détails du formulaire</a></nav>
    <header class="form-head"><h1>${esc(meta.title)} <small>positions</small></h1></header>
    <section id="editor"></section>`;
  editor = await mountEditor(document.getElementById("editor"), {
    meta,
    model,
    source: await loadSource(id),
    save: async (m) => {
      await api(`forms/${id}/model`, { method: "PUT", body: JSON.stringify(m) });
      forms.delete(id);
    },
    download: (bytes, name) => save(new Blob([bytes], { type: "application/pdf" }), `${fileName(name.replace(/\.pdf$/, ""))}.pdf`),
  });
}

/* ---------------- router ---------------- */

function route() {
  clearTimeout(poll);
  if (skipRoute) {
    skipRoute = false;
    return;
  }
  if (editor?.isDirty() && !confirm("Des positions déplacées ne sont pas enregistrées. Quitter quand même ?")) {
    skipRoute = true; // going back re-fires hashchange: stay on the editor without re-rendering it
    history.back();
    return;
  }
  editor = null;
  original?.destroy();
  original = null;
  const m = /^#\/(q|f|e)\/([a-f0-9]{12})$/.exec(location.hash);
  const views = { q: renderForm, f: renderDetails, e: renderEditor };
  const page = m ? views[m[1]](m[2]) : location.hash === "#/new" ? renderNew() : renderHome();
  Promise.resolve(page).catch((err) => {
    if (err.message === "login required") return;
    console.error(err);
    app.innerHTML = `<section class="notfound"><h1>Cette page n’a pas pu être chargée</h1><p><a href="#/">Retour à la liste</a></p></section>`;
  });
}

document.getElementById("logout").addEventListener("click", async () => {
  if (hasAnswers() && !confirm("Les réponses en cours seront effacées. Se déconnecter ?")) return;
  states.clear();
  await api("logout", { method: "POST" }).catch(() => {});
  location.replace("/login.html");
});

window.addEventListener("hashchange", route);
api("session")
  .then((s) => {
    session = s;
    route();
  })
  .catch(() => {});
