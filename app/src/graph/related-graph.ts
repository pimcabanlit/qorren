// Related work as a diagram (build plan, Phase 4.1, task 1): the boxes and lines around one disruption,
// built in code from stored rows, the Jira issues Qorren keeps, and what Teamwork Graph returned.
//
// - The left side follows the disruption's effects, not its type, so every kind of disruption gets the
//   same treatment: a late delivery shows its purchase order line, the part it supplies and the orders
//   that need the part; a machine down shows the machine and the orders planned on it during the
//   outage; a quality hold shows the part and the orders that need it; a priority change shows the
//   order and the orders it pushes back in the chosen option. Policy pages show where an admin linked
//   them: safety stock pages to parts, and to a machine its work center's breakdown procedure (or,
//   without one, its changeover page).
// - The right side and the centre are the same for every disruption: who the disruption's issue is
//   assigned to above it, the decision record and the person who decided below it, and its Jira work
//   items with their assignees. Before a decision they show as placeholders ("Not yet"). Each policy
//   page has the person who wrote or edited it above it, when Teamwork Graph knows.
// - A line is GRAPH only when Teamwork Graph returned that link or that person; everything else is QORREN.
// - Lanes are capped (LANE_CAP) with a "+N more" box, so a busy disruption stays readable.
//
// buildRelatedGraph is pure, so the rules are unit tested; readRelatedGraph reads the facts it needs.

import { select, type Execute } from '../data/db';
import { formatDecimal } from '../data/decimal';
import type { Atlassian } from '../atlassian/client';
import { pageHref, readDecisions } from '../planning/decisions';
import { readEffects, type StoredEffect } from '../planning/disruptions';
import { affectedOrders } from '../planning/read';
import { currentSetRoot, isComputed, latestRun } from '../planning/scenarios';
import { optText, parseId, text, timeText, type Row } from '../planning/values';
import type { DecisionView } from '../shared/integrations';
import { EDGE_LABELS, LANE_CAP, isSitePath, type GraphEdge, type GraphNode, type GraphTarget, type RelatedGraph, type RelatedWorkView } from '../shared/related-graph';
import { issueHref, lookUpContributors, lookUpRelated, relatedList, type GraphPerson, type GraphRequest, type RelatedLookup, type RelatedOptions } from './related';

/** A production order as a box: its number, product and due date, and whether it breaks in the original plan. */
export interface OrderFact {
  id: string;
  number: string;
  itemCode: string;
  /** UTC, `YYYY-MM-DD HH:MM:SS`. */
  due: string;
  atRisk: boolean;
}

export interface PolicyFact {
  pageId: string;
  label: string;
}

export interface ItemFact {
  id: string;
  code: string;
  name: string;
  policy: PolicyFact | null;
}

/** One active effect and the plant data that follows from it. */
export type ChainFact =
  | { type: 'DELAY_RECEIPT'; line: { id: string; code: string; supplier: string | null }; deltaMinutes: number; item: ItemFact | null; orders: OrderFact[] }
  | { type: 'EQUIPMENT_UNAVAILABLE'; machine: { id: string; code: string; name: string }; detail: string; policy: PolicyFact | null; orders: OrderFact[] }
  | { type: 'QUALITY_BLOCK'; item: ItemFact; detail: string; orders: OrderFact[] }
  | { type: 'PRIORITY_CHANGE'; order: OrderFact; detail: string; orders: OrderFact[] };

export interface GraphFacts {
  disruption: { jiraIssueKey: string | null; title: string };
  timezone: string;
  chains: ChainFact[];
  /** Active effects past the cap, only counted (their rows aren't read). */
  moreEffects: number;
  /** The newest approved or modified decision, if any. */
  decision: DecisionView | null;
  /** The option whose schedule a machine box opens: the approved one, else the recommended one. */
  optionScenarioId: string | null;
  viewerAccountId: string | null;
}

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
/** The badge of an order the original plan breaks (one of the disruption's affected orders). */
const AT_RISK = 'At risk';

