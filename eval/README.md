# Evals of the model step

The model step (`server/generate.js`) is developed against evals: a private dataset of blank forms
with reference models checked by hand. Each run sends every blank form through the real production
path (upload into a store, pages drawn by pdf.js in Chromium, Claude, pixel → point conversion,
validation and the correction round) and compares the model Claude writes with the reference
(`eval/compare.js`):

| Metric | What is compared | Pass mark |
|---|---|---|
| structure | mark type (cross / circle / text) and number of questions | exact |
| wording | each reference question matched to the generated one with the closest text; text ≥ 90 % the same | 90 % of questions |
| word for word | every question and every group introduction (`intro`) copied exactly: only spacing, line breaks, typographic apostrophes and quotes and "…" may differ; an introduction the paper form does not have fails | all |
| choices | same choice values and labels, same order, same single / multiple choice | 95 % of questions |
| totals | 50 random answer sets (by choice position) on both models: every total equal | 95 % of sets |
| positions | each answer mark within 6 pt of the reference mark, on the same page | 90 % of marks |
| fields | header fields: same key (or label), same kind, every box within 6 pt | 90 % of fields |
| total places | where each total is written on the PDF, within 6 pt | 90 % |
| extra totals | totals the reference does not have (an invented severity, a threshold…) | none |
| total names | each total named as on the paper form: only case, accents, punctuation, link words (de, des, la…) and the words "score" or "note" may differ; the calculation (total, moyen, nombre…), every other word, every number and part letter must match, and every sign (≤ ≥ < > = % − ↑…) must be the same. Templates follow the same rule and must print the same numbers ({value}, {max}, {answered}…) in the same order; a place without a template counts as printing its format. An added printed place fails, and the maximum and the rounding of a mean must match | all |

Counts and totals only: the evals compare numbers, never any interpretation (CLAUDE.md).

## Dataset (never in this repository)
One folder per form: `blank.pdf` (or `.png` / `.jpg`), `reference.json` (a model that
`public/model.js` accepts, positions in PDF points), optional `hint.txt` (what the owner would type in
"Précision"). The runner refuses a dataset folder inside the repository. Reports are written to
`<dataset>/reports/<time>/`: `report.md`, `report.json` (every question's text score, choices and
distances, every total that differed), each generated model and `<form>.blocks.json`, the PDF's text
blocks sent to Claude with the pages.

Word for word, in `reference.json`: every question's `label` and every group's `intro` exactly as
printed (the number of the question goes in `n`). Reference-only keys, ignored by the app:
- `introMax` (a text or a list): where the form prints more around the introduction that may fairly
  be taken in too (the legend of the answers, an "Instructions :" heading), the longest acceptable
  texts; the generated introduction must hold `intro` and be held in one of them;
- `introAlso`: other writings of `intro` the print allows (a superscript "4ème" read as "4e");
- `printedLabel: false` on a question that prints no wording of its own (a series of statements under
  a letter): its label is not checked word for word, its choices carry the text.

In a dry run the questions and introductions that the PDF's text blocks hold are answered as block
references, as Claude is asked to; "PDF text blocks" in the report gives the number of blocks and how
many of the reference texts were found printed as is (a scan has none). `report.json` also keeps
the model step's warning for each form (texts to check) and the reasons of its layout checks.

## Running
The pages are drawn by pdf.js in Chromium, as in the app, through Playwright. Playwright is not a
dependency of this project (adding one is the owner's call): use an installation that has it, such
as the cloud development environment, or `npm i --no-save playwright` in a local clone.

```sh
npm ci && npm run build
node eval/run.mjs --data <dataset> --reference-only        # the dataset is sound (no API call)
node eval/run.mjs --data <dataset> --dry-run                # the whole pipeline, Claude replaced by
                                                            # the reference: must pass 100 %
ANTHROPIC_API_KEY=… node eval/run.mjs --data <dataset> [--only form-a,form-b] [--examples 2] [--concurrency 2]
```
`--examples n`: as in the app, up to n other forms of the dataset are given to Claude as examples
(never the form under test). `APP_LLM_MODEL` picks the model (default `claude-opus-5-5`). A full run
costs one model step per form (Claude reads every page as an image), so run `--only` while iterating.
The exit code is 0 only when every form passes.

`test/compare.test.js` checks the comparison itself on made-up forms.
