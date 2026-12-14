# Use cases (what QA tests)

Forms used in tests are **made up** (CLAUDE.md: never a real questionnaire in the repo).
Automated: `npm run build && npm test` (server, scoring, PDF filling) and `node server/smoke.js <url>`
(the deployed container). Browser runs use a local data folder and a throwaway password.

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
| 14 | Create a model with Claude: pages sent as images, positions turned into points, a bad answer gets one correction round, refusal / too long / API error / restart end with a message on the form (an earlier model is kept); one run at a time (409); bad pages refused (400); without a key the button is absent (503) | test/generate.test.js (fake client), CI smoke (the SDK loads in the hardened image) |
| 15 | Position editor: every mark of the model on its page; drag, Shift + drag (whole row), arrow keys, x/y boxes; Save; "PDF d'essai" downloads the form filled with sample answers; leaving with unsaved changes asks first | browser |