/** "18 h", "1 h 5 min", "45 min". */
export function durationText(minutes: number): string {
  const m = Math.abs(Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} min`;
  return rest === 0 ? `${h.toLocaleString('en-US')} h` : `${h.toLocaleString('en-US')} h ${rest} min`;
}

/** "Due Dec 10" in the plant's time zone. */
export function dueText(utc: string, timeZone: string): string {
  const at = new Date(`${utc.replace(' ', 'T')}Z`);
  if (Number.isNaN(at.getTime())) return '';
  try {
    return `Due ${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone })}`;
  } catch {
    return `Due ${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
  }
}

const capitalise = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** What buildRelatedGraph reads from a look-up; the graph's assignees may be left out. */
export type GraphLookup = Pick<RelatedLookup, 'links' | 'issues' | 'gap' | 'graphLinks'> & Partial<Pick<RelatedLookup, 'graphAssignees'>>;

/**
 * The diagram for one disruption, from its facts, the related-work look-up and who Teamwork Graph says
 * wrote or edited each policy page (by page ID). Same input, same output.
 */
export function buildRelatedGraph(facts: GraphFacts, found: GraphLookup, maintainers: Map<string, GraphPerson[]> = new Map()): RelatedGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const has = (id: string) => nodes.some((n) => n.id === id);
  const add = (node: GraphNode) => {
    if (!has(node.id)) nodes.push(node);
  };
  const link = (from: string, to: string, label: string, source: GraphEdge['source'] = 'QORREN') => {
    if (!edges.some((e) => e.from === from && e.to === to)) edges.push({ from, to, label, source });
  };
  const section = (s: 'OVERVIEW' | 'AFFECTED' | 'OPTIONS' | 'APPROVAL'): GraphTarget => ({ type: 'SECTION', section: s });
  const issueTarget = (key: string): GraphTarget => ({ type: 'ISSUE', key, href: issueHref(key) });
  const pageTarget = (pageId: string): GraphTarget => ({ type: 'PAGE', pageId, href: pageHref(pageId) });
  const orderTarget = (o: OrderFact): GraphTarget => ({ type: 'ORDER', orderId: o.id, orderNumber: o.number });
  const tz = facts.timezone;
  const profile = (accountId: string): GraphTarget => ({ type: 'PROFILE', accountId, href: profileHref(accountId) });
  /**
   * The person an issue is assigned to: Jira's assignee field, which is current, else the graph's. The
   * line is GRAPH when the graph returned that same person for the issue.
   */
  const assigneeOf = (issueKey: string): { person: { accountId: string; displayName: string }; source: GraphEdge['source'] } | null => {
    const fromGraph = found.graphAssignees?.get(issueKey) ?? [];
    const person = found.issues.get(issueKey)?.assignee ?? (fromGraph[0] ? { accountId: fromGraph[0].accountId, displayName: fromGraph[0].name } : null);
    if (!person) return null;
    return { person, source: fromGraph.some((p) => p.accountId === person.accountId) ? 'GRAPH' : 'QORREN' };
  };

  // The disruption, in the centre.
  const DISRUPTION = 'disruption';
  const key = facts.disruption.jiraIssueKey;
  add({
    id: DISRUPTION,
    kind: 'DISRUPTION',
    lane: 'CENTER',
    title: key ?? 'Disruption',
    detail: facts.disruption.title,
    state: 'DONE',
    target: key ? issueTarget(key) : section('OVERVIEW'),
    group: 0,
    row: 0,
  });
  // Who the disruption's issue is assigned to, above it.
  const owner = key ? assigneeOf(key) : null;
  if (owner) {
    add({ id: 'owner', kind: 'PERSON', lane: 'CENTER', title: owner.person.displayName, detail: '', state: 'DONE', target: profile(owner.person.accountId), group: 0, row: -1 });
    link(DISRUPTION, 'owner', EDGE_LABELS.assignee, owner.source);
  }

  // The plant side: one group per effect, policy on top, then the part, then what the effect hits.
  const orderParents = new Map<string, { order: OrderFact; parents: Array<{ id: string; label: string }> }>();
  const needs = (parent: string, label: string, orders: OrderFact[]) => {
    for (const o of orders) {
      const entry = orderParents.get(o.id) ?? { order: o, parents: [] };
      entry.parents.push({ id: parent, label });
      orderParents.set(o.id, entry);
    }
  };
  const shownChains = facts.chains.slice(0, LANE_CAP.chains);
  shownChains.forEach((chain, g) => {
    const policy = (p: PolicyFact | null, governs: string) => {
      if (!p) return;
      const id = `g${g}:policy:${p.pageId}`;
      add({ id, kind: 'POLICY', lane: 'PLANT', title: p.label, detail: 'Confluence page', state: 'DONE', target: pageTarget(p.pageId), group: g, row: 0 });
      link(governs, id, EDGE_LABELS.governedBy);
      // Who keeps the rule, above it: only Teamwork Graph knows, so the line is always GRAPH.
      const people = maintainers.get(p.pageId) ?? [];
      if (people.length > 0) {
        const by = `${id}:by`;
        const others = people.length - 1;
        add({
          id: by,
          kind: 'PERSON',
          lane: 'PLANT',
          title: others > 0 ? `${people[0].name} +${others}` : people[0].name,
          detail: others > 0 ? `${people.length} people wrote or edited this page` : '',
          state: 'DONE',
          target: profile(people[0].accountId),
          group: g,
          row: -1,
        });
        link(id, by, EDGE_LABELS.maintainedBy, 'GRAPH');
      }
    };
    const itemNode = (item: ItemFact, row: number, detail: string) => {
      const id = `g${g}:item:${item.id}`;
      add({ id, kind: 'ITEM', lane: 'PLANT', title: item.code, detail, state: 'DONE', target: section('AFFECTED'), group: g, row });
      return id;
    };
    switch (chain.type) {
      case 'DELAY_RECEIPT': {
        const id = `g${g}:pol:${chain.line.id}`;
        const when = `${durationText(chain.deltaMinutes)} ${chain.deltaMinutes >= 0 ? 'late' : 'early'}`;
        add({
          id,
          kind: 'PURCHASE_ORDER_LINE',
          lane: 'PLANT',
          title: chain.line.code,
          detail: chain.line.supplier ? `${chain.line.supplier}, ${when}` : capitalise(when),
          state: 'DONE',
          target: section('AFFECTED'),
          group: g,
          row: 2,
        });
        link(DISRUPTION, id, EDGE_LABELS.DELAY_RECEIPT);
        if (chain.item) {
          const item = itemNode(chain.item, 1, chain.item.name);
          link(id, item, EDGE_LABELS.supplies);
          policy(chain.item.policy, item);
          needs(item, EDGE_LABELS.neededBy, chain.orders);
        } else {
          needs(id, EDGE_LABELS.neededBy, chain.orders);
        }
        break;
      }
      case 'EQUIPMENT_UNAVAILABLE': {
        const id = `g${g}:machine:${chain.machine.id}`;
        add({
          id,
          kind: 'MACHINE',
          lane: 'PLANT',
          title: chain.machine.code,
          detail: chain.detail,
          state: 'DONE',
          target: facts.optionScenarioId ? { type: 'TIMELINE', scenarioId: facts.optionScenarioId } : section('OPTIONS'),
          group: g,
          row: 2,
        });
        link(DISRUPTION, id, EDGE_LABELS.EQUIPMENT_UNAVAILABLE);
        policy(chain.policy, id);
        needs(id, EDGE_LABELS.plannedOn, chain.orders);
        break;
      }
      case 'QUALITY_BLOCK': {
        const id = itemNode(chain.item, 2, chain.detail);
        link(DISRUPTION, id, EDGE_LABELS.QUALITY_BLOCK);
        policy(chain.item.policy, id);
        needs(id, EDGE_LABELS.neededBy, chain.orders);
        break;
      }
      case 'PRIORITY_CHANGE': {
        const id = `g${g}:order:${chain.order.id}`;
        add({ id, kind: 'ORDER', lane: 'PLANT', title: chain.order.number, detail: chain.detail, state: 'DONE', ...(chain.order.atRisk ? { badge: AT_RISK } : {}), target: orderTarget(chain.order), group: g, row: 2 });
        link(DISRUPTION, id, EDGE_LABELS.PRIORITY_CHANGE);
        needs(id, EDGE_LABELS.pushesBack, chain.orders.filter((o) => o.id !== chain.order.id));
        break;
      }
    }
  });
  const moreChains = facts.chains.length - shownChains.length + Math.max(0, facts.moreEffects);
  if (moreChains > 0) {
    add({
      id: 'more:effects',
      kind: 'MORE',
      lane: 'PLANT',
      title: `+${moreChains} more`,
      detail: moreChains === 1 ? 'effect' : 'effects',
      state: 'DONE',
      target: section('OVERVIEW'),
      group: shownChains.length,
      row: 2,
    });
  }

  // Orders: those that break first, then by due date; each joined to every box it follows from.
  const orders = [...orderParents.values()].sort(
    (a, b) => Number(b.order.atRisk) - Number(a.order.atRisk) || a.order.due.localeCompare(b.order.due) || a.order.number.localeCompare(b.order.number),
  );
  orders.slice(0, LANE_CAP.orders).forEach(({ order, parents }, i) => {
    const id = `order:${order.id}`;
    add({
      id,
      kind: 'ORDER',
      lane: 'ORDERS',
      title: order.number,
      detail: [order.itemCode, dueText(order.due, tz)].filter(Boolean).join(', '),
      state: 'DONE',
      ...(order.atRisk ? { badge: AT_RISK } : {}),
      target: orderTarget(order),
      group: i,
      row: 0,
    });
    for (const p of parents) link(p.id, id, p.label);
  });
  if (orders.length > LANE_CAP.orders) {
    const more = orders.length - LANE_CAP.orders;
    add({ id: 'more:orders', kind: 'MORE', lane: 'ORDERS', title: `+${more} more`, detail: more === 1 ? 'order' : 'orders', state: 'DONE', target: section('AFFECTED'), group: LANE_CAP.orders, row: 0 });
  }

  // The decision, below the disruption, and the person who made it.
  const decision = facts.decision;
  if (decision) {
    const page = decision.page;
    add({
      id: 'decision',
      kind: 'DECISION',
      lane: 'CENTER',
      title: page ? 'Decision record' : 'Decision',
      detail: decision.scenarioName,
      state: 'DONE',
      target: page ? pageTarget(page.id) : section('APPROVAL'),
      group: 0,
      row: 1,
    });
    link(DISRUPTION, 'decision', page ? EDGE_LABELS.decidedIn : EDGE_LABELS.decided);
    if (ACCOUNT_ID.test(decision.decidedBy)) {
      const you = facts.viewerAccountId !== null && facts.viewerAccountId === decision.decidedBy;
      add({
        id: 'approver',
        kind: 'PERSON',
        lane: 'CENTER',
        title: you ? 'You' : 'Planner',
        detail: '',
        state: 'DONE',
        target: profile(decision.decidedBy),
        group: 0,
        row: 2,
      });
      link('decision', 'approver', decision.status === 'MODIFIED' ? EDGE_LABELS.chosenBy : EDGE_LABELS.approvedBy);
    }
  } else {
    add({ id: 'decision', kind: 'DECISION', lane: 'CENTER', title: 'Decision record', detail: 'Not yet: approve an option', state: 'PENDING', target: section('APPROVAL'), group: 0, row: 1 });
    link(DISRUPTION, 'decision', EDGE_LABELS.notYet);
  }

  // Jira: the action issues of the decision, then what only Teamwork Graph links to, each with its assignee.
  const graphPairs = new Set(found.graphLinks.filter((l) => l.item.kind === 'ISSUE').flatMap((l) => [`${l.from}>${l.item.id}`, `${l.item.id}>${l.from}`]));
  const confirmed = (a: string, b: string) => graphPairs.has(`${a}>${b}`);
  const actionKeys = (decision?.actions ?? []).map((a) => a.jiraIssueKey).filter((k): k is string => k !== null && found.issues.has(k));
  const actionSummary = new Map((decision?.actions ?? []).map((a) => [a.jiraIssueKey, a.summary]));
  const storedKeys = new Set([...found.links.disruptionKeys, ...found.links.actionKeys]);
  const storedPages = new Set(found.links.pages);
  const graphOnly: RelatedLookup['graphLinks'] = [];
  for (const l of found.graphLinks) {
    if (l.item.kind === 'ISSUE' ? storedKeys.has(l.item.id) : storedPages.has(l.item.id)) continue;
    if (graphOnly.some((g) => g.item.kind === l.item.kind && g.item.id === l.item.id)) continue;
    graphOnly.push(l);
  }
  // What the graph links to the disruption's own issue first: it says most about this disruption.
  graphOnly.sort((a, b) => Number(a.from !== key) - Number(b.from !== key));
  const issueBoxes: Array<{ id: string; node: Omit<GraphNode, 'group' | 'row'>; from: string; inward: boolean; source: GraphEdge['source']; assignee: ReturnType<typeof assigneeOf> }> = [
    ...actionKeys.map((k) => ({
      id: `issue:${k}`,
      node: { id: `issue:${k}`, kind: 'ISSUE' as const, lane: 'ISSUES' as const, title: k, detail: found.issues.get(k)?.summary || actionSummary.get(k) || '', state: 'DONE' as const, target: issueTarget(k) },
      from: DISRUPTION,
      inward: false,
      source: (key && confirmed(key, k) ? 'GRAPH' : 'QORREN') as GraphEdge['source'],
      assignee: assigneeOf(k),
    })),
    ...graphOnly.map(({ from, item, inward }) => {
      const id = item.kind === 'ISSUE' ? `issue:${item.id}` : `page:${item.id}`;
      const target: GraphTarget | null =
        item.kind === 'ISSUE' ? issueTarget(item.id) : isSitePath(item.href) ? { type: 'PAGE', pageId: item.id, href: item.href } : pageTarget(item.id);
      return {
        id,
        node: { id, kind: item.kind === 'ISSUE' ? ('ISSUE' as const) : ('PAGE' as const), lane: 'ISSUES' as const, title: item.kind === 'ISSUE' ? item.id : item.title ?? `Page ${item.id}`, detail: item.kind === 'ISSUE' ? item.title ?? '' : 'Confluence page', state: 'DONE' as const, target },
        from: from === key ? DISRUPTION : `issue:${from}`,
        inward: inward === true,
        source: 'GRAPH' as const,
        assignee: null,
      };
    }),
  ];
  const shownIssues = issueBoxes.slice(0, LANE_CAP.issues);
  shownIssues.forEach((box, g) => {
    add({ ...box.node, group: g, row: 0 });
    // A work item that links to the disruption's issue points at it; the rest point away from it.
    if (has(box.from)) {
      if (box.inward) link(box.id, box.from, EDGE_LABELS.linked, box.source);
      else link(box.from, box.id, EDGE_LABELS.linked, box.source);
    }
    if (box.assignee) {
      const { person, source } = box.assignee;
      const id = `person:${person.accountId}@${box.id}`;
      add({ id, kind: 'PERSON', lane: 'ISSUES', title: person.displayName, detail: '', state: 'DONE', target: profile(person.accountId), group: g, row: 1 });
      link(box.id, id, EDGE_LABELS.assignee, source);
    }
  });
  if (issueBoxes.length > LANE_CAP.issues) {
    const more = issueBoxes.length - LANE_CAP.issues;
    add({ id: 'more:issues', kind: 'MORE', lane: 'ISSUES', title: `+${more} more`, detail: 'in the list below', state: 'DONE', target: null, group: LANE_CAP.issues, row: 0 });
  }
  if (actionKeys.length === 0) {
    const g = Math.min(shownIssues.length, LANE_CAP.issues) + (issueBoxes.length > LANE_CAP.issues ? 1 : 0);
    add({
      id: 'pending:actions',
      kind: 'ISSUE',
      lane: 'ISSUES',
      title: 'Follow-up actions',
      detail: decision ? 'Not created in Jira yet' : 'Not yet: drafted after approval',
      state: 'PENDING',
      target: section('APPROVAL'),
      group: g,
      row: 0,
    });
    link(DISRUPTION, 'pending:actions', EDGE_LABELS.notYet);
  }

  return { nodes, edges, graphRead: found.gap === null };
}

