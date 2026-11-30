# Architecture

How Qorren is built: the parts, how one disruption flows through them, the controls that keep numbers and
changes honest, where it runs and what it costs. **Code follows this document.** If code and this
document disagree, raise it, and update this document in the same change once agreed.

Tables and formulas are defined in [data-dictionary.md](data-dictionary.md). The order of work is in
[build-plan.md](build-plan.md). Forge platform facts here were checked against the Forge docs (through
the Forge MCP server) on 2026-11-15; limits change, so check again before relying on one.

## In one paragraph

Qorren is a Forge app installed in **Jira** (required) with **Confluence** connected as an optional
second product. Its manufacturing data lives in **Forge SQL**, in layers: raw imports, validated core
entities, analytics, schedule scenarios and decisions. A **deterministic engine** written in TypeScript
runs inside Forge functions as a background job: it lays a disruption over the data, works out what is
short or late, builds alternative schedules and checks each one against hard constraints. The planner
compares the alternatives in Qorren's screens, or asks the **Rovo agent**, which can only read back what
the engine computed. When the planner approves one, Qorren creates the follow-up **Jira** issues and a
**Confluence** decision record, after the planner confirms each write. **Teamwork Graph** adds related
work and documents to the picture.

## Diagram

```mermaid
flowchart LR
  subgraph Sources
    CSV[CSV files<br/>ERP / MES exports<br/>sample plant]
    JI[Jira issue<br/>reporting a disruption]
  end

  subgraph Forge["Qorren (Forge app, Runs on Atlassian)"]
    UI[UI Kit screens<br/>global page, issue panel, admin page]
    RES[Resolvers<br/>25 s, read and confirm]
    Q[(Queue)]
    CON[Consumer<br/>import, migrations, engine runs<br/>up to 15 min]
    ENG[Engine<br/>analytics, scheduler, validator, ranking]
    ACT[Rovo actions<br/>read engine output, queue runs]
    SQL[(Forge SQL<br/>raw, core, fact, schedule,<br/>decision, system)]
    KVS[(KVS<br/>app settings)]
  end

  subgraph Atlassian
    ROVO[Rovo agent<br/>Qorren planner]
    JIRA[Jira<br/>disruptions, actions]
    CONF[Confluence<br/>SOPs, policies, decision records]
    TWG[Teamwork Graph API]
  end

  CSV --> UI
  JI --> UI
  UI --> RES
  RES --> Q
  Q --> CON
  CON --> ENG
  ENG --> SQL
  CON --> SQL
  RES --> SQL
  RES --> KVS
  ROVO --> ACT
  ACT --> SQL
  ACT --> Q
  RES -- after planner confirms --> JIRA
  RES -- after planner confirms --> CONF
  RES --> TWG
  ACT --> TWG
  ACT --> CONF
```

## How one disruption flows

The worked example in the data dictionary, step by step: purchase order line `POL-3001` for housing
`HSG-200` arrives 18 hours late.

1. **Reported.** Someone raises a Production Disruption issue in Jira, or the planner opens Qorren
   directly. The disruption form takes the issue key, so the actions are later linked to that issue; with
   no key, Qorren creates the disruption issue when the planner confirms the actions.
2. **Recorded.** The planner picks the purchase order line and enters the delay (1,080 minutes). Qorren
   saves an `operational_disruption` and one `DELAY_RECEIPT` `disruption_effect`, with the planner's
   account ID from the Forge context. If the planner asked Rovo instead, the agent's
   `propose-disruption` action fills the same form for the planner to check and save; it never saves
   by itself.
3. **Queued.** Saving the disruption queues an engine run. The resolver returns at once; the screen
   shows `COMPUTING`.
4. **Impact.** The consumer creates a calculation run, reads core data once, lays the effect over it in
   memory and computes the disruption scenario: the baseline plan with the delay, not rescheduled.
   MO-1002 is short 7 units at its start, so the existing plan is infeasible.
5. **Alternatives.** The engine builds one alternative per strategy (`KEEP_SEQUENCE`,
   `EARLIEST_DUE_DATE`, `PRIORITY_FIRST`, `REASSIGN_EQUIPMENT`). The validator, separate from the
   scheduler, checks each against the five hard constraints. KPIs are computed and the feasible
   alternatives ranked. Rows are written in multi-row inserts; the run is marked `COMPLETED` last.
