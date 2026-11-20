// Related work as a diagram (build plan, Phase 4.1): the graph built from a disruption's facts, for each
// kind of effect, the layout, the drawing as a tree, and the checks on every message across the Frame.

import { describe, expect, it } from 'vitest';
import { buildRelatedGraph, durationText, dueText, type ChainFact, type GraphFacts, type OrderFact } from '../src/graph/related-graph';
import type { RelatedLookup } from '../src/graph/related';
import type { DecisionView } from '../src/shared/integrations';
import {
  isSitePath,
  LANE_CAP,
  parseGraph,
  parseGraphMessage,
  parseOpen,
  parseReady,
  parseTarget,
  targetWords,
  type GraphNode,
  type RelatedGraph,
} from '../src/shared/related-graph';
import { clip, FRAME_CHROME, frameHeight, initials, layoutGraph, nodeHeight } from '../src/frame/related-graph/layout';
import { graphView, nodeName, type ViewNode } from '../src/frame/related-graph/view';

const order = (id: string, number: string, due: string, atRisk = false): OrderFact => ({ id, number, itemCode: 'ASM-100', due, atRisk });
const MO1 = order('o-1', 'MO-1001', '2026-12-10 08:00:00', true);
const MO2 = order('o-2', 'MO-1002', '2026-12-08 08:00:00');
const MO3 = order('o-3', 'MO-1003', '2026-12-12 08:00:00', true);
const MO4 = order('o-4', 'MO-1004', '2026-12-14 08:00:00');

const DELAY: ChainFact = {
  type: 'DELAY_RECEIPT',
  line: { id: 'pol-1', code: 'POL-3001', supplier: 'SUP-CAST' },
  deltaMinutes: 1080,
  item: { id: 'i-1', code: 'HSG-200', name: 'Housing', policy: { pageId: '9001', label: 'Safety stock policy' } },
  orders: [MO1, MO2],
};
const MACHINE: ChainFact = {
  type: 'EQUIPMENT_UNAVAILABLE',
  machine: { id: 'eq-2', code: 'ASM-02', name: 'Assembly cell 2' },
  detail: 'Down from Dec 9, 6 AM, for 8 h',
  policy: { pageId: '9002', label: 'Changeover rules' },
  orders: [MO2, MO3],
};
const QUALITY: ChainFact = { type: 'QUALITY_BLOCK', item: { id: 'i-2', code: 'BRG-10', name: 'Bearing', policy: null }, detail: '40 on quality hold', orders: [MO4] };
const PRIORITY: ChainFact = { type: 'PRIORITY_CHANGE', order: MO3, detail: 'To priority 1', orders: [MO1, MO3] };

const facts = (chains: ChainFact[], over: Partial<GraphFacts> = {}): GraphFacts => ({
  disruption: { jiraIssueKey: 'QRN-1', title: 'POL-3001 (HSG-200) 1,080 minutes late' },
  timezone: 'Asia/Manila',
  chains,
  moreEffects: 0,
  decision: null,
  optionScenarioId: 's-b',
  viewerAccountId: 'acc-1',
  ...over,
});

const NOT_SET_UP = (): Pick<RelatedLookup, 'links' | 'issues' | 'gap' | 'graphLinks'> => ({
  links: { disruptionKeys: ['QRN-1'], actionKeys: [], pages: [] },
  issues: new Map([['QRN-1', { id: '10001', summary: 'POL-3001 late', assignee: null }]]),
  gap: 'NOT_SET_UP',
  graphLinks: [],
});