/** A person's profile on this site. */
export const profileHref = (accountId: string) => `/jira/people/${encodeURIComponent(accountId)}`;

/* Reading the facts. */

const ORDERS_READ = 50;

async function orderRows(execute: Execute, query: string, params: unknown[], atRisk: Set<string>): Promise<OrderFact[]> {
  const rows = await select<Row>(execute, query, params);
  return rows.map((r) => ({ id: text(r.production_order_id), number: text(r.order_number), itemCode: text(r.item_code), due: timeText(r.due_date), atRisk: atRisk.has(text(r.production_order_id)) }));
}

const ORDER_COLUMNS = 'po.production_order_id, po.order_number, po.due_date, i.item_code';

/** The orders that need an item, from the original plan's material requirements. */
function ordersNeeding(execute: Execute, runId: string | null, itemId: string, atRisk: Set<string>): Promise<OrderFact[]> {
  if (!runId) return Promise.resolve([]);
  return orderRows(
    execute,
    `SELECT ${ORDER_COLUMNS} FROM core_production_order po JOIN core_item i ON i.item_id = po.item_id ` +
      'WHERE po.production_order_id IN (SELECT mr.production_order_id FROM fact_material_requirement mr WHERE mr.calculation_run_id = ? AND mr.item_id = ?) ' +
      `ORDER BY po.due_date, po.order_number LIMIT ${ORDERS_READ}`,
    [runId, itemId],
    atRisk,
  );
}

