# Qorren

Manufacturing operations intelligence and autonomous rescheduling, built on
Atlassian Forge for [Codegeist 2026](https://codegeist2026.devpost.com).

When a disruption hits the plant floor (a late supplier delivery, a machine
going down, a quality hold, a priority change), Qorren works out which
production orders are affected, evaluates feasible alternative schedules, and
coordinates the approved response through Jira and Confluence.

Qorren does not replace an ERP, MES or APS. It is the context and coordination
layer around production decisions:

- What happened?
- Which production orders and teams are affected?
- Which procedures and past decisions are relevant?
- Which responses are feasible, and what do they trade off?
- Who needs to act, and did the approved response actually happen?

## How it fits together

| Component | Role |
| --- | --- |
| **Forge SQL** | System of record for manufacturing data: raw imports, canonical entities, calculations, schedule scenarios, decisions |
| **Optimization engine** | Deterministic, constraint-based scheduling. It decides feasibility; the LLM never does |
| **Jira** | Disruptions, maintenance, material blockers, quality holds, and approved follow-up actions |
| **Confluence** | SOPs, scheduling rules, machine constraints, and decision records |
| **Teamwork Graph** | Relationships between orders, issues, documents, decisions, and people |
| **Rovo agent** | Investigates disruptions, gathers context, calls the engine, explains options, and coordinates approved actions. Execution always needs human approval |

The reference environment is a generic discrete manufacturing plant: one
plant, several lines and work centers, multi-level BOMs, routings, finite
capacity, inventory with reservations, and purchase orders.

## Repository layout

```
app/         The Forge app (manifest.yml, src/)
docs/        Concept, build plan, architecture, data dictionary, Forge setup, requirements map
```

## The sample plant and its assumptions

To try Qorren, a Jira admin loads the sample plant from Jira settings > Apps > Qorren admin > Plant data.
It is a fictional pump plant, imported through the same CSV import as real data (`app/sample-plant/`).
Its assumptions:

- **Two 8-hour shifts, 6 AM to 10 PM, Monday to Friday.** The plant does not run around the clock: nights
  and weekends are off, so nothing is scheduled then. The work calendar (`work_calendar.csv`) sets this, and
  a third shift is one more row per day.
- **Times are in UTC**, the plant's time zone.
- **The demo breakdown:** `ASM-02` is down on Dec 9 from 10 AM to 6 PM. The job running at 10 AM pauses and
  resumes after the repair; work that started earlier stays where it is. Because the evening shift and the
  next morning absorb most of the lost eight hours, and most orders are due the next day or later, every
  option leaves only one or two orders late: 35 minutes in total for the best option, 205 for the worst.

## Hackathon

- Category: Apps for Specialized Industries (manufacturing)
- Bonus prizes targeted: Best Agents (Rovo), Best apps with Teamwork Graph integration
- Submission deadline: **Tuesday, December 22, 2026, 12:00 PM Pacific**

## Docs

| Document | What it covers |
| --- | --- |
| [concept.md](docs/concept.md) | The problem, what Qorren does, positioning |
| [build-plan.md](docs/build-plan.md) | Decisions, phases to Dec 22, risks, video storyboard, submission checklist |
| [architecture.md](docs/architecture.md) | Components, how one disruption flows, controls, deployment, cost |
| [data-dictionary.md](docs/data-dictionary.md) | Every Forge SQL table, calculation and validation rule |
| [forge-setup.md](docs/forge-setup.md) | Atlassian and Forge setup log |
| [requirements-map.md](docs/requirements-map.md) | Codegeist rules, judging criteria and bonus prizes against what is built |

## License

All rights reserved. See [LICENSE](LICENSE).
