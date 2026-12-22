# Forge setup

The log of Qorren's Atlassian and Forge setup: what exists, how to set it up again, what was checked,
what went wrong and how it was fixed, and what is still to do. **No secrets here:** tokens and emails are
placeholders, and real values live only in environment variables outside the repo.

New to Atlassian? Three terms used throughout:

- **Forge** is Atlassian's platform for apps that run inside Jira and Confluence. Atlassian hosts the
  code, the database and the logs ("Runs on Atlassian"), so there is no server of our own.
- **A site** (for example `qorren-dev.atlassian.net`) is one Atlassian cloud account with its own Jira
  and Confluence. An app is *installed* on a site.
- **An environment** is one copy of the deployed app: `development`, `staging` or `production`. Each
  install uses one environment, and each environment has its own data.

## Current state (2026-11-15)

| Item | Value |
| --- | --- |
| Developer Space | **Qorren** (in the developer console). Pim is admin and billing admin |
| Development site | `qorren-dev.atlassian.net` (free cloud developer site with Jira and Confluence) |
| Demo site (Rovo), the main site from Phase 4 | `one-atlas-cfcv.atlassian.net`, from `forge site provision` on Nov 15 with Pim's go-ahead: enterprise Jira, Confluence and Rovo with sample data, free, expires Feb 13, 2027 (after judging ends Feb 3). Qorren's development environment is installed in its Jira and, since Nov 15, its Confluence. Phase 4 was tried here, and Pim chose it as the site to work on from now on, because the agent needs Rovo, which qorren-dev lacks (lesson 16). qorren-dev stays as a spare site for install and upgrade tests |
| App | `qorren`, registered with `forge create` on Nov 15 (blank template, files in `app/`). App ID is in `app/manifest.yml` |
| Manifest (Phase 1) | Jira required, Confluence optional; `jira:globalPage`, `jira:adminPage`, `sql`, a lifecycle `trigger`, a `consumer` on the `qorren-jobs` queue (900-second timeout), a spike `rovo:agent` with one `action`; scopes `storage:app` and, for the Teamwork Graph spike, `read:graph:user:atlassian`, `read:graph:issue:jira` and `read:graph:page:confluence`. Code in TypeScript, UI Kit only |
| Manifest (Phase 4, tasks 1 to 4) | Adds `jira:issuePanel` (`qorren-issue-panel`, its own `issue-panel-resolver` function), `jira:entityProperty` (`qorren-link` on issues, `recordId` and `kind` indexed), and six scopes: `read:jira-work`, `write:jira-work`, `manage:jira-configuration`, `read:space:confluence`, `read:page:confluence`, `write:page:confluence`, approved by Pim on Nov 15. All Jira and Confluence calls are made as the user. A scope change makes the next deploy a major version (4.0.0), so both installs need `forge install --upgrade` |
| Manifest (Phase 4, tasks 5 to 7) | Deployed to development (4.3.0 to 4.5.0, Nov 16). Replaces the spike agent with `qorren-agent` "Qorren planner" (prompt in the `agent-prompt` resource, `src/rovo/prompt/qorren-planner.txt`), ten `action` modules and their ten functions (`rovo-brief` to `rovo-save-summary`), and removes `rovo-get-setup-status`. No new scopes, so the deploy is a minor version and needs no `--upgrade`. `forge lint` passes |
| Forge terms | Accepted by `forge create --accept-terms` on Nov 15, with Pim's approval. They include agreeing to be billed for usage beyond the free allowance |
| Deployed | Development environment, version 4.16.0 (the clearer disruption screen, PR #22), deployed Nov 16 with Pim's go-ahead. Before that, 4.5.0 (Phase 4 tasks 5 to 7, PR #19), deployed Nov 16 with Pim's go-ahead; 4.3.0 and 4.4.0 were the first deploy and the registered graph query, 4.5.0 the fixes from trying it on the demo site. Before that 4.2.0 (Phase 4 tasks 1 to 4, PR #18), deployed Nov 15 with Pim's go-ahead. 4.0.0 was the major version for the six new scopes: both Jira installs were upgraded with `forge install --upgrade`, and Qorren was installed in Confluence on both sites. 4.2.0 is the Confluence detection fix (lesson 20), a minor version. Before that: 3.4.0 (Phase 3, PR #14), 3.2.0 (Phase 2, PR #13), 3.0.0 (the read:graph scopes). Staging and production: nothing yet |
| Runtime in the manifest | `nodejs24.x`, 256 MB, arm64 (from the template) |
| Forge CLI | 15.1.0 (the current release on Nov 15) |
| Node.js | 24 in the repo (`.nvmrc`, and `engines` in `app/package.json`), matching the `nodejs24.x` runtime; chosen by Pim on Nov 15. Pim's PC has 24.22.0. The cloud sessions still have 22.23.4, so `npm ci` there prints an `EBADENGINE` warning, which is harmless |
| CLI sign-in | `FORGE_EMAIL` and `FORGE_API_TOKEN` environment variables (a plain API token, not a scoped one) |
| CLI analytics | Turned off |
| Forge AI plugin | `forge-skills@atlassian-forge-skills`, enabled in `.claude/settings.json` |
| Design System MCP | `ads-mcp`, declared again in `.mcp.json` as an http server |
| Rovo MCP (live site access) | Not committed; added per machine by hand |
| Desktop | Repo cloned to `Documents\qorren` on Pim's Windows PC; Git 2.56.0 |
| Cost so far | $0 |

## Network access (cloud sessions)

The cloud environment's network policy must allow:

| Host | Why |
| --- | --- |
| `*.atlassian.com` | Forge CLI, developer console, Forge and Design System MCP servers, the dev site |
| `forge-templates-bifrost.prod-east.frontend.public.atl-paas.net` | `forge create` downloads templates from here; `*.atlassian.com` does not cover it |
| `forge-node-runtime.prod-east.frontend.public.atl-paas.net` | `forge deploy` downloads the Forge runtime wrapper from here while packaging |
| `one-atlas-cfcv.atlassian.net` | The demo site: checking Teamwork Graph queries against its schema (`*.atlassian.com` does not cover `*.atlassian.net`). Added Nov 15 with Pim's approval |
| `registry.npmjs.org` | Installing the Forge CLI and app dependencies |

## Set it up again

### 1. Atlassian account, site and Developer Space

1. Get a free developer site at [go.atlassian.com/cloud-dev](https://go.atlassian.com/cloud-dev). Use a
   separate site for development, never a production one.
2. In the [developer console](https://developer.atlassian.com/console), create a Developer Space named
   `Qorren`. You become its admin and billing admin. Apps belong to a Developer Space.

### 2. API token for the Forge CLI

1. At [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens),
   signed in as the account that owns the site, choose **Create API token** (the plain one, not "with
   scopes"). Name it `qorren-forge-cli` and give it an expiry after judging ends (Feb 3, 2027).
2. Copy it at once; Atlassian shows it only once.
3. Add two environment variables where the CLI runs (the cloud environment's settings, or your shell
   profile on a laptop). Never put them in the repo, a `.env` file that is committed, or a chat:

   ```
   FORGE_EMAIL=<your Atlassian account email>
   FORGE_API_TOKEN=<the token>
   ```

### 3. Node.js and the Forge CLI

```
nvm use                              # Node 24, from .nvmrc
npm install -g @forge/cli@15.1.0
forge settings set usage-analytics false   # before any non-interactive run, or the CLI stops to ask
forge whoami                         # shows the signed-in account
```

### 4. Forge AI plugin and MCP servers

The repo enables the plugin in `.claude/settings.json`. Claude Code asks once per machine to install it
and to approve the project's MCP servers; check with `/mcp`.

- **Cloud sessions:** the "First TEst" cloud environment's setup script installs the plugin,
  registers `ads-mcp` as an http server, installs Forge CLI 15.1.0 and turns off its usage analytics at
  the start of every new session. It runs for every repo on
  that environment and adds about 1,400 tokens to each session.
- **Desktop or laptop:** `/plugin install forge-skills@atlassian-forge-skills` if it is not offered.
- **Rovo MCP** (reads and writes the live dev site, needs a browser sign-in, so laptop only):
  `claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp`.

### 5. The app (already done; for a new app only)

```
forge create --template blank --developer-space-id <space id> --accept-terms -d app qorren
```

`--accept-terms` accepts the Atlassian Developer Terms on the account's behalf, so it needs Pim's yes.

### 6. Deploy and install (each needs Pim's go-ahead)

```
cd app
npm ci                               # the deploy bundles from node_modules
npm run check                        # lint, type check, unit tests, and the Related work diagram's build
forge lint
forge deploy -e development --non-interactive
forge install -e development --site qorren-dev.atlassian.net --product jira --non-interactive
```

In a cloud session, put `NODE_USE_ENV_PROXY=1` in front of `forge deploy` (lesson 15).

The Related work diagram is a Custom UI resource (`related-graph`, at `app/static/related-graph`) shown in a
UI Kit `Frame`. Its built files are committed and CI checks they match the source, so a deploy needs no
extra step; `npm run build:frame` rebuilds them after a change to `app/src/frame/related-graph`. The
resource added no scope or permission, so the deploy is a minor version and sites need no upgrade.

The first install asks the installing admin to allow the `storage:app` scope and creates the Forge SQL
database. The migration took 34 seconds on the first install (Verified, below); Jira > Apps > Qorren
shows "Setting up" until it finishes.

Confluence is then connected to the same installation from the site (Jira is the required product,
Confluence optional; see [architecture.md](architecture.md)).

**Phase 4 upgrade (version 4.0.0, each step with Pim's go-ahead).** The new scopes make it a major
version, so:

```
NODE_USE_ENV_PROXY=1 forge deploy -e development --non-interactive --approve MAJOR_VERSION_RULE
forge install --upgrade -e development --site qorren-dev.atlassian.net --product jira --non-interactive
forge install --upgrade -e development --site one-atlas-cfcv.atlassian.net --product jira --non-interactive
forge install -e development --site qorren-dev.atlassian.net --product confluence --non-interactive
forge install -e development --site one-atlas-cfcv.atlassian.net --product confluence --non-interactive
```

Until a site is upgraded it keeps running 3.x. Then, on the main site (one-atlas-cfcv): Qorren admin > **Jira project**
(check, then create the QRN project and its issue types), Qorren admin > **Confluence** (choose a space,
link the Safety Stock Policy and Changeover Matrix pages), and add the **Qorren** panel to an issue from
its Apps button. The first Jira or Confluence call by each user may show the platform's "Allow access"
prompt; that is the user's consent for calls made as them.

### 7. Production and the judges' link (Phase 5)

1. `forge deploy -e production`, then install on a second, clean site and run the setup instructions.
2. Developer console > the app > **Distribution** > **Sharing**: turn on sharing to get the installation
   link. Whoever installs from it must be a site admin.

## Verified

| Date | Check | Result |
| --- | --- | --- |
| 2026-11-15 | `forge whoami` in a cloud session | Signed in to the Qorren account |
| 2026-11-15 | `forge create` (blank template) | App registered; scaffold merged in PR #2 |
| 2026-11-15 | `forge lint` on the scaffold | One expected error: the blank template has no product module yet |
| 2026-11-15 | Forge MCP `list-ui-kit-components` from the desktop | 106 components returned |
| 2026-11-15 | Design System MCP `ads_search_icons` | Answered |
| 2026-11-15 | Cloud session: 7 Forge skills and the `forge` MCP server | Connected |
| 2026-11-15 | `forge lint` on the Phase 1 manifest | No issues found |
| 2026-11-15 | The 58 migrations through the real `migrationRunner` code against a local TiDB v8.5 (Docker), with a stand-in for the Forge SQL client | 58 tables created with 60 DDL requests (58 plus 2 of `migrationRunner`'s own); a second run applied nothing with 2 requests; running every statement again directly also succeeded |
| 2026-11-15 | `INSERT ... ON DUPLICATE KEY UPDATE` on the same local TiDB | Works on TiDB. Whether the Forge SQL query policy allows it is still the Phase 1 spike, which needs a deploy |
| 2026-11-15 | `forge deploy -e development` (CLI 15.1.0) | Deployed as version 2.0.0 (a major version: the scopes changed since the scaffold) |
| 2026-11-15 | `forge install -e development --site qorren-dev.atlassian.net --product jira` | Installed with the `storage:app` scope; the CLI listed the global page and admin page links |
| 2026-11-15 | The platform-check spike against a local TiDB v8.5 with all 58 tables (`runPlatformCheck` with a `mysql2` client, 2-second hold) | Every step ok: the upsert updated the existing row; 30 orders written, read and planned; 150 operations written in 3 multi-row inserts; the run took 38 ms of SQL locally; 183 test rows deleted, 0 left. On Forge it still needs a deploy |
| 2026-11-15 | Spike: migration time on Forge (`forge logs -e development`) | The installed trigger queued the job at 07:51:59Z; the consumer started at 07:52:01 and logged "finished on attempt 1: 58 applied by this run" at 07:52:34. **34 seconds** for all 58 tables, with no DDL rate-limit retries |
| 2026-11-15 | Jira > Apps > Qorren on qorren-dev, opened by Pim | The global page shows the "No plant data yet" empty state, so setup reported done. Jira prints the module title above the page, so the pages no longer add their own heading (redeployed as 2.1.0, a minor version: no reinstall) |
| 2026-11-15 | Rovo on qorren-dev, checked by Pim in admin.atlassian.com > AI and Rovo | The organisation has Rovo (Overview: 0 credits used). Access: "Rovo features are available for all apps", with an empty blocklist. Jira's top bar showed no Chat button at the time; the Rovo spike checks from inside the app with `rovo.isEnabled()` |
| 2026-11-15 | `forge deploy -e development` of PR #10 (spikes) | Version 2.2.0, a minor version (no new scopes), so no reinstall |
| 2026-11-15 | Spike: platform check on qorren-dev (admin page > Run platform checks, `forge logs -e development`) | All 8 steps ok. **`INSERT ... ON DUPLICATE KEY UPDATE` is allowed** by the query policy (119 ms). An engine-sized run's SQL took **519 ms**: 30 orders written (39 ms), read and planned (81 ms), 150 operations written in multi-row inserts of 50 with a scenario and a KPI (359 ms), read back by index (40 ms). The consumer then stayed busy for 180 s with 12 SQL calls, the last 181 s into the job. 183 test rows deleted |
| 2026-11-15 | `rovo.isEnabled()` on the Qorren admin page | **false**, although admin shows Rovo for the organisation with no app blocked. To be resolved with Pim before the agent can be tried |
| 2026-11-15 | `forge site provision`, then `forge install -e development --site one-atlas-cfcv.atlassian.net --product jira` | Demo site active (expires 2027-02-13). Second fresh install: the installed trigger queued the migration at 08:29:19Z and it finished at 08:29:43 on attempt 1, 58 applied (**23 seconds**) |
| 2026-11-15 | Spike: Rovo agent on the demo site, tried by Pim (Ask Rovo > Qorren (spike) > "Is Qorren set up on this site?") | The admin page shows "Rovo on this site: on". The agent called the action (`[qorren-rovo] Action get-qorren-setup-status called` at 08:33:44Z) and answered that all 58 tables are ready and no plant data is loaded. Rovo also suggested follow-up questions |
| 2026-11-15 | Teamwork Graph from a cloud session against the demo site, with the Forge CLI's API token | The schema (`/gateway/api/graphql/twg/schema`) is readable, and the spike's `atlassianUserWorkQuery` query passes validation (a misspelt field is rejected). The data itself can't be read this way: the gateway treats the API token as unauthenticated for graph data, and the persisted-query registration endpoint answers 401 (lesson 17) |
| 2026-11-15 | `forge deploy -e development --approve MAJOR_VERSION_RULE` of PR #11, then `forge install --upgrade -e development --site <site> --product jira` on the demo site and qorren-dev | Version 3.0.0. The deploy refuses a major version until `--approve MAJOR_VERSION_RULE` is passed. Both upgrades completed from the CLI; each printed that the app's scopes span several products and suggested `forge install -p Confluence` on the same site |
| 2026-11-15 | A second migration run on Forge: the `avi:forge:upgraded:app` events from those upgrades | Both sites: the trigger queued the migration, and the consumer logged "finished on attempt 1: **0 applied** by this run" in under a second (08:49:05 to 08:49:06Z, and 08:49:16 to 08:49:17Z). A second run changes nothing |
| 2026-11-15 | Spike: Teamwork Graph on the demo site, run by Pim (Qorren admin > Run Teamwork Graph check, version 3.1.0) | `echo` answered (324 ms). The curated `atlassianUserWorkQuery`, read as Pim through `requestTeamworkGraph`, returned 4 pages of 25 in 9.8 s: 4 Jira work items, 10 Confluence pages, 48 Atlassian projects and 34 goals. It included a test issue (DESIGN-8) and a test page created through the REST API a few minutes earlier, so new items reach the graph within minutes. Confluence pages came back although Qorren is installed only in Jira. The same issue can appear more than once (one row per relationship, such as created and viewed), so callers must de-duplicate. Before Pim had created anything, the first page was 25 projects and nothing else |
| 2026-11-15 | `forge lint`, then `NODE_USE_ENV_PROXY=1 forge deploy -e development --non-interactive` of PR #13 (Phase 2) | No lint issues. Version 3.2.0, a minor version; `forge install list` showed both installs up to date with no reinstall |
| 2026-11-15 | Phase 2 on qorren-dev, tried by Pim: the Qorren page, then Qorren admin > **Load sample plant**, then the Qorren page again | Before loading, the page showed "No plant data yet". The job was queued at 11:17:51Z, started at 11:17:52 and finished at 11:17:58 (**about 6 seconds**): all 18 files `IMPORTED`, every row accepted (1/1 plant to 5/5 downtime; 30 orders, 91 order operations). The page then listed the Sample Pump Plant with 30 production orders, 30 items, 10 machines in 5 work centers and 15 purchase order lines, open orders first by due date and priority, and the parent order each feeds |
| 2026-11-15 | Phase 3 scenario runs against a local TiDB v8.5 (`QORREN_TIDB_URL=... npm test`, `app/test/integration/planning.test.ts`): the sample plant loaded through the real import, the worked example's delay recorded and computed by the job code | 10 tests pass. The SQL-read plant gives the same KPIs as the CSV files for every strategy. A run killed after 60 statements shows nothing; the retry gives 5 completed runs with 91 operations and 8 KPIs each; a re-delivered event computes nothing. B ranks first. The index migrations v059 to v065 run twice without error. On Forge it still needs a deploy |
| 2026-11-15 | `NODE_USE_ENV_PROXY=1 forge deploy -e development --non-interactive` of PR #14 (Phase 3), with Pim's go-ahead | `forge lint` no issues. Version 3.3.0, a minor version; `forge install list` showed both installs up to date. Opening the Qorren page queued the migration (12:31:08Z), which finished on attempt 1 with **7 applied** (the indexes v059 to v065) in under 5 seconds |
| 2026-11-15 | Phase 3 on qorren-dev, tried by Pim: Disruptions > Record a disruption, POL-3001 1,080 minutes late | The engine run for the 5 scenarios took **5.5 seconds** (`Engine run finished: 5 scenario(s) computed in 5481 ms`), far inside the consumer's 900 s. The page showed Computing, then the disrupted plan infeasible (1 error, 1 warning), **B ranked first** and recommended, C, A and D below, and MO-1002 at high risk. A what-if from "Try a change" computed in 1.8 seconds |
| 2026-11-15 | `NODE_USE_ENV_PROXY=1 forge deploy -e development --non-interactive --approve MAJOR_VERSION_RULE` of PR #18, then `forge install --upgrade` (Jira) on qorren-dev and the demo site, and `forge install --product confluence` on both, with Pim's go-ahead | Version 4.0.0. The upgrade events queued the migration on both sites; each finished on attempt 1 (v069 and any earlier ones a site was missing), and the Confluence install found nothing left to apply. `forge install list` shows each site's installation connected to Jira and Confluence |
| 2026-11-16 | `NODE_USE_ENV_PROXY=1 forge deploy -e development --non-interactive` of PR #19 (Phase 4 tasks 5 to 7), with Pim's go-ahead | `forge lint` no issues. Versions 4.3.0, 4.4.0 and 4.5.0, all minor (no new scopes), so no reinstall |
| 2026-11-16 | Phase 4 tasks 5 to 7 on the demo site (4.4.0), tried by Pim: a second POL-3001 delay of 1,080 minutes recorded, then "Ask Rovo" on it | **Task 7:** "Similar past decisions" listed the decided POL-3001 disruption first ("Closest match", "Same purchase order line (POL-3001)") with B, its figures then, "No reason given (the recommendation was approved)", and QRN-2 and QRN-3 open, "so the outcome isn't known yet". **Task 6:** "Related work" said the disruption has no Jira issue yet. **Task 5:** "Ask Rovo" opened the agent with the disruption; it answered from the actions only, with a citation after each figure: MO-1002 short 7 EA of HSG-200, the disrupted plan infeasible, B (rank 1, nothing late, 8 operations moved), C (rank 2) and A (rank 3, 120 minutes late, safety stock breach 2), the earlier POL-3001 decision, and "open the disruption in Qorren" to approve. "What if we move MO-1001 to the second assembly machine?" became `move MO-1001 to ASM-02`; the validator found it feasible but worse: 2 late orders (MO-1014 2,235 and MO-1018 2,545 minutes), 4,780 minutes of lateness, 57 operations moved. The same what-if on the sample plant against a local TiDB gives the same figures. Rovo asked Pim to confirm `test-what-if` and `save-investigation-summary` before running them (lesson 22). On the decided POL-3001 disruption, "Related work" showed the "From Teamwork Graph" label with QRN-1, QRN-2, QRN-3 and the decision record, and "Teamwork Graph has nothing else linked to these issues yet": the persisted query ran as Pim and found only links Qorren already keeps. Rovo's agent picker lists "Qorren planner"; a chat started before the rename keeps "Qorren (spike)" in its header. Asked "POL-3002 is 6 hours late. What does it break?", the agent found no disruption recorded, called `propose-disruption` and gave a "Record Disruption" link; it opened the Qorren page on the Disruptions tab with "Filled in from a link", Sample Pump Plant, "A delivery is late", POL-3002 (HSG-300, 80 EA from SUP-CAST) and 360 minutes, nothing saved until the planner records it, so `qorrenDraft` survives in the page link. Fixed in 4.5.0: quantities came through as stored (`7.0000`), the summary was saved inside backticks, the agent repeated its first answer before the what-if, and the "Closest match" label was cut off |
| 2026-11-16 | `NODE_USE_ENV_PROXY=1 forge deploy -e development --non-interactive` of Phase 4 tasks 8 to 10, with Pim's go-ahead, and the fixes found while running the test set | `forge lint` no issues. Minor versions up to 4.12.0 (no new scopes), so no reinstall |
| 2026-11-16 | Task 8 on the demo site, by Pim | "The agent's work" on the POL-3001 disruption: "Every number checked (15)" and 6 steps, the same calls the agent made in the chat. A what-if's changes first showed as raw JSON in "Asked with"; now in words ("start MO-1002 op 10 not before 2026-12-09 12:00") |
| 2026-11-16 | Task 9: the agent test set's baseline run on the demo site, from the admin page, by Pim | **16 of 18 (89%)**, 23 action calls (1.3 per question). Fails: Q05, the what-if card was cancelled so no what-if ran; Q16, the agent gave example figures ("18 hours" or "2 days") no action returned. Scoring bugs found and fixed on the way, then re-scored with the same answers: "a priority of 1" (Q03), and a run ID shortened to digits ("run 2513...", Q07 to Q09) read as a figure. Q07 was asked again after the Run 2 prompt was deployed, so its 2 calls are the new prompt's (the first answer used 3) |
| 2026-11-16 | Task 10: Run 2 after the prompt changes (save notes only when asked, no example figures, a what-if without the brief first, and which card to confirm shown per question) | **17 of 18 (94%)**, 22 action calls (1.2 per question): Q05 now passes; Q17 took 1 call instead of 2. The one failure, Q16, again gave "18 hours" or "2 days": the agent copied them from `propose-disruption`'s `delay` input description, which now gives no example figures (4.12.0). Re-asked, it offered another ("it is 12 hours late"), so the prompt and the no-disruption reply now say to ask how late without a sample figure (4.13.0); re-asked again, it answered "How late is the delivery?" and passed, so Run 2 ends at 18 of 18 with that one question asked after the fix |
| 2026-11-16 | `forge lint`, then `NODE_USE_ENV_PROXY=1 forge deploy -e development --non-interactive` of PR #22 (the disruption screen in tabs, "Original plan" and "Option A" to "D", tooltips on the basis), with Pim's go-ahead | `forge lint` no issues. Version 4.16.0, a minor version (no manifest change); `forge install list` shows both installs up to date |
| 2026-11-15 | Phase 4 tasks 1 to 4 on the demo site, tried by Pim | **Task 1:** Qorren admin > Jira project created QRN with the five issue types; checking again listed everything as "Already there". **Task 2:** approving B on the POL-3001 disruption, then confirming its two actions, created QRN-1 (Material Shortage, for the disruption), QRN-2 "Confirm the new arrival of POL-3001 (HSG-200) with SUP-CAST" and QRN-3 "Resequence ASM-01: 8 operations change order", each assigned to Pim, due Dec 8 and related to QRN-1. **Task 3:** the Qorren panel on QRN-2 showed the disruption, the action, the approval and B's figures; on DESIGN-8 it showed "Not linked to Qorren". **Task 4:** after the fix in 4.2.0, the admin page found Confluence; the Qorren space was chosen, Safety Stock Policy linked to 15 items and Changeover Matrix to WC-MACH; "Write a decision record in Confluence" published the page with the disruption, the decision, the options and their figures |
| 2026-11-20 | Teamwork Graph queries in TWG Labs on the demo site, run by Pim one at a time | Work: `jira_work_item_links_jira_work_item` from QRN-1 (QRN-2 and QRN-3) and into it (0 results, nobody had linked an issue to it); `atlassian_user_assigned_jira_work_item` into QRN-1 (Pim); `atlassian_user_contributed_to_confluence_page` into the Safety Stock Policy page (Pim). Fail with "There was an issue running this query": any query on `content_entity_links_entity`, in either direction, even from a fresh page with a smart link to QRN-1; and several relationship types in one undirected pattern. `jira_work_item_links_jira_work_item_remote_link` from QRN-1 runs but returns 0 results, both with the page's mention shown under the issue's "Confluence content" and 7 minutes after the Safety Stock Policy page was added there with its **+**, so Confluence page links don't reach the graph on this site from either side. Registered as `qorren-linked-in`, `qorren-assignee` and `qorren-policy-contributors` (keys in `QUERY_KEYS`, `app/src/graph/related.ts`) |
| 2026-11-20 | Deployed 4.59.0 to development (Pim's go-ahead) and opened Related work on a disruption | The diagram showed the graph's links, but not the owner box above the disruption or the writer box above the policy. The server sent both; the Frame's message check (`parseGraph`) dropped any box on row -1. Fixed to allow row -1, with the round-trip test now covering people. Deployed as 4.60.0: on POL-3001, Ephraim Cabanlit now shows above QRN-1 (Assignee) and above the Safety stock policy (Maintained by), both as solid Teamwork Graph lines (Pim, after a refresh) |
| 2026-11-30 | `forge lint`, then `NODE_USE_ENV_PROXY=1 forge deploy -e development --non-interactive` of PR #47 (breakdown procedure pages), with Pim's go-ahead; then Pim opened Qorren on one-atlas-cfcv, wrote the "Pump assembly breakdown procedure" page in the Qorren space and linked it to WC-ASM on the admin page | `forge lint` no issues. Version 4.61.0, a minor version; `forge install list` shows both installs up to date. Opening the Qorren page queued the migration (01:21:47Z), which finished on attempt 1 with **2 applied** (v073 and v074) in about 2 seconds. Related work on the ASM-02 breakdown (Dec 9, 10:00 to 18:00) then showed a "Breakdown procedure" box above ASM-02 ("Governed by"), with its writer above it ("Maintained by", from Teamwork Graph) |
| 2026-12-14 | `npm run check` and `forge lint` on main (78fac04, the same app code as 4.61.0), then `NODE_USE_ENV_PROXY=1 forge deploy -e production --non-interactive`, `forge install -e production` on qorren-dev (Jira, then Confluence), the judges' steps in the browser, and Developer console > Distribution > **Sharing with anyone**, with Pim's go-ahead | 818 tests passed, `forge lint` no issues. Production **2.0.0**. `forge site provision` only lists one-atlas-cfcv (one demo site per developer), so qorren-dev was the clean site: production installs beside its development install. The Qorren page showed "Setting up Qorren" with a progress bar and the migration finished in about 40 seconds; the sample plant loaded (18 files, every row accepted); Create a Qorren project made QRN and its five work types; the Qorren space was chosen. ASM-02 down Dec 9, 10:00 to 18:00: 5 affected orders, the original plan 7 errors and 1 warning, Move to other machines ranked first of 4 (1 late order, 35 minutes). Approving it created QRN-1 to QRN-7 and the decision record page; Related work read Teamwork Graph on production ("From Teamwork Graph"). Sharing needs a company, a support contact and a privacy policy URL: Independent developer, the repo's issues, and `PRIVACY.md`; personal data declared No (account IDs only, in Forge storage). The installation link offers Jira, with Confluence as an optional connection |
| 2026-12-22 | Fresh-install test of production 2.0.0 from the judges' installation link, on a Jira site that had never had Qorren (Jira free plan, no Confluence, Rovo off), with Pim's go-ahead: the judges' steps in the browser, then `forge uninstall` and the QRN project moved to trash | Setup applied 74 migrations in about 35 seconds; the sample plant loaded (18 files, none rejected); QRN and its five work types were created. ASM-02 down Dec 9, 10:00 to 18:00: 5 affected orders, 7 errors on the original plan, Move to other machines first of 4. Approving it created QRN-1 to QRN-7, the panel opened on QRN-1, and a second breakdown on Dec 10 listed the first decision as the closest match. No errors in the logs. The decision record and the agent weren't tested there. Two what-ifs: moving MO-1009 to ASM-01 worked; moving MO-1003 gave "could not be applied", as designed, because it had started at 08:37, before the breakdown. One fault: in a 1280px window with the side menu open, Final approval's columns overlapped |
| 2026-12-22 | PR #53 (Final approval's options keep an 800px minimum width and scroll sideways), then `NODE_USE_ENV_PROXY=1 forge deploy --non-interactive` to development, and to production after merging, with Pim's go-ahead | `forge lint` no issues. Development 4.62.0: every name and figure readable in the same 1280px window. Production **2.1.0**, a minor version (no manifest change), so installs update without approval; on qorren-dev the production pages opened as before |

## Phase 1 spikes (answered)

Each answer is in the Verified table above with the command or code used. The platform check (an upsert,
a 30-order run's reads and writes, and a consumer kept busy for three minutes) was removed after Phase 3,
once the real engine run was measured on qorren-dev (5.5 seconds for a set of five scenarios). Two pieces
stay on the admin page: **Rovo on this site** (`rovo.isEnabled()`), and **Run Teamwork Graph check**, which
runs in the browser as the signed-in admin (Teamwork Graph calls only run as a user): an `echo`, then the
curated `atlassianUserWorkQuery` for that admin's recent work, logged as `[qorren-twg]`. Curated queries
need no registration; new apps can't send raw Cypher, and a persisted query can only be registered from a
browser (lesson 17). Phase 4 removed both: the spike agent became the Qorren planner, and the admin page's
Teamwork Graph check gave way to "Related work" on the disruption screen (`app/src/graph/related.ts`).
**Rovo on this site** stays.

| Question | Why it matters |
| --- | --- |
| Does the Forge SQL query policy allow `INSERT ... ON DUPLICATE KEY UPDATE`? **Answered: yes** (Verified) | Raw-to-core upserts; otherwise `SELECT` then `INSERT` or `UPDATE` |
| How long does `migrationRunner` take for all 58 tables on a fresh install? **Answered: 34 seconds** (Verified) | The "Setting up" state, and the judge's first impression |
| How long does a 30-order engine run take in a consumer, with its SQL reads and writes? **Answered: about half a second of SQL; a consumer ran 3 minutes with SQL throughout** (Verified). One job is enough | Whether one job is enough or each strategy needs its own |
| Is Rovo activated on qorren-dev, and does a minimal agent with one action answer? **Answered**: not on qorren-dev (lesson 16); on the demo site it is, and the agent called its action and answered (Verified) | The Best Agents prize and the demo |
| From a Jira install, what does the Teamwork Graph API return for an issue and a page, and does it need an org admin step? **Answered**: from the Jira-only install, the admin's own Jira work items and Confluence pages come back with their key, summary and title, with no Confluence install; the three `read:graph` scopes are approved at install or upgrade by an org admin (Verified). Each page of 25 took about 2.5 s | The Teamwork Graph prize, and the setup instructions |

## Lessons learned

| # | Symptom | Cause | Fix |
| --- | --- | --- | --- |
| 1 | A cloud session could not find the repo's files | Cloud sessions start in the folder above the repos | `cd` into `qorren` first; use absolute paths |
| 2 | `ads-mcp` never appeared in Claude Code | The plugin (v0.1.0) declares it without `"type": "http"`, so Claude Code skips it | Declared again in `.mcp.json` (PR #5) and in the cloud setup script |
| 3 | The first `forge create` failed on the network | A proxy setting in the cloud session | Fixed in the scaffold session before the second run. If it happens again, check the session's proxy notes before changing anything else |
| 4 | `forge create` refused the repo root | It only scaffolds into a new, empty directory | `-d app`: the app lives in `app/` |
| 5 | The CLI stopped to ask a question in a non-interactive run | The usage analytics prompt appears on first use | `forge settings set usage-analytics false` first |
| 6 | A network policy change did not help the running session | Network settings reach new sessions only | Start a new session after changing them |
| 7 | Template download blocked | The template host is not under `*.atlassian.com` | Allowed `forge-templates-bifrost.prod-east.frontend.public.atl-paas.net` |
| 8 | On the desktop app, `/mcp` opened a connectors page instead of a list | The desktop app handles `/mcp` differently from the terminal | Check servers from the connectors page |
| 9 | Forge MCP tools seemed missing at the start of a session | MCP servers connect a little after the session starts, and their tools are loaded on demand | Look them up with ToolSearch before concluding they are absent |
| 10 | `forge` not found in a new cloud session (Nov 15) | The setup script installs the plugin, not the CLI | The setup script runs `npm install -g @forge/cli@15.1.0` (added Nov 15) |
| 11 | `forge lint` failed with "Not logged in" without the token variables | Lint needs a signed-in CLI | CI does not run `forge lint` (it has no secrets, by design); run it locally after every manifest change |
| 12 | Polling `migrationRunner.list()` from a screen would slow the first install | `list()` goes through the DDL API, which shares the 25-a-minute allowance with the migration itself | Screens count tables with `SHOW TABLES` (allowed by the query policy); completion comes from the setup record in KVS |
| 13 | A table added in a minor version would never be created | `avi:forge:upgraded:app` is only sent for major versions | Setup is complete only when the last migration of the running version has run; otherwise the screens queue the migration (see architecture.md, Schema migrations) |
| 14 | `forge deploy` failed: "TypeScript emitted no output for src/index.ts" | Forge bundles with `ts-loader`, which obeys `noEmit` in `tsconfig.json` | Keep `noEmit` out of `tsconfig.json`; the `typecheck` script passes `--noEmit` itself |
| 15 | `forge deploy` failed in a cloud session: `getaddrinfo ENOTFOUND forge-node-runtime.prod-east...` | The packager fetches the runtime wrapper with Node's plain `https` module, which ignores the session proxy, and the host was not on the allowlist | Allowed the host (Network access, above) and ran the deploy with `NODE_USE_ENV_PROXY=1` (Node 22.21 or later) so Node uses the proxy |
| 16 | `rovo.isEnabled()` false on qorren-dev, and no "Ask Rovo" button in Jira, although admin > AI and Rovo shows the organisation with no app blocked | The free developer site doesn't have Rovo switched on for its Jira | `forge site provision` gives a free demo development site (enterprise Jira, Confluence and Rovo, sample data, 90 days, one per developer); install with `forge install --demo-site`. Pim chose the demo site: `one-atlas-cfcv.atlassian.net`, where Rovo is on |
| 17 | Registering a persisted Teamwork Graph query with `POST /gateway/api/twg/cypher-queries` and the API token failed: 401, `x-failure-category: FAILURE_CLIENT_AUTH_MISMATCH` | The endpoint takes a browser session of an app contributor, not an API token; graph reads over basic auth are also refused ("UNAUTHENTICATED is not allowed in service graph_store") | Use curated queries where they fit (no registration). A persisted query is registered by Pim, signed in, in TWG Labs (`https://teamwork-graph.atlassian.com/query-builder`), and its `queryKey` goes in the code |
| 18 | `forge lint` failed in a new cloud session: "Prompts can not be meaningfully rendered in non-TTY environments" | The CLI asks once whether to share usage analytics | Run `forge settings set usage-analytics false` once per machine before other commands |
| 19 | Unit tests of resolvers that call `permissions.hasScope` or `getAppContext` threw "Forge runtime not found" | Both read the Forge runtime, which Vitest doesn't have | `hasScopes` and `confluenceInstalled` in `app/src/atlassian/client.ts` treat a missing runtime as granted and not installed; tests mock them where it matters |
| 20 | Qorren admin said "Confluence is not connected" on a site where `forge install list` showed Confluence | `getAppContext().installation.contexts` arrive as plain objects on Forge, not the `ContextAri` objects with `toString()` the type describes, so matching on `String(context)` never found Confluence | `isConfluenceContext` in `app/src/atlassian/client.ts` reads `resourceOwner` or an ARI inside the object (version 4.2.0), and logs the contexts' shape once when it finds none |
| 21 | `forge lint` refused the new actions: "must NOT have more than 255 characters", "must NOT have more than 10 properties", and "The function key exceeds 23 characters" | An `action`'s and an agent's `description` are capped at 255 characters, an action takes at most 10 inputs, and function keys at most 23 characters (conversation starters: 85). The CLI's schema is in `@forge/manifest/out/schema/manifest-schema.json` | Short action descriptions (detail in the input descriptions and the prompt resource), `propose-disruption` infers the type instead of taking it, and short function keys such as `rovo-brief` |
| 22 | Rovo showed a "Please review" card with Confirm selected before `test-what-if` and `save-investigation-summary` ran | Rovo asks the user before any action whose `actionVerb` is not `GET`; those two are `TRIGGER` and `CREATE` because they write Qorren rows (never Jira or Confluence) | Kept: the planner sees and confirms each write before it happens |
| 23 | The build plan asked for the agent test set to run on qorren-dev, and for it to run "automatically" | qorren-dev has no Rovo (lesson 16), and Forge has no API to put a question to a Rovo agent from code: `rovo.open` only opens the chat with a prompt | The test set runs on the demo site, from the admin page: "Ask in Rovo" records the time and opens the chat with the question, the admin pastes the answer back, and Qorren scores it with the agent's logged calls since that time |
| 24 | Every TWG Labs query on `content_entity_links_entity` failed with "There was an issue running this query, please reach out to Atlassian Support", in both directions and from a fresh page with a smart link, while the same query shape on Jira issue links and on people worked | Not known: the relationship is documented as canonical, and the same syntax works for other relationships. An error (not 0 results) means the query can't run, not that the link is missing | Test each relationship alone in Labs before building on it. Confluence reaches the diagram through the people who write the policy pages (`atlassian_user_contributed_to_confluence_page`) instead of page links |

## Observed cost

| Period | Forge usage | Cost |
| --- | --- | --- |
| Nov 15, 2026 | Nothing deployed | $0 |

Checked in the developer console at the end of each phase from Phase 2 on.

## Follow-ups

- [x] Node.js 22 in `.nvmrc` against `nodejs24.x` in the manifest: Pim chose 24 everywhere (Nov 15), so only
      `.nvmrc`, `engines` and `@types/node` changed; the manifest stays as it is
- [x] Add the Forge CLI install to the cloud setup script (lesson 10): added Nov 15, with Pim's approval
- [x] Phase 2 on qorren-dev (Pim's go-ahead, Nov 15): deployed as 3.2.0, sample plant loaded from the admin
      page in about 6 seconds, the Qorren page shows its 30 orders (Verified)
- [x] Indexes for lookups that scan as data grows: `system_data_quality_issue` by `import_batch_id`, raw BOM
      and routing headers by `source_record_id` (migrations v066 to v068, after Phase 3)
- [x] The integration tests (`app/test/integration/`) run in CI too, in the "App integration (TiDB)" job with TiDB as a
      service container
- [x] Phase 3 on qorren-dev (Pim's go-ahead, Nov 15): the 5-scenario run took 5.5 seconds, and Pim did the worked
      example by hand, ending with B ranked first (Verified)
- [x] Remove the `app/src/spikes/` platform check (after Phase 3). The Teamwork Graph check stays until Phase 4
- [x] Rovo: not on qorren-dev; the demo site has it (lesson 16)
- [x] Run the Phase 1 spikes above
- [x] First deploy and install on qorren-dev (needs Pim's go-ahead)
- [ ] Delete the two test items on the demo site (DESIGN-8 and the Marketing page "Qorren test: Teamwork Graph check") once they are no longer useful
- [x] Register the persisted Cypher query for related work in TWG Labs (Pim, Nov 16; lesson 17): `qorren-related-work`,
      key in `RELATED_WORK_QUERY_KEY` (`app/src/graph/related.ts`). It returned QRN-2 and QRN-3 for QRN-1 in Labs
- [x] Links in either direction through the graph: one relationship and one direction per query (Nov 20,
      Verified): `qorren-linked-in`, with `qorren-assignee` and `qorren-policy-contributors` for people
- [ ] Linked Confluence pages through the graph: every query on `content_entity_links_entity` errors in TWG Labs
      on the demo site, and the issue's remote links return none (Nov 20, Verified); ask on the developer
      community, run the remote link query once more later, and delete the "TWG link test" page
- [x] Phase 4 tasks 5 to 7 on the demo site (Nov 16, Verified): similar decisions, related work with and without a
      Jira issue (the graph read as the user), both Done-when questions in Rovo chat, with `asUser()` inside Rovo actions
- [ ] Still to see on the site: an infeasible agent what-if (the 3-try stop is covered by tests only)
- [x] Phase 4 tasks 8 to 10 on the demo site (Nov 16, Verified): the agent's checked summary and steps, and the
      test set's two runs, 16 of 18 then 17 of 18 with fewer calls (results in PR #20)
- [x] Phase 4 tasks 1 to 4 tried on the demo site (Nov 15, Verified): Jira setup twice, B approved and its two actions
      created and linked, the panel on a linked and an unlinked issue, policy links and the decision record page
- [ ] The decision record's options table has 11 columns, so Confluence squeezes the headers; fewer columns or a
      transposed table before the video
- [ ] Phase 4.1 on the demo site (needs Pim's go-ahead to deploy): the Related work diagram for POL-3001 and
      ASM-02 in light and dark themes, every box's click, and that the Frame sizes itself again when the
      Related work section is left and opened again
- [x] Breakdown procedure pages (PR #47): deployed as 4.61.0 on Nov 30 with Pim's go-ahead, linked to WC-ASM on
      one-atlas-cfcv and shown above ASM-02 in Related work with its writer (Verified)
- [x] A second, clean site for the fresh-install test: qorren-dev, with production installed beside development (Dec 14;
      `forge site provision` allows one demo site per developer)
- [x] Production deploy and the sharing link: 2.0.0 on Dec 14 with Pim's go-ahead, shared with anyone; 2.1.0 on Dec 22 (Verified)
- [x] CI workflow for lint, type check and tests (never deploys): `.github/workflows/ci.yml`
- [x] Billing checked (Nov 15): Forge usage for November is $0, forecast $0. No payment method is on file, which
      the Forge billing docs allow while usage stays inside the free allowance. Above it, a missing method means 14
      days' notice, then every app in the space is blocked. Recheck the usage page before judging starts
- [ ] The API token expires after Feb 3, 2027; revoke it once judging ends
