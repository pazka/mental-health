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

Status: hosh.it box scaffolding (static server, CI, release, deploy) and the PDF filler are in.
Login, uploads, the LLM step and the form editor come next.

```sh
npm ci && npm run build && npm test && npm start   # http://localhost:8000
```

Deployment: [DEPLOY.md](DEPLOY.md). Box rules: [docs/BOX-CONTRACT.md](docs/BOX-CONTRACT.md).
