# Use cases (what QA tests)

Forms used in tests are **made up** (CLAUDE.md: never a real questionnaire in the repo).
Automated: `npm run build && npm test` (server, scoring, PDF filling) and `node server/smoke.js <url>`
(the deployed container). Browser runs use a local data folder and a throwaway password.
`test/log.test.js` starts the real server (`node server/main.js`) and reads its stdout: the startup and
shutdown lines, and the error line of a start without the built front-end, have the fields of the logging
standard (hosh-management AGENTS.md section 11); a `/healthz` request adds no line at info.

| # | Use case | Where it is checked |
|---|---|---|
| 1 | A visitor without a session sees only the login page; the app, the PDF code and the API are hidden (404/401); `noindex` everywhere | test/server.test.js, smoke |
| 2 | Wrong password refused; from the 5th failure logins are braked (5 s doubling, 15 min max) | test/server.test.js |
| 3 | Log in, log out; a forged or expired cookie is no session | test/server.test.js |
| 4 | A write from another site is refused (403) | test/server.test.js, smoke |
| 5 | Upload a blank form (PDF; PNG/JPEG become one A4 page); other types, junk, too big refused | test/server.test.js, browser |
| 6 | Load a model (JSON): a bad one is refused with the list of problems; a good one makes the form ready | test/server.test.js, browser |
| 7 | Import a pack (several forms + models at once) | test/server.test.js, browser |
| 8 | List of forms: ready ones open the fill page, others the details page | browser |
| 9 | Fill a form on screen: progress, counts and totals update; "go to first unanswered" | browser |
| 10 | Download the filled PDF: marks at the right places, counts written, nothing sent to the server | test/fill.test.js, browser (DevTools: no request with answers) |
| 11 | Mark a form as an example, export its model, delete it | test/server.test.js, browser |
| 12 | Counts: sum, mean (excluded answers), count, max, answered, reversed items, conditional scores | test/scoring.test.js |
| 13 | Health: data volume writable, login/LLM configured flags | test/server.test.js, smoke |
| 14 | Create a model with Claude: pages sent as images, positions turned into points, a bad answer gets one correction round, refusal / too long / API error / restart end with a message on the form (an earlier model is kept); one run at a time on the whole server, refused before the body is read (409); a model loaded during a run refused (409); pages must be PNG/JPEG under 4.5 MB base64 each, 16 MB in all (400/413); scans go as JPEG; without a key the button is absent (503); a run cut by a restart is marked interrupted even without a key | test/generate.test.js (fake client), test/geometry.test.js, CI smoke (the SDK loads in the hardened image) |
| 15 | Position editor: every mark of the model on its page; drag, Shift + drag (whole row), arrow keys, x/y boxes; Save; "PDF d'essai" downloads the form filled with sample answers; leaving with unsaved changes asks first | test/marks.test.js (marks read and moved), browser |
| 16 | A PDF with turned pages (/Rotate) or a box not at 0,0 is made upright at upload, the content where it is seen; other PDFs kept byte for byte | test/store.test.js |
| 17 | Answer page: "Voir le formulaire original" and the "p. N" button of each question open the blank form beside the questions (behind the login), on the question's page with its line marked; Esc / Fermer closes and gives focus back; "Ouvrir le PDF" opens it in a tab | browser |
| 18 | Model step quality: evals on the private dataset (structure, wording, word for word, choices, totals, positions) | `eval/run.mjs` (eval/README.md), test/compare.test.js |
| 19 | Word for word: the PDF's text goes to Claude in blocks; questions and group introductions given as block references get the printed text; block references and a text Claude writes on such a page get the same checks (printed as is, not cut at a line end or started mid-sentence, no line skipped, not run into another question, each block for one text), sent back once, then kept with a warning on the form; a scan has no blocks | test/textblocks.test.js, test/generate.test.js |
| 20 | Answer page: a group's introduction is shown under its title, line breaks kept | browser |