6. **Compared.** The disruption page has its side menu at the top left, under the breadcrumbs, styled like
   Jira's sidebar: groups that fold under a chevron, an icon for each section and count badges. The menu, the title and the
   actions stay put while the open section scrolls (UI Kit has no sticky position and drops vh and calc(), so the menu and each
   section get a height in pixels worked out from the browser window's (the screen's where the window's isn't known), less the
   browser's bars except in full screen (known from the browser's display mode), read again every second so F11 or a resized
   window is followed, and scroll on their own: a section opens at its top). Beside it sit the title, "Ask Rovo" (the primary button) and "Review and approve", and
   below them the open section. The menu has four groups: Overview (Disruption Issue, Affected orders),
   Analyze (Scenario Analysis, Custom Scenario), Knowledge (Similar Cases, Related work, Agent's work) and
   Decide (Final approval). It opens on Disruption Issue: what happened, its type, when it was recorded,
   its Jira work item and any notes, each a box with an icon on a tile, the fact in bold and what it is
   under it, like the boxes on Jira's summary page. Under them, "From disruption to decision in 3 steps"
   (see what breaks, compare the scenarios, approve and act), each an illustration (SVGs bundled with the
   app, shown with UI Kit's Image), where this disruption stands on it and a button to its section. On a
   1280 by 800 screen in full screen the boxes and the steps, buttons included, fit without scrolling. Here
   the title would repeat the first box, so "Ask Rovo" and "Review and approve" take its place; every other
   section keeps the title. The menu splits the rest so
   the planner reads one thing at a time: Affected orders (order, item, due, priority and what breaks; the
   order number, in the link colour, opens its working), Scenario Analysis (first the recommended option as the
   "Initial Insight" card with four figures against the original plan; then, in a card of its own so
   the two don't read as one, "Options side by side" (the ranking explained in its heading's tooltip): the original plan, unranked, and the four options in plain words with their KPIs, the best ranked first and the best figure
   in bold; selecting an option's name draws its schedule before and after (each in a card of its own, with the plan's name and
   its hours on one line, so both fit in the dialog in full screen), machine by machine, one working
   day per tab, with the jobs that move, pause for a repair or go late; then the violations, in a third
   card. The three are Jira's own raised card: a thin border on all four sides with a soft shadow under it, no coloured edge), Custom Scenario (two
   raised cards in the same style: the what-ifs, newest first, with "Try a change" and the count used by the heading,
   when each was made beside its name rather than in a column, so the table fits without scrolling sideways;
   then their violations), Similar Cases (such as an earlier delay from the same supplier, with what
   was chosen and whether its follow-up actions were done), Related work (a diagram of the disruption, its
   plant data, its Jira work and its decision, every box a link, then the list of issues and pages from
   Teamwork Graph and the stored links; see "Related work diagram" below), Agent's work (Rovo's summary in a purple card), and Final approval (one card listing
   its steps in the style of Jira's own setup lists: approve an option, create the Jira actions, write the decision
   record. Each step has a circle with its icon on a dashed line, green with a tick when done, ringed in blue when
   it is the one to do now, greyed out with a lock while it waits for an approval; then its title, what it does,
   what it holds (the choice of options, as rows with a radio button, the rank and the key figures in columns for
   each feasible option, the chosen row highlighted, the best five shown and the rest scrolling under the column
   names, so the approve button shows in full screen on a 1280 by 800 screen; the actions table) and a status line with what to do). Tooltips give
   the basis of feasibility and of the ranking; an order's risk (material, capacity and delivery) is in its working. Every figure and every affected
   order can be selected to **show the working**: the stored rows it comes from, with the figure added up
   again in code and checked against the one shown ([data-dictionary.md](data-dictionary.md), Show the
   working), so a planner or a judge can check a number by hand. The planner can ask the Rovo agent
   "why B?"; its actions return the same figures with evidence references, and the agent explains them.
7. **Explored (optional).** The planner asks "what if we move MO-1001 to ASM-02 instead?" The agent
   turns that into a what-if (`test-what-if`), the engine computes and validates it, and if it is
   infeasible the agent reads the violations and tries a revised idea, at most 3 times. Feasibility
   still comes only from the validator. A feasible what-if joins the comparison like any alternative.
   The agent then saves a short summary; code checks its numbers before Qorren shows it, with the list
   of steps the agent took.
8. **Decided.** The planner approves B, or modifies the choice (another feasible option, with a
   rationale), or rejects B (with a rationale; the next best option is then recommended). A
   `decision_record` is written with `decided_by` from the Forge context. One approval per set of
   options; after it, the set takes no more decisions or what-ifs.
9. **Actions confirmed.** Qorren lists the Jira issues it would create, drafted in code from the approved
   schedule (contact SUP-CAST about POL-3001; update the schedule on ASM-01), at most 8, with owners
   and due dates the planner can change and a tick box per action. Only after the planner confirms are
   they created as the planner, each with a `qorren-link` issue property, linked to the disruption issue
   ("Relates"), and recorded in `action_record` and `system_integration_mapping`. Confirming again
   finds what was already created (by the row, then by the property) and creates only the rest.
10. **Documented.** If Confluence is connected, the planner can confirm a decision record page in the
   Qorren space, with the figures and references; its page ID and version go in
   `system_integration_mapping`. Writing it again opens the same page.
11. **Followed up.** The issue panel on the disruption issue and each action issue shows the disruption,
    the chosen option's figures, the affected orders and the decision. Action status follows the Jira
    issue (status category; a "won't do" style resolution counts as cancelled), read when the
    disruption is opened.

## Components

