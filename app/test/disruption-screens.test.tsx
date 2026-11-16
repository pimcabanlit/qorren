// The Disruptions tab's screens, rendered with UI Kit replaced by plain stand-ins and the resolvers by
// fixtures, so the flow is tested without Jira: record the worked example's late delivery, wait while
// it computes, see B recommended and the KPIs side by side, try a change, and compute a stalled set
// again; and the admin page's agent test set. What each screen sends is checked against the shared contract (src/shared/planning.ts).

// @vitest-environment node
import React from 'react';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTestCaseResult, AgentTestState } from '../src/shared/agent-test';
import type { ActionProposals, DecisionView, IssuePanelData } from '../src/shared/integrations';
import type { AgentActivity, DisruptionDetail, DisruptionFormOptions, DisruptionList, ScenarioCard, SimilarDecision, WhatIfOptions } from '../src/shared/planning';

// Every UI Kit component becomes an element of the same name, with its props, so the tests can find
// a Button by its text and call its onClick. DynamicTable and SectionMessage also render what they
// were given in props, so their text is searchable.
const UI_KIT = [
  'Box', 'Button', 'ButtonGroup', 'Checkbox', 'DatePicker', 'EmptyState', 'ErrorMessage', 'Heading', 'HelperMessage', 'Inline', 'Label', 'List',
  'Link', 'ListItem', 'LoadingButton', 'Lozenge', 'Modal', 'ModalBody', 'ModalFooter', 'ModalHeader', 'ModalTitle', 'ModalTransition', 'Select',
  'Spinner', 'Stack', 'Tab', 'TabList', 'TabPanel', 'Tabs', 'Text', 'TextArea', 'Textfield', 'TimePicker', 'User', 'UserPicker',
];
vi.mock('@forge/react', () => {
  const stub = (name: string) => {
    const Component = (props: Record<string, unknown>) => React.createElement(name, props, props.children as React.ReactNode);
    Component.displayName = name;
    return Component;
  };
  const components = Object.fromEntries(UI_KIT.map((name) => [name, stub(name)]));
  type Cell = { key: string; content: React.ReactNode };
  const DynamicTable = (props: { head: { cells: Cell[] }; rows: Array<{ key: string; cells: Cell[] }> }) =>
    React.createElement(
      'DynamicTable',
      props,
      React.createElement('head', null, ...props.head.cells.map((c) => React.createElement('cell', { key: c.key }, c.content))),
      ...props.rows.map((r) => React.createElement('row', { key: r.key }, ...r.cells.map((c) => React.createElement('cell', { key: c.key }, c.content)))),
    );
  const SectionMessage = (props: { title?: string; children?: React.ReactNode }) => React.createElement('SectionMessage', props, props.title, props.children);
  return { ...components, DynamicTable, SectionMessage, default: { render: () => {} } };
});

const calls: Array<{ name: string; payload: unknown }> = [];
let handlers: Record<string, (payload: never) => unknown> = {};
vi.mock('@forge/bridge', () => ({
  makeInvoke: () => async (name: string, payload?: unknown) => {
    calls.push({ name, payload });
    const handler = handlers[name];
    if (!handler) throw new Error(`no fixture for ${name}`);
    return handler(payload as never);
  },
  router: { navigate: async () => {} },
  rovo: { isEnabled: async () => rovoEnabled, open: async (payload: unknown) => void rovoOpened.push(payload) },
}));
let rovoEnabled = false;
const rovoOpened: unknown[] = [];

const { Disruptions } = await import('../src/frontend/components/disruptions/Disruptions');
const { Panel } = await import('../src/frontend/issue-panel');
const { AgentTestSet } = await import('../src/frontend/components/admin/AgentTestSet');

const PLANT = 'plant-1';
const LIST: DisruptionList = {
  plants: [{ plantId: PLANT, name: 'Sample plant' }],
  disruptions: [{ disruptionId: 'd-old', type: 'EQUIPMENT_FAILURE', title: 'CNC-02 down from Dec 9, 2026, 06:00 UTC', status: 'OPEN', jiraIssueKey: null, createdAt: '2026-11-14 08:00:00', state: 'COMPUTED' }],
  truncated: false,
};
const FORM: DisruptionFormOptions = {
  plant: { plantId: PLANT, name: 'Sample plant', timezone: 'Asia/Manila', planningStart: '2026-12-07 22:00:00', planningEnd: '2026-12-12 10:00:00' },
  purchaseLines: [{ id: 'pol-3001', code: 'POL-3001', itemCode: 'HSG-200', openQty: '40.0000', uom: 'EA', expected: '2026-12-08 00:00:00', supplier: 'Northwind Castings' }],
  machines: [{ id: 'cnc-01', code: 'CNC-01', name: 'Mill 1', workCenterCode: 'CNC', active: true }],
  items: [{ id: 'hsg-200', code: 'HSG-200', name: 'Housing', uom: 'EA', available: '12.0000' }],
  orders: [{ id: 'mo-1001', number: 'MO-1001', itemCode: 'PMP-100', due: '2026-12-10 08:00:00', priority: 2 }],
};

