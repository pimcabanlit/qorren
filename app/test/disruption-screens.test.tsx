// The Disruptions tab's screens, rendered with UI Kit replaced by plain stand-ins and the resolvers by
// fixtures, so the flow is tested without Jira: record the worked example's late delivery, wait while
// it computes, see B recommended and the KPIs side by side, try a change, and compute a stalled set
// again. What each screen sends is checked against the shared contract (src/shared/planning.ts).

// @vitest-environment node
import React from 'react';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisruptionDetail, DisruptionFormOptions, DisruptionList, ScenarioCard, WhatIfOptions } from '../src/shared/planning';

// Every UI Kit component becomes an element of the same name, with its props, so the tests can find
// a Button by its text and call its onClick. DynamicTable and SectionMessage also render what they
// were given in props, so their text is searchable.
const UI_KIT = [
  'Box', 'Button', 'ButtonGroup', 'DatePicker', 'EmptyState', 'ErrorMessage', 'Heading', 'HelperMessage', 'Inline', 'Label', 'List',
  'ListItem', 'LoadingButton', 'Lozenge', 'Modal', 'ModalBody', 'ModalFooter', 'ModalHeader', 'ModalTitle', 'ModalTransition', 'Select',
  'Spinner', 'Stack', 'Tab', 'TabList', 'TabPanel', 'Tabs', 'Text', 'TextArea', 'Textfield', 'TimePicker',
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
}));

const { Disruptions } = await import('../src/frontend/components/disruptions/Disruptions');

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
  type: 'ALTERNATIVE', strategy: null, state: 'COMPUTED', feasible: true, rank: null, kpis: [], errorCount: 0, warningCount: 0, violations: [], changes: [], createdAt: '2026-11-15 09:00:00', ...patch,
});
const COMPUTING: DisruptionDetail = {
  disruptionId: 'd-new', plantId: PLANT, timezone: 'Asia/Manila', type: 'MATERIAL_DELAY', title: 'POL-3001 (HSG-200) 1,080 minutes late',
  effects: ['POL-3001 (HSG-200) 1,080 minutes late'], description: null, jiraIssueKey: 'QOR-7', status: 'OPEN', createdAt: '2026-11-15 09:00:00', state: 'COMPUTING',
  scenarios: [card({ scenarioId: 's0', name: 'Disrupted plan', type: 'DISRUPTION', state: 'COMPUTING', feasible: null })],
  affectedOrders: [], recommendation: null, whatIfsUsed: 0,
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
  };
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
