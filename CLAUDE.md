# Qorren: notes for Claude

Qorren is a Forge app for Atlassian Codegeist 2026 (deadline Dec 22, 2026,
12:00 PM Pacific). See README.md and docs/ for the concept and requirements.

## Key documents (read before changing behaviour)

The docs in `docs/` are the source of truth, and code follows them. If code and a doc disagree, raise
it, and update the doc in the same change once agreed.

- `docs/concept.md`: the problem, what Qorren does, positioning.
- `docs/build-plan.md`: decisions already made, phases with a "Done when" test for each task, stretch
  goals, risks, video storyboard, submission checklist.
- `docs/architecture.md`: components, how one disruption flows, the engine, Rovo agent and actions,
  Jira, Confluence and Teamwork Graph, controls, deployment, cost plan.
- `docs/data-dictionary.md`: the data contract. Every Forge SQL table and column, calculations, KPIs,
  validation rules, a worked example and the demo dataset. A schema change updates it in the same PR.
- `docs/forge-setup.md`: the Atlassian and Forge setup as it is, how to reproduce it, what was
  verified, lessons learned, follow-ups. No secrets.
- `docs/requirements-map.md`: every Codegeist rule, judging criterion and bonus prize against what is
  built. Update a row when its status changes.

## Decisions already made

- The product name is **Qorren**. "LineLogic" in older notes means the same app.
- Forge SQL is the primary data store. Jira holds exceptions and actions;
  Confluence holds SOPs, rules, and decision records. Neither is a manufacturing database.
- The reference model is a generic discrete manufacturing plant, not a feed mill.
- The data model follows the MVP SQL data dictionary v1.2 in
  `docs/data-dictionary.md` (raw, core, analytics, planning, and decision layers).
- Forge SQL has no foreign keys and no transactions: enforce logical foreign keys
  in application code, and write each statement to be safe on its own.
- Scheduling feasibility comes from the deterministic optimization engine, never
  from the LLM. Rovo actions that change Jira or Confluence need human approval.
- The Rovo agent investigates and proposes; the planner approves. It has memory (similar past
  decisions, scored in code), tests what-ifs that only the engine's validator can call feasible (at
  most 3 tries), and every action call is logged and shown. No multi-model orchestration.
- Context engineering for the agent: it starts from a code-built disruption brief within a size budget;
  actions return a short summary, top items and pointers to detail; Confluence is read as excerpts;
  the agent's saved summary carries over as notes. See `docs/architecture.md`.
- The repo is all rights reserved (no open source license).

## Forge AI development toolkit (use it, don't work from memory)

This repo enables Atlassian's official Forge AI plugin
(`forge-skills@atlassian-forge-skills`, see `.claude/settings.json`). It brings
the Forge skills plus two MCP servers. Use them throughout development:

| Need | Use |
| --- | --- |
| Any Forge platform fact: modules, manifest syntax, scopes, limits, runtimes, CLI flags, Forge SQL, Rovo, Teamwork Graph APIs | **Forge MCP server** (`forge`) first. Fall back to developer.atlassian.com only if MCP lacks coverage |
| UI components, design tokens, icons | **Atlassian Design System MCP** (`ads-mcp`) |
| Building or changing the app (modules, UI, resolvers, storage, permissions) | `forge-app-builder` skill |
| Errors, failed deploys, blank UI, logs | `forge-debugger` skill |
| Before a deploy or a PR that changes the manifest or permissions | `forge-app-review` and `forge-security-review` skills |
| Teamwork Graph connector for manufacturing data | `forge-connector` skill |
| Invocation and storage costs | `forge-cost-optimizer` skill |

Rules:

- Check the exact current doc for any module, manifest property, scope or API
  before writing it, and run `forge lint` after every manifest change.
- If the plugin or its MCP servers are not loaded in a session, say so before
  writing Forge code instead of guessing. Reinstall with
  `/plugin install forge-skills@atlassian-forge-skills`.
- The plugin (v0.1.0) declares `ads-mcp` without `"type": "http"`, so Claude
  Code skips it. The root `.mcp.json` declares it again as an http server.
  Claude Code asks once per machine to approve project servers; check with `/mcp`.
- Forge CLI auth comes from the `FORGE_EMAIL` and `FORGE_API_TOKEN` environment
  variables. Never ask for or print credentials.
- Deploying, installing, or accepting Forge terms needs Pim's explicit go-ahead.
- The Atlassian Rovo MCP server (`https://mcp.atlassian.com/v2/mcp`) reaches the
  live dev site and needs a personal browser sign-in, so it is not committed
  here. Add it locally with
  `claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp`.

## Commands

Run from `app/`. Keep this list current.

```
npm ci              # install exact versions from package-lock.json
npm run lint        # ESLint, including the UI Kit rules (no HTML elements, no @forge/ui)
npm run typecheck   # tsc, strict
npm test            # Vitest: migrations against the data dictionary, setup status, jobs
npm run check       # all three; what CI runs (.github/workflows/ci.yml)
forge lint          # after every manifest change; needs the signed-in CLI, so CI can't run it
```

## Code layout

- `app/src/db/migrations.ts`: every table, as append-only migrations. Never edit a deployed one.
- `app/src/jobs/`: the `qorren-jobs` queue and its consumer (migrations now; imports and engine runs later).
- `app/src/lifecycle.ts`: install and upgrade trigger. `app/src/resolvers.ts`: resolvers for the pages.
- `app/src/shared/`: types shared by resolvers and the UI Kit frontend. `app/src/frontend/`: the pages.
- `app/src/rovo/`: Rovo action handlers. `app/src/spikes/`: Phase 1 spike code (the platform check), removed once Phase 3 has the engine.
- `app/test/`: Vitest. `test/support/data-dictionary.ts` reads `docs/data-dictionary.md` for the schema test.

## Conventions

- TypeScript, strict. Node.js 24, the same as the Forge runtime (`nodejs24.x`; see .nvmrc). Two-space indentation, LF line endings.
- Never commit secrets, API tokens, or `.env` files.
