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
npm run lint        # ESLint, including the UI Kit rules (no HTML elements, no @forge/ui) and engine purity (no clock, randomness or I/O)
npm run typecheck   # tsc, strict: the app, then the Frame with the DOM types (tsconfig.frame.json)
npm test            # Vitest: schema and import specs against the data dictionary, every validation rule, sample plant, jobs,
                    #   the engine (worked example, the demo breakdown, validator, 200 seeded disruptions, what-ifs), forms and screens,
                    #   Jira setup, decisions and actions, the issue panel and Confluence pages against a fake Jira,
                    #   the Rovo actions, related work and similar decisions, the number check, the agent test set and show the working
npm run check       # all three and the diagram's build; what CI runs (.github/workflows/ci.yml), which also runs test/integration on a TiDB service
npm run build:frame # after changing app/src/frame/related-graph: rebuilds static/related-graph (committed; CI's build:frame:check fails if stale)
npm run sample:embed  # after changing app/sample-plant/*.csv: regenerates src/sample/files.generated.ts
QORREN_TIDB_URL=mysql://root@127.0.0.1:4000 npm test  # also the import and scenario-run integration tests, on a local TiDB:
                    #   docker run -d --name tidb -p 4000:4000 pingcap/tidb:v8.5.0
forge lint          # after every manifest change; needs the signed-in CLI, so CI can't run it
```

## Code layout

- `app/src/db/migrations.ts`: every table, as append-only migrations. Never edit a deployed one.
- `app/src/jobs/`: the `qorren-jobs` queue and its consumer (migrations, plant data imports, scenario runs).
- `app/src/data/`: the CSV import. `tables.ts` (raw column specs), `parse-file.ts` (file checks), `rules.ts`
  (row rules), `transform.ts` (raw-to-core: references, duplicates, BOM cycles, routing structure),
  `import-file.ts` (one batch), `job.ts` (a job's files in order), `defaults.ts` (`DEFAULTED` machines),
  `overview.ts` (the global page's reads).
- `app/src/engine/`: the deterministic engine, pure (no Forge, I/O, clock or randomness; ESLint enforces it).
  `overlay.ts` (disruption effects), `explosion.ts`, `material.ts`, `calendar.ts`, `scheduler.ts` (four
  strategies and what-ifs; started work is frozen and an interrupted job pauses on its machine), `validator.ts` (the hard constraints, separate from the scheduler),
  `analytics.ts`, `kpis.ts`, `ranking.ts`, `engine.ts` (one scenario in, every figure out; `ENGINE_VERSION`
  equals the package version), and `types.ts`, `qty.ts`, `time.ts` (types, decimal and minute helpers).
- `app/src/planning/`: between the engine and Forge SQL. `model.ts` (core rows to a plant model, the
  horizon), `disruptions.ts` (record one), `scenarios.ts` (scenario sets, what-ifs, the job that computes
  and writes them, the recommendation), `read.ts` (the Disruptions page's reads), `decisions.ts` (approve, modify,
  reject; the decisions shown), `actions.ts` (the actions drafted from an approved schedule),
  `confirm-actions.ts` (creating the confirmed Jira issues, and their status), `issue-panel.ts` (the panel's read),
  `working.ts` (show the working for a figure: its stored rows, and the figure added up again as a check),
  `order-impact.ts` (show the working for an affected order, row by row) and `timeline.ts` (an option's schedule
  before and after, machine by machine). `shared/working.ts` and `shared/timeline.ts` are their contracts.
- `app/src/atlassian/`: `client.ts` (Jira and Confluence calls as the user, errors, scope and admin checks) and
  `settings.ts` (the Jira project and Confluence space, in KVS). `app/src/jira/`: `setup.ts` (create or map the
  project and issue types) and `issues.ts` (create, find by the `qorren-link` property, link, status).
  `app/src/confluence/pages.ts`: the space, policy page links (safety stock, changeover, a work center's breakdown
  procedure), the decision record page.
- `app/sample-plant/`: the sample plant as CSV files; `app/src/sample/files.generated.ts` embeds them (Forge
  bundles code, not data files).
- `app/src/lifecycle.ts`: install and upgrade trigger. `app/src/resolvers.ts`: resolvers for the pages and the
  issue panel; admin writes check the caller's Administer Jira permission.
- `app/src/shared/`: types shared by resolvers and the UI Kit frontend. `shared/planning.ts` also holds
  `currentScenarioName` and `currentRecommendationText`, which show names stored before 0.4.1 ("Disrupted plan",
  "B · …") as "Original plan" and "Option B · …", and the older "cannot run as it is: 1 error, 1 warning" in plain
  words; a recommendation stored before 0.5.1 that points to "Options" points to "Scenario Analysis". `app/src/frontend/`: the pages. The global page uses Jira's sidebar (manifest `sections`, `layout: basic`):
  `routing.ts` (routes and paths, pure), `router.tsx` (`view.createHistory()`, the tab title), `components/Pages.tsx`
  (the route switch), `components/Overview.tsx` (the home: five figures, what needs a decision, open follow-up actions,
  recent decisions; `planning/home.ts` reads them) and `components/PlantPages.tsx` (Production orders, Imports and
  data quality). Shared building blocks: `components/page.tsx` (page header with breadcrumbs, sections, cards, figure
  tiles, summary boxes, `RouteLink`), `components/status.tsx` (the one lozenge vocabulary; purple only for Rovo), `flags.ts`
  (Jira's flags), and `components/table-head.tsx`, which gives every table head the same neutral band (`End` right-aligns
  a number, `WideTable` lets a table with many columns scroll sideways rather than squeeze its column names);
  `components/disruptions/` is the Disruptions page (`Disruptions.tsx` the list with its filters and the record dialog
  hook, `RecordDisruption.tsx` the "Record disruption" dialog, `DisruptionDetail.tsx` one disruption: breadcrumbs, then
  a side menu in the style of Jira's sidebar (`SectionNav.tsx`: groups that fold under a chevron, an icon per section, count badges; it, the title and the actions stay put while the section scrolls; `pinned-height.ts` sizes them from the window, full screen included) from the top left, with the title and actions beside it (on Disruption Issue the actions alone), in four groups: Overview (Disruption Issue:
  what happened, its type, when recorded, its Jira work item, as boxes like Jira's summary page, `SummaryBoxes` in `page.tsx`, then
  `Steps.tsx`, the three illustrated steps from disruption to decision, with SVGs in `frontend/assets/`; Affected orders), Analyze
  (Scenario Analysis, with the recommended option's "Initial Insight" card, the table and the validator's problems each a raised card; Custom Scenario, the what-ifs and their problems, each a raised card),
  Knowledge (Similar Cases, Related work, Agent's work) and Decide (Final approval, its steps listed in the style of Jira's setup lists), with tooltips on the basis of feasibility and ranking; `Decision.tsx`, `ActionsModal.tsx`, and `Context.tsx` for
  similar decisions, related work and "Ask Rovo", `Agent.tsx` for the agent's checked summary and steps, also
  on the issue panel, and `Working.tsx` with `working-text.ts` for "show the working": every figure and affected
  order opens the rows behind it, and `Timeline.tsx`: an option's name opens its schedule before and after), `components/admin/` the admin page's Get started steps (`GetStarted.tsx`), Jira and
  Confluence steps and the agent test set (`AgentTestSet.tsx`), `issue-panel.tsx` the compact Jira issue panel, and
  `forms.ts` the form rules (a delay is entered in hours or minutes).
- `app/src/rovo/`: the Qorren planner agent. `handlers.ts` (the Forge entry points: account from the context, the
  step log), `agent.ts` (the read actions, run-scenarios, the summary), `brief.ts` (the disruption brief within its
  budget), `what-if.ts`, `propose.ts`, `policies.ts` (Confluence excerpts), `resolve.ts` (a disruption from the
  planner's words), `respond.ts` (the response shape and figures), `steps.ts` (`system_agent_step`, the checked
  summary and the step list), `numbers.ts` (the number check), `trace.ts` (where each number in a summary came from), `test-set.ts` and `test-runs.ts` (the agent test
  set's questions and scoring, and its runs in KVS), and `prompt/qorren-planner.txt` (the agent's prompt, a
  manifest resource).
- `app/src/graph/related.ts`: related Jira issues and Confluence pages through Teamwork Graph, after Qorren's own links, and from the graph who each issue is assigned to and who wrote each policy page (persisted queries, keys in `QUERY_KEYS`).
  `app/src/graph/related-graph.ts`: the Related work diagram's boxes and lines, from the disruption's effects, plant
  rows, decision, Jira issues and the graph's answer (`buildRelatedGraph` is pure). `app/src/shared/related-graph.ts`
  is its contract and the checks on every message across the Frame. `app/src/frame/related-graph/`: the Frame (a
  Custom UI resource, the only non-UI Kit frontend): `layout.ts` and `view.ts` (pure: positions, then an element
  tree), `main.ts` (DOM and the Events API handshake), `style.css` (design tokens), built by `vite.frame.config.mts`
  into `app/static/related-graph` (committed). `frontend/components/disruptions/RelatedGraph.tsx` is the UI Kit side:
  the `Frame`, the handshake, and opening what a box leads to.
  `app/src/planning/similar.ts`: similar past decisions, scored in code.
- `app/test/`: Vitest. `test/support/data-dictionary.ts` reads `docs/data-dictionary.md` for the schema test.
  `test/engine/` tests the engine; `test/support/worked-example.ts` and `sample-model.ts` build its plants.
  `test/routing.test.ts` tests the routes against manifest.yml's sidebar. `test/pinned-height.test.ts` tests the menu's height in a window, maximised and full screen. `test/disruption-screens.test.tsx` renders the
  Overview, the Disruptions page, the plant pages, the decision and actions screens, the admin page's Get started steps and the issue
  panel and the admin page's agent test set with UI Kit stand-ins. `test/support/fake-atlassian.ts` is an in-memory Jira and Confluence for
  `test/jira-setup.test.ts`, `test/phase4-resolvers.test.ts` and `test/integration/decisions.test.ts`. The agent:
  `test/rovo-unit.test.ts`, `test/rovo-handlers.test.ts`, `test/numbers.test.ts` (the number check), `test/trace.test.ts` (where each number came from),
  `test/agent-test-set.test.ts` (scoring and runs), `test/related-graph.test.ts` (the diagram's graph for each effect type, layout, drawing and message checks; `test/integration/related-graph.test.ts` reads it on the sample plant), `test/timeline.test.ts` (before and after, laid out from the engine's breakdown result),
  `test/working.test.ts` (show the working: the figure rules against
  the engine for 40 random disruptions, and the order working's parts), `test/integration/working.test.ts` (every
  figure of every option and what-if adds up to the stored one on TiDB, and MO-1002's working), `test/integration/agent.test.ts` (its actions on the sample
  plant) and `test/integration/agent-test-set.test.ts` (every test-set question answerable from the actions, and
  the brief with a policy excerpt). `test/integration/` runs only with `QORREN_TIDB_URL` set (locally, or in CI's TiDB job).

## Conventions

- TypeScript, strict. Node.js 24, the same as the Forge runtime (`nodejs24.x`; see .nvmrc). Two-space indentation, LF line endings.
- Never commit secrets, API tokens, or `.env` files.
