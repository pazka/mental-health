// Builds dist/ from public/ (plain ES modules, no bundler) plus pdf-lib copied from node_modules
// after checking its hash. No questionnaire is ever part of the build: forms live on the server's
// data volume only. Then scripts/precompress.mjs.
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = `${root}dist/`;

// pdf-lib 1.17.1 (MIT), the ESM minified build. Pinned by hash: a different file fails the build.
const PDF_LIB = "node_modules/pdf-lib/dist/pdf-lib.esm.min.js";
const PDF_LIB_SHA256 = "72c052d97b4d5d9fa6cdbdcb7ad709f03d4ddb1122390cb3afeba4d88651d969";

await rm(dist, { recursive: true, force: true });
await cp(`${root}public/`, dist, { recursive: true, filter: (src) => !/\.(pdf|png|jpe?g)$/i.test(src) });
await mkdir(`${dist}vendor`, { recursive: true });
const lib = await readFile(`${root}${PDF_LIB}`);
const sha = createHash("sha256").update(lib).digest("hex");
if (sha !== PDF_LIB_SHA256) throw new Error(`${PDF_LIB}: sha256 ${sha}, expected ${PDF_LIB_SHA256}`);
await writeFile(`${dist}vendor/pdf-lib.esm.min.js`, lib);
console.log("built dist/");
