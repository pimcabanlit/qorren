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
docs/        Concept, hackathon notes, data dictionary, architecture decisions
```

The Forge app layout is added in the next setup step.

## Hackathon

- Category: Apps for Specialized Industries (manufacturing)
- Bonus prizes targeted: Best Agents (Rovo), Best apps with Teamwork Graph integration
- Submission deadline: **Tuesday, December 22, 2026, 12:00 PM Pacific**

See [docs/codegeist-2026.md](docs/codegeist-2026.md) for requirements and the
submission checklist.

## License

All rights reserved. See [LICENSE](LICENSE).
