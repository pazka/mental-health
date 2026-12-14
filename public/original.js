/**
 * The original form beside the questions (owner ask 2026-12-14: check the exact wording). The blank
 * PDF comes from the owner's private storage (GET /api/forms/<id>/source, behind the login) and is
 * drawn here with pdf.js; nothing is sent anywhere. A question's button opens the panel on its page
 * and marks its line for a moment.
 */
import { openPdf, renderPage } from "./pages.js";

export function mountOriginal({ title, sourceUrl, loadSource }) {
  const panel = document.createElement("aside");
  panel.className = "original";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Formulaire original");
  panel.innerHTML = `
    <header class="original-head">
      <strong>Formulaire original</strong>
      <a class="small-link" href="${sourceUrl}" target="_blank" rel="noopener">Ouvrir le PDF</a>
      <button type="button" class="ghost small" data-close aria-label="Fermer le formulaire original">Fermer</button>
    </header>
    <div class="original-pages" tabindex="-1"><p class="loading">Affichage des pages…</p></div>`;
  panel.querySelector(".original-head strong").title = title;
  document.body.append(panel);
  const box = panel.querySelector(".original-pages");
  const closeBtn = panel.querySelector("[data-close]");
  let pages = null; // [{ wrap, scale }]
  let drawing = null;
  let opener = null;
  let flash = null;

  async function draw() {
    const doc = await openPdf(await loadSource());
    try {
      const width = Math.max(box.clientWidth - 16, 240);
      const out = [];
      box.innerHTML = "";
      for (let i = 0; i < doc.numPages; i++) {
        const page = await doc.getPage(i + 1);
        const scale = width / page.getViewport({ scale: 1 }).width;
        const view = await renderPage(doc, i, scale);
        const wrap = document.createElement("div");
        wrap.className = "original-page";
        wrap.style.width = `${view.width}px`;
        wrap.style.height = `${view.height}px`;
        view.canvas.setAttribute("role", "img");
        view.canvas.setAttribute("aria-label", `Page ${i + 1}`);
        wrap.append(view.canvas);
        box.append(wrap);
        out.push({ wrap, scale });
      }
      return out;
    } finally {
      await doc.loadingTask.destroy();
    }
  }

  function close() {
    panel.hidden = true;
    document.body.classList.remove("with-original");
    opener?.focus({ preventScroll: true });
  }
  closeBtn.addEventListener("click", close);
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });

  return {
    /** Opens the panel; with a page (0-based) and a line (PDF points from the top), shows that line. */
    async open(page, y) {
      opener = document.activeElement;
      panel.hidden = false;
      document.body.classList.add("with-original");
      closeBtn.focus({ preventScroll: true });
      try {
        pages ??= await (drawing ??= draw());
      } catch {
        box.innerHTML = `<p class="error">Le formulaire original n’a pas pu être affiché. <a href="${sourceUrl}" target="_blank" rel="noopener">Ouvrir le PDF</a></p>`;
        drawing = null;
        return;
      }
      const target = pages[page ?? 0];
      if (!target) return;
      flash?.remove();
      if (typeof y === "number") {
        flash = document.createElement("div");
        flash.className = "original-line";
        // the line's y is the middle of its boxes: a band about one text line high around it
        const h = Math.max(12, 20 * target.scale);
        flash.style.height = `${h}px`;
        flash.style.top = `${Math.max(y * target.scale - h / 2, 0)}px`;
        target.wrap.append(flash);
        box.scrollTo({ top: target.wrap.offsetTop + Math.max(y * target.scale - box.clientHeight / 3, 0), behavior: "smooth" });
      } else {
        box.scrollTo({ top: target.wrap.offsetTop, behavior: "smooth" });
      }
    },
    close,
    destroy: () => panel.remove(),
  };
}
