# REVIEW.md: instructions for the AI reviewer

Qorren is a Forge app (an add-on that runs inside Atlassian's Jira and Confluence) for
Codegeist 2026. When a disruption hits a plant, it finds the affected production orders, has a
deterministic engine work out which alternative schedules are feasible, and coordinates the
approved response through Jira and Confluence. Read `CLAUDE.md` (decisions already made),
`docs/concept.md`, `docs/architecture.md` and `docs/data-dictionary.md` first. Review the diff against
them. Be short and specific.

Judges install Qorren from a sharing link onto an **empty** Atlassian site and score it down for
shallow wrappers and hard-coded demo paths. Many rules below exist for that reason.

## Report as Important

These are the failures that matter here. Any instance is **Important**, never a nit.

1. **Secrets.** An Atlassian API token, `FORGE_EMAIL` / `FORGE_API_TOKEN`, anything from
   `.forge/`, an OAuth secret or any other key in code, config, tests, sample data, docs,
   screenshots or workflow files; `.gitignore` loosened for `.env*` or `.forge/`; a secret or a
   full Forge `context` object written to `console.log` (Forge keeps those logs).
2. **The LLM decides feasibility or invents numbers.** A schedule marked feasible or infeasible
   from model output; a quantity, date, duration, capacity or KPI that comes from the Rovo agent
   or any LLM instead of the optimization engine or a SQL query; a model call inside the engine;
   an engine constraint (material, capacity, sequence and changeover, made-to-order, safety
   stock, due dates, priorities) removed, weakened or skipped; an engine test deleted or its
   expected result loosened.
3. **Changes to Jira or Confluence without human approval.** A Rovo action, resolver, trigger or
   scheduled job that creates, edits, transitions or deletes an issue, comment or page without a
   person confirming it first; a decision recorded or executed without its approver, or applying a
   different scenario from the one approved.
4. **Forge SQL integrity.** Forge SQL has no foreign keys and no transactions, so:
   - a row written whose logical parent is never checked in code (an operation for a production
     order that doesn't exist, a scenario line for a missing scenario);
   - a sequence of statements that leaves half-written state if one fails, and isn't safe to run
     again (each statement must be idempotent, or the sequence must be resumable);
   - a re-import that duplicates rows or fails on unique order or item numbers;
   - a raw-layer row updated or deleted (raw imports are immutable; disruptions are overlays);
   - a calculated result stored without references to its inputs and its calculation version;
   - a schema change outside the migrations, or a destructive migration (drop, narrowing type,
     rename) without a stated way back;
   - SQL built from strings: template literals, `+` or concatenation in a query. Bound parameters
     only (`sql.prepare(...).bindParams(...)`).
5. **Hard-coded demo paths.** A site URL, cloud ID, project key, issue key, page or space ID,
   account ID, order or item number, or a disruption value (such as "18 hours") written into
   logic instead of read from data or configuration; code that branches on demo data; a feature
   that works only on `qorren-dev.atlassian.net` or only with the seeded plant. Seed data itself
   is fine, inside the seed files.
6. **A fresh install breaks.** Anything that fails on a new, empty site: assuming a Jira project,
   issue type, Confluence space or SQL rows already exist; a view that crashes instead of showing
   an empty state; schema creation that doesn't run on install or upgrade; a setup step a judge
   would need that the setup instructions don't mention.
7. **Permissions and data access.** A new scope (a permission the app asks for at install) or
   egress domain (an outside host the app may call) without a reason in the PR; `asApp()` used for
   a user's request without a product permission check (prefer `asUser()`); a resolver trusting
   an account ID, site or role sent from the front end instead of reading `context`; a front-end
   call that exposes data the user couldn't see in Jira or Confluence.
8. **Untrusted text steers the agent.** Jira issue text, Confluence pages, comments and imported
   files are written by other people. Report a path where that text becomes instructions to the
   agent, where an action's inputs come from model output without server-side validation, or
   where imported values reach SQL or the engine without the raw-to-core validation.
9. **Non-deterministic or wrong numbers.** Engine output that can change between runs on the same
   inputs: unseeded randomness, `Date.now()` or the current time inside the calculation, results
   that depend on SQL row order without `ORDER BY`. Also `DECIMAL` quantities or costs turned into
   JavaScript floats and rounded wrong, durations not in whole minutes, and times not stored in
   UTC.
10. **Forge limits and cost.** Long engine runs inside a UI resolver instead of a background job
    (async event or queue); product API calls, SQL queries or Rovo or LLM calls in an unbounded
    loop; a retry without a cap; a query on a growing table with no `LIMIT` or index. Usage past
    Forge's free allowance is billed to Pim.
11. **UI that won't render.** UI Kit accepts only components from `@forge/react`. Report an import
    from `react`'s component set or any third-party React component library, HTML elements such
    as `<div>`, a `Table` (it's `DynamicTable`), or anything from the deprecated `@forge/ui`.
12. **Deploys and the judging install.** A workflow that deploys on pull requests, a deploy to the
    `production` environment that Pim didn't ask for, or a manifest change that would break the
    installed app or force reinstalls before judging ends (Feb 3, 2027) without saying so.
13. **Docs that lie.** `CLAUDE.md`, `README.md` or a doc in `docs/` stating commands, modules,
    tables, columns, formulas, decisions or submission checklist items that the diff makes
    untrue; a schema change without the matching data dictionary change.
14. **Dependencies and license.** Changes to `package.json` or a lockfile not asked for in the
    PR; a new framework, external service, model provider or paid plan not flagged; the Forge
    runtime in `app/manifest.yml` changed; code copied in from elsewhere, or a license file added
    (the repo is all rights reserved).
15. **Swallowed errors.** A `catch` or `.catch()` that drops an error without showing it to the
    user or logging it. For a planning tool, a silent failure is a schedule computed from partial
    data. A deliberate ignore needs a comment saying why.

## How to report

- Every finding gives `file:line` evidence and one sentence on the input or sequence that makes
  it fail. Don't infer a bug from a name.
- At most **3 nits** per review. Skip formatting and style the code already does consistently.
- Never repeat a finding already posted on this PR. A mistake made in several places is **one**
  finding listing every location.
- A bug that exists on the base branch and is not made worse by the diff is labelled
  **Pre-existing**. Report it, but it does not block the PR.
- Rovo agent behaviour and anything that needs a deployed app can't be fully tested in CI. If the
  diff changes `app/manifest.yml`, a module, a scope, an agent prompt or an action, check the PR
  says it was deployed to the development environment and tried on the dev site, and whether a
  fresh install was tried. If not, that is Important.
- Don't restate what the diff does; the author knows.

## Skip

Lock and generated files (`package-lock.json`, `node_modules/`, `.forge/`, `dist/`, `build/`,
`coverage/`) and `app/AGENTS.md` (written by `forge create`). Read seed and sample data only to
check it for secrets (rule 1) and for IDs or values that logic depends on (rule 5).

## Risk tiers

The tier is set by what the change touches, not by who wrote it. The **highest tier touched
wins**. When unsure, go **one tier up**. Every PR states its tier and the file that set it. Some
paths below don't exist yet; the tier follows what the code does, wherever it lands.

| Tier | What the change touches | Pim before merging |
|---|---|---|
| **High** | `app/manifest.yml` (modules, scopes, egress, runtime); `app/package.json` and lockfiles; Forge SQL schema and migrations; the optimization engine and its tests; the Rovo agent's prompt, actions and skills; code that writes to Jira or Confluence, or deletes or updates SQL data; the raw-to-core import and validation; install and upgrade handlers; `.github/workflows/`; `.gitignore`, `.env.example`, `LICENSE` | Read the whole diff and the pasted evidence, and run `/security-review`. A manifest, agent or action change also needs a deploy to the development environment and a try on the dev site. |
| **Medium** | `CLAUDE.md`, `REVIEW.md`, `README.md`, `docs/` (including the data dictionary), other `app/src/` code (UI Kit views, read-only resolvers, calculations shown to users), seed data, tests | Read the summary, the evidence and the review findings. UI changes need a screenshot from the dev site. |
| **Low** | Wording-only doc fixes (typos, links), comments, new tests that touch no code under test | Merge on green CI. |

`CLAUDE.md` and `REVIEW.md` are never below Medium. Deleting an engine test or loosening its
expected result is High.

## Summary

Start the summary with the risk tier, the file that set it and the count, for example
`High (app/manifest.yml) · 2 Important, 1 nit`, then the findings. If there are none, write
exactly `No issues found.` after the tier.
If the PR states a lower tier than the table gives, say so first, with the file that sets it.