const DECISION: DecisionView = {
  decisionId: 'dec-1',
  scenarioId: 's-b',
  scenarioName: 'Option B · Keep the sequence',
  status: 'APPROVED',
  rationale: null,
  decidedBy: 'acc-1',
  decidedAt: '2026-11-18 09:00:00',
  actions: [
    { actionId: 'a-1', type: 'CONTACT_SUPPLIER', summary: 'Chase SUP-CAST', description: '', ownerId: null, dueDate: null, jiraIssueKey: 'QRN-2', status: 'OPEN' },
    { actionId: 'a-2', type: 'UPDATE_SCHEDULE', summary: 'Move MO-1002', description: '', ownerId: null, dueDate: null, jiraIssueKey: 'QRN-3', status: 'OPEN' },
    { actionId: 'a-3', type: 'UPDATE_SCHEDULE', summary: 'Not created yet', description: '', ownerId: null, dueDate: null, jiraIssueKey: null, status: 'PROPOSED' },
  ],
  page: { id: '5005', version: 1, href: '/wiki/pages/viewpage.action?pageId=5005' },
};

const DECIDED = (): Pick<RelatedLookup, 'links' | 'issues' | 'gap' | 'graphLinks'> => ({
  links: { disruptionKeys: ['QRN-1'], actionKeys: ['QRN-2', 'QRN-3'], pages: ['5005'] },
  issues: new Map([
    ['QRN-1', { id: '10001', summary: 'POL-3001 late', assignee: null }],
    ['QRN-2', { id: '10002', summary: 'Chase SUP-CAST for POL-3001', assignee: { accountId: 'acc-7', displayName: 'Ana Reyes' } }],
    ['QRN-3', { id: '10003', summary: 'Move MO-1002 to ASM-01', assignee: null }],
  ]),
  gap: null,
  graphLinks: [
    { from: 'QRN-1', item: { kind: 'ISSUE', id: 'QRN-2', title: 'Chase SUP-CAST for POL-3001', href: '/browse/QRN-2', via: 'Teamwork Graph, linked to QRN-1' } },
    { from: 'QRN-2', item: { kind: 'ISSUE', id: 'SUP-44', title: 'Casting supplier capacity', href: '/browse/SUP-44', via: 'Teamwork Graph, linked to QRN-2' } },
  ],
});

const node = (g: RelatedGraph, id: string) => {
  const n = g.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`no node ${id} in ${g.nodes.map((x) => x.id).join(', ')}`);
  return n;
};
const edge = (g: RelatedGraph, from: string, to: string) => g.edges.find((e) => e.from === from && e.to === to);

