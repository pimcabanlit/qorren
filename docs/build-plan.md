# Build plan

How Qorren gets from an empty Forge app to a Codegeist 2026 submission. It lists what is already
decided, the order of work with a test for when each task is done, the risks and their fallbacks, the
demo video and the submission checklist.

- **Submission deadline:** Tue **Dec 22, 2026, 12:00 PM Pacific** (Wed Dec 23, 4:00 AM Manila).
  **Target: submit on Mon Dec 21.**
- **Judging:** Jan 5 to Feb 3, 2027. The app must stay installed, working and free to test until then.
- **Where it stands (Nov 15):** Phases 1 to 3 are done. Phase 4 tasks 1 to 4 (Jira setup, decisions
  and actions, the issue panel, Confluence) are done and run on the demo site, one-atlas-cfcv (version
  4.2.0), which is the main site from now on because it has Rovo. Tasks 5 to 7 (the Rovo agent, Teamwork
  Graph, similar past decisions) are built and tested, waiting to be deployed and tried on the site;
  tasks 8 to 10 are next. See [forge-setup.md](forge-setup.md).

What the app does is in [concept.md](concept.md). How it is built is in
[architecture.md](architecture.md). Every table and formula is in [data-dictionary.md](data-dictionary.md).
How each Codegeist rule is met is in [requirements-map.md](requirements-map.md).

## Decisions already made

