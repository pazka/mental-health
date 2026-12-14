# CLAUDE.md for pazka/mental-health

Private single-user tool at **https://mental-health.hosh.it** on the owner's hosh.it box.
**`docs/BOX-CONTRACT.md` is binding.**

## Product rules (owner decisions, 2026-12-14, do not undo)
- One account (the owner's), everything behind the login, `noindex`. Reached from the hosh.it hub only
  through an easter egg (breaking every vial).
- **Never commit a form**: no PDF/PNG of a questionnaire, no form model, no item text, not even as a
  test fixture. Forms and models live on the data volume only. Tests use synthetic forms.
- The LLM only (1) reads an uploaded form to generate its model and (2) places the values on the PDF.
  Nothing else: no interpretation, no advice, no other LLM feature.
- Counts and totals only, as the paper form asks; never thresholds or severity wording.
