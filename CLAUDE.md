# Qorren: notes for Claude

Qorren is a Forge app for Atlassian Codegeist 2026 (deadline Dec 22, 2026,
12:00 PM Pacific). See README.md and docs/ for the concept and requirements.

## Decisions already made

- The product name is **Qorren**. "LineLogic" in older notes means the same app.
- Forge SQL is the primary data store. Jira holds exceptions and actions;
  Confluence holds SOPs, rules, and decision records. Neither is a manufacturing database.
- The reference model is a generic discrete manufacturing plant, not a feed mill.
- The data model follows the MVP SQL data dictionary v1.0 (raw, core,
  analytics, planning, and decision layers).
- Forge SQL has no foreign keys and no transactions: enforce logical foreign keys
  in application code, and write each statement to be safe on its own.
- Scheduling feasibility comes from the deterministic optimization engine, never
  from the LLM. Rovo actions that change Jira or Confluence need human approval.
- The repo is all rights reserved (no open source license).

## Conventions

- Node.js 22 (see .nvmrc). Two-space indentation, LF line endings.
- Never commit secrets, API tokens, or `.env` files.