describe('the related work graph', () => {
  it('follows a late delivery: the purchase order line, the part it supplies, its policy and the orders that need it', () => {
    const g = buildRelatedGraph(facts([DELAY]), NOT_SET_UP());
    expect(node(g, 'disruption')).toMatchObject({ lane: 'CENTER', title: 'QRN-1', target: { type: 'ISSUE', key: 'QRN-1', href: '/browse/QRN-1' } });
    expect(node(g, 'g0:pol:pol-1')).toMatchObject({ kind: 'PURCHASE_ORDER_LINE', lane: 'PLANT', title: 'POL-3001', detail: 'SUP-CAST, 18 h late', row: 2, target: { type: 'SECTION', section: 'AFFECTED' } });
    expect(node(g, 'g0:item:i-1')).toMatchObject({ kind: 'ITEM', title: 'HSG-200', detail: 'Housing', row: 1 });
    expect(node(g, 'g0:policy:9001')).toMatchObject({ kind: 'POLICY', row: 0, target: { type: 'PAGE', pageId: '9001', href: '/wiki/pages/viewpage.action?pageId=9001' } });
    expect(edge(g, 'disruption', 'g0:pol:pol-1')?.label).toBe('Delayed');
    expect(edge(g, 'g0:pol:pol-1', 'g0:item:i-1')?.label).toBe('Supplies');
    expect(edge(g, 'g0:item:i-1', 'g0:policy:9001')?.label).toBe('Governed by');
    expect(edge(g, 'g0:item:i-1', 'order:o-1')?.label).toBe('Needed by');
    // At risk first, then by due date.
    expect(g.nodes.filter((n) => n.lane === 'ORDERS').map((n) => n.title)).toEqual(['MO-1001', 'MO-1002']);
    expect(node(g, 'order:o-2').badge).toBeUndefined();
    expect(node(g, 'order:o-1')).toMatchObject({ detail: 'ASM-100, Due Dec 10', badge: 'At risk', target: { type: 'ORDER', orderId: 'o-1', orderNumber: 'MO-1001' } });
  });

  it('follows a machine down: the machine opens the option schedule, with its changeover rules and the orders planned on it', () => {
    const g = buildRelatedGraph(facts([MACHINE]), NOT_SET_UP());
    expect(node(g, 'g0:machine:eq-2')).toMatchObject({ kind: 'MACHINE', title: 'ASM-02', detail: 'Down from Dec 9, 6 AM, for 8 h', target: { type: 'TIMELINE', scenarioId: 's-b' } });
    expect(edge(g, 'disruption', 'g0:machine:eq-2')?.label).toBe('Down');
    expect(edge(g, 'g0:machine:eq-2', 'g0:policy:9002')?.label).toBe('Governed by');
    expect(edge(g, 'g0:machine:eq-2', 'order:o-3')?.label).toBe('Planned on it');
    // Before any option is computed, the machine opens Scenario Analysis instead.
    const early = buildRelatedGraph(facts([MACHINE], { optionScenarioId: null }), NOT_SET_UP());
    expect(node(early, 'g0:machine:eq-2').target).toEqual({ type: 'SECTION', section: 'OPTIONS' });
  });

  it('follows a quality hold: the held part, with what is held, and the orders that need it', () => {
    const g = buildRelatedGraph(facts([QUALITY]), NOT_SET_UP());
    expect(node(g, 'g0:item:i-2')).toMatchObject({ kind: 'ITEM', title: 'BRG-10', detail: '40 on quality hold', row: 2 });
    expect(edge(g, 'disruption', 'g0:item:i-2')?.label).toBe('On hold');
    expect(edge(g, 'g0:item:i-2', 'order:o-4')?.label).toBe('Needed by');
    expect(g.nodes.some((n) => n.kind === 'POLICY')).toBe(false);
  });

  it('follows a priority change: the order, and the orders it pushes back, never itself', () => {
    const g = buildRelatedGraph(facts([PRIORITY]), NOT_SET_UP());
    expect(node(g, 'g0:order:o-3')).toMatchObject({ kind: 'ORDER', lane: 'PLANT', detail: 'To priority 1', target: { type: 'ORDER', orderId: 'o-3' } });
    expect(edge(g, 'disruption', 'g0:order:o-3')?.label).toBe('Reprioritised');
    expect(edge(g, 'g0:order:o-3', 'order:o-1')?.label).toBe('Pushes back');
    expect(g.nodes.some((n) => n.id === 'order:o-3')).toBe(false);
  });

  it('joins an order to every effect it follows from, and gives each effect its own group', () => {
    const g = buildRelatedGraph(facts([DELAY, MACHINE]), NOT_SET_UP());
    expect(node(g, 'g0:pol:pol-1').group).toBe(0);
    expect(node(g, 'g1:machine:eq-2').group).toBe(1);
    // MO-1002 needs the part and is planned on the machine: one box, two lines.
    expect(g.nodes.filter((n) => n.id === 'order:o-2')).toHaveLength(1);
    expect(edge(g, 'g0:item:i-1', 'order:o-2')).toBeDefined();
    expect(edge(g, 'g1:machine:eq-2', 'order:o-2')).toBeDefined();
  });

  it('caps each lane and counts the rest in a "+N more" box', () => {
    const many = Array.from({ length: 7 }, (_, i) => order(`m-${i}`, `MO-20${i}`, `2026-12-1${i} 08:00:00`));
    // Seven orders need the part, two more are planned on the machine and one needs the held part.
    const g = buildRelatedGraph(facts([{ ...DELAY, orders: many }, MACHINE, QUALITY], { moreEffects: 2 }), NOT_SET_UP());
    expect(g.nodes.filter((n) => n.lane === 'ORDERS' && n.kind === 'ORDER')).toHaveLength(LANE_CAP.orders);
    expect(node(g, 'more:orders')).toMatchObject({ title: `+${7 + 3 - LANE_CAP.orders} more`, target: { type: 'SECTION', section: 'AFFECTED' } });
    expect(node(g, 'more:effects')).toMatchObject({ title: '+2 more', detail: 'effects' });
  });

  it('shows the steps not taken yet as placeholders before a decision, and no Teamwork Graph line', () => {
    const g = buildRelatedGraph(facts([DELAY]), NOT_SET_UP());
    expect(node(g, 'decision')).toMatchObject({ state: 'PENDING', detail: 'Not yet: approve an option', target: { type: 'SECTION', section: 'APPROVAL' } });
    expect(node(g, 'pending:actions')).toMatchObject({ state: 'PENDING', lane: 'ISSUES' });
    expect(edge(g, 'disruption', 'decision')?.label).toBe('Not yet');
    expect(g.edges.every((e) => e.source === 'QORREN')).toBe(true);
    expect(g.graphRead).toBe(false);
  });

  it('after a decision: the record page, who approved it, the action issues with assignees, and solid lines only where the graph confirmed them', () => {
    const g = buildRelatedGraph(facts([DELAY], { decision: DECISION }), DECIDED());
    expect(node(g, 'decision')).toMatchObject({ state: 'DONE', title: 'Decision record', target: { type: 'PAGE', pageId: '5005' } });
    expect(edge(g, 'disruption', 'decision')?.label).toBe('Decided in');
    expect(node(g, 'approver')).toMatchObject({ kind: 'PERSON', title: 'You', target: { type: 'PROFILE', accountId: 'acc-1', href: '/jira/people/acc-1' } });
    expect(edge(g, 'decision', 'approver')?.label).toBe('Approved by');
    // QRN-2 the graph confirmed; QRN-3 only Qorren knows of.
    expect(edge(g, 'disruption', 'issue:QRN-2')?.source).toBe('GRAPH');
    expect(edge(g, 'disruption', 'issue:QRN-3')?.source).toBe('QORREN');
    expect(node(g, 'issue:QRN-2').detail).toBe('Chase SUP-CAST for POL-3001');
    expect(node(g, 'person:acc-7@issue:QRN-2')).toMatchObject({ title: 'Ana Reyes', group: 0, row: 1, target: { type: 'PROFILE', accountId: 'acc-7' } });
    // Found only through the graph, from an action issue.
    expect(edge(g, 'issue:QRN-2', 'issue:SUP-44')).toMatchObject({ source: 'GRAPH', label: 'Linked' });
    expect(g.nodes.some((n) => n.id === 'pending:actions')).toBe(false);
    expect(g.graphRead).toBe(true);
    // Another planner approved it, and modified the recommendation: their box says Planner.
    const other = buildRelatedGraph(facts([DELAY], { decision: { ...DECISION, status: 'MODIFIED', decidedBy: 'acc-9', page: null } }), DECIDED());
    expect(node(other, 'approver').title).toBe('Planner');
    expect(edge(other, 'decision', 'approver')?.label).toBe('Chosen by');
    expect(node(other, 'decision')).toMatchObject({ title: 'Decision', target: { type: 'SECTION', section: 'APPROVAL' } });
  });

  it('shows who Teamwork Graph says owns the work: solid when the graph agrees with Jira, dashed when only Jira knows', () => {
    const lookup = DECIDED();
    lookup.issues.set('QRN-1', { id: '10001', summary: 'POL-3001 late', assignee: { accountId: 'acc-1', displayName: 'Ephraim Cabanlit' } });
    const g = buildRelatedGraph(facts([DELAY], { decision: DECISION }), {
      ...lookup,
      graphAssignees: new Map([
        ['QRN-1', [{ accountId: 'acc-1', name: 'Ephraim Cabanlit' }]],
        // QRN-2 in Jira is Ana; the graph hasn't caught up: Jira wins, the line stays dashed.
        ['QRN-2', [{ accountId: 'acc-8', name: 'Ben Cruz' }]],
        // QRN-3 has no assignee in Jira's answer, but the graph knows one.
        ['QRN-3', [{ accountId: 'acc-9', name: 'Carla Diaz' }]],
      ]),
    });
    expect(node(g, 'owner')).toMatchObject({ kind: 'PERSON', lane: 'CENTER', title: 'Ephraim Cabanlit', row: -1, target: { type: 'PROFILE', accountId: 'acc-1' } });
    expect(edge(g, 'disruption', 'owner')).toMatchObject({ label: 'Assignee', source: 'GRAPH' });
    expect(edge(g, 'issue:QRN-2', 'person:acc-7@issue:QRN-2')?.source).toBe('QORREN');
    expect(node(g, 'person:acc-9@issue:QRN-3').title).toBe('Carla Diaz');
    expect(edge(g, 'issue:QRN-3', 'person:acc-9@issue:QRN-3')?.source).toBe('GRAPH');
    // Without the graph's answer, the owner still shows, from Jira, dashed.
    const jiraOnly = buildRelatedGraph(facts([DELAY], { decision: DECISION }), lookup);
    expect(edge(jiraOnly, 'disruption', 'owner')?.source).toBe('QORREN');
    // The owner sits above the disruption, the decision below it.
    const placed = layoutGraph(g).nodes;
    const y = (id: string) => placed.find((p) => p.node.id === id)!.y;
    expect(y('owner')).toBeLessThan(y('disruption'));
    expect(y('disruption')).toBeLessThan(y('decision'));
  });

  it('points a work item that links to the disruption issue at it, and draws who keeps each policy above it', () => {
    const lookup = DECIDED();
    lookup.graphLinks.push({ from: 'QRN-1', inward: true, item: { kind: 'ISSUE', id: 'MNT-12', title: 'ASM-02 vibration', href: '/browse/MNT-12', via: 'Teamwork Graph, links to QRN-1' } });
    const maintainers = new Map([
      ['9001', [{ accountId: 'acc-5', name: 'Carla Diaz' }, { accountId: 'acc-6', name: 'Dan Uy' }]],
      ['9002', []],
    ]);
    const g = buildRelatedGraph(facts([DELAY, MACHINE], { decision: DECISION }), lookup, maintainers);
    expect(edge(g, 'issue:MNT-12', 'disruption')).toMatchObject({ source: 'GRAPH', label: 'Linked' });
    expect(edge(g, 'disruption', 'issue:MNT-12')).toBeUndefined();
    expect(node(g, 'g0:policy:9001:by')).toMatchObject({
      kind: 'PERSON',
      lane: 'PLANT',
      title: 'Carla Diaz +1',
      detail: '2 people wrote or edited this page',
      row: -1,
      target: { type: 'PROFILE', accountId: 'acc-5', href: '/jira/people/acc-5' },
    });
    expect(edge(g, 'g0:policy:9001', 'g0:policy:9001:by')).toMatchObject({ label: 'Maintained by', source: 'GRAPH' });
    // The graph answered for the changeover page with nobody: no box.
    expect(g.nodes.some((n) => n.id === 'g1:policy:9002:by')).toBe(false);
    const placed = layoutGraph(g).nodes;
    const y = (id: string) => placed.find((p) => p.node.id === id)!.y;
    expect(y('g0:policy:9001:by')).toBeLessThan(y('g0:policy:9001'));
    expect(nodeName(node(g, 'g0:policy:9001:by'))).toMatch(/^Person: Carla Diaz \+1, 2 people wrote or edited this page\./);
  });

  it('opens the overview when the disruption has no Jira issue', () => {
    const g = buildRelatedGraph(facts([QUALITY], { disruption: { jiraIssueKey: null, title: 'BRG-10 on hold' } }), { ...NOT_SET_UP(), links: { disruptionKeys: [], actionKeys: [], pages: [] }, issues: new Map() });
    expect(node(g, 'disruption')).toMatchObject({ title: 'Disruption', target: { type: 'SECTION', section: 'OVERVIEW' } });
  });

  it('is the same graph for the same facts, and every line joins two boxes in it', () => {
    for (const chains of [[DELAY], [MACHINE], [QUALITY], [PRIORITY], [DELAY, MACHINE, QUALITY, PRIORITY]]) {
      // With the people Teamwork Graph adds above the disruption and above each policy (row -1).
      const people = () => {
        const lookup = DECIDED();
        lookup.issues.set('QRN-1', { id: '10001', summary: 'POL-3001 late', assignee: { accountId: 'acc-1', displayName: 'Ephraim Cabanlit' } });
        return { ...lookup, graphAssignees: new Map([['QRN-1', [{ accountId: 'acc-1', name: 'Ephraim Cabanlit' }]]]) };
      };
      const keepers = new Map([['9001', [{ accountId: 'acc-5', name: 'Carla Diaz' }]], ['9002', [{ accountId: 'acc-6', name: 'Dan Uy' }]]]);
      const a = buildRelatedGraph(facts(chains, { decision: DECISION }), people(), keepers);
      const b = buildRelatedGraph(facts(chains, { decision: DECISION }), people(), keepers);
      expect(a.nodes.some((n) => n.id === 'owner')).toBe(true);
      expect(a).toEqual(b);
      const ids = new Set(a.nodes.map((n) => n.id));
      expect(ids.size).toBe(a.nodes.length);
      for (const e of a.edges) expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
      // What crosses the Frame is checked field by field: the graph passes its own check unchanged.
      expect(parseGraph(JSON.parse(JSON.stringify(a)))).toEqual(a);
    }
  });

  it('words durations and due dates for the boxes', () => {
    expect(durationText(1080)).toBe('18 h');
    expect(durationText(65)).toBe('1 h 5 min');
    expect(durationText(-45)).toBe('45 min');
    expect(dueText('2026-12-09 20:00:00', 'Asia/Manila')).toBe('Due Dec 10');
    expect(dueText('nonsense', 'UTC')).toBe('');
  });
});

