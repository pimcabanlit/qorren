# Qorren

**A machine just went down. Which orders does it hurt, and what should the planner do about it?**

Qorren answers that inside Jira for a manufacturing plant. It finds the production orders a disruption
affects, works out the ways to reschedule, and checks each one against every hard rule with a
deterministic engine. It brings back what was decided last time, the related Jira work and the
Confluence procedure. Nothing changes in Jira or Confluence until the planner approves. Every figure opens
the rows behind it, so it can be checked by hand.

**[Demo video (4:59)](https://youtu.be/TouxYtRoxc4)** ·
**[Codegeist 2026](https://codegeist2026.devpost.com)** ·
[Concept](docs/concept.md) ·
[Architecture](docs/architecture.md) ·
[Data dictionary](docs/data-dictionary.md) ·
[Requirements map](docs/requirements-map.md) ·
[Privacy](PRIVACY.md)

[![CI](https://github.com/pimcabanlit/qorren/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/pimcabanlit/qorren/actions/workflows/ci.yml)
[![Atlassian Forge: production 2.1.0](https://img.shields.io/badge/Atlassian%20Forge-production%202.1.0-0052CC)](#how-its-built)
[![Rovo agent: 10 actions](https://img.shields.io/badge/Rovo%20agent-10%20actions-6554C0)](#the-qorren-planner-agent)
[![Teamwork Graph: read as the user](https://img.shields.io/badge/Teamwork%20Graph-read%20as%20the%20user-1868DB)](#how-jira-confluence-and-teamwork-graph-are-used)
[![Codegeist: Apps for Specialized Industries](https://img.shields.io/badge/Codegeist-Apps%20for%20Specialized%20Industries-172B4D)](https://codegeist2026.devpost.com)

A Forge app for Jira, with Confluence as an optional connection. Runs entirely on Atlassian: no servers of
its own and no calls outside Atlassian. An entry in **Codegeist 2026**, Apps for Specialized Industries,
submitted for the **Best Agents** bonus prize. Built from scratch from Nov 15, 2026 (the commit history
shows it).

![Scenario Analysis on the ASM-02 breakdown: Move to other machines ranked first, with its four figures](docs/screenshots/scenario-analysis.jpg)

*Scenario Analysis on the demo case: Assembly cell 2 down on Dec 9 from 10 AM to 6 PM.*

## Try it

Install from the installation link on the Devpost submission. You need to be a site admin. Then, in
Jira settings > Apps > **Qorren admin** > **Get started**:

| Step | What it does |
| --- | --- |
| **1. Load plant data** | Loads the sample plant (a fictional pump plant: 30 production orders, 10 machines, 5 work centers) through the same CSV import as real data. About 6 seconds |
| **2. Connect a Jira project** | Creates the QRN project and its five work types, or maps an existing project |
| **3. Choose a Confluence space** | Where approved decisions are written up, next to the policy pages Qorren reads. Optional |
| **4. Check the Rovo agent** | Says whether Rovo is on for the site, and how to turn it on. Every step also works without the agent |

Then open **Apps > Qorren > Disruptions > Record disruption**, and record the demo case: machine **ASM-02**
down on **Dec 9, 2026, from 10:00 to 18:00**. Qorren works out the options in a few seconds. Follow the
side menu from Affected orders to Final approval.

The first install sets up 58 tables in Forge SQL, which takes about 40 seconds. The Qorren page shows its
progress.

## What Qorren answers

After a disruption is recorded, each section of the side menu answers the planner's next question. The
video follows the same path, in five stages.

| Stage | The planner's question | Where Qorren answers it |
| --- | --- | --- |
| **Capture** | What happened? | The Qorren planner agent reads a Jira Service Management request and fills in Qorren's form. The planner checks it and records the disruption |
| **Assess** | Which orders does this hit? | **Affected orders:** each order, its customer, due date and how far it is at risk. Every figure opens the rows behind it |
| **Evaluate** | What are my options? Will my own idea work? | **Scenario Analysis:** the original plan checked against the disruption, four ways to reschedule, ranked, each with its schedule before and after. **Custom Scenario:** the planner's own changes, checked by the same validator |
| **Decide** | Has this happened before? What else is going on? Can I check the reasoning? | **Similar Cases:** past decisions, matched in code. **Related work:** a diagram of the Jira work, Confluence procedure and people from Teamwork Graph. **Agent's work:** the agent's summary, with every number checked and traced |
| **Learn** | What did we decide, and did it get done? | **Final approval:** the planner approves, Qorren drafts the follow-up actions, the planner sets owners and confirms. Jira work items and a Confluence decision record appear, and come back in Similar Cases next time |

Qorren handles four kinds of disruption: a late purchase order, a machine down, stock on quality hold and an
order's priority changed.

![Before and after: Move to other machines, machine by machine on Dec 9](docs/screenshots/before-and-after.jpg)

*An option's schedule before and after. Each change is colored by why it moved.*

## For judges

Each Stage Two criterion, what Qorren does for it, and where to check it.

| Criterion | What Qorren does | Where to check |
| --- | --- | --- |
| **Technological Implementation** | A real data model (58 Forge SQL tables in five layers, from raw import to decisions). A deterministic scheduling engine with four strategies, and a separate validator for the hard rules. It handles any disruption with any numbers, not one hard-coded path. Plant data loads through a CSV import with row-level validation. 818 tests, including 200 random disruptions checked by a second, simpler validator, and integration tests on TiDB | [`app/src/engine/`](app/src/engine), [docs/architecture.md](docs/architecture.md), [the CI runs](https://github.com/pimcabanlit/qorren/actions) |
| **Design** | One flow from a reported breakdown to an approved decision and its follow-up, inside Jira. Jira's own sidebar, page headers and status lozenges, so it looks like part of Jira. Setup is four steps on the admin page, with empty and loading states throughout | The demo video, the screenshots above |
| **Potential Impact** | Production planners rescheduling after a supplier delay, a breakdown, a quality hold or a priority change. Today they trace the orders, the procedure and the last decision by hand. Qorren does not replace an ERP, MES or scheduler: it is the context and coordination layer around the decision | [docs/concept.md](docs/concept.md) |
| **Innovation** | The engine decides what is feasible and the AI never does. The agent investigates, tests what-ifs that only the validator can call feasible, and remembers past decisions. People approve every change. Every number the agent saves is checked against what its actions returned | [The Qorren planner agent](#the-qorren-planner-agent), [docs/concept.md](docs/concept.md#positioning) |
| **Presentation** | The video tells one breakdown end to end in five stages, then what the planner knew at the moment of approval | [Demo video (4:59)](https://youtu.be/TouxYtRoxc4) |

The rules: Qorren was created on Nov 15, 2026, after the submission period opened. It uses no third-party
APIs or data, and the sample plant is fictional. It is solo work with no funding. Every rule and criterion is
mapped to what is built in [docs/requirements-map.md](docs/requirements-map.md).

## The Qorren planner agent

A `rovo:agent` with ten `action` modules, which other agents can call too:

| Action | What it does |
| --- | --- |
| Get disruption brief | A code-built summary of the disruption within a size budget, so the agent starts from facts |
| Find affected orders | The orders at risk, with their customers and due dates |
| Get scenario comparison | The options' figures, from the engine |
| Get order context | One order: what it makes, its customer, its sales order |
| Get relevant policies | Excerpts of the Confluence pages linked to the plant's items and work centers |
| Propose disruption | Qorren's form filled in from a Jira issue. It saves nothing |
| Run scenarios | Works out the options for a recorded disruption |
| Find similar decisions | Past decisions on the same machine, work center or kind of disruption, scored in code |
| Test what-if | The planner's or the agent's change, checked by the engine's validator. At most 3 tries |
| Save investigation summary | The agent's summary, saved as notes after each number is checked |

Every action call is logged and shown as a step under **Agent's work**, on the disruption and on the Jira
issue panel. An 18-question test set on the admin page scores the agent on its calls and its answer: 17 of
18 on the demo site, then 18 of 18 after one prompt fix.

## How Jira, Confluence and Teamwork Graph are used

- **Jira:** a work item for each disruption, the approved follow-up actions linked to it, and a Qorren issue
  panel that shows the disruption and the decision. A Jira Service Management request can be the starting
  point. Every write is made as the user, after they confirm.
- **Confluence:** the decision record page, written when the planner approves, and policy pages (safety
  stock, changeover, a work center's breakdown procedure) linked on the admin page and quoted as excerpts.
- **Teamwork Graph:** four persisted queries, read as the user, find work Qorren didn't create: issues
  linked to the disruption, who each is assigned to, and who keeps each policy page. Related work draws
  them as a diagram, with solid lines only for links the graph returned.
- **Forge SQL** is the data store. Jira and Confluence hold work and knowledge, not manufacturing records.

## Run it yourself

Needs Node 24 and the Forge CLI, signed in.

```sh
git clone https://github.com/pimcabanlit/qorren.git
cd qorren/app
npm ci
npm run check            # lint, type check, tests and the diagram's build (what CI runs)
forge register           # your own app ID
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
```

- `QORREN_TIDB_URL=mysql://root@127.0.0.1:4000 npm test` also runs the integration tests on a local TiDB
  (`docker run -d --name tidb -p 4000:4000 pingcap/tidb:v8.5.0`).
- The full setup, including Confluence, Rovo and the Teamwork Graph queries, is in
  [docs/forge-setup.md](docs/forge-setup.md).

## How it's built

- **Stack:** Forge on Node.js 24, UI Kit for every page, one Custom UI frame for the Related work diagram,
  Forge SQL and Forge key-value storage, TypeScript strict throughout.
- **Where things are:**
  - [`app/src/engine/`](app/src/engine): the scheduling engine and validator. Pure code, with no clock,
    randomness or I/O, enforced by lint.
  - [`app/src/planning/`](app/src/planning): disruptions, scenarios, decisions and actions, between the
    engine and Forge SQL.
  - [`app/src/rovo/`](app/src/rovo): the agent, its actions, the brief and the number check.
  - [`app/src/graph/`](app/src/graph): Teamwork Graph and the Related work diagram.
  - [`app/sample-plant/`](app/sample-plant): the sample plant as CSV files.
  - [`docs/`](docs): the concept, build plan, architecture, data dictionary, Forge setup and requirements
    map, written before the code they describe.
- **Tests:** Vitest. The engine against a hand-worked example and 200 seeded disruptions, every validation
  rule, the import, the screens, Jira and Confluence against an in-memory fake, the agent's actions and its
  test set, and integration tests on TiDB in CI.

## The sample plant

A fictional pump plant, loaded through the same import as real data. Two 8-hour shifts, 6 AM to 10 PM,
Monday to Friday, with times in UTC. In the demo case, ASM-02 is down on Dec 9 from 10 AM to 6 PM. The job
running at 10 AM pauses and resumes after the repair. The best option leaves one order 35 minutes late; the
worst leaves two orders 205 minutes late in total.

## Privacy

Qorren stores plant data, disruptions, decisions and Atlassian account IDs in the Forge storage of the site
it is installed on. It sends nothing outside Atlassian and nothing to the developer. Details are in
[PRIVACY.md](PRIVACY.md).

## For contributors and coding agents

Start with [`CLAUDE.md`](CLAUDE.md) (rules, decisions and commands) and
[docs/forge-setup.md](docs/forge-setup.md). Never commit a secret or anything from `.forge/`.

## License

All rights reserved. See [LICENSE](LICENSE).