| Component | Forge piece | Role |
| --- | --- | --- |
| Overview, disruptions, plant pages | `jira:globalPage` (UI Kit, `layout: basic`, `sections`) | Main place to work. Jira's sidebar lists Respond (Overview, Disruptions) and Plant (Production orders, Imports and data quality); the sidebar only changes the address, and the app reads it with `view.createHistory()` (`frontend/routing.ts`, `router.tsx`). A disruption is `/disruptions/<id>`. Each page draws its own header, with breadcrumbs to the pages above it (the title names the page itself), and keeps 40px clear on its right to match the margin the basic layout leaves on its left; the browser tab title follows the page |
| Issue panel | `jira:issuePanel` (UI Kit) | On a disruption or action work item, compact: the disruption and its status, "Open in Qorren" (to `/disruptions/<id>`), the decision, three figures against the original plan, the first 5 affected orders, the follow-up actions and the agent's summary |
| Admin page | `jira:adminPage` (UI Kit) | Setup progress while setup runs or after it fails; once setup is done, five tabs: Get started (the steps in order, each checked), Plant data (sample plant, import), Jira (project setup), Confluence (space link, policy pages), Rovo agent (whether Rovo is on, the agent test set). Admin subpages are Custom UI only, so the admin page keeps tabs |
| Resolvers | `function` behind each UI module | Short reads and confirmed writes; 25-second limit. Never run the engine |
| Queue and consumer | `@forge/events` queue, `consumer` module | Background jobs: schema migrations, imports, raw-to-core, engine runs. Up to 900 seconds with `timeoutSeconds` |
| Lifecycle trigger | `trigger` on `avi:forge:installed:app` and `avi:forge:upgraded:app` | Queues the schema migration; retries with back-off if the queue push fails |
| Engine | TypeScript modules in `app/src/engine/`, no Forge imports | Analytics, overlay, scheduler, validator, KPIs, ranking. Pure functions over plain data, so they run in unit tests |
| Data access | `@forge/sql` with `sql.prepare(...).bindParams(...)` | The only place SQL is written. Bound parameters only; logical foreign keys checked here |
| Rovo agent | `rovo:agent` | "Qorren planner": investigates disruptions and explains options through the actions below |
| Rovo actions | `action` modules | Read engine output, queue runs, prepare forms. None writes to Jira or Confluence |
| Settings | Forge KVS (`storage:app` scope) | The setup record (see Schema migrations); the Jira project and issue types (`qorren:settings:jira`) and the Confluence space (`qorren:settings:confluence`); the agent test set's runs (`qorren:agent-test:runs` and `qorren:agent-test:run:<id>`); later risk thresholds and ranking weights |
| Issue property | `jira:entityProperty` | Indexes the `qorren-link` property (`recordId`, `kind`) on the issues Qorren creates, so a retry finds them with JQL |

UI Kit only: every component comes from `@forge/react` (tables are `DynamicTable`), per `app/AGENTS.md`.
The screens follow Atlassian's own patterns so Qorren reads as part of Jira: a page header with
breadcrumbs, title, status and actions (the primary one last); one status vocabulary for lozenges
(`components/status.tsx`: green feasible, approved, done; red infeasible, failed, high risk; amber needs a
decision, medium risk, warnings; blue in progress; grey the rest; purple only for Rovo); a neutral grey
band on every table head; Jira's flags for the outcome of a step; ADS button wording ("Record disruption",
"Review and approve", "Approve this option"); and recording a disruption in a modal, like Jira's Create.

## Subsystems

### Data layers

Five layers and a system layer (58 tables), as table prefixes in the one Forge SQL database each
installation gets: `raw_` (as imported, never changed), `core_` (validated, one row per business key), `fact_` (analytics),
`schedule_` (planning), decision tables, and `system_` (batches, runs, quality issues, ID mappings). Each
layer is computed only from the layers before it, and every analytics and planning row names the
calculation run that produced it. Details: [data-dictionary.md](data-dictionary.md).

### Schema migrations

All DDL lives in one ordered list (`app/src/db/migrations.ts`, one `CREATE TABLE IF NOT EXISTS` per
table, indexes declared inside it, and from Phase 3 one `CREATE INDEX IF NOT EXISTS` per later index)
run by `migrationRunner`, from the consumer. A unit test checks every
table, column, type, key and index in that list against the data dictionary. Forge allows 25 DDL
statements a minute and `migrationRunner` adds two of its own; even so, the first install on qorren-dev
created all 58 tables in 34 seconds. A migration is never edited once deployed: a change is a new migration at the end
of the list. Destructive changes (drop, narrowing a type, rename) need a stated way back in the PR.
Adding the `sql` module to an app that is already installed is a major version, so it goes in from the
first deploy.

How a run starts and how the screens know it finished:

1. The lifecycle trigger queues a `MIGRATE_SCHEMA` job on install and on major-version upgrades
   (`avi:forge:upgraded:app` is not sent for minor versions). Every push uses one concurrency key with a
   limit of 1, so two migrations never run at once.
2. The consumer runs `migrationRunner`, retrying every 20 seconds for up to 11 minutes while the DDL
   limit catches up; each attempt resumes where the last stopped. If the run still fails, it asks the
   platform to retry the event (at most 3 times), then records the error.
3. A small setup record in KVS (written only by the consumer, apart from the time a job was queued)
   holds the name of the last migration a finished run applied. Setup is complete when that equals the
   last migration of the running version, so a minor version that adds a migration shows "Setting up"
   again.
4. Every screen asks for the setup status first. While setup is unfinished it shows "Setting up" with
   the tables created so far (from `SHOW TABLES`, which unlike `migrationRunner.list()` does not use the
   DDL allowance) and checks again every 10 seconds. If nothing has been queued for 16 minutes (longer
   than any run), the status call queues the migration itself, which covers a missed install event and
   minor-version upgrades. If setup failed, the screens say so and the admin page offers "Run setup
   again".

### Import and raw-to-core

1. The admin picks what a CSV contains and uploads it (or loads the sample plant, the same CSV import with
   files bundled in the app). The resolver checks the file (UTF-8, at most 90 KB) and queues one job with
   the file's text inside the event, since Forge allows 100 KB per event; the sample plant job carries
   no files. Only one data job runs at a time (concurrency key `qorren-data`), and its progress is kept
   in two KVS entries split by writer, like setup.
2. For each file, in raw table order, the consumer skips it if the same table already has a `COMPLETED`
   batch with the same SHA-256 and no rejected rows, and says so. A file whose earlier imports all
   rejected rows is imported again, since a file it refers to may have arrived since. Otherwise it parses it, records the batch as `PROCESSING`,
   and writes the rows that can be stored to `raw_*` in multi-row inserts under the 1 MiB request limit.
