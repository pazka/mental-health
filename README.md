# mental-health.hosh.it

A **private, single-user** tool (work in progress): upload a paper form (PDF or PNG), let an LLM build
a model of it (steps, questions, answer values, how the totals are counted, where each answer goes on
the page), fill it on screen, and download the original PDF with the answers and totals written in.

- **One account**, behind a login. The site is `noindex`.
- **No form in this repository.** Uploaded forms and their models live only on the server's data
  volume. The code is public; nothing sensitive is.
- **The LLM is used for two things only:** reading an uploaded form to generate its model, and
  placing the values on the PDF. No interpretation of answers or scores.
- The PDF is written in the browser with [pdf-lib](https://pdf-lib.js.org) (`public/fill.js`).

Status:
- in: login (one password, `scripts/set-password.sh`), forms stored on the `/data` volume
  (upload PDF/PNG/JPEG, load or export a model as JSON, import a pack, mark examples, delete), filling
  on screen with counts computed from the model's `scores` (`public/scoring.js`), PDF filled in the
  browser.
- next: the LLM step (model generated from the uploaded form), an editor to fix positions, the
  hosh.it hub easter egg.

Model format: `public/model.js` (validation) and `public/scoring.js` (counts). Page numbers count from 0,
positions are PDF points from the top-left corner.

```sh
npm ci && npm run build && npm test
# local run: a data folder and a password hash
APP_DATA_DIR=./tmp-data APP_PASSWORD_HASH="$(node -e 'import("./server/auth.js").then(async m=>console.log(await m.hashPassword(process.argv[1])))' 'a-long-password')" npm start   # http://localhost:8000
```

Deployment: [DEPLOY.md](DEPLOY.md). Box rules: [docs/BOX-CONTRACT.md](docs/BOX-CONTRACT.md).
