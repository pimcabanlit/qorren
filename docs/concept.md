# Qorren concept

Industry: manufacturing (generic discrete manufacturing reference plant).

Target users: production planners, plant managers, operations managers,
supply chain managers, and procurement teams.

> Earlier drafts used the working name "LineLogic". The product name is Qorren.

## The problem

Manufacturing decisions are interconnected: production schedules, material
availability, inventory, machine capacity, customer orders, and delivery
commitments. The information behind them is spread across systems,
departments, and people.

Typical disruptions:

- A customer places a made-to-order request.
- A batch is needed to protect safety stock.
- A raw material delivery is delayed.
- A line has unexpected downtime.
- A quality issue puts a batch on hold.
- Management changes an order's priority.

Scheduling tools can optimize sequences and resources. Responding well also
needs organizational context: the consequences of a change, who and what is
affected, which responses are feasible, and whether the approved response was
carried out.

## What Qorren does

1. **Production visibility**: monitor orders, schedules, inventory needs, and
   delivery commitments.
2. **Context discovery**: link operational issues to affected orders, relevant
   procedures, past decisions, and responsible people.
3. **Schedule optimization**: evaluate alternative schedules against material,
   capacity, priority, and operational constraints.
4. **Decision execution**: generate follow-up tasks, assign owners, and record
   approved decisions.

### Example interaction

> "Our primary raw material delivery has been delayed by 18 hours. Which
> production orders will be affected, and what are our options?"

Qorren gathers the operational context, identifies affected orders,
calculates the schedule impact, evaluates feasible alternatives, explains the
trade-offs, and recommends one. Once the planner approves, it creates the
tasks for procurement and production.

## Architecture principles

1. Manufacturing records live in Qorren's own database (Forge SQL). Jira and
   Confluence are not a substitute for an ERP or MES.
2. Raw and calculated data stay separate. Every calculated result traces back to
   its inputs and its calculation version.
3. Atlassian products carry context and collaboration: Jira manages work,
   Confluence manages knowledge, Teamwork Graph links them, Rovo connects
   information and actions.

## Three components

1. **Context engine**: retrieves and links information from Jira, Confluence,
   and Teamwork Graph across orders, issues, materials, decisions, and people.
2. **Optimization engine**: deterministic, constraint-based scheduling.
   Constraints include material availability, line capacity, sequence and
   changeover rules, made-to-order commitments, safety stock, due dates, and
   priorities. The LLM never decides whether a schedule is feasible.
3. **Rovo agent**: interprets the disruption, gathers context, calls the
   optimization engine, explains alternatives, and recommends a response.
   Execution stays subject to human approval.

## Positioning

APS products such as SkyPlanner and PlanetTogether already do sophisticated
scheduling. Qorren complements them as the intelligence and coordination layer
around production decisions, rather than another scheduler.