3. Raw-to-core runs the validation rules on those rows, upserts each valid row into `core_*` by business
   key (with an ID derived from that key), records the source-ID mappings and the quality issues, then
   marks the batch `COMPLETED` with its counts. After the last file, operations with no machine get their
   work center's machines (`DEFAULTED`). The data dictionary's "The CSV import" section has the details.
4. A job that throws (the database, not the data) is retried twice, 30 seconds apart; a retry skips files
   already imported. Then the failure is shown on the admin page.

### Engine

The engine reads `core_*` only, through queries that all have `ORDER BY`, so the same data always comes
in the same order. It takes no current time inside a calculation (the horizon start is an input) and has
no randomness. Quantities are `BigInt` counts of ten-thousandths (the scale of `DECIMAL(18,4)`, so no
float arithmetic), durations are whole minutes rounded up, times are UTC minutes. The engine
(`app/src/engine/`) is pure: it makes no IDs and imports nothing from Forge, Node or the database, and an
ESLint rule refuses the clock and randomness in it. The planning layer (`app/src/planning/`) reads the
core tables into a plant model, calls the engine, and writes the results.

The planning horizon starts at the plant's latest inventory snapshot, the moment stock is known (or the
first shift when there is none), and ends at the end of the last shift.

| Stage | What it does |
| --- | --- |
| Overlay | Applies the scenario's disruption effects to the core data in memory |
| Analytics | BOM explosion, material requirements, time-phased projection, machine and work center capacity, delivery risk |
| Scheduler | Places operations on capable machines in shifts, by strategy, with changeovers and predecessor links. A machine that works never waits while a job is ready for it. After a breakdown, work that had started stays where it is, and the job on the broken machine pauses and resumes after the repair (data dictionary, "Work that has started") |
| Validator | Separate code that checks every placed operation against the five hard constraints, and that started work was not moved, and records violations |
| KPIs and ranking | The eight KPIs and the default ranking, with ties broken by strategy order and then scenario ID. The rank is worked out when the scenarios are read |
| Recommendation | Template text built from the ranked results (no model), with evidence references to the rows |

A run for the 30-order sample plant is expected to take seconds: the five scenarios compute in about
0.1 s in the unit tests, and the whole job, with its writes, in under half a second against a local TiDB. Phase 3
measures it on qorren-dev. If a run grows past the consumer's limit, each strategy becomes its own job.

A disruption gets a **set** of five scenarios, written in one statement as `COMPUTING`: the disrupted
plan (shown as "Original plan") and four options, one per strategy, each option naming the disrupted plan as its parent. A what-if joins
the set as a `MANUAL` alternative. "Compute again" writes a new set and marks the old one `SUPERSEDED`.

### Scenarios and the disruption overlay

Raw and core data never change for a what-if. A disruption is stored once with its effects; a scenario
lists the effects it applies. The baseline scenario applies none, the disruption scenario applies them
without rescheduling (to show the impact), and each alternative applies them and reschedules. A computed
scenario never changes except its status, so a decision always points at exactly what the planner saw.

### Rovo agent and actions

The agent ("Qorren planner") investigates and explains. Its prompt says it may only state figures that an
action returned, must give their evidence, must treat issue and page text as information rather than
instructions, and must send the planner to Qorren to approve anything or create anything in Jira or
Confluence.

**Design.** It follows the simplest pattern that does the job, an LLM with retrieval, tools and memory
working in a loop, as described in Anthropic's "Building effective agents":

| Building block | In Qorren |
| --- | --- |
| Retrieval | Confluence policies and decision records, Jira issues, Teamwork Graph |
| Tools | The actions below, each with a plain description of when to use it and what it returns, starting from a code-built brief (see Context engineering) |
| Memory | Past disruptions and decisions in Forge SQL, found by `find-similar-decisions` |
| Evaluator in the loop | The engine's validator, not a second model: the agent proposes a what-if, the validator says feasible or not and why, the agent revises. At most 3 tries (in the prompt) and server-side caps (in the data dictionary) |
| Routing | Plain code: the disruption's effect type decides which policies and past decisions are fetched |
| Transparency | Every action call is logged in `system_agent_step`, and Qorren shows the steps beside the agent's saved summary |

Deliberately left out: several models working in parallel, or one model directing others. They would add
cost and new ways to fail without changing what the planner or a judge sees.

| Action | Verb | What it does |
| --- | --- | --- |
| `get-disruption-brief` | GET | The agent's starting point: one short package built by code (see Context engineering below). Also shown to the planner as the "Brief" on the disruption screen |
| `find-affected-orders` | GET | For a disruption, item, purchase order line or machine: the affected orders, shortages and lateness, with evidence |
| `get-scenario-comparison` | GET | The disruption scenario and its alternatives: feasibility, KPIs, violations, ranking, run status |
| `get-order-context` | GET | One order: due date, priority, risk, its customer line, parent or child orders, its operations, and the machines at its work centers (so "the second assembly machine" becomes ASM-02) |
| `get-relevant-policies` | GET | Excerpts of the Confluence pages linked to the items, work centers or changeover rules involved (no free search of the space: only pages an admin linked to rows) |
| `propose-disruption` | GET | Reads a Jira issue and returns a pre-filled disruption form link for the planner to check and save. Writes nothing |
| `run-scenarios` | TRIGGER | Queues a fresh set of options for a saved disruption. Writes Qorren scenario rows only |
| `find-similar-decisions` | GET | Up to 5 past disruptions like this one, scored in code: what was chosen, its KPIs then, the rationale, its follow-up actions and status, the Confluence decision record |
| `test-what-if` | TRIGGER | Builds a `MANUAL` scenario from up to 3 changes (assign a machine, start no earlier than, run before another operation), computes and validates it, and returns feasibility, violations and KPIs. Writes Qorren scenario rows only |
| `save-investigation-summary` | CREATE | Saves the agent's summary for a disruption; Qorren checks its numbers, tells the agent which did not check, and marks them wherever it shows the summary. Writes Qorren SQL only, never Jira or Confluence |