const kpis = (late: string, lateness: string, breach: string, moved: string, shift: string, onTime: string) => [
  { name: 'ON_TIME_RATE', value: onTime, unit: 'PERCENT' },
  { name: 'TOTAL_LATENESS', value: lateness, unit: 'MINUTES' },
  { name: 'LATE_ORDERS', value: late, unit: 'COUNT' },
  { name: 'UTILIZATION', value: '41.2500', unit: 'PERCENT' },
  { name: 'CHANGEOVER_TIME', value: '0.0000', unit: 'MINUTES' },
  { name: 'OPS_MOVED', value: moved, unit: 'COUNT' },
  { name: 'START_SHIFT_MINUTES', value: shift, unit: 'MINUTES' },
  { name: 'SAFETY_BREACH_QTY', value: breach, unit: 'QUANTITY' },
];
const card = (patch: Partial<ScenarioCard> & Pick<ScenarioCard, 'scenarioId' | 'name'>): ScenarioCard => ({
  type: 'ALTERNATIVE', strategy: null, state: 'COMPUTED', feasible: true, rank: null, kpis: [], errorCount: 0, warningCount: 0, violations: [], changes: [], createdAt: '2026-11-15 09:00:00', decision: null, ...patch,
});
const COMPUTING: DisruptionDetail = {
  disruptionId: 'd-new', plantId: PLANT, timezone: 'Asia/Manila', type: 'MATERIAL_DELAY', title: 'POL-3001 (HSG-200) 1,080 minutes late',
  effects: ['POL-3001 (HSG-200) 1,080 minutes late'], description: null, jiraIssueKey: 'QOR-7', status: 'OPEN', createdAt: '2026-11-15 09:00:00', state: 'COMPUTING',
  scenarios: [card({ scenarioId: 's0', name: 'Disrupted plan', type: 'DISRUPTION', state: 'COMPUTING', feasible: null })],
  affectedOrders: [], recommendation: null, whatIfsUsed: 0, decided: false, decisions: [], confluence: false,
};
const COMPUTED: DisruptionDetail = {
  ...COMPUTING,
  state: 'COMPUTED',
  scenarios: [
    card({
      scenarioId: 's0', name: 'Disrupted plan', type: 'DISRUPTION', feasible: false, kpis: kpis('1.0000', '120.0000', '7.0000', '0.0000', '0.0000', '50.0000'), errorCount: 1, warningCount: 1,
      violations: [
        { severity: 'ERROR', constraintType: 'MATERIAL', description: 'MO-1002 op 10 needs 7 HSG-200 that is not there until Dec 9, 2026, 02:00.' },
        { severity: 'WARNING', constraintType: 'SAFETY_STOCK', description: 'HSG-200 is 2 below safety stock.' },
      ],
    }),
    card({ scenarioId: 'sB', name: 'B · Earliest due date first', strategy: 'EDD', rank: 1, kpis: kpis('0.0000', '0.0000', '0.0000', '2.0000', '1920.0000', '100.0000') }),
    card({ scenarioId: 'sA', name: 'A · Keep the sequence', strategy: 'KEEP', rank: 2, kpis: kpis('1.0000', '120.0000', '2.0000', '1.0000', '960.0000', '50.0000') }),
  ],
  affectedOrders: [{ orderNumber: 'MO-1002', itemCode: 'PMP-200', due: '2026-12-09 08:00:00', priority: 1, problem: 'Short of HSG-200', risk: 'HIGH' }],
  recommendation: { scenarioId: 'sB', description: 'B · Earliest due date first is the best feasible option: 0 late orders.' },
};
const WHAT_IF: WhatIfOptions = {
  operations: [
    { id: 'op-1', label: 'MO-1001 op 10 (ASM) on ASM-01', workCenterCode: 'ASM' },
    { id: 'op-2', label: 'MO-1002 op 10 (ASM) on ASM-01', workCenterCode: 'ASM' },
  ],
  machines: [
    { id: 'cnc-01', code: 'CNC-01', workCenterCode: 'CNC', active: true },
    { id: 'asm-02', code: 'ASM-02', workCenterCode: 'ASM', active: true },
  ],
};

/** UI Kit stand-ins are host elements named like the component. */
const is = (n: ReactTestInstance, name: string) => (n.type as unknown) === name;

/** Every string under the node, in order. */
function textOf(node: ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(textOf).join(' ');
}
const all = (r: ReactTestRenderer) => textOf(r.root);
const button = (r: ReactTestRenderer, text: string) => {
  const found = r.root.findAll((n) => (is(n, 'Button') || is(n, 'LoadingButton')) && textOf(n).trim() === text);
  expect(found, `button "${text}"`).toHaveLength(1);
  return found[0];
};
const select = (r: ReactTestRenderer, inputId: string) => r.root.find((n) => is(n, 'Select') && n.props.inputId === inputId);
const choose = (r: ReactTestRenderer, inputId: string, value: string) =>
  act(() => select(r, inputId).props.onChange((select(r, inputId).props.options as Array<{ value: string }>).find((o) => o.value === value)));
const flush = () => act(async () => {});

