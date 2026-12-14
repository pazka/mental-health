// Builds dist/ from public/ (plain ES modules, no bundler) plus the vendored browser libraries
// copied from node_modules after checking their hashes (pdf-lib writes the PDF, pdf.js draws pages). No questionnaire is ever part of the build: forms live on the server's
// data volume only. Then scripts/precompress.mjs.
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = `${root}dist/`;

// Pinned by hash: a different file fails the build.
const VENDOR = [
  // pdf-lib 1.17.1 (MIT), the ESM minified build
  ["node_modules/pdf-lib/dist/pdf-lib.esm.min.js", "pdf-lib.esm.min.js", "72c052d97b4d5d9fa6cdbdcb7ad709f03d4ddb1122390cb3afeba4d88651d969"],
  // pdf.js (pdfjs-dist 6.5.438, Apache-2.0): page rendering for the editor and the model step
  ["node_modules/pdfjs-dist/build/pdf.min.mjs", "pdf.min.mjs", "3a88402882cfa3e7e72c2c9b5149f52f0f88baf1c5b62aa11a41abdbc2072440"],
  ["node_modules/pdfjs-dist/build/pdf.worker.min.mjs", "pdf.worker.min.mjs", "1e64c8240e54735ec5913b37acd5134747799cb8c6bb3777c70adbc01232d2aa"],
];

await rm(dist, { recursive: true, force: true });
await cp(`${root}public/`, dist, { recursive: true, filter: (src) => !/\.(pdf|png|jpe?g)$/i.test(src) });
await mkdir(`${dist}vendor`, { recursive: true });
for (const [from, to, expected] of VENDOR) {
  const lib = await readFile(`${root}${from}`);
  const sha = createHash("sha256").update(lib).digest("hex");
  if (sha !== expected) throw new Error(`${from}: sha256 ${sha}, expected ${expected}`);
  await writeFile(`${dist}vendor/${to}`, lib);
}
// pdf.js standard fonts (for PDFs that use Helvetica & co. without embedding them); same package
await mkdir(`${dist}vendor/standard_fonts`, { recursive: true });
for (const f of await readdir(`${root}node_modules/pdfjs-dist/standard_fonts`)) {
  await cp(`${root}node_modules/pdfjs-dist/standard_fonts/${f}`, `${dist}vendor/standard_fonts/${f}`);
}
console.log("built dist/");