describe('the diagram layout', () => {
  const full = buildRelatedGraph(facts([DELAY, MACHINE, QUALITY], { decision: DECISION, moreEffects: 1 }), DECIDED());

  it('puts no two boxes on top of each other, and keeps every box inside the picture', () => {
    for (const g of [full, buildRelatedGraph(facts([PRIORITY]), NOT_SET_UP())]) {
      const l = layoutGraph(g);
      expect(l.nodes).toHaveLength(g.nodes.length);
      for (const p of l.nodes) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.x + p.w).toBeLessThanOrEqual(l.width);
        expect(p.y + p.h).toBeLessThanOrEqual(l.height);
        expect(p.h).toBe(nodeHeight(p.node));
      }
      for (const a of l.nodes) {
        for (const b of l.nodes) {
          if (a === b) continue;
          const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
          expect(apart, `${a.node.id} overlaps ${b.node.id}`).toBe(true);
        }
      }
    }
  });

  it('reads left to right: orders, plant, disruption, Jira; and stacks a chain policy over part over line', () => {
    const l = layoutGraph(full);
    const at = (id: string) => l.nodes.find((p) => p.node.id === id)!;
    expect(at('order:o-1').x).toBeLessThan(at('g0:pol:pol-1').x);
    expect(at('g0:pol:pol-1').x).toBeLessThan(at('disruption').x);
    expect(at('disruption').x).toBeLessThan(at('issue:QRN-2').x);
    expect(at('g0:policy:9001').y).toBeLessThan(at('g0:item:i-1').y);
    expect(at('g0:item:i-1').y).toBeLessThan(at('g0:pol:pol-1').y);
    expect(at('disruption').y).toBeLessThan(at('decision').y);
    expect(at('decision').y).toBeLessThan(at('approver').y);
    expect(at('issue:QRN-2').y).toBeLessThan(at('person:acc-7@issue:QRN-2').y);
  });

  it('draws every line, puts each label in its own spot, and gives an empty lane no room', () => {
    const l = layoutGraph(full);
    expect(l.edges).toHaveLength(full.edges.length);
    for (const e of l.edges) expect(e.d).toMatch(/^M[\d. ]+( [LQ][\d. ]+)+$/);
    const spots = l.labels.map((x) => `${x.x},${x.y}`);
    expect(new Set(spots).size).toBe(spots.length);
    // A priority change with no option yet has no orders: three lanes, narrower.
    const noOrders = layoutGraph(buildRelatedGraph(facts([{ ...PRIORITY, orders: [] }]), NOT_SET_UP()));
    expect(noOrders.width).toBeLessThan(l.width);
    expect(layoutGraph(full)).toEqual(l);
  });

  it('gives the Frame the diagram\'s own height and room for the legend', () => {
    expect(frameHeight(full)).toBe(layoutGraph(full).height + FRAME_CHROME);
  });

  it('shortens long texts and makes initials', () => {
    expect(clip('Chase SUP-CAST for POL-3001', 12)).toBe('Chase SUP-C…');
    expect(clip('Short', 12)).toBe('Short');
    expect(initials('Ana Reyes')).toBe('AR');
    expect(initials('planner')).toBe('P');
    expect(initials('  ')).toBe('?');
  });
});

