/**
 * Drawing the pages of a form in the browser with pdf.js (vendored, same origin, no eval):
 *   - the editor shows each page with the model's marks on top;
 *   - the model step sends page images to the server, at a size Claude reads without resizing,
 *     so the pixel positions it answers map back exactly to PDF points.
 */
import * as pdfjs from "./vendor/pdf.min.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href;

/** Opens a PDF (ArrayBuffer). The buffer is copied: pdf.js takes ownership of what it is given. */
export function openPdf(bytes) {
  return pdfjs.getDocument({
    data: new Uint8Array(bytes.slice(0)),
    isEvalSupported: false,
    standardFontDataUrl: new URL("./vendor/standard_fonts/", import.meta.url).href,
  }).promise;
}

/** Renders one page (0-based) into a canvas, `scale` CSS pixels per PDF point. */
export async function renderPage(doc, index, scale, canvas = document.createElement("canvas")) {
  const page = await doc.getPage(index + 1);
  const viewport = page.getViewport({ scale });
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(viewport.width * ratio);
  canvas.height = Math.round(viewport.height * ratio);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  await page.render({ canvasContext: ctx, viewport }).promise;
  const [, , w, h] = page.view;
  return { canvas, width: viewport.width, height: viewport.height, pageWidth: w, pageHeight: h };
}

/**
 * The largest size Claude reads without resizing (high-resolution tier: long edge 2576 px,
 * 4784 visual tokens of 28x28 px). Same search as the API's own resize.
 */
export function llmSize(width, height, maxEdge = 2576, maxTokens = 4784) {
  const fits = (w, h) =>
    Math.ceil(w / 28) * 28 <= maxEdge && Math.ceil(h / 28) * 28 <= maxEdge && Math.ceil(w / 28) * Math.ceil(h / 28) <= maxTokens;
  if (fits(width, height)) return [Math.round(width), Math.round(height)];
  if (height > width) {
    const [h, w] = llmSize(height, width, maxEdge, maxTokens);
    return [w, h];
  }
  const aspect = width / height;
  let lo = 1;
  let hi = Math.ceil(width);
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (fits(mid, Math.max(Math.round(mid / aspect), 1))) lo = mid;
    else hi = mid;
  }
  return [lo, Math.max(Math.round(lo / aspect), 1)];
}

/** Every page as a PNG (base64) at the size Claude reads as is, with what maps pixels to points. */
export async function pagesForModel(bytes) {
  const doc = await openPdf(bytes);
  const out = [];
  for (let i = 0; i < doc.numPages; i++) {
    const page = await doc.getPage(i + 1);
    const [, , pw, ph] = page.view;
    // render big enough, then fit to the exact target size
    const [tw, th] = llmSize(pw * 4, ph * 4);
    const viewport = page.getViewport({ scale: tw / pw });
    const canvas = document.createElement("canvas");
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, tw, th);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const png = canvas.toDataURL("image/png").split(",")[1];
    out.push({ page: i, png, width: tw, height: th, pageWidth: pw, pageHeight: ph });
  }
  await doc.loadingTask.destroy();
  return out;
}