/** The open orders with an operation planned on a machine during its outage, in the plan before the disruption. */
function ordersOnMachine(execute: Execute, machineId: string, start: string, end: string | null, atRisk: Set<string>): Promise<OrderFact[]> {
  return orderRows(
    execute,
    `SELECT ${ORDER_COLUMNS} FROM core_production_order po JOIN core_item i ON i.item_id = po.item_id ` +
      "WHERE po.status NOT IN ('COMPLETED', 'CANCELLED') AND po.production_order_id IN (SELECT op.production_order_id FROM core_production_order_operation op " +
      `WHERE op.equipment_id = ? AND op.status <> 'COMPLETED' AND op.planned_end > ?${end ? ' AND op.planned_start < ?' : ''}) ` +
      `ORDER BY po.due_date, po.order_number LIMIT ${ORDERS_READ}`,
    end ? [machineId, start, end] : [machineId, start],
    atRisk,
  );
}

/** The orders a reprioritised order pushes back: on its machines, starting later than planned in the chosen option. */
function ordersPushedBack(execute: Execute, scenarioId: string | null, orderId: string, atRisk: Set<string>): Promise<OrderFact[]> {
  if (!scenarioId) return Promise.resolve([]);
  return orderRows(
    execute,
    `SELECT ${ORDER_COLUMNS} FROM core_production_order po JOIN core_item i ON i.item_id = po.item_id ` +
      'WHERE po.production_order_id <> ? AND po.production_order_id IN (SELECT so.production_order_id FROM schedule_operation so WHERE so.scenario_id = ? ' +
      'AND so.baseline_start IS NOT NULL AND so.scheduled_start > so.baseline_start ' +
      'AND so.equipment_id IN (SELECT t.equipment_id FROM schedule_operation t WHERE t.scenario_id = ? AND t.production_order_id = ?)) ' +
      `ORDER BY po.due_date, po.order_number LIMIT ${ORDERS_READ}`,
    [orderId, scenarioId, scenarioId, orderId],
    atRisk,
  );
}