| Topic | Decision |
| --- | --- |
| Name | **Qorren**. "LineLogic" in older notes is the same app |
| Category | Apps for Specialized Industries (manufacturing) |
| Bonus prizes | Core: Best Agents (Rovo) and Best apps with Teamwork Graph. Stretch: Best app with Atlassian MCP. Marketplace not planned |
| Reference plant | A generic discrete manufacturing plant (pumps, motors, housings), not a feed mill |
| Data store | Forge SQL is the system of record. Jira holds disruptions and actions; Confluence holds SOPs, rules and decision records. Neither is a manufacturing database |
| Data model | [data-dictionary.md](data-dictionary.md) v1.2: Pim's v1.0 MVP dictionary (raw, core, analytics, planning and decision layers) with six gaps and five smaller issues fixed (v1.1), plus what-if changes and the agent step log (v1.2) |
| Integrity | Forge SQL has no foreign keys and no transactions: logical foreign keys are checked in code, and each statement is safe on its own |
| Feasibility | The deterministic optimization engine decides what is feasible and computes every number. The LLM never does |
| Approval | Any Rovo action or app code that changes Jira or Confluence needs a person to approve it first |
| Licence | All rights reserved. No open source licence |
| Tooling | Atlassian's Forge AI plugin (`forge-skills`) and its MCP servers for every Forge fact, as `CLAUDE.md` describes |
| Deploys | Deploying, installing and accepting Forge terms need Pim's go-ahead each time |
| Products (PR #6, Nov 15) | **Jira required, Confluence optional** (`app.compatibility`). A Forge app must name one required product; Jira is where disruptions and actions live, and Teamwork Graph connectors are Jira-only. Catch: such an app can only be listed on Marketplace as a paid app, which matters only if the Marketplace prize is taken up |
| UI (PR #6, Nov 15) | **UI Kit only** (`@forge/react`), no Custom UI: faster to build and matches the Atlassian look |
| Schema (PR #6, Nov 15) | **Table name prefixes** (`raw_`, `core_`, `fact_`, `schedule_`, `system_`) in one database, because Forge SQL gives one database per installation |
| Engine (PR #6, Nov 15) | **Plain TypeScript inside Forge functions** ("Runs on Atlassian"), run from a queue consumer: no outside server, and consumers can run up to 15 minutes against 25 seconds for resolvers |
| Demo data (PR #6, Nov 15) | The sample plant is loaded **through the same CSV import** a customer would use, so nothing in the logic knows it is the demo |
| Files (PR #6, Nov 15) | **No Object Store** in the MVP: an uploaded CSV is parsed into raw rows and its hash recorded. Object Store is in Preview, and raw rows already keep every value |
| Agent design (Nov 15) | The agent is an LLM with retrieval, tools and **memory** (similar past decisions); the engine's validator is the checker in a **what-if loop** (at most 3 tries); every agent step is **shown**. The agent investigates and proposes; the planner approves |
| Planning horizon (Phase 3, Nov 15) | Pim chose: the horizon starts at the plant's **latest inventory snapshot** (when stock is known), or the first shift without one, and ends at the end of the last shift |
| Context engineering (Nov 15) | The agent starts from a code-built **disruption brief** within a size budget; actions return short answers with pointers to detail; policy **excerpts**, not whole pages; the agent's saved **notes carry over** between conversations; a short sectioned prompt with a glossary and one worked example |

## Phases

Each task has a **Done when** line: the check that proves it, not a description of the work. A phase is
done when every task in it is.

### Phase 1: Foundations (Sun Nov 15 to Wed Nov 18)

**Status (Nov 15):** done. The docs were merged in PR #6; the app was deployed and installed on qorren-dev,
where the install created all 58 tables; every spike is answered in [forge-setup.md](forge-setup.md); CI
runs on every pull request.

1. **Docs and decisions.** These five docs, reviewed and merged.
   Done when: the docs PR is merged and `CLAUDE.md` lists the docs as the source of truth.
2. **Manifest skeleton.** Jira required and Confluence optional; a `jira:globalPage` with an empty
   state; a `jira:adminPage`; the `sql` module; a lifecycle trigger for `avi:forge:installed:app` and
   `avi:forge:upgraded:app`; a queue consumer with a long timeout.
   Done when: `forge lint` passes with no errors, and after Pim's go-ahead, `forge deploy` and
   `forge install` on qorren-dev show the empty global page in Jira.
3. **Schema migrations.** Every table in the data dictionary created by `migrationRunner`, run from the
   queue consumer on install and upgrade, with idempotent DDL (`CREATE TABLE IF NOT EXISTS`).
   Done when: a fresh install creates all 58 tables, a second run changes nothing, and the global page
   shows "Setting up" until the run finishes (on qorren-dev the 58 statements took 34 seconds; see forge-setup.md).
4. **Spikes** (answer each question in [forge-setup.md](forge-setup.md) before Phase 3):
   - Does the Forge SQL query policy allow `INSERT ... ON DUPLICATE KEY UPDATE`? If not, upserts become
     a `SELECT` then `INSERT` or `UPDATE` by unique key.
   - Can a consumer really run for minutes with SQL calls inside, and what does a 30-order engine run
     cost in time?
   - Is Rovo activated on qorren-dev, and does a minimal `rovo:agent` with one `action` answer?
   - Can the Teamwork Graph API be called from a Jira install on qorren-dev, and which object types and
     relationships come back for an issue and a page?
   Done when: each question has an answer, with what was run, in the setup log.
5. **Continuous integration.** A GitHub Actions workflow that runs lint, type check and unit tests on
   every pull request. It never deploys.
   Done when: a pull request shows the check green.

### Phase 2: Data in (Wed Nov 18 to Sun Nov 22)

**Status (Nov 15):** done (PR #13). Every task is met by unit tests and on qorren-dev, where the sample plant
loaded in about 6 seconds with every row accepted and the Qorren page listed its 30 orders.

1. **CSV import into raw.** One CSV format per raw table, written as `raw_*` rows tagged with an
   `import_batch_id`; the batch is marked `COMPLETED` last.
   Done when: importing the same file twice skips the second (same `content_hash`), and a changed file
   creates a new batch without touching the old rows.
2. **Raw to core with validation.** Every rule in the data dictionary's validation table, recorded in
   `system_data_quality_issue`, then upserts into `core_*` by business key.
   Done when: unit tests cover every rule (one test per rule, one rule per test), and a file with a BOM
   cycle, a missing item and a duplicate order is rejected row by row with readable messages.
3. **Sample plant.** The demo dataset in the data dictionary, as CSV files in the repo, loaded by an
   admin button through the import above.
   Done when: on a fresh install, one click loads the plant with zero `ERROR` quality issues, and the
   row counts match the data dictionary.
4. **Plant overview.** The global page lists production orders with due dates, priorities and status,
   and shows import batches and quality issues.
   Done when: the list renders on qorren-dev with the sample plant, and with an empty state before it is
   loaded.

### Phase 3: The engine (Sun Nov 22 to Tue Dec 1)

**Status (Nov 15):** done (PR #14). Tasks 1 to 4 and 7 are met by unit tests
(`app/test/engine/`), and task 5's "killed halfway" by an integration test on a local TiDB
(`app/test/integration/planning.test.ts`). On qorren-dev the 5-scenario run took 5.5 seconds (task 5), and
Pim did the worked example by hand, ending with B ranked first (task 6). Two choices made while building: ties in the ranking break by strategy order before scenario ID, so the sample plant's
EDD-and-priority tie always ranks B first; and an order not finished in the horizon counts as late.

1. **Analytics.** BOM explosion (with subassembly orders and phantoms), material requirements,
   time-phased projection, machine and work center capacity, delivery risk.
   Done when: the worked example in the data dictionary gives exactly its numbers (requirement 21 and
   10, stockout 7 at 12-08 14:00, safety breach 2) in a unit test.
2. **Scheduler.** Builds a schedule from the baseline plan and a set of disruption effects, using one of
   four strategies (`KEEP_SEQUENCE`, `EARLIEST_DUE_DATE`, `PRIORITY_FIRST`, `REASSIGN_EQUIPMENT`).
   Done when: the worked example's alternatives A and B come out with the KPIs in the data dictionary.
3. **Validator.** A separate module that checks every scheduled operation against the five hard
   constraints and writes violations. The scheduler's output is only marked feasible if the validator
   agrees.
   Done when: a test feeds the validator hand-built bad schedules (overlap, before predecessor, during
   downtime, missing material, wrong machine) and each one is caught.
4. **Determinism and robustness.** The same inputs, engine version and strategy always give identical
   output; seeded random disruptions never crash the engine or produce an unvalidated schedule.
   Done when: a test runs every strategy twice on the sample plant and compares output byte for byte,
   and a property test runs 200 seeded random disruptions with no failures.
5. **Scenario runs as background jobs.** Creating a scenario queues a job; the consumer computes it,
   writes rows in multi-row inserts, then marks the run `COMPLETED`.
   Done when: a 30-order run on qorren-dev finishes inside the consumer's time limit and the UI shows
   `COMPUTING` until then; a run killed halfway leaves nothing visible.
6. **Disruption screen.** A planner enters a disruption and its effects (for example, POL-3001 delayed
   1,080 minutes), sees the affected orders, and compares the alternatives side by side with their KPIs
   and violations.
   Done when: the worked example can be done by hand in the UI on qorren-dev, from entering the delay to
   seeing B ranked first.
7. **What-if scenarios.** A `MANUAL` scenario built from up to 3 planner changes (assign a machine,
   start no earlier than, run before another operation), scheduled around them and checked by the same
   validator. Also available in the UI ("Try a change").
   Done when: tests show a what-if that moves an operation to an incapable or unavailable machine comes
   back infeasible with an `EQUIPMENT` or `CAPACITY` violation, a valid one comes back feasible with its
   KPIs, and the caps (3 changes, 20 what-ifs per disruption) are enforced.

### Phase 4: Atlassian integration (Tue Dec 1 to Tue Dec 8)

**Status (Nov 15):** tasks 1 to 4 are done (PR #18). Pim tried each one on the demo site, one-atlas-cfcv,
which has Rovo and is the main site from now on: setup created QRN and a second check changed nothing;
approving B created QRN-2 and QRN-3, linked to QRN-1; the panel showed the decision on QRN-2 and an empty
state on DESIGN-8; the decision record page was published with its figures, and the option is hidden
where Confluence isn't installed ([forge-setup.md](forge-setup.md), Verified). They are also met by tests against a fake Jira
and Confluence: `app/test/jira-setup.test.ts` (task 1, including a second run that changes nothing),
`app/test/integration/decisions.test.ts` on a local TiDB (task 2: approving B in the worked example
creates exactly the listed issues, each linked and recorded, nothing on reject, and a run cut short is
finished by the next; task 4's page body and idempotence), and `app/test/disruption-screens.test.tsx`
(the decision and actions screens, the issue panel's empty states, and the Confluence option hidden when
it is not connected). Choices made while building:

- Setup checks for every conflict (an issue type of the same name at another level, a scheme without
  Qorren's types) before it creates anything, and never changes an existing project.
- "Modify" means choosing a feasible option other than the recommended one, with a rationale. "Reject"
  applies to the recommended option, needs a rationale, and the next best option is then recommended.
  One approval per set of options; once approved, no more decisions or what-ifs on that set.
- At most 8 actions per decision, drafted in code from the approved schedule: contact the supplier per
  delayed receipt, update the schedule per machine whose operations moved, reassign per machine pair,
  and expedite up to 3 late orders. Owner and due date are optional, and sent to Jira only if the
  project's create screen has those fields.
- Every issue Qorren creates carries a `qorren-link` issue property (indexed by `jira:entityProperty`),
  so a retry finds an issue already created instead of creating it twice. A run stops starting new
  issues after 18 seconds and says how many are left.
- Admin writes (setup, mapping, Confluence space, policy links, data imports) check the caller's
  Administer Jira permission on the server, not only the admin page's visibility.
- Confluence counts as connected when the app is installed on Confluence on the same site and a Qorren
  space is chosen. Policy page links survive a re-import of the plant data.

**Tasks 5 to 7 (Nov 16): built, deployed to development (4.5.0), and tried on the demo site** (forge-setup.md, Verified: similar decisions, the two Done-when questions, related work without a Jira issue; graph results on screen still to see). The agent, its ten actions, the related work and the
similar decisions are tested in `app/test/integration/agent.test.ts` on a local TiDB with the sample plant
and a fake Jira: the brief for POL-3001 lists MO-1002 and options A and B with evidence on every figure;
"move MO-1001 to ASM-02" runs as an agent what-if the validator judges; every call is a step from the
context's account; the saved summary comes back in the next brief; deciding POL-3001 makes a POL-3002
delay list it first ("Same supplier (SUP-CAST)", its strategy, rationale and action status), and nothing
before. The screens are tested in `app/test/disruption-screens.test.tsx`. Choices made while building:

- The agent's prompt is a resource file with the rules, a way of working, a glossary and the worked
  example; action descriptions are capped at 255 characters by the manifest.
- `propose-disruption` writes nothing: it returns a link that opens the form filled in, and the planner
  records it.
- The agent's what-if is computed inline only when no plant data job is running; otherwise it is queued
  and read later with `get-scenario-comparison`.
- Related work lists Qorren's own links first and adds the issues Teamwork Graph links to them, through
  the persisted query `qorren-related-work` Pim registered on Nov 16. Pages through the graph are a
  follow-up: a broader query failed in TWG Labs.
- A past decision counts as similar by its best matching effect (3 same target, 2 same supplier, item or
  work center, 1 same kind), newest first among equals, at most 5.

**Tasks 8 to 10 (Nov 16): done.** On the demo site (forge-setup.md, Verified), the agent's work showed
"Every number checked (15)" with the steps it made; the test set's baseline passed 16 of 18 (89%) with 23
action calls, and Run 2, after the prompt changes, 17 of 18 (94%) with 22 (18 of 18 once Q16 was asked
again after its fix). The failures and their fixes are in PR #20. Task 8 is tested in `app/test/integration/agent.test.ts` (a summary stating 999, which no
action returned, is saved, shown with 999 marked and flagged again in the next brief; the steps listed are
the calls made, newest first) and on screen in `app/test/disruption-screens.test.tsx`. Task 9's 18
questions are in `app/src/rovo/test-set.ts`; `app/test/integration/agent-test-set.test.ts` shows each one
can be answered from the actions alone within its call budget (17 calls for 18 questions), and that an
invented number, a wasted call or a claimed approval fails. The same file tests task 10's brief: within
8,000 characters, with MO-1002, A, B and the Safety Stock Policy's "Late supplier deliveries" excerpt (and
not its unrelated sections). Choices made while building:

- Rovo has no API to ask an agent a question, so the test set is run by hand from the admin page and
  scored by Qorren from the pasted answer and the agent's logged calls (forge-setup.md, lesson 23). Its
  runs are kept in KVS, the newest 10.
- The number check accepts the absolute value and roundings of a returned decimal, and hours, days or
  weeks for returned minutes, and skips codes, run and page IDs, dates, times, operation numbers and list markers
  (data-dictionary.md, Where the number check runs).
- Every step logs the numbers in its answer (`numbers_json`, migration v070, the first `ALTER`), since a
  number may come from a validator message or a policy excerpt rather than a figure.

1. **Jira setup.** An admin page step that creates (with the admin's confirmation) a Qorren project and
   the issue types it needs, or maps existing ones.
   Done when: on a fresh site, setup creates them; on a second run it finds them and changes nothing.
2. **Decisions and actions.** The planner approves, modifies or rejects a recommendation; an approved
   decision lists the Jira actions to create, and the planner confirms before they are created.
   Done when: approving B in the worked example creates exactly the listed issues, each linked to the
   disruption issue and recorded in `action_record`, and nothing is created on reject.
3. **Jira issue panel.** A `jira:issuePanel` on a disruption or action issue shows the linked scenario,
   affected orders and decision.
   Done when: the panel renders on qorren-dev for a linked issue and shows an empty state for others.
4. **Confluence decision record.** If Confluence is connected, an approved decision can be written as a
   page (after confirmation) and linked from the decision. Policy pages (safety stock, changeover matrix,
   a work center's breakdown procedure) can be linked to the rows they document.
   Done when: the page is created on qorren-dev with the decision's figures and references, and without
   Confluence connected the option is hidden, not broken.
5. **Rovo agent and actions.** A `rovo:agent` with the ten actions in
   [architecture.md](architecture.md): the disruption brief, reads, `run-scenarios`, `test-what-if`, and
   `save-investigation-summary`. None writes to Jira or Confluence. Every figure in an action response
   carries its evidence reference, and every call is logged as a step.
   Done when: on qorren-dev the agent answers "POL-3001 is 18 hours late, which orders are affected and
   what are our options?" using only figures the actions returned, and when asked "what if we move
   MO-1001 to the second assembly machine?", it runs the what-if, reads the violations if it is
   infeasible, and stops after at most 3 tries.
6. **Teamwork Graph.** Read related work and documents for an affected order or disruption through the
   Teamwork Graph API, shown in the disruption screen and available to the agent. The app works without
   it.
   Done when: on qorren-dev the disruption screen lists related issues and pages from the graph, and with
   the graph unavailable it shows a plain message instead.

7. **Memory: similar past decisions.** `find-similar-decisions` and a "Similar past decisions" panel on
   the comparison screen, scored in code as the data dictionary describes.
   Done when: after deciding one delay from a supplier on qorren-dev, entering a second delay from the
   same supplier lists the first decision first, with its strategy, rationale and action status; on a
   fresh install the panel shows an empty state.
8. **Agent steps and checked summary.** The step list and the agent's saved summary on the disruption
   screen and the Jira issue panel, with every number checked against the logged figures.
   Done when: a test summary containing a number no action returned is shown with that number marked,
   and the steps match the action calls made.
9. **Agent test set.** 15 to 20 fixed questions about the sample plant with the expected actions and
   figures.
   Done when: the set runs on the demo site (qorren-dev has no Rovo; forge-setup.md, lesson 16) and at
   least 90% pass, with the failures written up in the PR.
10. **Context engineering.** The disruption brief, the shared response shape (summary, top items,
    total, figures, pointers), policy excerpts instead of whole pages, the agent's notes carried over,
    and the sectioned prompt with a glossary and the worked example, as in
    [architecture.md](architecture.md).
    Done when: the brief for the worked example stays within its budget and lists MO-1002, options A and
    B and the safety stock excerpt; a second conversation on the same disruption starts from the saved
    notes; and the agent test set passes at least as often as before with fewer action calls per
    question.

### Phase 4.1: Related work as a graph (from Fri Nov 20, before the Dec 14 feature freeze)

**Tasks 1 to 3 (Nov 20): built and tested, not yet deployed.** The graph's data, layout and drawing have
unit tests for every effect type, and an integration test on TiDB reads the diagram for a late delivery,
two machines down, a quality hold and a priority change on the sample plant, then after a decision with
action issues and an assignee. The Frame passes `forge lint` with the scopes and permissions unchanged,
and CI rebuilds it. Still to do on the demo site: the deploy, the clicks, both themes, and the 1280px
screenshots of task 2.

Pim's request (Nov 20): show Related work as a diagram, in the style of the Teamwork Graph sketch, with
every box clickable and leading to its source. It strengthens the Teamwork Graph bonus prize and shows it
in a few seconds of video. It is a sub-phase of Phase 4 task 6, and it changes how Related work looks,
not what it reads.

Decisions made before building:

- **Drawn in a `Frame`.** UI Kit can't draw lines or place boxes at exact positions, so the diagram is an
  SVG in a Custom UI resource embedded with the UI Kit `Frame` component (one per module; Jira global
  pages support it). It is bundled with the app and runs on Atlassian like the rest of Qorren: no
  outside scripts, fonts or styles, no egress, no new scopes, and no `unsafe-inline` content permission.
  The diagram is drawn in code, without a diagram library.
- **Built from the disruption's effects, not from its type.** Each `disruption_effect` target is the box
  beside the disruption, then the plant data that follows from it: a late delivery shows the purchase
  order, the part and the production orders that need it ("Delayed"); a machine down shows the machine
  and the orders on it ("Down"); a quality hold shows the part and the orders that need it ("On hold"); a
  priority change shows the production order and the orders it pushes back ("Reprioritised"). Several
  effects give several boxes. Policy pages show where they are linked: safety stock pages to parts, and
  to machines their work center's breakdown procedure, or without one its changeover page ("Governed by").
- **The same Jira and decision side for every disruption:** its Jira issue, the action issues with their
  assignees, the decision record page and the person who decided.
- **Honest lines.** A line is solid ("From Teamwork Graph") only when Teamwork Graph returned that link;
  today that is Jira-to-Jira links, from the persisted query. Every other line is one of Qorren's own
  links, dashed. With the graph unavailable, every line is dashed and the existing message shows.
- **Fixed lanes:** plant data on the left, the disruption in the centre, Jira on the right, the decision
  below. Each lane shows at most three boxes and "+N more". Before a decision, the decision record and
  action boxes show faded as "not yet".
- **People, not teams.** Assignees show their name and initials, read with the issues Qorren already
  reads (the `assignee` field, under `read:jira-work`). No photo: avatar images come from another
  origin, which would need an images permission and a major version. The person who decided shows as
  "You" to themselves and "Planner" to others, because their name would need `read:jira-user`.
- **Plain icons, not product logos,** so nothing third party is drawn by Qorren (submission rules).
- **Every box is a link:** a Jira issue opens it, a Confluence page or a person's profile opens in a new
  tab. Plant boxes stay inside the disruption (Pim's choice, Nov 20): a production order opens its
  working, a machine the recommended option's schedule before and after, a part or purchase order line
  Affected orders, and a "+N more" box the section that lists the rest. Links are keyboard reachable.
- **The current list stays** under the diagram, for screen readers and as the fallback if the Frame
  fails.

1. **The graph's data.** One read for the disruption's nodes and edges, with a shared contract, built in
   code from stored rows and the Teamwork Graph answer, and a pure layout function that places them in
   their lanes.
   Done when: tests on the sample plant give the expected boxes, lines, labels and links for each of the
   four effect types and for a disruption with two effects; before a decision the decision and action
   boxes are placeholders; with the graph unavailable no line is marked as from Teamwork Graph; and the
   same input always gives the same layout.
2. **The Frame.** The Custom UI resource, its build, and its place in the manifest and on the Related work
   section, in light and dark themes.
   Done when: `forge lint` passes with the scopes unchanged; CI builds the resource; on the demo site the
   diagram draws for a late delivery (POL-3001) and a machine down (ASM-02), every box opens its source,
   and it fits the section at 1280px in full screen, with a screenshot of each.
3. **Fallback and readiness.** The list under the diagram, a text alternative, and the
   `forge-app-review` and `forge-security-review` skills on the manifest change.
   Done when: with the Frame failing, Related work still lists the items with no error; every review
   finding is fixed or answered in the PR; and architecture.md, requirements-map.md, forge-setup.md and
   CLAUDE.md describe the Frame and its build.

### Phase 5: Product readiness (Tue Dec 8 to Mon Dec 14)

1. **Fresh-install test.** Install on a second, clean site with only the setup instructions, as a judge
   would.
   Done when: every step in the instructions works on the clean site with no help, and each problem
   found is fixed or written into the instructions.
2. **Reviews.** The `forge-app-review` and `forge-security-review` skills on the whole app, and
   `forge-cost-optimizer` on the engine and triggers.
   Done when: every finding is fixed or answered in the PR that closes it.
3. **Production deploy and sharing link.** With Pim's go-ahead, deploy to the `production` environment
   and create the installation link (Developer console > Distribution > Sharing).
   Done when: the link installs the production app on the clean site.
4. **Polish.** Empty states, loading states, error messages, setup progress and admin help text.
   Done when: every screen has been opened on the clean site in each state, with a screenshot.
5. **Stretch, only if Phases 1 to 4 are done:** `rovo:mcp` exposing the read actions (see Stretch goals).
   Done when: an MCP client on the dev site lists and calls the tools.

**Feature freeze: end of Mon Dec 14.** After this, only bug fixes and submission material.

### Phase 6: Video and submission (Tue Dec 15 to Mon Dec 21)

1. **Demo script and recording.** Following the storyboard below, on the production install.
   Done when: the video is under 5 minutes, public on YouTube, and every shot in the storyboard is in it.
2. **Submission text.** Description, how Qorren meets the Forge plus Atlassian product requirement,
   category, a write-up for each bonus prize, and setup instructions for judges.
   Done when: every item in the submission checklist below is ticked.
3. **Submit on Mon Dec 21.** Tue Dec 22 until 12:00 PM Pacific is the buffer, not the plan.
   Done when: Devpost shows the submission as complete.

## Stretch goals

Only after the core demo works end to end, in this order:

1. **Atlassian MCP (`rovo:mcp`).** Expose the read actions as MCP tools for the Best app with Atlassian
   MCP prize. Preview module; at most one per app; an admin must enable external exposure.
2. **Teamwork Graph connector (`graph:connector`).** Push production orders and work centers into the
   graph so Rovo Search finds them. Only supported object types are used (work items and documents),
   and it needs an org admin to connect.
3. **Marketplace listing.** Only as a paid listing because of the Jira plus Confluence compatibility;
   not planned.

## Risks

| Risk | Fallback |
| --- | --- |
| Rovo is not activated on a judge's site, or uses their Rovo credits | Every step works in the Qorren screens without the agent; the agent is a second way in. Setup instructions say how to activate Rovo |
| The Teamwork Graph API (Preview) needs an org admin or returns little on a fresh site | Related issues and pages come from Jira and Confluence links stored in `system_integration_mapping`; the graph adds to them when it answers |
| An engine run takes longer than the consumer's limit, or a query hits the 5-second `SELECT` timeout or 16 MiB memory limit | Keep the demo plant small (30 orders), read core data once per run with indexed, bounded queries, and split a run into per-strategy jobs |
| Schema setup on first install takes a while (measured: 34 seconds on qorren-dev; the 25 DDL a minute limit did not slow it) | A "Setting up" state with progress on every screen; the installed trigger queues the migration and retries |
| `ON DUPLICATE KEY UPDATE` is refused by the query policy | Upsert as `SELECT` by unique key, then `INSERT` or `UPDATE`; each statement is still safe on its own |
| The `JSON` column type is dropped | JSON is stored as `TEXT` already, and no query uses JSON functions |
| A model reply contains a number the engine did not produce | Every figure carries an evidence reference and the prompt forbids other figures. Qorren cannot read the Rovo chat, so the code check runs on the summary the agent saves, which is what Qorren shows |
| The brief leaves out something the agent needs | Every cut section says how many items were left out and which action returns them; the test set checks the common questions |
| The what-if loop wanders or runs up cost | At most 3 tries in the prompt; at most 3 changes per what-if and 20 per disruption in code; each try is a logged step |
| Similar past decisions are empty on a judge's new site | The sample plant has two delays from the same supplier, and the setup instructions say to decide the first before trying the second; the panel shows a clear empty state until then |
| Issue or page text tries to steer the agent | Actions validate their inputs on the server; writes always need the planner's confirmation in Qorren |
| A judge's site has no Qorren project or issue types | The admin setup step creates or maps them; screens show an empty state until then |
| `asApp()` calls fail just after install (permissions arrive late) | The installed trigger retries with back-off, as the Forge docs recommend |
| Dev storage is only 128 MiB | Keep raw history small on dev; delete old test batches in dev only |
| Holidays and one builder | Feature freeze on Dec 14, submit on Dec 21, and keep the stretch goals out of the critical path |

## Video storyboard

Under 5 minutes; aim for about 4:50. Recorded on the production install with the sample plant. The full
script, with the narration for every scene and the checklist before recording, is the Claude doc
[Qorren demo video script](https://claude.ai/artifact/BBiwN732TNGz3ucf3faQaR); this table is its shot list.
Decided with Pim on Nov 16: the narrated opening stays as written, and the walkthrough follows one machine
breakdown that starts as a Jira Service Management request. Decided on Nov 30: the case itself, tested on the
engine with the sample plant, is the Claude doc [Qorren final demo case](https://claude.ai/artifact/RFbc5jij3oEASmRsPP4kLs)
(MO-1003 is the order to follow, three past cases, a breakdown procedure page for WC-ASM). Also on Nov 30, Pim asked
for a scene that shows the questions Qorren can answer: it comes at 1:30, once the disruption is recorded, paid for
with 5 seconds from the agent's scene and 5 from Custom Scenario, and the later scenes open on those questions.

The opening is narrated, about 140 words in 50 seconds, in this spirit (the words can change; the order
should not):

> Monday morning. The plan is set: 30 orders, two lines, a delivery due tomorrow. Then the day breaks
> it. A supplier is 18 hours late. A machine goes down. Stock goes on quality hold. An order jumps the
> queue. Each one ripples: orders slip, overtime and expediting costs climb, a customer waits.
>
> Take one delayed order. To decide what to do, the planner has to trace its connections by hand: the
> parts it needs, the late purchase order behind them, the open supplier issue in Jira, the procedure
> for supplier delays in Confluence, what was decided the last time, and who owns each next step. It's
> all there, just not connected. Under pressure, it's overwhelming.
>
> What if those connections were already traced? The options worked out, checked, and laid out one step
> at a time, with the decision still yours. Let me show you how.

The traced chain in the opening is the sample plant's own: MO-1002 needs HSG-200, which waits on POL-3001
from SUP-CAST. The walkthrough then takes the machine that went down, ASM-02 (Assembly cell 2), from the
maintenance request to an approved decision, back to that request, and closes on what the planner knew
when they approved: the context, not the ranking alone, is why they can approve with confidence.

Decided with Pim on Dec 7: the walkthrough is told in five stages, each named in the narration and as a
caption on its first shot, with Pim's narration in the script. The app's side menu says Overview, Analyze,
Knowledge and Decide, so the caption is what ties a stage to the screens. Learn means Qorren keeps the decision,
its reason and its follow-up actions and brings them back in Similar Cases for the next similar disruption; it
records no outcome and trains no model. The question-card scene is out. The script's new times run from 0:45 to
4:00 for the stages, then the recap; the shot list below still has the older times until the opening and the
request scene are retimed.

| Stage | Script scenes | What happens |
| --- | --- | --- |
| Capture | 2 (0:45–1:05) | The planner agent reads the breakdown request and fills in Qorren's form; the planner checks it and records the disruption |
| Assess | 3 (1:05–1:25) | Qorren finds the affected orders, their customers, operations and due dates, and every figure opens the rows behind it |
| Evaluate | 4–5 (1:25–2:15) | The scheduling engine, not AI, works out the alternative schedules, its validator checks the hard constraints, the options are ranked, and the planner tests their own ideas |
| Decide | 6–9 (2:15–3:45) | The planner reviews similar past decisions, the connected Jira and Confluence context and Rovo's second opinion, then approves an option |
| Learn | 10 (3:45–4:00) | Qorren records the decision and its reason, links the follow-up actions in Jira and Confluence, and brings the case back when a similar disruption happens |

| Time | Shot | What it proves |
| --- | --- | --- |
| 0:00–0:50 | The narrated opening. The "machine goes down" cut is the maintenance request arriving in the Plant maintenance queue of Jira Service Management. Graphics to be worked out | A real, everyday planning problem that needs connected context |
| 0:50–1:10 | The maintenance portal's "Report a maintenance issue": ASM-02 down with a spindle fault on Dec 9 from 10:00, back by 18:00 (an 8-hour repair). It becomes a request (PM-1 on the demo site) | Qorren meets disruptions where they are reported |
| 1:10–1:30 | On the request, Agents › Qorren planner: "Record this disruption in Qorren." The agent reads the request and returns Qorren's form filled in (ASM-02, down Dec 9 10:00, back 18:00, the request's key); it saves nothing. The planner checks it in the "Record disruption" dialog and clicks Record disruption | A Rovo agent with actions; the agent proposes, the planner records |
| 1:30–1:45 | What can Qorren answer? The disruption opens on its Disruption Issue section (what happened, in boxes, and the three steps from disruption to decision), then a question card appears beside each section of the side menu: Affected orders, "Which orders does this hit?"; Scenario Analysis, "What are my options?"; Custom Scenario, "Will my own idea work?"; Similar Cases, "Has this happened before?"; Related work, "What else is going on?"; Agent's work, "Can I check the AI's reasoning?"; Final approval, "What happens when I approve?". The cards are added in the edit; each later shot up to Final approval opens on its question as a caption for about two seconds | The questions a planner would chase across tools are answered in one place, each from a named source |
| 1:45–2:00 | Affected orders: five orders for four customers. Open MO-1003's working: it was already running on ASM-02 at 10:00, so it can't simply move | From a machine to the orders that depend on it |
| 2:00–2:30 | Scenario Analysis: the original plan infeasible (five jobs on ASM-02 clash with the repair), the four options in plain words, the recommended option (Move to other machines) as the "Initial Insight" card at the top, ranked first in the table (1 order late by 35 minutes, against 2 late by 205 for Keep the sequence); the Rank tooltip. Clicking it opens its schedule before and after: MO-1009, MO-1008 and MO-1011 move to ASM-01, MO-1020 moves to ASM-02 to make room, and MO-1003 pauses for the repair | The deterministic engine and its validator decide feasibility and rank |
| 2:30–2:50 | Custom Scenario: MO-1009's assembly moved to MAS-01, Line B's idle motor bench, comes back "Can't run" (MAS-01 is not listed as able to run it); moved to ASM-01 it can run, ranks second and is marked New. (Moving it onto ASM-02 during the breakdown can run: the engine waits for the repair, so it doesn't make the point) | The planner explores; only the validator calls a schedule feasible |
| 2:50–3:05 | Similar Cases: three past cases on Dec 8, approved on purpose before recording, closest first: ASM-02 (same machine), ASM-01 (same work center, WC-ASM) and CNC-01 (same kind of disruption), each with what was chosen, the figures then, the reason and its actions' status, one CNC-01 follow-up still open | Memory of past decisions, matched by code |
| 3:05–3:20 | Related work as a diagram: ASM-02 Down, governed by the WC-ASM breakdown procedure in Confluence with its writer, the orders at risk, and from Teamwork Graph the older vibration report and an open bearing work item on ASM-02, linked to the request, with their assignees | Teamwork Graph context at the moment of decision |
| 3:20–3:50 | Ask Rovo for a second opinion before approving: which orders still end up late and for which customer, what was decided the last times and whether the follow-ups got done, earlier warning signs in Jira, and what the breakdown procedure says (a Confluence excerpt); then save it as notes. It notices ASM-02 has stopped three times in under three weeks. Then Agent's work: "Every number checked" and "Where each number came from" | The agent investigates across siloed sources, explains and is checked |
| 3:50–4:15 | "Review and approve" opens Final approval, the last section of the side menu, with its list of steps: Approve this option; Qorren drafts the actions; owners and due dates; confirm; the Jira work items appear, with Jira's flag | Human approval before any Jira or Confluence write |
| 4:15–4:25 | Back on the request: the six action issues linked to it, then a quick cut to the decision record page in Confluence, and Related work again with the actions, the record and who approved | The loop closes on the original request |
| 4:25–4:45 | What the planner knew: a recap built from the walkthrough's own screens, five cards gathering around the Approve this option button. Orders at stake (the engine), Last time (Similar Cases), The warning signs (Teamwork Graph), The rules (Confluence), The reasoning, checked (Agent's work). Narration: "Look at what the planner had when they clicked Approve. Not just an answer: the orders at stake, what happened last time, the warning signs nobody connected, the rules that apply, and reasoning they could check. That's the difference between a guess and a decision you can stand behind." | Build with context, ship with confidence: the confidence comes from connected context at the moment of decision, answering the opening's "It's all there, just not connected" |
| 4:45–4:50 | End card: "Qorren. Context in, confidence out." | |

Before recording (the script's checklist and the final demo case have the rest): the three past cases approved
on purpose, the older vibration request and the bearing work item linked to the walkthrough's request, the
WC-ASM breakdown procedure linked to a Confluence page on the admin page, and the
agent named "Qorren planner" in the request's Agents list (on Nov 16 it still showed its Phase 1 name,
"Qorren (spike)"), a still of each recap screen captured during the take for the closing cards, and a clean still of the Disruption Issue
section with the side menu unfolded for the question cards.

The positioning line "Jira Service Management tells you a machine is down. Qorren tells you what that does
to your orders, and what to do about it" left the video on Nov 16 to make room for the recap. It stays in
the written submission, next to Atlassian's own manufacturing offer (`docs/concept.md`).

Rules for the video: no copyrighted music, no real company names or logos, fictional plant data only,
readable text at 1080p, captions on.

## Submission checklist

- [ ] Installation link for judges, made with "Start sharing your app" from the production environment
- [ ] Setup instructions tested on a clean site (Phase 5, task 1)
- [ ] Demo video under 5 minutes, public on YouTube, showing every bonus prize feature claimed
- [ ] Category named: Apps for Specialized Industries
- [ ] Bonus prizes selected, each with a short write-up and where to see it: Best Agents, Best apps with
      Teamwork Graph (and Best app with Atlassian MCP only if built)
- [ ] Explanation of how Qorren meets the "Forge app plus an Atlassian product" requirement
- [ ] Text description of the features and functionality, in English
- [ ] Setup instructions covering every configuration step and integration a judge must set up
      (Rovo activation, Confluence connection, Jira setup step, sample plant)
- [ ] Video and materials free of third-party trademarks and copyrighted music
- [ ] Repository and docs true to what was built ([requirements-map.md](requirements-map.md) up to date)
- [ ] The app stays installed and working until judging ends on Feb 3, 2027; no breaking deploys before then
- [ ] Devpost form complete before Tue Dec 22, 12:00 PM Pacific (target Mon Dec 21)
