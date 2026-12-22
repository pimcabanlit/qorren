# Requirements map

Every Codegeist 2026 rule, judging criterion and bonus prize that applies to Qorren, against what is
built. **Update a row when its status changes**, in the same PR as the change.

Source: the Codegeist 2026 Official Rules at
[codegeist2026.devpost.com](https://codegeist2026.devpost.com/rules), read on 2026-11-15. The rules are
the authority; this is a working summary.

| Status | Meaning |
| --- | --- |
| **Not started** | Planned, no work yet |
| **In progress** | Work started, not yet shown working on the dev site |
| **Implemented** | Works on the dev site (or, for submission items, done) |
| **Not planned** | Deliberately out of scope |

## Key dates (Pacific Time)

| Milestone | Date |
| --- | --- |
| Submissions open | Tue Oct 27, 2026, 9:00 AM |
| **Submission deadline** | **Tue Dec 22, 2026, 12:00 PM** (Wed Dec 23, 4:00 AM Manila). Target: Mon Dec 21 |
| Judging | Tue Jan 5, 1:00 PM, to Wed Feb 3, 2027, 5:00 PM |
| **Submitted** | Mon Dec 14, 2026, about 2:30 PM Manila (Sun Dec 13, 10:30 PM Pacific); editable until the deadline |
| Winners announced | On or around Mon Feb 15, 2027 |

## Project requirements

| Requirement | Status | How Qorren meets it | Phase |
| --- | --- | --- | --- |
| Built on Atlassian Forge | Implemented | Forge app `qorren`, registered and scaffolded in `app/` on Nov 15; the Phase 1 manifest (global page, admin page, Forge SQL, lifecycle trigger, queue consumer) passes `forge lint`, was deployed to development and installed on qorren-dev on Nov 15, and the install created all 58 tables ([forge-setup.md](forge-setup.md), Verified) | 1 |
| Integrates with at least one Atlassian product or capability | Implemented | Jira (required product, with a global page and an admin page; Phase 4 built the project setup, the disruption and action issues created after the planner confirms, and a `jira:issuePanel`), Confluence (optional, declared in `app.compatibility`; Phase 4 built decision record pages and policy page links), Rovo agent and actions, Teamwork Graph API. All of it is in production 2.0.0, run end to end on a clean install on Dec 14 | 1–4 |
| Fits a category | Implemented | Apps for Specialized Industries, chosen on the Devpost form: manufacturing planners get the context to respond to disruptions ([concept.md](concept.md)) | — |
| Installs in a judge's test environment through an installation link | Implemented | Production 2.0.0 deployed and shared with anyone on Dec 14; the production install on qorren-dev ran the judges' steps end to end, and on Dec 22 a site that had never had Qorren ran them from the link, without Confluence and Rovo ([forge-setup.md](forge-setup.md), Verified). Production is 2.1.0 since Dec 22 | 5 |
| Runs consistently and works as shown in the video and description | Implemented | The judges' steps ran end to end on the clean production install on Dec 14 ([forge-setup.md](forge-setup.md), Verified). The video was recorded on the demo site, whose development install ran the same app code as production 2.0.0; 2.1.0 only fixes the width of one table | 5 |
| New project (or rebuilt in Forge after Oct 27) with a manifest and at least one Forge module | Implemented | Created Nov 15, after the submission period opened. The manifest has `jira:globalPage`, `jira:adminPage`, `sql`, `trigger` and `consumer` modules, deployed and installed on qorren-dev on Nov 15 | 1 |
| Authorized use of any third-party SDKs, APIs or data | Implemented | No third-party APIs or data. The sample plant is fictional and written for Qorren | — |
| Not developed with financial or preferential support from Atlassian or Devpost | Implemented | Solo project, no funding | — |

## Submission requirements

| Requirement | Status | How Qorren meets it | Phase |
| --- | --- | --- | --- |
| Demonstration video under 5 minutes | Implemented | 4:59, narrated: the problem, then one ASM-02 breakdown from a Jira Service Management request to an approved decision in five stages (Capture, Assess, Evaluate, Decide, Learn), as in the storyboard in [build-plan.md](build-plan.md) | 6 |
| Video shows the project working on the platform it was built for | Implemented | Recorded in Jira and Confluence on the demo site (one-atlas-cfcv), on the development install, which runs the same app code as production 2.0.0 | 6 |
| Video public on YouTube, linked on the form | Implemented | https://youtu.be/TouxYtRoxc4, public since Dec 14, in the form's demo video field | 6 |
| No third-party trademarks, copyrighted music or other material without permission | Implemented | Fictional plant, products and suppliers; only Atlassian's own product names and logos. YouTube's copyright check found nothing | 6 |
| Original work, solely owned | Implemented | Written for this project; all rights reserved, no licence granted | — |
| Installation link for judges | Implemented | Developer console > Distribution > Sharing with anyone, from `production` (Dec 14), with `PRIVACY.md` as the privacy policy | 5 |
| Instructions for every configuration step and integration | Implemented | Install, connect Confluence, Rovo (optional, and how to turn it on), the admin page's Get started steps, the sample plant, then a disruption to the decision record; tested on the clean production install on Dec 14 | 5 |
| Text description of features and functionality | Implemented | "About the project" on the form, from [concept.md](concept.md) and [architecture.md](architecture.md), checked against what Qorren does | 6 |
| Explanation of how it meets the main technology requirement | Implemented | On the form: Forge, Forge SQL, Jira, Jira Service Management (a request as a disruption's starting point), Confluence, Rovo and Teamwork Graph, each with what it does in Qorren | 6 |
| Category and bonus prizes selected, with a write-up per bonus prize | Implemented | Apps for Specialized Industries, and the Best Agents bonus prize: the form takes one bonus prize and asks for no separate write-up; the technology explanation covers the agent and the Teamwork Graph | 6 |
| All materials in English | Implemented | Docs, UI and video in English | 6 |

## Stage One (pass or fail)

| Criterion | Status | How Qorren meets it |
| --- | --- | --- |
| Reasonably fits the theme | Implemented | A manufacturing tool for planners, in the Specialized Industries category |
| Reasonably applies the required APIs and SDKs | Implemented | Forge modules, Forge SQL, Jira and Confluence REST APIs (Phase 4: issue types, schemes, projects, issues, issue properties and links; Confluence spaces and pages, all as the signed-in user), Rovo `rovo:agent` and `action`, Teamwork Graph API |

## Stage Two (equally weighted; ties broken in this order)

| Criterion | What the rules ask | Status | How Qorren answers it |
| --- | --- | --- | --- |
| Technological Implementation | A genuine, working, non-trivial implementation when tested, not a shallow wrapper or a single hard-coded demo path | Implemented (Phase 2 works on qorren-dev: the CSV import and validation, and the sample plant loads through it in about 6 seconds. Phase 3 works on qorren-dev too: a disruption's five scenarios compute in about 5.5 seconds and the worked example ranks B first) | A real data model (58 tables, five layers), a deterministic engine with a separate validator, any disruption with any numbers through the effect overlay, sample data loaded through the normal import, determinism and random-disruption tests |
| Design | A complete, coherent product experience, not a technical proof of concept | Implemented (Phase 3: the Disruptions tab, from recording a disruption to comparing options and trying a change, works on qorren-dev. Phase 4 adds the decision, the confirmed Jira actions with their status, the issue panel and the Confluence record, tried on the demo site. "Show the working" for every figure and affected order is built and tested, not yet deployed. The Atlassian-style redesign is deployed to the development environment and checked on the demo site (4.26.0): Jira sidebar sections with an Overview home, Production orders and Imports pages, page headers with breadcrumbs, one status vocabulary, the record dialog, a headline card for the recommended option, final approval as a list of steps, a compact issue panel and a Get started tab) | One flow from report to decision to follow-up, inside Jira; setup on a fresh site; empty and loading states; UI Kit and Atlassian's own page patterns so it looks like part of Jira; every number can be opened to the rows behind it and checked |
| Potential Impact | A credible, specific case for a real problem and audience, and a solution that addresses it as shown | Implemented | Production planners rescheduling after a supplier delay, an outage, a quality hold or a priority change; the worked example shows the trade-off and the follow-up |
| Innovation / Idea | Creative and novel; differs from existing concepts | Implemented | Not another scheduler: a coordination layer where an engine proves feasibility, an agent explores what-ifs that the engine checks and remembers past decisions, and people approve every change ([concept.md](concept.md), Positioning) |
| Presentation | The video shows it working end to end; the pitch says what, who and why; easy to follow | Implemented | The video above: the problem, one breakdown end to end in five stages, then what the planner knew at the moment of approval |

## Bonus prizes

| Prize | Eligibility in the rules | Status | Qorren's plan | Phase |
| --- | --- | --- | --- | --- |
| Best Agents (Rovo / assignable agents) | A Forge app with `rovo:agent`, `rovo:agentConnector`, or reusable `rovo:skill` and `rovo:action` modules other agents can call | Implemented | **Submitted for this prize** (Dec 14). **Core.** Built and deployed to development (4.5.0): the "Qorren planner" `rovo:agent` (it replaced the Phase 1 spike) and ten `action` modules, reusable by other agents: a code-built disruption brief, memory of similar past decisions, a what-if loop checked by the engine, a disruption form prepared from a Jira issue, and every call logged as a step. Tested end to end on the sample plant against TiDB (`app/test/integration/agent.test.ts`); both Done-when questions answered on the demo site on Nov 16 from the actions' figures only, with citations (forge-setup.md, Verified); the agent's checked summary and steps on the disruption screen and issue panel (task 8, seen on the demo site); an 18-question test set scored on the admin page (task 9): 16 of 18 at baseline, 17 of 18 with fewer calls after the prompt changes (task 10) | 4 |
| Best apps with Teamwork Graph integration | Connects data into the graph and/or consumes data from the Teamwork Graph API | Implemented | **Not submitted**: the form takes one bonus prize, and Pim chose Best Agents. **Core.** Built, deployed to development (4.5.0): "Related work" on the disruption screen and in the agent's brief reads the issues and pages linked to the disruption's Jira issues through the persisted Cypher query `qorren-related-work`, registered in Teamwork Graph Labs on Nov 16 (`requestTeamworkGraph` as the user), after the links Qorren keeps, with a plain message when the graph can't help. Linked pages through the graph are a follow-up. The Phase 1 spike is removed. Phase 4.1, built and tested, not yet deployed: Related work drawn as a diagram in a `Frame` (the plant chain of each effect, the orders, the decision and the Jira work with assignees), every box a link, solid lines only for links the graph returned, the list kept under it. Built on Nov 20, not yet deployed: three more persisted queries registered in TWG Labs (`qorren-linked-in`, `qorren-assignee`, `qorren-policy-contributors`), so the diagram and the agent's brief get from the graph who owns the disruption and each action, who keeps each policy, and work items people linked to the disruption, all as solid lines. Confluence page links through the graph (`content_entity_links_entity`) error in TWG Labs on the demo site. Stretch: a `graph:connector` for orders and work centers | 4, 4.1 |
| Best app with Atlassian MCP | A Forge app exposing tools through the Atlassian MCP server with `rovo:mcp` (optionally with skill.md files) | Not planned | **Stretch, not built.** `rovo:mcp` exposing the read actions | 5 |
| Best Marketplace published app | Published to Marketplace or submitted for listing | Not planned | A Jira plus Confluence app can only be listed as paid; not worth the time before the deadline | — |

## Beyond the brief

Things judges did not ask for, built because they make Qorren trustworthy:

| Item | Status | Where |
| --- | --- | --- |
| Evidence references on every figure, and a code check on the numbers in the agent's saved summary | Built (Phase 3: the recommendation references the `schedule_kpi` rows behind it; Phase 4: every number in the saved summary is checked against what the actions returned, the agent is told at once which did not check, and those are marked on screen; tested with a summary stating 999; "Where each number came from" lists each number with the step and figure that returned it) | [data-dictionary.md](data-dictionary.md), Evidence references |
| Memory of similar past decisions, scored in code | Built (Phase 4 task 7): `find-similar-decisions` and the "Similar past decisions" panel; deciding one POL-3001 delay lists it first for a POL-3002 delay from the same supplier, in the TiDB test; on the demo site (Nov 16) the decided POL-3001 delay was listed first for a second one, with its strategy, figures, reason and open actions | [data-dictionary.md](data-dictionary.md), Calculations |
| What-if loop with the engine's validator as the checker | Built (Phase 3: what-ifs computed and validated by the engine, with the caps, and "Try a change" in the UI. Phase 4: `test-what-if` computes the agent's what-if and returns the validator's verdict and problems; the 3-try limit is in the prompt; on the demo site the agent ran "move MO-1001 to ASM-02" and reported the validator's verdict, feasible but with 2 late orders) | [architecture.md](architecture.md), Rovo agent and actions |
| The agent's steps shown beside its summary | Built (Phase 4, task 8: the disruption screen and the Jira issue panel; tested against the logged calls) | [architecture.md](architecture.md), Rovo agent and actions |
| Context engineering: a disruption brief within a size budget, short answers with pointers, policy excerpts, notes carried over between conversations | Built (Phase 4, task 10: the brief within 8,000 characters, the shared response shape, policy excerpts, saved notes in the next brief, and the sectioned prompt; the worked example's brief is tested within budget with MO-1002, A, B and the safety stock excerpt; on the demo site the test set went from 16 to 17 of 18 with 1.3 to 1.2 action calls per question) | [architecture.md](architecture.md), Context engineering |
| A fixed agent test set run before every agent change | Built (Phase 4, task 9: 18 questions on the admin page, scored on the agent's calls and answer; run twice on the demo site, 94% on the second run) | [build-plan.md](build-plan.md), Phase 4 |
| Full lineage from import batch to decision | In progress (Phase 2: each raw and core row names its batch, each core row its source record. Phase 4: the decision record page lists the decision, scenario, calculation run, engine version, `schedule_kpi` rows and input batches behind it) | [data-dictionary.md](data-dictionary.md), System and lineage tables |
| Data quality issues shown per import row | In progress (Phase 2 is on qorren-dev; the sample plant has no issues, so a file with bad rows is still to be tried there) | [data-dictionary.md](data-dictionary.md), Validation rules |
| Validator separate from the scheduler | Implemented (Phase 3, on qorren-dev; its own tests, and a second, simpler checker in the random-disruption test) | [architecture.md](architecture.md), Engine |

## Gaps to close

In order of risk to the submission:

1. **Rovo and Teamwork Graph on a judge's site.** Both work on the demo site (Phase 1 spikes), but
   qorren-dev has no Rovo, and the `read:graph` scopes need an org admin to approve them. The setup
   instructions must say so, and Phase 5 checks them on a clean site.
2. **Fresh-install path** (schema setup, Jira project setup, empty states) is the most likely thing to
   fail for a judge; Phase 5 tests it on a clean site.
3. **The video and submission text** are all in Phase 6, after the feature freeze on Dec 14.