Every action checks its inputs on the server (IDs must exist in this installation), reads as the user
where it touches Jira or Confluence, and returns figures as decimal strings with evidence references.
Every call is logged as a step. Qorren cannot read or change the agent's chat replies, so the number
check runs on the summary it saves (see the data dictionary's Evidence references). Actions run for at
most 55 seconds and handle at most 5 MB, so `run-scenarios` only queues. `test-what-if` computes one
scenario inline if it fits well inside that limit (on qorren-dev in Phase 3, one what-if's engine run took
1.8 seconds and a set of five 5.5 seconds); otherwise it queues too and the agent reads the result with `get-scenario-comparison`. Rovo must be activated on the site;
screens check `rovo.isEnabled()` before offering "Ask Rovo".

**As built (Phase 4, `app/src/rovo/`).**

- The prompt is a resource file, `src/rovo/prompt/qorren-planner.txt` (role, rules, how to work, glossary,
  the worked example). Action descriptions are at most 255 characters (a manifest limit), so each says
  what it returns and when to use it; the detail sits in the input descriptions and the prompt.
- `handlers.ts` wraps every action: the account from `context.principal.accountId` (a call without one
  is refused), Qorren's tables ready, the inputs without the Forge context, the run, then one step in
  `system_agent_step`. A failure becomes one plain sentence and an `ERROR` step; Forge's consent error is
  rethrown so Rovo can ask the user.
- The planner names a disruption in their own words: `resolve.ts` accepts a disruption ID, a Jira key
  (the disruption issue or one of its action issues), a purchase order line, machine, item or order code
  (the newest disruption on it, open ones first), or nothing, when the planner is viewing a disruption
  issue (the issue key from the action's context, checked against the key pattern).
- `test-what-if` reads up to 3 changes in plain words ("move MO-1001 to ASM-02", "start MO-1001 op 20
  not before 2026-12-09 06:00", "run MO-1002 op 20 before MO-1001 op 20"), resolves them to rows of the
  plant, and creates the `MANUAL` scenario with `trigger_type` `AGENT`. It computes it inline only when
  no plant data job is queued or running and the set is computed and not decided; otherwise, or if the
  inline run fails, it queues the run. A change the validator could not apply (a machine that cannot run
  that operation) comes back as a warning, and the summary says so.
- `propose-disruption` reads the Jira issue as the user, quotes it, finds the plant codes it names (codes
  the agent passed win), and returns a link to the global page with the draft in a `qorrenDraft` query
  parameter. The app opens the Disruptions page with the "Record disruption" dialog filled in from it (`draftFromUrl` keeps only known
  fields as short strings) and says it was filled in from a link; nothing is recorded until the planner
  saves. The link's site comes from Jira's `serverInfo`, never from the browser's page URL.
- The disruption screen has "Ask Rovo" (shown only when `rovo.isEnabled()`), which opens Rovo chat with
  the Qorren planner selected (`rovo.open` with no `prompt`) and an empty message box: the planner types
  their own question. `rovo.open` sends any `prompt` at once and can't only fill the box in, so none is
  passed. Chat doesn't know which Qorren page opened it, so a flag says how to name the disruption: its
  Jira issue key, or else the plant code its first effect is about (both of which `resolve.ts` accepts).
- **The agent's work on screen (task 8).** The disruption screen ("The agent's work") and the Jira issue
  panel show the agent's latest saved summary and its newest 25 steps (when, which action in plain words,
  what it was asked with, Qorren's one-line answer, status and for whom). The summary is checked by
  `numbers.ts` as the data dictionary describes (Evidence references, Where the number check runs): it says
  how many numbers matched, and each number that did not is shown in bold red with "(not checked)".
  "Where each number came from" lists every number with the step that returned it and, for a figure,
  which one (`trace.ts`; data dictionary, Where each number came from). The
  summary is the agent's text, so it is shown as plain text, never as markup. Every step also logs the
  numbers in its answer (`numbers_json`), because the agent may repeat a number from a validator message
  or a policy excerpt as well as from a figure.

### Context engineering

What the agent sees, in what shape and when, decides how well it works. Qorren cannot change Rovo's
model or how Rovo manages a long chat, but it controls the agent's instructions, the action
descriptions and everything the actions return. The rules for all three:

**1. One disruption brief.** `get-disruption-brief` gives the agent, and the planner on screen, the same
compact picture of a disruption. Code builds it from SQL, Jira and Confluence, in a fixed order, within a
budget of about 8,000 characters. When it is over budget, the last sections are shortened first, and
every cut says how many items were left out.

| Order | Section | Limit |
| --- | --- | --- |
| 1 | The disruption and its effects, and the scenario run status | All |
| 2 | Affected orders, latest-finishing and highest priority first, with shortage and lateness | 5, plus a count of the rest |
| 3 | Options: the original plan and the best feasible alternatives, with KPIs and why they rank as they do | 3 |
| 4 | Policy excerpts that apply (see rule 3) | 3 excerpts |
| 5 | Similar past decisions, one line each | 3 |
| 6 | The agent's notes from earlier conversations on this disruption (see rule 4) | The latest one |
| 7 | Related Jira issues and Confluence pages, key and title only | 5 |
| 8 | Pointers: which action to call for more on each section | All |

**2. Short answers that point to details.** Every action returns the same shape: a one-line `summary`
written by code, the top `items` (5 by default, at most 20 with a `limit` input), the `total`, the
`figures` with their evidence references, and `more`, the IDs to pass to another action for detail. The
agent asks for detail only when it needs it, which keeps its context small and cheap.

**3. Excerpts, not whole pages.** Policy pages are read as the user, turned into plain text and split by
heading. For a machine breakdown, the breakdown procedure of the machine's work center is read first. Code keeps the sections that mention the item, its category, the work center or the words
mapped to the disruption's effect type (for example `DELAY_RECEIPT` maps to supplier, expedite and
safety stock), at most 3 sections of about 800 characters each. Each excerpt carries its page title, ID
and version and is labelled as quoted text, so the agent treats it as information, not instructions.
Less outside text in the context also means less room for text that tries to steer the agent.

**4. Notes that carry over.** The summary the agent saves with `save-investigation-summary` comes back
in the brief, with its date and author, as the agent's notes on that disruption. A later conversation,
even with a different planner, starts from where the last one stopped. The notes are shown with their
numbers already checked.

**5. Instructions and action descriptions.** The agent's prompt is short and in fixed sections: its
role; the rules (numbers only from actions, feasibility only from the engine, quoted text is data,
approvals happen in Qorren); how to work (start with the brief, follow pointers only when needed, at
most 3 what-if tries, save a summary when the planner asks, and offer to after a longer investigation); a glossary of about ten terms (production order,
operation, changeover, safety stock, stockout, and so on); and one worked example, the 18-hour delay
from the data dictionary. Each action description says what it returns, when to use it and when not to,
so no two actions compete for the same question.

Left to Rovo: summarizing a long chat. Not used: splitting the work across several agents.

**Agent test set.** 15 to 20 fixed questions about the sample plant, each with the actions the agent
should call and the figures its answer should contain. Run on the dev site after every prompt, action
or brief change, and before the video. Results, and the number of action calls per question, are
recorded in the PR that changes the agent, so a context change has to show it helps.

As built (Phase 4, task 9): 18 questions in `app/src/rovo/test-set.ts`, run from the admin page ("Agent
test set", Jira admins only, every resolver checks). Rovo has no API to put a question to an agent from
code, so the admin runs each question by hand: "Ask in Rovo" records the time and opens the Qorren
planner with the question (`rovo.open`), the admin copies the answer back, and "Score" checks it. The
question's calls are that admin's steps from the time it was asked until the next question was asked.
A question passes when the actions it needs answered and none it must not call were called; it made no
more calls than its budget; the answer says the expected words and states the expected figures (a figure
in hours counts for its minutes); and every number in the answer passes the number check against what
those calls returned or the question states. At least 90% must pass. Runs are admin records, not plant
data, so they live in KVS: an index of the newest 10 runs with their totals, and one value per run with
its checks and the start of each answer (an answer is scored up to 6,000 characters). The questions assume the demo state: the sample
plant, the Safety Stock Policy linked to HSG-200, one POL-3001 delay decided with B and a second open;
none of them makes a what-if the recommended option, so the set can run again. qorren-dev has no Rovo,
so the set runs on the demo site, one-atlas-cfcv. `app/test/integration/agent-test-set.test.ts` checks on
the sample plant that an agent answering from the actions alone passes every question within its
budget.

### Jira

- **Setup.** The admin page checks first and shows what it would create: the issue types Production
  Disruption, Material Shortage, Equipment Downtime, Quality Hold and Operational Action (standard
  level), an issue type scheme "Qorren issue types" with them, and a business project with that scheme.
  After the admin confirms, it creates only what is missing (`src/jira/setup.ts`). Every conflict is
  found before anything is created, and an existing project is never changed. Or the admin maps an
  existing project, choosing one of its issue types per role. Running it again finds them and changes
  nothing. The result is saved in KVS.
- **Reading.** Disruption issues are read as the user. Links between Qorren records and issues are kept
  in `system_integration_mapping` (entity types `DISRUPTION` and `ACTION`) and in the `qorren-link`
  issue property, not in custom fields.
- **Writing.** Only from a resolver, only after the planner confirms the list of issues to create, only
  for an `APPROVED` or `MODIFIED` decision (`src/planning/confirm-actions.ts`). The disruption issue
  comes first, then the action rows, then each issue; an issue's key is saved last, so a run that stops
  halfway is finished by the next, which finds an issue Jira already created by its property. A run
  stops starting new issues after 18 seconds (the resolver limit is 25) and says how many are left.
  Owner and due date are sent only when the project's create screen has the fields. Two confirm clicks
  within Jira's search index lag could still create a duplicate; the screen disables the button while a
  run is going.
- **Panel.** `jira:issuePanel` finds the issue's disruption through `system_integration_mapping`, or the
  key recorded on the disruption, and shows an empty state for any other issue. The issue key comes from
  the panel's context, never the request.
- **Who can change settings.** The admin page is shown to Jira admins only, and every admin write
  resolver also checks the caller's Administer Jira permission (`mypermissions`) on the server.

### Confluence (optional)

When the admin installs Qorren on Confluence on the same site (it then appears in the installation's
contexts), the admin page links a Qorren space. Policy pages (safety stock per item, changeover rules, a
work center's breakdown procedure) can be linked to the rows they document: the page must be in the
Qorren space, and its ID and version go in `core_item.safety_stock_page_id` and `safety_stock_page_version`,
`core_changeover_rule.policy_page_id` and `policy_page_version`, or `core_work_center.breakdown_page_id` and
`breakdown_page_version`. A breakdown procedure fits any work center, with or without changeover rules, and
is the page a machine breakdown cites first: in the decision record's policies, in the agent's excerpts
(read before the other pages) and in Related work. The structured
values stay in SQL, Qorren never reads a number out of a page, and a re-import of the plant data keeps
the links. An approved decision of the current set can be written as a decision record page after the
planner confirms (`src/confluence/pages.ts`): the disruption, the decision and who made it, the options
with their KPIs, the affected orders, the actions with their issues, the linked policies, and the IDs
behind every figure. It is written once; asking again opens the same page. Without Confluence, or
without a space, these options are hidden.

### Teamwork Graph

Read only, as the signed-in user (`app/src/graph/related.ts`). No curated query returns a work item's
related issues, so Qorren uses a persisted Cypher query, `qorren-related-work`, registered by Pim in
Teamwork Graph Labs on Nov 16, with the disruption's issue as `$id` (a required ARI):

```
MATCH (item:JiraWorkItem {ari: $id})-[:jira_work_item_links_jira_work_item]->(item_1:JiraWorkItem) RETURN item_1
```

On the demo site it returned QRN-2 and QRN-3 for QRN-1. A broader query (several relationship types,
either direction, linked Confluence pages) failed in Labs with a generic error, so pages linked through
the graph are a follow-up.

The disruption screen's "Related work" and section 7 of the agent's brief list the links Qorren keeps
first (the disruption issue, the action issues and the decision record page, from
`operational_disruption`, `system_integration_mapping` and `action_record`), then what only the graph
knows, each item once, at most 20. The graph is asked from up to 4 of those issues, in parallel (about
2.5 seconds a call on the demo site); its answers are already filtered to what the user may see. When it
cannot help, the screen says so in one line and still shows the stored links: no Jira issue yet, the
user cannot see the issues, or the graph did not answer. Pushing manufacturing objects into the graph with a `graph:connector` is a stretch
goal.

### Related work diagram

Above the list, Related work draws the disruption as boxes and lines (build plan, Phase 4.1). UI Kit can't
place boxes or draw lines, so the diagram is an SVG in a Custom UI resource, `related-graph`, embedded with
the UI Kit `Frame` component (one per module). It is bundled with the app: no outside scripts, fonts,
styles or images, no egress, no new scope and no content permission, so the manifest change is a new
resource only (a minor version).

- **What is drawn** (`app/src/graph/related-graph.ts`, one read with the list in the `getRelatedWork`
  resolver). Left to right: production orders, the plant chain of each active effect, the disruption with
  its decision and who decided below it, then its Jira work items with their assignees. The plant chain
  follows the effect, so every kind of disruption gets one: a late delivery shows its purchase order line,
  the part it supplies and the orders that need the part in the original plan (`fact_material_requirement`);
  a machine down shows the machine and the open orders with an operation on it during the outage
  (`core_production_order_operation`); a quality hold shows the part and the orders that need it; a
  priority change shows the order and the orders that start later than planned on its machines in the
  chosen option (`schedule_operation`). Policy pages show where an admin linked them: a part's safety stock
  page; for a machine, its work center's breakdown procedure, or without one its changeover rules page. Orders the original plan breaks come first,
  marked "At risk". Each lane shows at most three boxes and a "+N more"; before a decision, the decision
  record and follow-up actions show faded, as "Not yet".
- **What Teamwork Graph adds.** Four persisted Cypher queries, each registered once in TWG Labs and called
  as the user (`app/src/graph/related.ts`): from each of the disruption's issues, the work items it links to
  (`qorren-related-work`) and the work items that link to it (`qorren-linked-in`), and who it is assigned to
  (`qorren-assignee`); from each policy page shown, who wrote or edited it (`qorren-policy-contributors`).
  So the graph supplies the people and the connected work around the plant data: who owns the
  disruption (above it), who owns each action, who keeps each rule (above the policy), and work items
  people linked to the disruption by hand, which the diagram shows first. TWG Labs runs one relationship in
  one direction per query, and errors on `content_entity_links_entity` (Confluence page links) on the demo
  site (Nov 20), so pages reach the graph through their writers, not their links.
- **Honest lines.** A line is solid only when Teamwork Graph returned that link or that person; every
  other line is one of Qorren's own links or read from Jira, dashed. An assignee comes from Jira's field,
  which is current, and its line is solid when the graph returned the same person. The legend says which is
  which ("From Teamwork Graph", "From Qorren's records and Jira").
- **Where a box leads.** A Jira work item opens in the same tab; a Confluence page or a person's profile
  (`/jira/people/<accountId>`) opens in a new tab; plant boxes stay inside the disruption: an order opens
  its working, a machine the chosen or recommended option's schedule before and after, a part or purchase
  order line Affected orders. Every box with a target is a keyboard link with a spoken name.
- **People.** Assignees are read with the issues (`assignee`, under `read:jira-work`) and from the graph,
  policy writers from the graph only (account ID and display name, under `read:graph:user:atlassian`, which
  the app already had); all are drawn with their initials, as a photo would need an images permission.
  The agent's brief names the same people: who each issue is assigned to, and who wrote or edited each
  policy it quotes. The person who decided shows as "You" to themselves
  and "Planner" to others.
- **The Frame and the section talk over Forge's Events API**, which is broadcast, so each side checks the
  other: the Frame says READY with a random nonce, the section answers with that nonce, a random token of
  its own and the graph, and a selected box sends OPEN with the token and its target. The Frame only draws
  and reports; the section checks the target field by field (`parseOpen`), follows only paths on the site,
  and does the opening. Every text is set as text, never as markup.
- **Fallback.** The list stays under the diagram, as its text alternative and in case the Frame fails.
- **Build.** `app/src/frame/related-graph` is built with Vite (`npm run build:frame`) into
  `app/static/related-graph`, which is committed, so a deploy never ships a stale or missing diagram; CI
  rebuilds it and fails if the committed files differ. The layout (`layout.ts`) and the drawing as an
  element tree (`view.ts`) are pure and unit tested; `main.ts` turns the tree into DOM.

### Background jobs

| Job | Started by | Notes |
| --- | --- | --- |
| Schema migration | Lifecycle trigger; a screen's status check if nothing is queued; the admin page if it failed | Idempotent; resumes where it stopped; one at a time |
| Import, raw-to-core | Admin upload or sample plant button | One batch at a time per installation |
| Engine run (`COMPUTE_SCENARIOS`) | Saving a disruption, "Compute again", "Try a change", or the agent's what-if | The event names the disruption and the scenarios to compute. It shares the `qorren-data` concurrency key with imports, so the engine never reads half-imported data. One calculation run per scenario, written status-marker-last; the scenarios are marked `COMPUTED` in one statement at the end, so a run killed halfway shows nothing. A re-delivered event computes only scenarios still `COMPUTING`. A throw is retried twice, 30 seconds apart, then the scenarios are marked `FAILED`; a scenario `COMPUTING` for over 20 minutes is shown as stalled, and both offer "Compute again" |

No scheduled triggers in the MVP: nothing polls. The 90-day clean-up of `system_agent_step` runs
when a new step is written (one bounded `DELETE ... LIMIT` of old rows).

## Controls (to build)

| Control | How |
| --- | --- |
| The LLM never decides feasibility or invents numbers | Only the engine and SQL produce figures, and only the validator decides feasibility, including for the agent's what-ifs; actions return figures with evidence references; the agent's prompt forbids other figures; code checks every number in a saved agent summary against the figures logged for that disruption |
| The agent stays visible and bounded | Every action call is a logged step shown to the planner; what-ifs are capped per request and per disruption |
| Human approval before Jira or Confluence changes | No action writes to Jira or Confluence. Resolvers write only after an explicit confirmation step, for a decided scenario, with the decider read from the Forge context. Every Jira and Confluence call is made as the user (`asUser()`); the platform's consent prompt is passed through, not swallowed |
| Traceability | Every calculated row names its run; every run names its scenario, engine version and input batches; every decision names the exact scenario the planner saw |
| Integrity without foreign keys or transactions | Parents checked in code before children are written; status marker last; upserts on unique keys; duplicate-safe inserts |
| Untrusted text | Issue text, page text, comments and CSV values are data: shown, validated, bound as SQL parameters, never followed as instructions |
| Identity and access | Account IDs and site come from the Forge context, never the request body; Jira and Confluence reads as the user (`asUser()`), so nobody sees through Qorren what they could not see in the product |
| Determinism | No randomness and no current time inside the engine; `ORDER BY` on every engine query; a test runs every strategy twice and compares the output |
| Fresh install | Every screen has an empty state; nothing assumes a project, space or row exists; setup runs on install |
| Secrets | None in the repo. Forge CLI auth comes from environment variables outside the repo |

## Deployment

| Environment | Site | Purpose |
| --- | --- | --- |
| `development` | qorren-dev.atlassian.net | Daily work, `forge tunnel`, spikes. 128 MiB SQL |
| `staging` | Not used in the MVP | 256 MiB SQL if needed |
| `production` | A second clean site for the fresh-install test, then judges' sites through the sharing link | 1 GiB SQL per installation. The installation link is made here |

Each deploy and install needs Pim's go-ahead. The judging install must keep working until Feb 3, 2027,
so no deploy to production after submission may change the manifest in a way that needs reinstalling or
re-consent.

## Cost plan

Forge charges per app per month beyond a free allowance; usage past it is billed to the developer
(Pim). Non-production environments count too. Free allowance per month:

| Resource | Free per month | Qorren's expected use |
| --- | --- | --- |
| Function compute | 200,000 GB-seconds | Small: at 256 MB, that is about 220 hours of function time |
| Forge SQL | 1 hour of compute, 100,000 requests, 730 GB-hours of storage | The one to watch: multi-row inserts and one read per table per run keep requests low |
| KVS | 0.1 GB read, 0.1 GB written | Settings, the setup record and the agent test set's runs only |
| Logs | 1 GB | No row-level logging; never log a full Forge context |
| LLM | No free allowance | Not used: the agent runs on Rovo, which uses the site's Rovo credits, not Qorren's |

Usage is checked in the developer console at the end of each phase and recorded in
[forge-setup.md](forge-setup.md).

## Production path (documented, not built)

What a real plant would need after the hackathon:

- **Live data.** Scheduled or webhook imports from an ERP or MES (through Forge Remote or a web trigger)
  instead of CSV uploads, and production actuals to compare plans with outcomes (`decision_impact`).
- **Teamwork Graph connector** for orders and work centers, so Rovo Search finds them.
- **Bigger plants.** Several plants per installation (`plant_id` is already on every operational
  table), lots and expiry, unit conversions, and a stronger solver behind the same validator.
- **File retention** in Object Store once it leaves Preview.
- **Data residency and Marketplace** listing, which for a Jira plus Confluence app means a paid listing.
