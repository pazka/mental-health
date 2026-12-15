/**
 * Drawing the pages of a form in the browser with pdf.js (vendored, same origin, no eval):
 *   - the editor shows each page with the model's marks on top;
 *   - the model step sends page images to the server, at a size Claude reads without resizing,
 *     so the pixel positions it answers map back exactly to PDF points.
 */
import { MAX_PAGE_B64, PNG_UNTIL_B64, llmSize } from "./geometry.js";
import { blocksFromItems } from "./textblocks.js";
import * as pdfjs from "./vendor/pdf.min.mjs";

export { llmSize };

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
  const seen = page.getViewport({ scale: 1 }); // the page as it is seen (rotation included)
  return { canvas, width: viewport.width, height: viewport.height, pageWidth: seen.width, pageHeight: seen.height };
}

/**
 * Every page as an image (base64) at the size Claude reads as is, with what maps pixels to points.
 * PNG for printed forms; JPEG when the PNG would be heavy (scans, photos). Uploads are made upright
 * by the server, and the size is taken from the page as it is seen in any case.
 * With the image, the page's printed text in blocks (textblocks.js), in pixels of that image; a scan
 * has none.
 */
export async function pagesForModel(bytes) {
  const doc = await openPdf(bytes);
  const out = [];
  try {
    for (let i = 0; i < doc.numPages; i++) {
      const page = await doc.getPage(i + 1);
      const seen = page.getViewport({ scale: 1 });
      const [pw, ph] = [seen.width, seen.height];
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
      let type = "png";
      let data = canvas.toDataURL("image/png").split(",")[1];
      if (data.length > PNG_UNTIL_B64) {
        for (const quality of [0.85, 0.7, 0.5]) {
          type = "jpeg";
          data = canvas.toDataURL("image/jpeg", quality).split(",")[1];
          if (data.length <= MAX_PAGE_B64) break;
        }
      }
      if (data.length > MAX_PAGE_B64) throw new Error(`La page ${i + 1} reste trop lourde pour être envoyée.`);
      canvas.width = canvas.height = 0; // free the bitmap now
      const blocks = blocksFromItems(await textItems(page, viewport), i);
      out.push({ page: i, type, data, width: tw, height: th, pageWidth: pw, pageHeight: ph, blocks });
    }
  } finally {
    await doc.loadingTask.destroy();
  }
  return out;
}

/** pdf.js text items of a page, in pixels of `viewport` (x start, y baseline, width, font height). */
async function textItems(page, viewport) {
  const { items } = await page.getTextContent();
  return items
    .filter((it) => typeof it.str === "string" && Array.isArray(it.transform))
    .map((it) => {
      const m = pdfjs.Util.transform(viewport.transform, it.transform);
      const h = Math.hypot(m[2], m[3]);
      return { str: it.str, x: m[4], y: m[5], w: it.width * viewport.scale, h };
    });
}