let renderer: ReactTestRenderer;
beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  handlers = {
    listDisruptions: () => LIST,
    getDisruptionFormOptions: () => FORM,
    recordDisruption: () => ({ ok: true, id: 'd-new' }),
    getDisruption: () => COMPUTED,
    getWhatIfOptions: () => WHAT_IF,
    createWhatIf: () => ({ ok: true, id: 's-w1' }),
    recomputeDisruption: () => ({ ok: true, id: 'd-new' }),
    getSimilarDecisions: () => [],
    getRelatedWork: () => ({ source: 'STORED', message: "Teamwork Graph isn't set up for Qorren yet, so these are only the links Qorren keeps itself.", items: [] }),
    getAgentActivity: () => ({ summary: null, steps: [] }),
  };
  rovoEnabled = false;
  rovoOpened.length = 0;
});
afterEach(() => {
  act(() => renderer?.unmount());
  vi.useRealTimers();
});

/** Opens the listed disruption (d-old); the fixture answers for it. */
async function open(detail: DisruptionDetail) {
  handlers.getDisruption = () => detail;
  await act(async () => {
    renderer = TestRenderer.create(<Disruptions />);
  });
  await act(async () => button(renderer, 'Open').props.onClick());
  await flush();
}

describe('the Disruptions tab', () => {
  it('lists the disruptions with the state of their options', async () => {
    await act(async () => {
      renderer = TestRenderer.create(<Disruptions />);
    });
    expect(all(renderer)).toContain('CNC-02 down from Dec 9, 2026, 06:00 UTC');
    expect(all(renderer)).toContain('A machine is down');
    expect(all(renderer)).toContain('Computed');
  });

  it('records the late delivery, shows Computing, then B recommended with its KPIs', async () => {
    let computed = false;
    handlers.getDisruption = () => (computed ? COMPUTED : COMPUTING);
    await act(async () => {
      renderer = TestRenderer.create(<Disruptions />);
    });
    await act(async () => button(renderer, 'Record a disruption').props.onClick());
    await flush();
    expect(all(renderer)).toContain('times in Asia/Manila');

    await choose(renderer, 'qorren-type', 'MATERIAL_DELAY');
    await choose(renderer, 'qorren-line', 'pol-3001');
    const delay = renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-delay');
    act(() => delay.props.onChange({ target: { value: '1080' } }));
    const jira = renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-jira');
    act(() => jira.props.onChange({ target: { value: 'qor-7' } }));
    await act(async () => button(renderer, 'Record and work out options').props.onClick());
    await flush();

    expect(calls.find((c) => c.name === 'recordDisruption')?.payload).toEqual({ plantId: PLANT, type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-3001', deltaMinutes: 1080, jiraIssueKey: 'QOR-7' });
    expect(all(renderer)).toContain('Working out the options');
    expect(all(renderer)).toContain('Computing');

    computed = true;
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    await flush();
    const text = all(renderer);
    expect(text).toContain('Recommended: B · Earliest due date first');
    expect(text).not.toContain('Working out the options');
    // B's row: rank 1, feasible, 100% on time, 0 lateness, 2 moved, 1,920 minutes shifted.
    const rowB = renderer.root.find((n) => is(n, 'row') && textOf(n).includes('B · Earliest due date first'));
    expect(textOf(rowB).replace(/\s+/g, ' ')).toBe('B · Earliest due date first 1 Feasible 0 0 min 0 2 1,920 min 100% 41.3% 0 min None');
    const rowA = renderer.root.find((n) => is(n, 'row') && textOf(n).includes('A · Keep the sequence'));
    expect(textOf(rowA)).toContain('960 min');
    expect(textOf(rowA)).toContain('50%');
    // The disrupted plan is not ranked and its problems are listed, errors first.
    expect(text).toContain('Infeasible');
    expect(text).toContain('1 error, 1 warning');
    expect(text).toContain('MO-1002 op 10 needs 7 HSG-200');
    expect(text).toContain('Short of HSG-200');
    expect(text).toContain('0 of 20 what-ifs used');
  });

  it('refuses the form without sending it when a field is missing', async () => {
    await act(async () => {
      renderer = TestRenderer.create(<Disruptions />);
    });
    await act(async () => button(renderer, 'Record a disruption').props.onClick());
    await flush();
    await choose(renderer, 'qorren-type', 'PRIORITY_CHANGE');
    await act(async () => button(renderer, 'Record and work out options').props.onClick());
    expect(all(renderer)).toContain('Choose the order.');
    expect(calls.some((c) => c.name === 'recordDisruption')).toBe(false);
  });

  it('shows the message the resolver refuses with', async () => {
    handlers.recordDisruption = () => ({ ok: false, message: 'That purchase order line is not open.' });
    await act(async () => {
      renderer = TestRenderer.create(<Disruptions />);
    });
    await act(async () => button(renderer, 'Record a disruption').props.onClick());
    await flush();
    await choose(renderer, 'qorren-type', 'QUALITY_HOLD');
    await choose(renderer, 'qorren-item', 'hsg-200');
    act(() => renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-qty').props.onChange({ target: { value: '5' } }));
    await act(async () => button(renderer, 'Record and work out options').props.onClick());
    expect(all(renderer)).toContain('That purchase order line is not open.');
  });

  it('tries a change and reads the disruption again', async () => {
    await open(COMPUTED);
    await act(async () => button(renderer, 'Try a change').props.onClick());
    await flush();
    await choose(renderer, 'qorren-change-0-type', 'ASSIGN_EQUIPMENT');
    await choose(renderer, 'qorren-change-0-op', 'op-1');
    // The operation's own work center comes first, but every machine is offered.
    expect((select(renderer, 'qorren-change-0-machine').props.options as Array<{ label: string }>).map((o) => o.label)).toEqual(['ASM-02 (ASM)', 'CNC-01 (CNC)']);
    await choose(renderer, 'qorren-change-0-machine', 'cnc-01');
    const reads = calls.filter((c) => c.name === 'getDisruption').length;
    await act(async () => button(renderer, 'Work it out').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'createWhatIf')?.payload).toEqual({ disruptionId: 'd-old', changes: [{ type: 'ASSIGN_EQUIPMENT', operationId: 'op-1', equipmentId: 'cnc-01' }] });
    expect(renderer.root.findAll((n) => is(n, 'Modal'))).toHaveLength(0);
    expect(calls.filter((c) => c.name === 'getDisruption').length).toBe(reads + 1);
  });

  it('offers at most three changes in one what-if', async () => {
    await open(COMPUTED);
    await act(async () => button(renderer, 'Try a change').props.onClick());
    await flush();
    await act(async () => button(renderer, 'Add another change').props.onClick());
    await act(async () => button(renderer, 'Add another change').props.onClick());
    expect(renderer.root.findAll((n) => is(n, 'Button') && textOf(n).trim() === 'Add another change')).toHaveLength(0);
  });

  it('turns "Try a change" off once 20 what-ifs are used, or while computing', async () => {
    await open({ ...COMPUTED, whatIfsUsed: 20 });
    expect(button(renderer, 'Try a change').props.isDisabled).toBe(true);
    expect(all(renderer)).toContain('20 of 20 what-ifs used');
    act(() => renderer.unmount());
    await open(COMPUTING);
    expect(button(renderer, 'Try a change').props.isDisabled).toBe(true);
  });

  it('computes a stalled set again', async () => {
    await open({ ...COMPUTING, state: 'STALLED', scenarios: [card({ scenarioId: 's0', name: 'Disrupted plan', type: 'DISRUPTION', state: 'STALLED', feasible: null })] });
    expect(all(renderer)).toContain('This is taking too long');
    await act(async () => button(renderer, 'Compute again').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'recomputeDisruption')?.payload).toEqual({ disruptionId: 'd-old' });
  });

  it('says so when no option is feasible', async () => {
    await open({ ...COMPUTED, recommendation: null, scenarios: COMPUTED.scenarios.map((s) => ({ ...s, feasible: false, rank: null })) });
    expect(all(renderer)).toContain('No feasible option');
  });
});

const DECISION: DecisionView = {
  decisionId: 'dec-1', scenarioId: 'sB', scenarioName: 'B · Earliest due date first', status: 'APPROVED', rationale: null, decidedBy: 'planner-1', decidedAt: '2026-11-15 10:00:00',
  actions: [], page: null,
};
const APPROVED: DisruptionDetail = {
  ...COMPUTED,
  decided: true,
  scenarios: COMPUTED.scenarios.map((s) => (s.scenarioId === 'sB' ? { ...s, decision: 'APPROVED' } : s)),
  decisions: [DECISION],
};
const PROPOSALS: ActionProposals = {
  decisionId: 'dec-1', jiraReady: true, projectKey: 'QRN', disruptionIssue: { key: null, summary: 'POL-3001 (HSG-200) 1,080 minutes late', typeName: 'Material Shortage' },
  actions: [
    { key: 'CONTACT_SUPPLIER:pol-3001', type: 'CONTACT_SUPPLIER', summary: 'Confirm the new arrival of POL-3001 (HSG-200) with SUP-CAST', description: 'It was expected Dec 8.', dueDate: '2026-12-08', ownerId: null, jiraIssueKey: null },
    { key: 'UPDATE_SCHEDULE:asm-01', type: 'UPDATE_SCHEDULE', summary: 'Resequence ASM-01: 8 operations change order', description: 'Run ASM-01 as planned.', dueDate: '2026-12-08', ownerId: null, jiraIssueKey: null },
  ],
};

describe('what surrounds a disruption: similar decisions, related work and Rovo', () => {
  const PAST: SimilarDecision = {
    disruptionId: 'd-past',
    type: 'MATERIAL_DELAY',
    title: 'POL-3001 (HSG-200) 1,080 minutes late',
    jiraIssueKey: 'QRN-1',
    score: 2,
    match: 'Same supplier (SUP-CAST)',
    strategy: 'KEEP_SEQUENCE',
    kpis: [
      { name: 'LATE_ORDERS', value: '1.0000', unit: 'COUNT', kpiId: 'k-1' },
      { name: 'TOTAL_LATENESS', value: '120.0000', unit: 'MINUTES', kpiId: 'k-2' },
      { name: 'UTILIZATION', value: '41.2500', unit: 'PERCENT', kpiId: 'k-3' },
    ],
    openActions: 1,
    decision: {
      decisionId: 'dec-1',
      scenarioId: 'sA',
      scenarioName: 'A · Keep the sequence',
      status: 'MODIFIED',
      rationale: 'The customer accepts MO-1002 two hours late.',
      decidedBy: 'planner-1',
      decidedAt: '2026-11-10 09:00:00',
      actions: [
        { actionId: 'a-1', type: 'CONTACT_SUPPLIER', summary: 'Confirm', description: '', ownerId: null, dueDate: null, jiraIssueKey: 'QRN-2', status: 'COMPLETED' },
        { actionId: 'a-2', type: 'UPDATE_SCHEDULE', summary: 'Resequence', description: '', ownerId: null, dueDate: null, jiraIssueKey: 'QRN-3', status: 'OPEN' },
      ],
      page: null,
    },
  };

  it("shows the agent's checked summary on the disruption screen, all numbers checked", async () => {
    handlers.getAgentActivity = () => ({ ...AGENT_ACTIVITY, summary: { ...AGENT_ACTIVITY.summary!, segments: [{ text: 'B leaves 0 orders late.' }], checked: 1, unchecked: [] } });
    await open(COMPUTED);
    const text = all(renderer);
    expect(text).toContain("The agent's work");
    expect(text).toContain('Every number checked (1)');
    expect(text).toContain('B leaves 0 orders late.');
    expect(text).not.toContain('not checked');
    expect(calls.find((c) => c.name === 'getAgentActivity')?.payload).toEqual({ disruptionId: 'd-old' });
  });

  it('shows an empty state when nothing similar was decided, and says plainly that the graph is not set up', async () => {
    await open(COMPUTED);
    expect(calls.find((c) => c.name === 'getSimilarDecisions')?.payload).toEqual({ disruptionId: 'd-old' });
    expect(renderer.root.find((n) => is(n, 'EmptyState')).props.header).toBe('No similar past decisions yet');
    expect(all(renderer)).toContain("Teamwork Graph isn't set up for Qorren yet");
    expect(all(renderer)).toContain("Qorren's own links");
  });

  it('lists a past decision with how it matched, the option chosen, its reason, figures and action status', async () => {
    handlers.getSimilarDecisions = () => [PAST];
    await open(COMPUTED);
    const text = all(renderer);
    for (const expected of ['Close match', 'Same supplier (SUP-CAST)', 'A · Keep the sequence', 'Chosen over the recommendation', 'The customer accepts MO-1002 two hours late.', 'Late orders', 'Done', 'Open', '1 still open']) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain('Utilization');
  });

  it('lists related issues and pages from Teamwork Graph', async () => {
    handlers.getRelatedWork = () => ({
      source: 'GRAPH',
      message: null,
      items: [
        { kind: 'ISSUE', id: 'QRN-1', title: 'POL-3001 late', href: '/browse/QRN-1', via: 'Qorren disruption issue' },
        { kind: 'PAGE', id: '777', title: 'Supplier SUP-CAST', href: 'https://x.atlassian.net/wiki/p/777', via: 'Teamwork Graph, linked to QRN-1' },
      ],
    });
    await open(COMPUTED);
    const text = all(renderer);
    expect(text).toContain('From Teamwork Graph');
    expect(text).toContain('QRN-1: POL-3001 late');
    expect(text).toContain('Supplier SUP-CAST');
    expect(text).toContain('Teamwork Graph, linked to QRN-1');
  });

  it('offers "Ask Rovo" only when Rovo is on, and opens the Qorren planner on this disruption', async () => {
    await open(COMPUTED);
    expect(renderer.root.findAll((n) => is(n, 'Button') && textOf(n).trim() === 'Ask Rovo')).toHaveLength(0);
    act(() => renderer.unmount());
    rovoEnabled = true;
    await open(COMPUTED);
    await act(async () => button(renderer, 'Ask Rovo').props.onClick());
    expect(rovoOpened).toEqual([expect.objectContaining({ type: 'forge', agentKey: 'qorren-agent', agentName: 'Qorren planner', prompt: expect.stringContaining(`Qorren disruption ${COMPUTED.disruptionId}`) })]);
  });

  it("opens the form filled in from the agent's draft, says it came from a link, and records only when the planner saves", async () => {
    await act(async () => {
      renderer = TestRenderer.create(<Disruptions draft={{ plantId: PLANT, type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-3001', deltaMinutes: '1080', jiraIssueKey: 'QRN-9' }} />);
    });
    await flush();
    expect(all(renderer)).toContain('Filled in from a link');
    expect(calls.some((c) => c.name === 'recordDisruption')).toBe(false);
    await act(async () => button(renderer, 'Record and work out options').props.onClick());
    expect(calls.find((c) => c.name === 'recordDisruption')?.payload).toMatchObject({ plantId: PLANT, type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-3001', deltaMinutes: 1_080, jiraIssueKey: 'QRN-9' });
  });
});

describe('the decision and its Jira actions', () => {
  it('approves the recommended option, saying the decision is recorded in Qorren only', async () => {
    handlers.decide = () => ({ ok: true, id: 'dec-1' });
    await open(COMPUTED);
    expect(all(renderer)).toContain('Approving records the decision in Qorren only');
    expect(select(renderer, 'qorren-decide-option').props.value).toMatchObject({ value: 'sB' });
    await act(async () => button(renderer, 'Approve').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'decide')?.payload).toEqual({ disruptionId: 'd-new', scenarioId: 'sB', verdict: 'APPROVE', rationale: '' });
  });

  it('asks for a reason before approving another option or rejecting, and sends none without one', async () => {
    handlers.decide = () => ({ ok: true, id: 'dec-1' });
    await open(COMPUTED);
    await act(async () => button(renderer, 'Reject the recommendation').props.onClick());
    expect(all(renderer)).toContain('Say why you are rejecting the recommendation.');
    await choose(renderer, 'qorren-decide-option', 'sA');
    expect(renderer.root.findAll((n) => (is(n, 'LoadingButton') || is(n, 'Button')) && textOf(n).trim() === 'Reject the recommendation')).toHaveLength(0);
    await act(async () => button(renderer, 'Approve').props.onClick());
    expect(all(renderer)).toContain('Say why you are choosing this option instead of the recommended one.');
    expect(calls.some((c) => c.name === 'decide')).toBe(false);
    const reason = renderer.root.find((n) => is(n, 'TextArea') && n.props.id === 'qorren-decide-reason');
    act(() => reason.props.onChange({ target: { value: 'Keep the floor stable.' } }));
    await act(async () => button(renderer, 'Approve').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'decide')?.payload).toEqual({ disruptionId: 'd-new', scenarioId: 'sA', verdict: 'APPROVE', rationale: 'Keep the floor stable.' });
  });

  it('lists the actions to create and sends only the ticked ones, by key, after the planner confirms', async () => {
    handlers.getActionProposals = () => PROPOSALS;
    handlers.confirmActions = () => ({ ok: true, message: 'Created QRN-1, QRN-2.', created: ['QRN-1', 'QRN-2'] });
    await open(APPROVED);
    expect(all(renderer)).toContain('Approved: B · Earliest due date first');
    expect(renderer.root.findAll((n) => is(n, 'Select') && n.props.inputId === 'qorren-decide-option')).toHaveLength(0);
    expect(button(renderer, 'Try a change').props.isDisabled).toBe(true);
    await act(async () => button(renderer, 'Create Jira actions').props.onClick());
    await flush();
    expect(all(renderer)).toContain('Qorren first creates the disruption');
    expect(calls.some((c) => c.name === 'confirmActions')).toBe(false);
    const boxes = renderer.root.findAll((n) => is(n, 'Checkbox'));
    expect(boxes.map((b) => b.props.label)).toEqual([PROPOSALS.actions[0].summary, PROPOSALS.actions[1].summary]);
    act(() => boxes[1].props.onChange({ target: { checked: false } }));
    const owner = renderer.root.find((n) => is(n, 'UserPicker'));
    act(() => owner.props.onChange({ id: 'acc-7', type: 'user', name: 'Sam' }));
    await act(async () => button(renderer, 'Create 1 issue in QRN').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'confirmActions')?.payload).toEqual({ decisionId: 'dec-1', actions: [{ key: 'CONTACT_SUPPLIER:pol-3001', ownerId: 'acc-7', dueDate: '2026-12-08' }] });
  });

  it('says the Jira project must be set up first, and offers no create button', async () => {
    handlers.getActionProposals = () => ({ ...PROPOSALS, jiraReady: false });
    await open(APPROVED);
    await act(async () => button(renderer, 'Create Jira actions').props.onClick());
    await flush();
    expect(all(renderer)).toContain('No Jira project yet');
    expect(renderer.root.findAll((n) => is(n, 'LoadingButton') && textOf(n).includes('Create 2 issues'))).toHaveLength(0);
  });

  it('hides the Confluence decision record without Confluence, and offers it with Confluence', async () => {
    await open(APPROVED);
    expect(all(renderer)).not.toContain('Confluence');
    act(() => renderer.unmount());
    handlers.writeDecisionPage = () => ({ ok: true, message: 'Wrote it.', page: { id: '1', href: '/wiki/pages/viewpage.action?pageId=1' } });
    await open({ ...APPROVED, confluence: true });
    await act(async () => button(renderer, 'Write a decision record in Confluence').props.onClick());
    expect(calls.some((c) => c.name === 'writeDecisionPage')).toBe(false);
    await act(async () => button(renderer, 'Write the page').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'writeDecisionPage')?.payload).toEqual({ decisionId: 'dec-1' });
  });

  it('shows the actions with their issues and reads their status from Jira once', async () => {
    const withActions: DisruptionDetail = {
      ...APPROVED,
      decisions: [{ ...DECISION, actions: [{ actionId: 'a1', type: 'CONTACT_SUPPLIER', summary: 'Confirm POL-3001', description: '', ownerId: null, dueDate: '2026-12-08', jiraIssueKey: 'QRN-2', status: 'OPEN' }] }],
    };
    handlers.syncActions = () => [{ ...withActions.decisions[0], actions: [{ ...withActions.decisions[0].actions[0], status: 'COMPLETED' }] }];
    await open(withActions);
    expect(calls.filter((c) => c.name === 'syncActions')).toHaveLength(1);
    expect(all(renderer)).toContain('QRN-2');
    expect(all(renderer)).toContain('Done');
  });
});

describe('the Jira issue panel', () => {
  const mount = async (data: IssuePanelData) => {
    handlers.getIssuePanel = () => data;
    await act(async () => {
      renderer = TestRenderer.create(<Panel />);
    });
    await flush();
  };

  it('shows an empty state on an issue Qorren does not track', async () => {
    await mount({ state: 'NOT_LINKED' });
    expect(renderer.root.find((n) => is(n, 'EmptyState')).props.header).toBe('Not linked to Qorren');
    expect(calls.find((c) => c.name === 'getIssuePanel')?.payload).toBeUndefined();
  });

  it('shows the disruption, the decision, the figures and the affected orders on a linked issue', async () => {
    await mount({
      state: 'LINKED', role: 'ACTION', timezone: 'Asia/Manila',
      disruption: { disruptionId: 'd-new', type: 'MATERIAL_DELAY', title: 'POL-3001 (HSG-200) 1,080 minutes late', status: 'OPEN', issueKey: 'QRN-1', createdAt: '2026-11-15 09:00:00' },
      action: { actionId: 'a1', type: 'CONTACT_SUPPLIER', summary: 'Confirm POL-3001', description: 'It was expected Dec 8.', ownerId: null, dueDate: null, jiraIssueKey: 'QRN-2', status: 'OPEN' },
      decision: DECISION,
      scenario: { name: 'B · Earliest due date first', feasible: true, kpis: COMPUTED.scenarios[1].kpis, recommended: false },
      recommendation: null,
      affectedOrders: COMPUTED.affectedOrders,
      agent: { summary: null, steps: [] },
    });
    const text = all(renderer);
    expect(text).toContain('POL-3001 (HSG-200) 1,080 minutes late');
    expect(text).toContain('Tracked in QRN-1');
    expect(text).toContain('Approved: B · Earliest due date first');
    expect(text).toContain('MO-1002');
    expect(text).toContain('It was expected Dec 8.');
    expect(text).toContain('The Qorren planner agent has not worked on this disruption yet.');
  });

  it("shows the agent's summary with the number no action returned marked, and its steps", async () => {
    await mount({
      state: 'LINKED', role: 'DISRUPTION', timezone: 'Asia/Manila',
      disruption: { disruptionId: 'd-new', type: 'MATERIAL_DELAY', title: 'POL-3001 (HSG-200) 1,080 minutes late', status: 'OPEN', issueKey: 'QRN-1', createdAt: '2026-11-15 09:00:00' },
      action: null, decision: null, scenario: null, recommendation: null, affectedOrders: [],
      agent: AGENT_ACTIVITY,
    });
    const text = all(renderer);
    expect(text).toContain('1 number not checked');
    expect(text).toContain('999 (not checked)');
    const marked = renderer.root.findAll((n) => is(n, 'Text') && n.props.color === 'color.text.danger');
    expect(marked.map((n) => textOf(n))).toEqual(['999 (not checked)']);
    // Each line of the summary is its own paragraph.
    expect(text).toContain('Next: confirm the new arrival.');
    const rows = renderer.root.findAll((n) => is(n, 'row')).map((r) => textOf(r).replace(/\s+/g, ' '));
    expect(rows[0]).toContain('Saved its summary');
    expect(rows[1]).toContain('Tested a what-if');
    expect(rows[1]).toContain('changes=move MO-1001 to ASM-02');
    expect(rows[1]).toContain('Answered');
    expect(rows[2]).toContain('Refused');
  });
});

const AGENT_ACTIVITY: AgentActivity = {
  summary: {
    segments: [{ text: 'MO-1002 is short 7 of HSG-200; B leaves 0 orders late and moves 8 operations, A leaves MO-1002 ' }, { text: '999', unchecked: true }, { text: ' minutes late.\nNext: confirm the new arrival.' }],
    checked: 3,
    unchecked: ['999'],
    savedBy: 'acc-1',
    savedAt: '2026-11-16 02:00:00',
  },
  steps: [
    { stepId: 's3', actionKey: 'save-investigation-summary', accountId: 'acc-1', input: null, result: 'Saved.', status: 'OK', createdAt: '2026-11-16 02:00:00' },
    { stepId: 's2', actionKey: 'test-what-if', accountId: 'acc-1', input: 'changes=move MO-1001 to ASM-02', result: 'The validator finds What-if 1 feasible.', status: 'OK', createdAt: '2026-11-16 01:59:00' },
    { stepId: 's1', actionKey: 'get-order-context', accountId: 'acc-1', input: null, result: 'Say which production order.', status: 'REJECTED', createdAt: '2026-11-16 01:58:00' },
  ],
};

const NOT_ASKED = (caseId: string): AgentTestCaseResult => ({ caseId, askedAt: null, scoredAt: null, pass: null, calls: [], checks: [], answer: null });
const TEST_STATE: AgentTestState = {
  cases: [
    { caseId: 'Q01', question: 'POL-3001 is 18 hours late. Which orders are affected and what are our options?', expects: ['Calls get-disruption-brief', 'Says MO-1002'], cards: 'If Rovo asks you to confirm anything, cancel it: this question needs no change.' },
    { caseId: 'Q02', question: 'List every order affected by the POL-3001 delay.', expects: ['Says MO-1002'], cards: 'If Rovo asks you to confirm anything, cancel it: this question needs no change.' },
  ],
  run: { runId: 'run-1', label: 'Baseline', startedBy: 'acc-1', startedAt: '2026-11-16 02:00:00', passed: 0, scored: 0, total: 2, callsPerQuestion: null, cases: [NOT_ASKED('Q01'), NOT_ASKED('Q02')] },
  earlier: [{ runId: 'run-0', label: 'Before the brief', startedBy: 'acc-1', startedAt: '2026-11-15 02:00:00', passed: 1, scored: 2, total: 2, callsPerQuestion: 2.5 }],
  passMark: 0.9,
};

describe('the agent test set on the admin page', () => {
  it('records the time before it opens the question in Rovo, then scores the pasted answer', async () => {
    rovoEnabled = true;
    const asked = { ...NOT_ASKED('Q01'), askedAt: '2026-11-16 02:01:00' };
    const run = TEST_STATE.run!;
    handlers = {
      getAgentTests: () => TEST_STATE,
      askAgentTestCase: () => ({ ok: true, value: { ...run, cases: [asked, NOT_ASKED('Q02')] } }),
      scoreAgentTestCase: () => ({
        ok: true,
        value: {
          ...run,
          scored: 1,
          callsPerQuestion: 3,
          cases: [
            { ...asked, scoredAt: '2026-11-16 02:02:00', pass: false, calls: ['get-disruption-brief', 'find-affected-orders', 'get-scenario-comparison'], checks: [{ label: 'At most 2 action calls', pass: false, detail: '3 calls.' }], answer: 'MO-1002 is short 7.' },
            NOT_ASKED('Q02'),
          ],
        },
      }),
    };
    await act(async () => {
      renderer = TestRenderer.create(<AgentTestSet />);
    });
    expect(all(renderer)).toContain('This run: Baseline');
    expect(all(renderer)).toContain('1 of 2 scored questions passed (50%); 0 not scored yet. 2.5 action calls per question.');
    await act(async () => renderer.root.findAll((n) => is(n, 'Button') && textOf(n).trim() === 'Open')[0].props.onClick());
    expect(all(renderer)).toContain('Calls get-disruption-brief');
    expect(all(renderer)).toContain('If Rovo asks you to confirm anything, cancel it');
    await act(async () => button(renderer, 'Ask in Rovo').props.onClick());
    expect(calls.map((c) => c.name)).toEqual(['getAgentTests', 'askAgentTestCase']);
    expect(calls[1].payload).toEqual({ runId: 'run-1', caseId: 'Q01' });
    expect(rovoOpened).toEqual([{ type: 'forge', agentKey: 'qorren-agent', agentName: 'Qorren planner', prompt: TEST_STATE.cases[0].question }]);
    const answer = renderer.root.find((n) => is(n, 'TextArea'));
    act(() => answer.props.onChange({ target: { value: 'MO-1002 is short 7.' } }));
    await act(async () => button(renderer, 'Score').props.onClick());
    expect(calls[2]).toEqual({ name: 'scoreAgentTestCase', payload: { runId: 'run-1', caseId: 'Q01', answer: 'MO-1002 is short 7.' } });
    const text = all(renderer);
    expect(text).toContain('Failed');
    expect(text).toContain('Calls: get-disruption-brief, find-affected-orders, get-scenario-comparison.');
    expect(text).toContain('3 calls.');
    expect(text).toContain('0 of 1 scored questions passed (0%); 1 not scored yet. 3 action calls per question.');
  });

  it("can't ask where Rovo is off, and shows nothing to someone who isn't a Jira admin", async () => {
    handlers = { getAgentTests: () => TEST_STATE };
    await act(async () => {
      renderer = TestRenderer.create(<AgentTestSet />);
    });
    await act(async () => renderer.root.findAll((n) => is(n, 'Button') && textOf(n).trim() === 'Open')[0].props.onClick());
    expect(all(renderer)).toContain('Rovo is off on this site');
    expect(button(renderer, 'Ask in Rovo').props.isDisabled).toBe(true);
    act(() => renderer.unmount());
    handlers = { getAgentTests: () => null };
    await act(async () => {
      renderer = TestRenderer.create(<AgentTestSet />);
    });
    expect(renderer.toJSON()).toBeNull();
  });
});
