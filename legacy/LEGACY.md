# Legacy: Hugging Face AI Sheets (reference only)

This directory contains the original Hugging Face AI Sheets codebase
(Qwik + Express + server-side DuckDB) that Brain Cells forked from.

It is **reference material only**:

- It is excluded from the root build, CI, and deployments.
- None of its runtime code carries forward into Brain Cells.
- It is kept for its UX model, prompt templates (`src/usecases`,
  `src/services`), and DuckDB data model, which inform the rebuild.

See `docs/BRAIN_CELLS_PRD.md` at the repository root for the product
specification, and the root `NOTICE` file for attribution.