const SAFETY_STOCK = 'Safety stock policy';
const CHANGEOVER = 'Changeover rules';
const BREAKDOWN = 'Breakdown procedure';

async function itemFact(execute: Execute, itemId: string): Promise<ItemFact | null> {
  const [r] = await select<Row>(execute, 'SELECT item_id, item_code, item_name, safety_stock_page_id FROM core_item WHERE item_id = ?', [itemId]);
  if (!r) return null;
  const page = optText(r.safety_stock_page_id);
  return { id: text(r.item_id), code: text(r.item_code), name: text(r.item_name), policy: page ? { pageId: page, label: SAFETY_STOCK } : null };
}

/** What the diagram needs from Qorren's tables, for one disruption. Null when it doesn't exist. */
export async function readGraphFacts(execute: Execute, disruptionId: string, viewerAccountId: string | null): Promise<GraphFacts | null> {
  const [d] = await select<Row>(
    execute,
    'SELECT d.disruption_id, d.jira_issue_key, p.timezone FROM operational_disruption d LEFT JOIN core_plant p ON p.plant_id = d.plant_id WHERE d.disruption_id = ?',
    [disruptionId],
  );
  if (!d) return null;
  const timezone = text(d.timezone) || 'UTC';
  const effects: StoredEffect[] = (await readEffects(execute, [disruptionId])).get(disruptionId) ?? [];

  const root = await currentSetRoot(execute, disruptionId);
  const rootId = root && isComputed(text(root.status)) ? text(root.scenario_id) : null;
  const runId = rootId ? await latestRun(execute, rootId) : null;
  const atRisk = new Set(rootId ? (await affectedOrders(execute, rootId)).map((o) => o.productionOrderId) : []);

  const decision = (await readDecisions(execute, disruptionId, timezone)).find((x) => x.status === 'APPROVED' || x.status === 'MODIFIED') ?? null;
  let optionScenarioId = decision?.scenarioId ?? null;
  if (!optionScenarioId && root) {
    const [rec] = await select<Row>(
      execute,
      "SELECT r.scenario_id FROM schedule_recommendation r JOIN schedule_scenario s ON s.scenario_id = r.scenario_id WHERE r.status = 'PROPOSED' AND s.parent_scenario_id = ? " +
        'ORDER BY r.created_at DESC, r.recommendation_id LIMIT 1',
      [text(root.scenario_id)],
    );
    optionScenarioId = rec ? text(rec.scenario_id) : null;
  }

  const chains: ChainFact[] = [];
  for (const stored of effects.slice(0, LANE_CAP.chains)) {
    const e = stored.effect;
    switch (e.type) {
      case 'DELAY_RECEIPT': {
        const [line] = await select<Row>(execute, 'SELECT purchase_order_line_id, source_record_id, supplier_id, item_id FROM core_purchase_order_line WHERE purchase_order_line_id = ?', [
          e.purchaseOrderLineId,
        ]);
        if (!line) break;
        const item = await itemFact(execute, text(line.item_id));
        chains.push({
          type: 'DELAY_RECEIPT',
          line: { id: text(line.purchase_order_line_id), code: text(line.source_record_id), supplier: optText(line.supplier_id) },
          deltaMinutes: e.deltaMinutes,
          item,
          orders: item ? await ordersNeeding(execute, runId, item.id, atRisk) : [],
        });
        break;
      }
      case 'EQUIPMENT_UNAVAILABLE': {
        const [m] = await select<Row>(execute, 'SELECT equipment_id, equipment_code, equipment_name, work_center_id FROM core_equipment WHERE equipment_id = ?', [e.equipmentId]);
        if (!m) break;
        // The work center's breakdown procedure governs a machine that is down; without one, its changeover rules.
        const [procedure] = await select<Row>(execute, 'SELECT breakdown_page_id FROM core_work_center WHERE work_center_id = ? AND breakdown_page_id IS NOT NULL', [
          text(m.work_center_id),
        ]);
        const [rule] = procedure
          ? []
          : await select<Row>(
              execute,
              'SELECT policy_page_id FROM core_changeover_rule WHERE work_center_id = ? AND policy_page_id IS NOT NULL ORDER BY policy_page_id LIMIT 1',
              [text(m.work_center_id)],
            );
        const [w] = await select<Row>(execute, 'SELECT window_start, window_end FROM disruption_effect WHERE effect_id = ?', [stored.effectId]);
        const code = text(m.equipment_code);
        chains.push({
          type: 'EQUIPMENT_UNAVAILABLE',
          machine: { id: text(m.equipment_id), code, name: text(m.equipment_name) },
          detail: capitalise(stored.text.startsWith(`${code} `) ? stored.text.slice(code.length + 1) : stored.text),
          policy: procedure ? { pageId: text(procedure.breakdown_page_id), label: BREAKDOWN } : rule ? { pageId: text(rule.policy_page_id), label: CHANGEOVER } : null,
          orders: w ? await ordersOnMachine(execute, text(m.equipment_id), timeText(w.window_start), optText(w.window_end) ? timeText(w.window_end) : null, atRisk) : [],
        });
        break;
      }
      case 'QUALITY_BLOCK': {
        const item = await itemFact(execute, e.itemId);
        if (!item) break;
        chains.push({ type: 'QUALITY_BLOCK', item, detail: `${formatDecimal(e.qty).replace(/\.?0+$/, '')} on quality hold`, orders: await ordersNeeding(execute, runId, item.id, atRisk) });
        break;
      }
      case 'PRIORITY_CHANGE': {
        const [o] = await select<Row>(
          execute,
          `SELECT ${ORDER_COLUMNS} FROM core_production_order po JOIN core_item i ON i.item_id = po.item_id WHERE po.production_order_id = ?`,
          [e.orderId],
        );
        if (!o) break;
        const order: OrderFact = { id: text(o.production_order_id), number: text(o.order_number), itemCode: text(o.item_code), due: timeText(o.due_date), atRisk: atRisk.has(text(o.production_order_id)) };
        chains.push({ type: 'PRIORITY_CHANGE', order, detail: `To priority ${e.newPriority}`, orders: await ordersPushedBack(execute, optionScenarioId, order.id, atRisk) });
        break;
      }
    }
  }

  return {
    disruption: { jiraIssueKey: optText(d.jira_issue_key), title: effects.length > 0 ? effects.map((x) => x.text).join('; ') : 'No active effects' },
    timezone,
    chains,
    // Effects past the cap are only counted: the "+N more" box needs their number, not their rows.
    moreEffects: Math.max(0, effects.length - LANE_CAP.chains),
    decision,
    optionScenarioId,
    viewerAccountId: viewerAccountId && ACCOUNT_ID.test(viewerAccountId) ? viewerAccountId : null,
  };
}