describe('the diagram drawing', () => {
  const texts = (n: ViewNode): string[] => (typeof n === 'string' ? [n] : n.children.flatMap(texts));
  const elements = (n: ViewNode): Array<Exclude<ViewNode, string>> => (typeof n === 'string' ? [] : [n, ...n.children.flatMap(elements)]);

  it('makes every box with a target a named, focusable link, and no other', () => {
    const g = buildRelatedGraph(facts([DELAY], { decision: DECISION }), DECIDED());
    const { root, nodes } = graphView(g);
    const links = elements(root).filter((e) => e.attrs.role === 'link');
    expect(links).toHaveLength(g.nodes.filter((n) => n.target).length);
    expect(nodes).toHaveLength(links.length);
    for (const l of links) {
      expect(l.attrs.tabindex).toBe('0');
      const n = nodes[Number(l.attrs['data-index'])];
      expect(l.attrs['aria-label']).toBe(nodeName(n));
      expect(l.attrs['aria-label']).toContain(targetWords(n.target));
    }
    expect(nodeName(g.nodes.find((n) => n.id === 'g0:policy:9001')!)).toBe('Safety stock policy, Confluence page. Opens the Confluence page in a new tab');
    // An order the original plan breaks says so, in red on screen and in words for a screen reader.
    expect(nodeName(g.nodes.find((n) => n.id === 'order:o-1')!)).toBe("MO-1001, ASM-100, Due Dec 10, At risk. Shows this order's working");
    expect(elements(root).filter((e) => e.attrs.class === 'badge')).toHaveLength(g.nodes.filter((n) => n.badge).length);
  });

  it('keeps every text from Jira or plant data as text, and uses no inline style or script', () => {
    const evil: GraphNode = { id: 'issue:X-1', kind: 'ISSUE', lane: 'ISSUES', title: '<img src=x onerror=alert(1)>', detail: '"><script>alert(1)</script>', state: 'DONE', target: null, group: 0, row: 0 };
    const g: RelatedGraph = { nodes: [evil], edges: [], graphRead: false };
    const { root } = graphView(g);
    expect(texts(root).join(' ')).toContain('<img src=x');
    for (const e of elements(root)) {
      expect(e.tag).not.toMatch(/^(script|style|foreignObject|iframe|a)$/i);
      for (const name of Object.keys(e.attrs)) expect(name).not.toMatch(/^(on|style$|href$|xlink:href$)/i);
    }
  });

  it('marks lines from Teamwork Graph apart from Qorren\'s own, and says so in the legend', () => {
    const { root } = graphView(buildRelatedGraph(facts([DELAY], { decision: DECISION }), DECIDED()));
    const paths = elements(root).filter((e) => e.attrs.class?.startsWith('edge '));
    expect(paths.some((p) => p.attrs.class === 'edge source-graph')).toBe(true);
    expect(paths.some((p) => p.attrs.class === 'edge source-qorren')).toBe(true);
    expect(texts(root)).toEqual(expect.arrayContaining(['From Teamwork Graph', "From Qorren's records and Jira"]));
  });
});

