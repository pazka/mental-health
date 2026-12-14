/**
 * Position editor (owner decision 2026-12-14: "preview and drag to fix"). Shows each page of the
 * blank form with every place the model writes on it; a mark is dragged (or moved with the arrow
 * keys) to where it belongs, then the model is saved. Shift + drag on an answer moves its whole row.
 * Positions are PDF points from the top-left corner, as in the model.
 */
import { fillPdf } from "./fill.js";
import { handles, sampleState } from "./marks.js";
import { openPdf, renderPage } from "./pages.js";
import { score } from "./scoring.js";

const r1 = (n) => Math.round(n * 10) / 10;

export { handles, sampleState };

export async function mountEditor(root, { meta, model: original, source, save, download }) {
  const model = structuredClone(original);
  let dirty = false;
  let selected = null;
  root.innerHTML = `
    <div class="editor-bar">
      <span class="hint">Glissez une marque à sa place. <kbd>Maj</kbd> + glisser une réponse déplace toute sa ligne. Flèches : 0,5 pt (avec <kbd>Maj</kbd> : 5 pt).</span>
      <span class="spacer"></span>
      <span class="editor-actions">
        <button type="button" class="ghost small" data-act="test">PDF d’essai</button>
        <button type="button" class="primary small" data-act="save" disabled>Enregistrer</button>
      </span>
    </div>
    <div class="editor-info" aria-live="polite"><span id="sel">Aucune marque choisie.</span>
      <label>x <input type="number" step="0.5" id="sx" disabled></label>
      <label>y <input type="number" step="0.5" id="sy" disabled></label>
      <span class="error" id="save-error"></span></div>
    <div class="pages" id="pages"><p class="loading">Affichage des pages…</p></div>`;
  const pagesBox = root.querySelector("#pages");
  const saveBtn = root.querySelector('[data-act="save"]');
  const sel = root.querySelector("#sel");
  const sx = root.querySelector("#sx");
  const sy = root.querySelector("#sy");
  const err = root.querySelector("#save-error");

  const doc = await openPdf(source);
  const width = Math.min(pagesBox.clientWidth || 900, 1000);
  const list = handles(model);
  const views = [];
  pagesBox.innerHTML = "";
  for (let p = 0; p < doc.numPages; p++) {
    const wrap = document.createElement("div");
    wrap.className = "page";
    pagesBox.append(wrap);
    const first = await doc.getPage(p + 1);
    const scale = width / first.getViewport({ scale: 1 }).width; // as seen, rotation included
    const view = await renderPage(doc, p, scale);
    wrap.style.width = `${view.width}px`;
    wrap.style.height = `${view.height}px`;
    wrap.append(view.canvas);
    const layer = document.createElement("div");
    layer.className = "marks";
    wrap.append(layer);
    views[p] = { scale, layer };
  }
  await doc.loadingTask.destroy();

  const place = (h) => {
    const { scale } = views[h.page];
    const [x, y] = h.get();
    h.el.style.left = `${x * scale}px`;
    h.el.style.top = `${y * scale}px`;
  };
  const choose = (h) => {
    selected?.el.classList.remove("selected");
    selected = h;
    h.el.classList.add("selected");
    const [x, y] = h.get();
    sel.textContent = h.label;
    sx.disabled = sy.disabled = false;
    sx.value = r1(x);
    sy.value = r1(y);
  };
  const changed = () => {
    dirty = true;
    saveBtn.disabled = false;
    err.textContent = "";
    if (selected) {
      const [x, y] = selected.get();
      sx.value = r1(x);
      sy.value = r1(y);
    }
  };
  const replaceAll = () => list.forEach(place);

  list.forEach((h, i) => {
    if (!views[h.page]) return;
    const el = document.createElement("button");
    el.type = "button";
    el.className = `mark mark--${h.kind}${h.text ? " mark--text" : ""}`;
    el.title = h.label;
    el.setAttribute("aria-label", h.label);
    el.dataset.i = i;
    if (h.w && !h.text) el.style.setProperty("--w", `${h.w * views[h.page].scale}px`);
    h.el = el;
    views[h.page].layer.append(el);
    place(h);
    el.addEventListener("focus", () => choose(h));
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      el.focus();
      choose(h);
      el.setPointerCapture(e.pointerId);
      const { scale } = views[h.page];
      const start = { x: e.clientX, y: e.clientY, at: h.get(), row: e.shiftKey && h.moveRow };
      let last = [0, 0];
      const move = (ev) => {
        const dx = (ev.clientX - start.x) / scale;
        const dy = (ev.clientY - start.y) / scale;
        if (start.row) {
          h.moveRow(dx - last[0], dy - last[1]);
          last = [dx, dy];
          list.filter((o) => o.item === h.item).forEach(place);
        } else {
          h.set([r1(start.at[0] + dx), r1(start.at[1] + dy)]);
          replaceAll(); // a comb or a choice field shares its y with its siblings
        }
        changed();
      };
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
    el.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 5 : 0.5;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d) return;
      e.preventDefault();
      const [x, y] = h.get();
      h.set([r1(x + d[0]), r1(y + d[1])]);
      place(h);
      changed();
    });
  });

  for (const [input, axis] of [[sx, 0], [sy, 1]]) {
    input.addEventListener("change", () => {
      if (!selected || !Number.isFinite(+input.value)) return;
      const at = selected.get();
      at[axis] = r1(+input.value);
      selected.set(at);
      replaceAll();
      changed();
    });
  }

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      await save(model);
      dirty = false;
      err.textContent = "Enregistré.";
    } catch (x) {
      saveBtn.disabled = false;
      err.textContent = `Refusé : ${(x.data?.details || [x.message === "generating" ? "une création de modèle est en cours" : x.message]).slice(0, 5).join(" ; ")}`;
    }
  });
  root.querySelector('[data-act="test"]').addEventListener("click", async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const st = sampleState(model);
      download(await fillPdf(model, source.slice(0), st, score(model, st.answers)), `${meta.title}-essai.pdf`);
    } finally {
      b.disabled = false;
    }
  });
  return { isDirty: () => dirty, model };
}