export interface GraphOptions extends RelatedOptions {
  /** The signed-in user, from the Forge context: the approver box says "You" for them. */
  viewerAccountId: string | null;
}

/** Related work for one disruption: the list and the diagram, from one look-up. */
export async function readRelatedGraph(execute: Execute, atl: Atlassian, graph: GraphRequest, disruptionId: unknown, opts: GraphOptions): Promise<RelatedWorkView> {
  const id = parseId(disruptionId);
  const facts = id ? await readGraphFacts(execute, id, opts.viewerAccountId) : null;
  if (!id || !facts) return { work: { source: 'STORED', message: 'That disruption no longer exists.', items: [] }, graph: { nodes: [], edges: [], graphRead: false } };
  const [found, maintainers] = await Promise.all([lookUpRelated(execute, atl, graph, id, opts), lookUpContributors(graph, policyPages(facts), opts)]);
  return { work: relatedList(found), graph: buildRelatedGraph(facts, found, maintainers) };
}

/** The policy pages the diagram shows, in order, each once. */
export function policyPages(facts: GraphFacts): string[] {
  const ids = facts.chains.slice(0, LANE_CAP.chains).flatMap((c) => {
    if (c.type === 'DELAY_RECEIPT') return c.item?.policy ? [c.item.policy.pageId] : [];
    if (c.type === 'EQUIPMENT_UNAVAILABLE') return c.policy ? [c.policy.pageId] : [];
    if (c.type === 'QUALITY_BLOCK') return c.item.policy ? [c.item.policy.pageId] : [];
    return [];
  });
  return [...new Set(ids)];
}

/** For tests and the brief: the order IDs a graph shows. */
export const graphOrderIds = (g: RelatedGraph): string[] => g.nodes.filter((n) => n.lane === 'ORDERS' && n.kind === 'ORDER').map((n) => n.id.slice('order:'.length));