describe('the messages across the Frame', () => {
  it('follows only links on this site', () => {
    for (const ok of ['/browse/QRN-1', '/wiki/pages/viewpage.action?pageId=5005', '/jira/people/acc-1']) expect(isSitePath(ok)).toBe(true);
    for (const bad of ['//evil.example/x', 'https://evil.example', 'javascript:alert(1)', '/a b', '/x\n', '', `/${'a'.repeat(600)}`, 42, null]) expect(isSitePath(bad)).toBe(false);
  });

  it('checks a target field by field', () => {
    expect(parseTarget({ type: 'ISSUE', key: 'QRN-1', href: '/browse/QRN-1', extra: 1 })).toEqual({ type: 'ISSUE', key: 'QRN-1', href: '/browse/QRN-1' });
    expect(parseTarget({ type: 'ISSUE', key: 'QRN-1', href: 'https://evil.example' })).toBeNull();
    expect(parseTarget({ type: 'PAGE', pageId: '1', href: '//evil' })).toBeNull();
    expect(parseTarget({ type: 'SECTION', section: 'ADMIN' })).toBeNull();
    expect(parseTarget({ type: 'ORDER', orderId: 'o 1', orderNumber: 'MO-1' })).toBeNull();
    expect(parseTarget({ type: 'TIMELINE', scenarioId: 's-1' })).toEqual({ type: 'TIMELINE', scenarioId: 's-1' });
    expect(parseTarget('ISSUE')).toBeNull();
  });

  it('pairs the Frame and its section by nonce and token, and ignores anyone else', () => {
    const nonce = 'f0e1d2c3-b4a5-4697-8879-6a5b4c3d2e1f';
    const token = '0a1b2c3d-4e5f-4061-8273-94a5b6c7d8e9';
    expect(parseReady({ nonce })).toBe(nonce);
    expect(parseReady({ nonce: 'x' })).toBeNull();
    const graph: RelatedGraph = { nodes: [], edges: [], graphRead: true };
    expect(parseGraphMessage({ nonce, token, graph }, nonce)).toEqual({ token, graph });
    expect(parseGraphMessage({ nonce: 'someone-else-0000', token, graph }, nonce)).toBeNull();
    expect(parseGraphMessage({ nonce, token: '<bad>', graph }, nonce)).toBeNull();
    const target = { type: 'SECTION', section: 'APPROVAL' };
    expect(parseOpen({ token, target }, token)).toEqual(target);
    expect(parseOpen({ token: 'another-token-123', target }, token)).toBeNull();
    expect(parseOpen({ token, target: { type: 'ISSUE', key: 'X-1', href: 'https://evil.example' } }, token)).toBeNull();
  });

  it('drops a malformed box or a line to a box that is not there, and refuses an oversized graph', () => {
    const good: GraphNode = { id: 'disruption', kind: 'DISRUPTION', lane: 'CENTER', title: 'QRN-1', detail: '', state: 'DONE', target: { type: 'ISSUE', key: 'QRN-1', href: 'https://evil.example' }, group: 0, row: 0 };
    const out = parseGraph({
      nodes: [good, { ...good, id: 'x', kind: 'SCRIPT' }, { ...good, id: 'y', group: -1 }, { ...good }],
      edges: [{ from: 'disruption', to: 'nowhere', label: 'Linked', source: 'GRAPH' }],
      graphRead: 'yes',
    });
    expect(out).toEqual({ nodes: [{ ...good, target: null }], edges: [], graphRead: false });
    expect(parseGraph({ nodes: Array(500).fill(good), edges: [] })).toBeNull();
  });
});
