// The global page's screens, rendered with UI Kit replaced by plain stand-ins and the resolvers by
// fixtures, so the flow is tested without Jira: the Overview, the Disruptions list and its filters, record
// the worked example's late delivery in the dialog, wait while it computes, see B recommended and the
// KPIs side by side, try a change, compute a stalled set again, approve; the plant pages, the issue panel,
// and the admin page's Get started steps and agent test set. What each screen sends is checked against the shared contract (src/shared/planning.ts).

// @vitest-environment node
import React from 'react';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTestCaseResult, AgentTestState } from '../src/shared/agent-test';
import type { ActionProposals, DecisionView, IssuePanelData } from '../src/shared/integrations';
import type { OptionTimeline } from '../src/shared/timeline';
import type { FigureWorking, OrderImpact } from '../src/shared/working';
import type { AgentActivity, DisruptionDetail, DisruptionFormOptions, DisruptionList, HomeView, ScenarioCard, SimilarDecision, WhatIfOptions } from '../src/shared/planning';
import type { PlantOverview } from '../src/shared/data';
import stepWhatBreaks from '../src/frontend/assets/step-what-breaks.svg';
import stepCompare from '../src/frontend/assets/step-compare.svg';
import stepApprove from '../src/frontend/assets/step-approve.svg';

// Every UI Kit component becomes an element of the same name, with its props, so the tests can find
// a Button by its text and call its onClick. DynamicTable and SectionMessage also render what they
// were given in props, so their text is searchable.
const UI_KIT = [
  'Badge', 'Bleed', 'Box', 'Breadcrumbs', 'Image', 'BreadcrumbsItem', 'Button', 'Pressable', 'ButtonGroup', 'Checkbox', 'DatePicker', 'ErrorMessage', 'Heading', 'HelperMessage', 'Inline', 'Label', 'List',
  'Link', 'ListItem', 'LoadingButton', 'Lozenge', 'Modal', 'ModalBody', 'ModalFooter', 'ModalHeader', 'ModalTitle', 'ModalTransition', 'ProgressBar', 'ProgressTracker', 'Radio', 'RadioGroup', 'Select',
  'Spinner', 'Stack', 'Tab', 'TabList', 'TabPanel', 'Tabs', 'Text', 'TextArea', 'Textfield', 'TimePicker', 'Tooltip', 'Icon', 'User', 'UserPicker', 'Frame',
];
vi.mock('@forge/react', () => {
  const stub = (name: string) => {
    const Component = (props: Record<string, unknown>) => React.createElement(name, props, props.children as React.ReactNode);
    Component.displayName = name;
    return Component;
  };
  const components = Object.fromEntries(UI_KIT.map((name) => [name, stub(name)]));
  type Cell = { key: string; content: React.ReactNode };
  const DynamicTable = (props: { head: { cells: Cell[] }; rows: Array<{ key: string; cells: Cell[] }>; emptyView?: React.ReactNode }) =>
    React.createElement(
      'DynamicTable',
      props,
      React.createElement('head', null, ...props.head.cells.map((c) => React.createElement('cell', { key: c.key }, c.content))),
      ...props.rows.map((r) => React.createElement('row', { key: r.key }, ...r.cells.map((c) => React.createElement('cell', { key: c.key }, c.content)))),
      props.rows.length === 0 ? (props.emptyView ?? null) : null,
    );
  const SectionMessage = (props: { title?: string; children?: React.ReactNode }) => React.createElement('SectionMessage', props, props.title, props.children);
  const EmptyState = (props: { header?: string; description?: string; primaryAction?: React.ReactNode }) => React.createElement('EmptyState', props, props.header, props.description, props.primaryAction);
  return { ...components, DynamicTable, SectionMessage, EmptyState, xcss: (style: unknown) => style, useProductContext: () => undefined, default: { render: () => {} } };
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
  router: { navigate: async (to: unknown) => void navigated.push(to), open: async (to: unknown) => void openedTabs.push(to) },
  // The Events API between the Related work section and its Frame: what the section emits, and its listeners.
  events: {
    emit: async (name: string, payload: unknown) => void emitted.push({ name, payload }),
    on: async (name: string, callback: (payload: unknown) => void) => {
      listeners.set(name, callback);
      return { unsubscribe: () => listeners.delete(name) };
    },
  },
  // No view.createHistory here, so the router keeps routes in memory.
  view: {},
  showFlag: (options: { title: string; description?: string }) => {
    flags.push(options.title);
    flagDescriptions.push(options.description ?? '');
  },
  rovo: { isEnabled: async () => rovoEnabled, open: async (payload: unknown) => void rovoOpened.push(payload) },
}));
let rovoEnabled = false;
const rovoOpened: unknown[] = [];
const navigated: unknown[] = [];
const openedTabs: unknown[] = [];
const emitted: Array<{ name: string; payload: unknown }> = [];
const listeners = new Map<string, (payload: unknown) => void>();
const flags: string[] = [];
const flagDescriptions: string[] = [];

const { RouterProvider } = await import('../src/frontend/router');
const { Pages } = await import('../src/frontend/components/Pages');
const { filterDisruptions, NO_FILTERS } = await import('../src/frontend/components/disruptions/Disruptions');
const { Panel } = await import('../src/frontend/issue-panel');
const { AgentTestSet } = await import('../src/frontend/components/admin/AgentTestSet');
const { rovoReference } = await import('../src/frontend/components/disruptions/Context');
const { frameHeight } = await import('../src/frame/related-graph/layout');
const { GetStarted } = await import('../src/frontend/components/admin/GetStarted');
const { TimelineBody } = await import('../src/frontend/components/disruptions/Timeline');
const { Routed } = await import('../src/frontend/global-page');
const { useNavigation } = await import('../src/frontend/router');
type Route = import('../src/frontend/routing').Route;
type DisruptionDraft = import('../src/shared/planning').DisruptionDraft;

/** The global page on a route, as Jira's sidebar or a link opens it. */
const page = (route: Route, draft?: DisruptionDraft) => (
  <RouterProvider initial={route}>
    <Pages draft={draft ?? null} />
  </RouterProvider>
);

const PLANT = 'plant-1';
const LIST: DisruptionList = {
  plants: [{ plantId: PLANT, name: 'Sample plant', timezone: 'Asia/Manila' }],
  disruptions: [
    {
      disruptionId: 'd-old', type: 'EQUIPMENT_FAILURE', title: 'CNC-02 down from Dec 9, 2026, 6 AM, until further notice', status: 'OPEN', jiraIssueKey: null, createdAt: '2026-11-14 08:00:00', state: 'COMPUTED',
      approved: null, recommended: 'Earliest due date first', affectedOrders: 1,
    },
  ],
  truncated: false,
  ordersAtRisk: 1,
};
const HOME: HomeView = {
  plant: { name: 'Sample plant', timezone: 'Asia/Manila' },
  openActions: [
    { actionId: 'a-9', type: 'CONTACT_SUPPLIER', summary: 'Confirm the new arrival of POL-3001', description: '', ownerId: null, dueDate: '2026-12-08', jiraIssueKey: 'QRN-2', status: 'IN_PROGRESS', disruptionId: 'd-old', disruptionTitle: 'CNC-02 down from Dec 9, 2026, 6 AM, until further notice' },
  ],
  openActionCount: 3,
  recentDecisions: [
    { decisionId: 'dec-9', disruptionId: 'd-old', disruptionTitle: 'CNC-02 down from Dec 9, 2026, 6 AM, until further notice', scenarioName: 'Keep the sequence', status: 'MODIFIED', decidedBy: 'planner-1', decidedAt: '2026-11-14 09:00:00' },
  ],
  dataQuality: { errors: 2, warnings: 1, lastImport: '2026-11-13 01:00:00' },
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
  scenarios: [card({ scenarioId: 's0', name: 'Original plan', type: 'DISRUPTION', state: 'COMPUTING', feasible: null })],
  affectedOrders: [], recommendation: null, whatIfsUsed: 0, decided: false, decisions: [], confluence: false,
};
const COMPUTED: DisruptionDetail = {
  ...COMPUTING,
  state: 'COMPUTED',
  scenarios: [
    card({
      scenarioId: 's0', name: 'Original plan', type: 'DISRUPTION', feasible: false, kpis: kpis('1.0000', '120.0000', '7.0000', '0.0000', '0.0000', '50.0000'), errorCount: 1, warningCount: 1,
      violations: [
        { severity: 'ERROR', constraintType: 'MATERIAL', description: 'MO-1002 op 10 needs 7 HSG-200 that is not there until Dec 9, 2026, 02:00.' },
        { severity: 'WARNING', constraintType: 'SAFETY_STOCK', description: 'HSG-200 is 2 below safety stock.' },
      ],
    }),
    card({ scenarioId: 'sB', name: 'Earliest due date first', strategy: 'EDD', rank: 1, kpis: kpis('0.0000', '0.0000', '0.0000', '2.0000', '1920.0000', '100.0000') }),
    card({ scenarioId: 'sA', name: 'Keep the sequence', strategy: 'KEEP', rank: 2, kpis: kpis('1.0000', '120.0000', '2.0000', '1.0000', '960.0000', '50.0000') }),
  ],
  affectedOrders: [{ productionOrderId: 'mo-1002', orderNumber: 'MO-1002', itemCode: 'PMP-200', due: '2026-12-09 08:00:00', priority: 1, problem: 'Short of HSG-200', risk: 'HIGH', riskBasis: { material: 'HIGH', capacity: 'NONE', delivery: 'HIGH', reason: 'Short 7 of HSG-200; 1,080 minutes late.' } }],
  recommendation: { scenarioId: 'sB', description: 'Earliest due date first is the best feasible option: 0 late orders.' },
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
const buttons = (r: ReactTestRenderer, text: string) => r.root.findAll((n) => (is(n, 'Button') || is(n, 'LoadingButton')) && textOf(n).trim() === text);
const button = (r: ReactTestRenderer, text: string) => {
  const found = buttons(r, text);
  expect(found, `button "${text}"`).toHaveLength(1);
  return found[0];
};
/** The dialog's own button, where the page has a button of the same name. */
const modalButton = (r: ReactTestRenderer, text: string) => r.root.find((n) => is(n, 'Modal')).find((n) => (is(n, 'Button') || is(n, 'LoadingButton')) && textOf(n).trim() === text);
/** A link to another Qorren page (a RouteLink), by its text. */
const routeLink = (r: ReactTestRenderer, text: string) => {
  const found = r.root.findAll((n) => is(n, 'Pressable') && n.props.testId === undefined && textOf(n).trim() === text);
  expect(found.length, `link "${text}"`).toBeGreaterThan(0);
  return found[0];
};
const pickType = (r: ReactTestRenderer, type: string) => act(() => r.root.find((n) => is(n, 'Pressable') && n.props.testId === `qorren-type-${type}`).props.onClick());
const select = (r: ReactTestRenderer, inputId: string) => r.root.find((n) => is(n, 'Select') && n.props.inputId === inputId);
const choose = (r: ReactTestRenderer, inputId: string, value: string) =>
  act(() => select(r, inputId).props.onChange((select(r, inputId).props.options as Array<{ value: string }>).find((o) => o.value === value)));
const flush = () => act(async () => {});
/** Final approval's choice of options, its rows, and which rows are highlighted as chosen. */
const choiceList = () => renderer.root.find((n) => n.props.testId === 'qorren-choices' && is(n, 'Box'));
/** The column names' band above the rows. */
const choiceHead = () => choiceList().find((n) => is(n, 'Box') && n.props.xcss?.backgroundColor === 'elevation.surface.sunken');
const choiceRows = () => choiceList().findAll((n) => n.props.testId === 'qorren-choice' && is(n, 'Box'));
const chosenRows = () => choiceRows().flatMap((r, i) => (r.props.xcss.backgroundColor === 'color.background.selected' ? [i] : []));
const rowsOf = (label: string) => renderer.root.find((n) => is(n, 'DynamicTable') && n.props.label === label).findAll((n) => is(n, 'row')).map((r) => textOf(r).replace(/\s+/g, ' ').trim());

let renderer: ReactTestRenderer;
beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  navigated.length = 0;
  flags.length = 0;
  flagDescriptions.length = 0;
  handlers = {
    listDisruptions: () => LIST,
    getDisruptionFormOptions: () => FORM,
    recordDisruption: () => ({ ok: true, id: 'd-new' }),
    getDisruption: () => COMPUTED,
    getWhatIfOptions: () => WHAT_IF,
    createWhatIf: () => ({ ok: true, id: 's-w1' }),
    recomputeDisruption: () => ({ ok: true, id: 'd-new' }),
    getSimilarDecisions: () => [],
    getRelatedWork: () => ({
      work: { source: 'STORED', message: "Teamwork Graph isn't set up for Qorren yet, so these are only the links Qorren keeps itself.", items: [] },
      graph: { nodes: [], edges: [], graphRead: false },
    }),
    getAgentActivity: () => ({ summary: null, steps: [] }),
    getHome: () => HOME,
  };
  rovoEnabled = false;
  rovoOpened.length = 0;
  emitted.length = 0;
  listeners.clear();
  openedTabs.length = 0;
});
afterEach(() => {
  act(() => renderer?.unmount());
  vi.useRealTimers();
});

/** The rows of a disruption's side menu, their labels, and the one open. */
const menuRows = () => renderer.root.findAll((n) => is(n, 'Pressable') && n.props.testId === 'qorren-section-row');
const menuLabels = () => menuRows().map((n) => textOf(n).trim());
const openSection = async (label: string) => {
  const row = menuRows().find((n) => textOf(n).trim().startsWith(label));
  if (!row) throw new Error(`no section ${label}`);
  await act(async () => row.props.onClick());
  await flush();
};
const openedSection = () => textOf(menuRows().find((n) => n.findAll((t) => is(t, 'Text') && t.props.color === 'color.text.selected').length > 0)!).trim();

/** Opens every section once, so all of them are drawn (the closed ones hidden), then the first again. */
async function visitAll() {
  const labels = menuLabels();
  for (const label of [...labels.slice(1), labels[0]]) await openSection(label);
}

/** Opens the listed disruption (d-old) from the list, with every section drawn; the fixture answers for it. */
async function open(detail: DisruptionDetail) {
  handlers.getDisruption = () => detail;
  await act(async () => {
    renderer = TestRenderer.create(page({ page: 'disruptions' }));
  });
  await act(async () => routeLink(renderer, LIST.disruptions[0].title).props.onClick());
  await flush();
  await visitAll();
}

describe('the Disruptions page', () => {
  it('lists the disruptions with one status, the affected orders and the recommended option', async () => {
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'disruptions' }));
    });
    const row = textOf(renderer.root.find((n) => is(n, 'row'))).replace(/\s+/g, ' ').trim();
    expect(row).toBe('– CNC-02 down from Dec 9, 2026, 6 AM, until further notice Machine down Needs decision 1 Earliest due date first Nov 14, 2026, 16:00');
    expect(renderer.root.find((n) => is(n, 'Lozenge') && textOf(n).trim() === 'Needs decision').props.appearance).toBe('warning');
    expect(all(renderer)).toContain('Newest first · 1 of 1');
    expect(renderer.root.findAll((n) => is(n, 'BreadcrumbsItem')).map((n) => n.props.text)).toEqual(['Qorren']);
  });

  it('filters the list by search, type, status and open, and clears the filters from the empty view', async () => {
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'disruptions' }));
    });
    const rows = () => renderer.root.findAll((n) => is(n, 'row')).length;
    const search = renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-disruption-search');
    act(() => search.props.onChange({ target: { value: 'cnc-02' } }));
    expect(rows()).toBe(1);
    act(() => search.props.onChange({ target: { value: 'pump' } }));
    expect(rows()).toBe(0);
    expect(all(renderer)).toContain('0 of 1, filtered');
    await act(async () => button(renderer, 'Clear filters').props.onClick());
    expect(rows()).toBe(1);
    await choose(renderer, 'qorren-filter-type', 'MATERIAL_DELAY');
    expect(rows()).toBe(0);
    await act(async () => button(renderer, 'Clear filters').props.onClick());
    await choose(renderer, 'qorren-filter-status', 'Needs decision');
    expect(rows()).toBe(1);
  });

  it('keeps only undecided disruptions under Open, and matches a status by its words', () => {
    const decided = { ...LIST.disruptions[0], disruptionId: 'd-2', approved: 'Keep the sequence', jiraIssueKey: 'QRN-4' };
    const items = [LIST.disruptions[0], decided];
    expect(filterDisruptions(items, { ...NO_FILTERS, show: 'OPEN' }).map((d) => d.disruptionId)).toEqual(['d-old']);
    expect(filterDisruptions(items, { ...NO_FILTERS, status: 'Approved' }).map((d) => d.disruptionId)).toEqual(['d-2']);
    expect(filterDisruptions(items, { ...NO_FILTERS, search: ' qrn-4 ' }).map((d) => d.disruptionId)).toEqual(['d-2']);
  });

  it('records the late delivery in the dialog, in hours, opens it, shows Computing, then B recommended with its KPIs', async () => {
    let computed = false;
    handlers.getDisruption = () => (computed ? COMPUTED : COMPUTING);
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'disruptions' }));
    });
    const reads = calls.filter((c) => c.name === 'listDisruptions').length;
    await act(async () => button(renderer, 'Record disruption').props.onClick());
    await flush();
    expect(renderer.root.find((n) => is(n, 'ModalTitle')).children.join('')).toBe('Record disruption');
    // The dialog uses the plants the page already read.
    expect(calls.filter((c) => c.name === 'listDisruptions')).toHaveLength(reads);
    expect(all(renderer)).toContain('times in Asia/Manila');

    await pickType(renderer, 'MATERIAL_DELAY');
    await choose(renderer, 'qorren-line', 'pol-3001');
    expect(select(renderer, 'qorren-delay-unit').props.value).toMatchObject({ value: 'HOURS' });
    const delay = renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-delay');
    act(() => delay.props.onChange({ target: { value: '18' } }));
    const jira = renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-jira');
    act(() => jira.props.onChange({ target: { value: 'qor-7' } }));
    await act(async () => modalButton(renderer, 'Record disruption').props.onClick());
    await flush();

    expect(calls.find((c) => c.name === 'recordDisruption')?.payload).toEqual({ plantId: PLANT, type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-3001', deltaMinutes: 1080, jiraIssueKey: 'QOR-7' });
    // The new disruption opens on its own page.
    expect(renderer.root.findAll((n) => is(n, 'Modal'))).toHaveLength(0);
    expect(calls.find((c) => c.name === 'getDisruption')?.payload).toEqual({ disruptionId: 'd-new' });
    expect(all(renderer)).toContain('Working out the options');

    computed = true;
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    await flush();
    // The Disruption Issue section holds the details only; the engine's answer opens Scenario Analysis, above the table.
    expect(renderer.root.findAll((n) => n.props.testId === 'qorren-headline')).toHaveLength(0);
    expect(button(renderer, 'Review and approve').props.appearance).toBeUndefined();
    await openSection('Scenario Analysis');
    const headline = renderer.root.find((n) => n.props.testId === 'qorren-headline' && is(n, 'Box'));
    expect(textOf(headline)).toContain('Initial Insight');
    expect(textOf(headline)).not.toContain('Recommended');
    expect(textOf(headline)).toContain('Earliest due date first');
    expect(textOf(headline)).toContain('Ranked 1 of 2 feasible options');
    // The original plan can't run, so the insight doesn't hold its figures up as a baseline.
    expect(textOf(headline).replace(/\s+/g, ' ')).toContain('Late orders 0');
    expect(textOf(headline)).not.toContain('Original plan:');
    const optionsText = all(renderer);
    expect(optionsText.indexOf('Initial Insight')).toBeGreaterThan(-1);
    expect(optionsText.indexOf('Initial Insight')).toBeLessThan(optionsText.indexOf('Options side by side'));
    expect(optionsText.indexOf('Options side by side')).toBeLessThan(optionsText.indexOf('Problems the validator found'));
    // Three cards, so the insight, the table and the problems don't read as one.
    const optionsCard = renderer.root.find((n) => n.props.testId === 'qorren-options' && is(n, 'Box'));
    const problemsCard = renderer.root.find((n) => n.props.testId === 'qorren-problems' && is(n, 'Box'));
    expect(textOf(optionsCard)).toContain('Options side by side');
    expect(textOf(optionsCard)).not.toContain('Problems the validator found');
    expect(textOf(optionsCard)).not.toContain('Initial Insight');
    expect(textOf(headline)).not.toContain('Options side by side');
    expect(textOf(problemsCard)).toContain('Problems the validator found');
    expect(textOf(problemsCard)).toContain('An error means the plan cannot run.');
    expect(problemsCard.find((n) => is(n, 'Heading')).props).toMatchObject({ as: 'h2', size: 'small' });
    // Jira's own card for all three: a real border on all four sides (a shadow alone is cut off at the
    // sides by the section's scroll area) with a soft shadow under it, one xcss style (Jira drops a list),
    // and no green edge on the insight.
    for (const card of [headline, optionsCard, problemsCard]) {
      expect(Array.isArray(card.props.xcss)).toBe(false);
      expect(card.props.xcss).toEqual({
        borderWidth: 'border.width',
        borderStyle: 'solid',
        borderColor: 'color.border',
        borderRadius: 'radius.large',
        backgroundColor: 'elevation.surface.raised',
        boxShadow: 'elevation.shadow.raised',
      });
    }
    // The ranking is explained in the heading's tooltip only, not again under the table.
    expect(textOf(optionsCard)).not.toContain('Only feasible options are ranked');
    expect(textOf(optionsCard)).not.toContain('The best figure among the feasible options is in bold.');
    // The heading and its description sit close together, in one tight stack.
    const intro = optionsCard.find((n) => is(n, 'Stack') && n.props.space === 'space.050' && textOf(n).includes('Options side by side'));
    expect(textOf(intro)).toContain('The original plan is the plan as it was scheduled');
    // The option names keep space from the row's edge, under a head inset the same way.
    const comparison = optionsCard.find((n) => is(n, 'DynamicTable') && n.props.label === 'Options side by side');
    expect(comparison.props.head.cells[0].content.props.inset).toBe(true);
    expect(comparison.props.head.cells.slice(1).every((c: { content: { props: { inset: boolean } } }) => !c.content.props.inset)).toBe(true);
    for (const row of comparison.props.rows) expect(row.cells[0].content.type.name).toBe('Inset');
    const text = all(renderer);
    expect(text).not.toContain('Working out the options');
    // B's row: rank 1, 100% on time, 0 lateness, 2 moved, 1,920 minutes shifted.
    const rowB = renderer.root.find((n) => is(n, 'row') && textOf(n).includes('Earliest due date first'));
    expect(textOf(rowB).replace(/\s+/g, ' ')).toBe('Earliest due date first 1 0 0 min 0 2 1,920 min 100% 41.3% 0 min None');
    const rowA = renderer.root.find((n) => is(n, 'row') && textOf(n).includes('Keep the sequence'));
    expect(textOf(rowA)).toContain('960 min');
    expect(textOf(rowA)).toContain('50%');
    // The original plan is not ranked and its problems are listed, errors first.
    expect(text).toMatch(/Original plan\s+– –/);
    expect(text).toContain('1 error, 1 warning');
    expect(text).toContain('MO-1002 op 10 needs 7 HSG-200');
    await openSection('Affected orders');
    expect(all(renderer)).toContain('Short of HSG-200');
    await visitAll();
    expect(all(renderer)).toContain('0 of 20 what-ifs used');
  });

  it('refuses the form without sending it when a field is missing', async () => {
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'disruptions' }));
    });
    await act(async () => button(renderer, 'Record disruption').props.onClick());
    await flush();
    await pickType(renderer, 'PRIORITY_CHANGE');
    await act(async () => modalButton(renderer, 'Record disruption').props.onClick());
    expect(all(renderer)).toContain('Choose the order.');
    expect(calls.some((c) => c.name === 'recordDisruption')).toBe(false);
  });

  it('shows the message the resolver refuses with', async () => {
    handlers.recordDisruption = () => ({ ok: false, message: 'That purchase order line is not open.' });
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'disruptions' }));
    });
    await act(async () => button(renderer, 'Record disruption').props.onClick());
    await flush();
    await pickType(renderer, 'QUALITY_HOLD');
    await choose(renderer, 'qorren-item', 'hsg-200');
    act(() => renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-qty').props.onChange({ target: { value: '5' } }));
    await act(async () => modalButton(renderer, 'Record disruption').props.onClick());
    expect(all(renderer)).toContain('That purchase order line is not open.');
  });

  it('tries a change and reads the disruption again', async () => {
    await open(COMPUTED);
    // Offered under Custom Scenario only, not in the page header.
    expect(buttons(renderer, 'Try a change')).toHaveLength(1);
    await act(async () => buttons(renderer, 'Try a change')[0].props.onClick());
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
    await act(async () => buttons(renderer, 'Try a change')[0].props.onClick());
    await flush();
    await act(async () => button(renderer, 'Add another change').props.onClick());
    await act(async () => button(renderer, 'Add another change').props.onClick());
    expect(renderer.root.findAll((n) => is(n, 'Button') && textOf(n).trim() === 'Add another change')).toHaveLength(0);
  });

  it('turns "Try a change" off once 20 what-ifs are used, or while computing', async () => {
    await open({ ...COMPUTED, whatIfsUsed: 20 });
    expect(buttons(renderer, 'Try a change').map((b) => b.props.isDisabled)).toEqual([true]);
    expect(all(renderer)).toContain('20 of 20 what-ifs used');
    act(() => renderer.unmount());
    await open(COMPUTING);
    expect(buttons(renderer, 'Try a change').every((b) => b.props.isDisabled === true)).toBe(true);
  });

  it('computes a stalled set again', async () => {
    await open({ ...COMPUTING, state: 'STALLED', scenarios: [card({ scenarioId: 's0', name: 'Original plan', type: 'DISRUPTION', state: 'STALLED', feasible: null })] });
    expect(all(renderer)).toContain('This is taking too long');
    await act(async () => button(renderer, 'Compute again').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'recomputeDisruption')?.payload).toEqual({ disruptionId: 'd-old' });
  });

  it('heads the page with the option recommended now, by its own rank, and highlights its row', async () => {
    // B was rejected, so A, ranked 2, is recommended.
    await open({
      ...COMPUTED,
      scenarios: COMPUTED.scenarios.map((s) => (s.scenarioId === 'sB' ? { ...s, decision: 'REJECTED' as const } : s)),
      recommendation: { scenarioId: 'sA', description: 'Keep the sequence is the best feasible option left.' },
      decisions: [{ ...DECISION, status: 'REJECTED', rationale: 'Customer said no.' }],
    });
    const headline = renderer.root.find((n) => n.props.testId === 'qorren-headline' && is(n, 'Box'));
    expect(textOf(headline)).toContain('Keep the sequence');
    expect(textOf(headline)).toContain('Ranked 2 of 2 feasible options');
    const table = renderer.root.find((n) => is(n, 'DynamicTable') && n.props.label === 'Options side by side');
    expect(table.props.highlightedRowIndex).toEqual([2]);
  });

  it('says so when no option is feasible', async () => {
    await open({ ...COMPUTED, recommendation: null, scenarios: COMPUTED.scenarios.map((s) => ({ ...s, feasible: false, rank: null })) });
    expect(all(renderer)).toContain('None of the options keeps to every rule');
    expect(buttons(renderer, 'Review and approve')).toHaveLength(0);
  });

  it('opens on the Disruption Issue section, with the menu from the top, the actions in place of the title and the three steps', async () => {
    await open(COMPUTED);
    const text = all(renderer);
    expect(text).toMatch(/POL-3001 \(HSG-200\) 1,080 minutes late What happened/);
    expect(text).not.toContain('Options:');
    // Counts are badges beside the label.
    expect(menuLabels()).toEqual(['Disruption Issue', 'Affected orders 1', 'Scenario Analysis 3', 'Custom Scenario 0', 'Similar Cases', 'Related work', "Agent's work", 'Final approval']);
    expect(menuRows().flatMap((r) => r.findAll((n) => is(n, 'Badge'))).map((n) => n.props.appearance)).toEqual(['default', 'default', 'default']);
    // Groups are rows with a chevron, as in Jira's sidebar, and each section has its icon.
    const groupRows = () => renderer.root.findAll((n) => is(n, 'Pressable') && n.props.testId === 'qorren-section-group');
    expect(groupRows().map((n) => textOf(n).trim())).toEqual(['Overview', 'Analyze', 'Knowledge', 'Decide']);
    expect(groupRows().map((n) => n.find((i) => is(i, 'Icon')).props.glyph)).toEqual(['chevron-down', 'chevron-down', 'chevron-down', 'chevron-down']);
    expect(menuRows().map((r) => r.find((i) => is(i, 'Icon')).props.glyph)).toEqual(['overview', 'list-bulleted', 'table', 'flask', 'recent', 'link', 'ai-agent', 'check-circle']);
    // Folding a group hides its sections; opening one of them from elsewhere unfolds it again.
    await act(async () => groupRows()[3].props.onClick());
    expect(groupRows()[3].find((i) => is(i, 'Icon')).props.glyph).toBe('chevron-right');
    expect(menuLabels()).not.toContain('Final approval');
    await act(async () => button(renderer, 'Review and approve').props.onClick());
    expect(openedSection()).toBe('Final approval');
    await openSection('Disruption Issue');
    expect(openedSection()).toBe('Disruption Issue');
    expect(renderer.root.findAll((n) => is(n, 'BreadcrumbsItem')).map((n) => n.props.text)).toEqual(['Qorren', 'Disruptions']);
    // The header is drawn inside the menu's layout, above the open section. On Disruption Issue the title would
    // repeat the first box, so the actions take its place.
    const nav = renderer.root.find((n) => n.props.groups !== undefined && n.props.onSelect !== undefined);
    expect(nav.findAll((n) => is(n, 'Heading') && n.props.as === 'h1')).toHaveLength(0);
    const headerActions = nav.find((n) => is(n, 'Inline') && n.props.testId === 'qorren-header-actions');
    expect(headerActions.findAll((n) => is(n, 'Button')).map((b) => textOf(b).trim())).toContain('Review and approve');
    // No status line under the title: the page header has no lozenges.
    expect(nav.findAll((n) => is(n, 'Lozenge') && ['Needs decision', 'Machine down', 'Late delivery'].includes(textOf(n).trim()))).toHaveLength(0);
    // Each detail is a box as on Jira's summary page: an icon on a tile, the fact in bold, and what it is under it.
    const stepInlines = renderer.root.findAll((n) => String(n.props.testId ?? '').startsWith('qorren-step-')).flatMap((r) => r.findAll((n) => is(n, 'Inline')));
    const boxes = renderer.root.findAll((n) => is(n, 'Inline') && n.props.alignBlock === 'stretch' && !stepInlines.includes(n));
    expect(boxes.map((row) => row.findAll((n) => is(n, 'Icon')).map((i) => i.props.glyph))).toEqual([['warning'], ['tools', 'calendar', 'work-item']]);
    const fact = (label: string) => {
      // The innermost Stack that holds the label: the fact and its label, nothing else.
      const box = renderer.root.findAll((n) => is(n, 'Stack') && n.findAll((t) => is(t, 'Text') && textOf(t).trim() === label && t.props.color === 'color.text.subtle').length > 0).at(-1)!;
      return box.findAll((t) => is(t, 'Text'))[0];
    };
    expect(fact('What happened').props).toMatchObject({ size: 'large', weight: 'bold' });
    expect(textOf(fact('What happened'))).toBe('POL-3001 (HSG-200) 1,080 minutes late');
    expect(fact('Type').props).toMatchObject({ size: 'large', weight: 'bold' });
    expect(textOf(fact('Jira work item'))).toBe('QOR-7');
    // Under the boxes, the three steps from disruption to decision, each with its illustration and a button to its section.
    const steps = renderer.root.find((n) => is(n, 'Box') && n.props.testId === 'qorren-steps');
    expect(textOf(steps)).toContain('From disruption to decision in 3 steps');
    expect(steps.findAll((n) => is(n, 'Image')).map((i) => i.props.src)).toEqual([stepWhatBreaks, stepCompare, stepApprove]);
    expect(steps.findAll((n) => is(n, 'Image')).every((i) => i.props.alt.length > 0)).toBe(true);
    for (const expected of [
      '1. See what breaks', '1 order affected, and what breaks for each.',
      '2. Compare the scenarios', '2 feasible scenarios, ranked by the engine and checked by its validator.',
      '3. Approve and act', 'Approve a scenario, then create its follow-up Jira work items.',
    ]) {
      expect(textOf(steps)).toContain(expected);
    }
    const stepButton = (text: string) => steps.find((n) => is(n, 'Button') && textOf(n).trim() === text);
    await act(async () => stepButton('Open Scenario Analysis').props.onClick());
    expect(openedSection()).toBe('Scenario Analysis 3');
    // Every other section keeps the title, with the actions on the right.
    expect(renderer.root.find((n) => is(n, 'Heading') && n.props.as === 'h1').children.join('')).toBe(COMPUTED.title);
    expect(renderer.root.findAll((n) => is(n, 'Inline') && n.props.testId === 'qorren-header-actions')).toHaveLength(0);
    await openSection('Disruption Issue');
    await act(async () => stepButton('See affected orders').props.onClick());
    expect(openedSection()).toBe('Affected orders 1');
    await openSection('Disruption Issue');
    await act(async () => stepButton('Go to final approval').props.onClick());
    expect(openedSection()).toBe('Final approval');
  });

  it('draws a section only once it is opened, keeps it drawn but hidden after, and hides and shows the menu', async () => {
    handlers.getDisruption = () => COMPUTED;
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'disruption', disruptionId: 'd-old' }));
    });
    await flush();
    const hasOptionsTable = () => renderer.root.findAll((n) => is(n, 'DynamicTable') && n.props.label === 'Options side by side').length > 0;
    expect(hasOptionsTable()).toBe(false);
    await openSection('Scenario Analysis');
    expect(openedSection()).toBe('Scenario Analysis 3');
    expect(hasOptionsTable()).toBe(true);
    // The title and actions stay above whichever section is open; the case overview is only hidden.
    expect(renderer.root.findAll((n) => is(n, 'Heading') && n.props.as === 'h1')).toHaveLength(1);
    expect(button(renderer, 'Review and approve')).toBeDefined();
    await openSection('Affected orders');
    expect(hasOptionsTable()).toBe(true);
    // Each drawn section is its own scroll area, so one opens at its top whatever was scrolled before;
    // the hidden ones keep their place.
    const nav = renderer.root.find((n) => n.props.groups !== undefined && n.props.onSelect !== undefined);
    const areas = nav.findAll((n) => is(n, 'Box') && n.props.xcss && (n.props.xcss.overflowY === 'auto' || n.props.xcss.display === 'none') && n.props.xcss.width === undefined && n.props.xcss.flexGrow === undefined);
    expect(areas.map((n) => (n.props.xcss.display === 'none' ? 'hidden' : 'scrolls'))).toEqual(['hidden', 'scrolls', 'hidden']);

    await act(async () => button(renderer, 'Hide menu').props.onClick());
    expect(menuRows()).toHaveLength(0);
    await act(async () => button(renderer, 'Show menu · Affected orders (1)').props.onClick());
    expect(menuLabels()).toHaveLength(8);
  });

  it('lists the affected orders without a risk column, with each order number in the link colour and the columns sized to keep short values on one line', async () => {
    await open(COMPUTED);
    await openSection('Affected orders');
    const table = renderer.root.find((n) => is(n, 'DynamicTable') && n.props.label === 'Affected orders');
    expect(table.props.head.cells.map((c: { key: string; width?: number }) => [c.key, c.width])).toEqual([
      ['order', 12],
      ['item', 10],
      ['due', 20],
      ['priority', 9],
      ['problem', 49],
    ]);
    expect(textOf(table)).not.toContain('Risk');
    expect(textOf(table)).not.toContain('High');
    const order = table.find((n) => is(n, 'Pressable') && n.props.testId === 'qorren-order');
    expect(order.find((n) => is(n, 'Text')).props.color).toBe('color.link');
    expect(textOf(order).trim()).toBe('MO-1002');
    expect(all(renderer)).not.toContain('Point at a risk label');
  });

  it("leaves the original plan unranked with its figures left out, as it can't run, and explains the ranking on hover", async () => {
    await open(COMPUTED);
    expect(rowsOf('Options side by side')[0]).toMatch(/^Original plan – – – – – – – – 1 error, 1 warning$/);
    expect(all(renderer)).not.toContain("Can't run");
    const tips = renderer.root.findAll((n) => is(n, 'Tooltip'));
    expect(tips.find((t) => textOf(t).trim() === 'Rank')?.props.content).toMatch(/^Only feasible options are ranked\. Fewest late orders first.* Feasible: the validator checked every operation/);
    expect(tips.some((t) => textOf(t).trim() === 'Feasible')).toBe(false);
    const info = renderer.root.find((n) => is(n, 'Icon') && n.props.glyph === 'info');
    expect(info.props.label).toMatch(/^Only feasible options are ranked\. Fewest late orders first/);
    // Every figure's column explains itself.
    expect(tips.find((t) => textOf(t).trim() === 'Late orders')?.props.content).toBe('How many production orders finish after their due date.');
  });

  const WHAT_IF_1 = card({
    scenarioId: 's-w1', name: 'What-if 1 · MO-1001 op 10 (ASM) on ASM-02', strategy: 'MANUAL', rank: 3, changes: ['MO-1001 op 10 (ASM) on ASM-02'], createdAt: '2026-11-15 10:00:00',
    kpis: kpis('2.0000', '4780.0000', '0.0000', '57.0000', '0.0000', '93.3000'),
  });
  const WHAT_IF_2 = card({
    scenarioId: 's-w2', name: 'What-if 2 · MO-1002 op 10 (ASM) on CNC-01', strategy: 'MANUAL', feasible: false, errorCount: 1, changes: ['MO-1002 op 10 (ASM) on CNC-01'], createdAt: '2026-11-15 11:00:00',
    violations: [{ severity: 'ERROR', constraintType: 'EQUIPMENT', description: 'CNC-01 cannot run MO-1002 op 10: it is not in work center ASM.' }],
  });
  const WITH_WHAT_IFS: DisruptionDetail = { ...COMPUTED, scenarios: [...COMPUTED.scenarios, WHAT_IF_1, WHAT_IF_2], whatIfsUsed: 2 };

  it('keeps what-ifs off the options table and lists them newest first under Custom Scenario, each change written once', async () => {
    await open(WITH_WHAT_IFS);
    expect(rowsOf('Options side by side').map((r) => r.split(' · ')[0].split(' ')[0])).toEqual(['Original', 'Earliest', 'Keep']);
    const whatIfs = rowsOf('What-ifs, newest first');
    expect(whatIfs).toHaveLength(2);
    // When it was made sits beside the name, so there is no Made column to push the table sideways.
    expect(whatIfs[0]).toBe("What-if 2 Nov 15, 2026, 19:00 MO-1002 op 10 (ASM) on CNC-01 Can't run – – – – 1 error");
    const cantRun = renderer.root.findAll((n) => is(n, 'Tooltip') && textOf(n).trim() === "Can't run");
    expect(cantRun.map((t) => t.props.content)).toEqual([expect.stringMatching(/^It can't run: the validator found 1 error,/)]);
    expect(whatIfs[1]).toMatch(/^What-if 1 Nov 15, 2026, 18:00 MO-1001 op 10 \(ASM\) on ASM-02 3 2 4,780 min 0 57 None$/);
    // Two raised cards, as on Scenario Analysis: the what-ifs with their heading and "Try a change", and the problems.
    const whatIfCard = renderer.root.find((n) => n.props.testId === 'qorren-whatifs' && is(n, 'Box'));
    const problemsCard = renderer.root.find((n) => n.props.testId === 'qorren-whatif-problems' && is(n, 'Box'));
    for (const c of [whatIfCard, problemsCard]) expect(c.props.xcss).toMatchObject({ backgroundColor: 'elevation.surface.raised', boxShadow: 'elevation.shadow.raised', borderStyle: 'solid' });
    expect(textOf(whatIfCard)).toContain('Custom Scenario');
    expect(textOf(whatIfCard)).toContain('2 of 20 what-ifs used');
    expect(whatIfCard.findAll((n) => is(n, 'Button') && textOf(n).trim() === 'Try a change')).toHaveLength(1);
    expect(textOf(whatIfCard)).not.toContain('Problems the validator found');
    expect(textOf(problemsCard)).toContain('CNC-01 cannot run MO-1002 op 10');
    expect(problemsCard.find((n) => is(n, 'Heading')).props).toMatchObject({ as: 'h2', size: 'small' });
    // The heading and its description sit close together; no hint line under the table.
    const intro = whatIfCard.find((n) => is(n, 'Stack') && n.props.space === 'space.050' && textOf(n).includes('Custom Scenario'));
    expect(textOf(intro)).toContain('Test an idea of your own on the original plan');
    expect(all(renderer)).not.toContain('Select a figure to see every row');
    // The names keep space from the table's edge, under a head inset the same way; no Made column.
    const table = whatIfCard.find((n) => is(n, 'DynamicTable') && n.props.label === 'What-ifs, newest first');
    expect(table.props.head.cells.map((c: { key: string }) => c.key)).toEqual(['whatif', 'rank', 'LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY', 'OPS_MOVED', 'problems']);
    expect(table.props.head.cells[0].content.props.inset).toBe(true);
    for (const row of table.findAll((n) => is(n, 'row'))) expect(row.findAll((n) => typeof n.type === 'function' && n.type.name === 'Inset')).toHaveLength(1);
    // One page of what-ifs: the card ends as close under the table as it starts above it.
    const scroller = whatIfCard.find((n) => is(n, 'Box') && n.props.xcss?.overflowX === 'auto');
    expect(scroller.props.xcss.marginBlockEnd).toBe('space.negative.300');
    expect(menuLabels()).toContain('Custom Scenario 2');
    // Nothing is new until the planner makes a what-if on this screen.
    expect(renderer.root.findAll((n) => is(n, 'Lozenge') && textOf(n).trim() === 'New')).toHaveLength(0);
    expect(all(renderer)).toContain('2 of 20 what-ifs used');
  });

  it('keeps the space for the page buttons once the what-ifs run to a second page', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ ...WHAT_IF_1, scenarioId: `s-w${i + 1}`, name: `What-if ${i + 1} · MO-1001 op 10 (ASM) on ASM-02` }));
    await open({ ...COMPUTED, scenarios: [...COMPUTED.scenarios, ...many], whatIfsUsed: 11 });
    const whatIfCard = renderer.root.find((n) => n.props.testId === 'qorren-whatifs' && is(n, 'Box'));
    const scroller = whatIfCard.find((n) => is(n, 'Box') && n.props.xcss?.overflowX === 'auto');
    expect(scroller.props.xcss.marginBlockEnd).toBeUndefined();
  });

  it('marks the what-if just made, opens Custom Scenario on it, and says it is infeasible with its problem shown', async () => {
    await open(COMPUTED);
    handlers.createWhatIf = () => ({ ok: true, id: 's-w2' });
    let computed = false;
    handlers.getDisruption = () => ({ ...WITH_WHAT_IFS, scenarios: [...COMPUTED.scenarios, WHAT_IF_1, computed ? WHAT_IF_2 : { ...WHAT_IF_2, state: 'COMPUTING', feasible: null, errorCount: 0, violations: [] }] });
    await act(async () => buttons(renderer, 'Try a change')[0].props.onClick());
    await flush();
    await choose(renderer, 'qorren-change-0-type', 'ASSIGN_EQUIPMENT');
    await choose(renderer, 'qorren-change-0-op', 'op-2');
    await choose(renderer, 'qorren-change-0-machine', 'cnc-01');
    await act(async () => button(renderer, 'Work it out').props.onClick());
    await flush();
    expect(openedSection()).toMatch(/^Custom Scenario /);
    expect(all(renderer)).toContain('Working out What-if 2');

    computed = true;
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    await flush();
    const text = all(renderer);
    expect(text).toContain('What-if 2 is infeasible');
    expect(text).toContain('The validator found 1 error.');
    expect(rowsOf('What-ifs, newest first')[0]).toMatch(/^What-if 2 New Nov 15, 2026, 19:00 MO-1002/);
    expect(select(renderer, 'qorren-violations-whatifs').props.value).toEqual({ value: 's-w2', label: 'What-if 2' });
    expect(text).toContain('CNC-01 cannot run MO-1002 op 10');
  });

  it('says where a feasible new what-if ranks, and that it is now recommended when it ranks first', async () => {
    await open(COMPUTED);
    handlers.createWhatIf = () => ({ ok: true, id: 's-w1' });
    handlers.getDisruption = () => ({ ...COMPUTED, scenarios: [...COMPUTED.scenarios, { ...WHAT_IF_1, rank: 1 }], recommendation: { scenarioId: 's-w1', description: 'What-if 1 is the best feasible option.' } });
    await act(async () => buttons(renderer, 'Try a change')[0].props.onClick());
    await flush();
    await choose(renderer, 'qorren-change-0-type', 'ASSIGN_EQUIPMENT');
    await choose(renderer, 'qorren-change-0-op', 'op-1');
    await choose(renderer, 'qorren-change-0-machine', 'asm-02');
    await act(async () => button(renderer, 'Work it out').props.onClick());
    await flush();
    expect(all(renderer)).toContain('It ranks 1 of 3 feasible options, so it is now the recommended option.');
  });
});

const DECISION: DecisionView = {
  decisionId: 'dec-1', scenarioId: 'sB', scenarioName: 'Earliest due date first', status: 'APPROVED', rationale: null, decidedBy: 'planner-1', decidedAt: '2026-11-15 10:00:00',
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

describe('show the working', () => {
  const FIGURE: FigureWorking = {
    scenarioId: 's0',
    scenarioName: 'Original plan',
    timezone: 'Asia/Manila',
    kpi: 'TOTAL_LATENESS',
    unit: 'MINUTES',
    rule: "Each order's lateness is its finish minus its due date.",
    check: { shown: '120.0000', recomputed: '120.0000', part: null, whole: null },
    rows: { kind: 'ORDERS', rows: [{ orderNumber: 'MO-1002', itemCode: 'PMP-200', due: '2026-12-09 08:00:00', expectedCompletion: '2026-12-09 10:00:00', latenessMinutes: 120, onTime: false }] },
    moreRows: 0,
    rest: '3 other orders add no lateness.',
    source: { calculationRunId: 'run-1', tables: ['fact_order_delivery_risk'] },
  };
  const IMPACT: OrderImpact = {
    orderNumber: 'MO-1002', itemCode: 'PMP-200', quantity: '15.0000', uom: 'EA', priority: 1, timezone: 'UTC', scenarioName: 'Original plan', planningEnd: '2026-12-12 10:00:00',
    risk: { material: 'HIGH', capacity: 'NONE', delivery: 'HIGH', reason: 'Short 7 of HSG-200.' },
    delivery: { due: '2026-12-09 08:00:00', expectedCompletion: '2026-12-09 10:00:00', latenessMinutes: 120, slackMinutes: null },
    problems: [{ severity: 'ERROR', constraintType: 'MATERIAL', description: 'MO-1002 op 10 needs 7 HSG-200 that is not there.' }],
    problemCount: 1,
    material: [{ itemCode: 'HSG-200', uom: 'EA', grossQty: '15.0000', neededQty: '15.0000', availableQty: '8.0000', allocatedQty: '8.0000', shortQty: '7.0000', requiredBy: '2026-12-08 14:00:00', belowSafetyQty: '5.0000' }],
    stock: [{
      itemCode: 'HSG-200', uom: 'EA', safetyStock: '5.0000', morePoints: 0, tooMany: false,
      points: [
        { time: '2026-12-08 06:00:00', what: 'Stock at the planning start', incomingQty: '0.0000', demandQty: '0.0000', projectedQty: '24.0000', belowSafetyQty: '0.0000', stockoutQty: '0.0000', thisOrder: false },
        { time: '2026-12-08 14:00:00', what: 'Needed by MO-1002 (15)', incomingQty: '0.0000', demandQty: '15.0000', projectedQty: '-7.0000', belowSafetyQty: '5.0000', stockoutQty: '7.0000', thisOrder: true },
        { time: '2026-12-09 08:00:00', what: 'Receipt POL-3001 (24), moved 1,080 minutes later by the disruption', incomingQty: '24.0000', demandQty: '0.0000', projectedQty: '17.0000', belowSafetyQty: '0.0000', stockoutQty: '0.0000', thisOrder: false },
      ],
    }],
    moreStockItems: 0,
    operations: [{
      operation: 'MO-1002 op 10 (ASM)', workCenter: 'WC-ASM', baselineMachine: 'ASM-01', baselineStart: '2026-12-08 14:00:00', machine: 'ASM-01', start: '2026-12-08 14:00:00', end: '2026-12-08 20:00:00',
      setupMinutes: 60, changeoverMinutes: 0, runMinutes: 300, placed: true, pause: null, status: 'INFEASIBLE',
      busiestShift: { start: '2026-12-08 14:00:00', end: '2026-12-08 22:00:00', availableMinutes: 480, loadMinutes: 360, utilization: '75.0000' },
    }],
    source: { calculationRunId: 'run-1', tables: ['fact_material_requirement'] },
  };
  /** A figure or an order in a table row, which opens its working. */
  const clickable = (b: ReactTestInstance, text: string) => (is(b, 'Button') || is(b, 'Pressable')) && textOf(b).trim() === text;
  const inRow = (r: ReactTestRenderer, rowText: string, text: string) => {
    const row = r.root.find((n) => is(n, 'row') && textOf(n).includes(rowText) && n.findAll((b) => clickable(b, text)).length > 0);
    return row.find((n) => clickable(n, text));
  };

  it("lists the rows behind a figure, and says they add up to the figure shown", async () => {
    handlers.getFigureWorking = () => FIGURE;
    await open(COMPUTED);
    // The figures and option names are links on their own: Scenario Analysis carries no hint lines about them.
    expect(all(renderer)).not.toContain('Select a figure to see the rows behind it.');
    expect(all(renderer)).not.toContain('Select an option to see its schedule before and after');
    await act(async () => inRow(renderer, 'Keep the sequence', '120 min').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'getFigureWorking')?.payload).toEqual({ scenarioId: 'sA', kpi: 'TOTAL_LATENESS' });
    const modal = renderer.root.find((n) => is(n, 'Modal'));
    const text = textOf(modal);
    expect(text).toContain('How total lateness is worked out for Original plan');
    expect(textOf(modal.find((n) => is(n, 'row'))).replace(/\s+/g, ' ')).toBe('MO-1002 PMP-200 Dec 9, 2026, 16:00 Dec 9, 2026, 18:00 120 min No');
    expect(text).toContain('3 other orders add no lateness.');
    expect(text).toContain('Checked against the figure shown');
    expect(text).toContain('These add up to 120 min, the figure shown.');
    expect(text).toContain('fact_order_delivery_risk, calculation run run-1');
    await act(async () => button(renderer, 'Close').props.onClick());
    expect(renderer.root.findAll((n) => is(n, 'Modal'))).toHaveLength(0);
  });

  it("opens an option's schedule before and after, machine by machine, from its name", async () => {
    const bar = (label: string, state: 'SAME' | 'MOVED' | 'PAUSED' | 'CLASH', late = false) => ({ label, state, late });
    const TIMELINE: OptionTimeline = {
      scenarioName: 'Original plan',
      isOriginal: true,
      timezone: 'UTC',
      machines: ['ASM-02'],
      days: [
        {
          label: 'Dec 9, 2026, 6 AM to 10 PM',
          tab: 'Dec 9',
          changed: 0,
          before: [
            {
              machine: 'ASM-02',
              segments: [
                { kind: 'BAR', width: '20.000%', bar: bar('1014', 'SAME'), showLabel: true },
                { kind: 'BAR', width: '30.000%', bar: bar('1003', 'CLASH'), showLabel: true },
                { kind: 'GAP', width: '50.000%' },
              ],
              down: [
                { kind: 'GAP', width: '25.000%' },
                { kind: 'DOWN', width: '50.000%' },
                { kind: 'GAP', width: '25.000%' },
              ],
            },
          ],
          after: null,
        },
      ],
      summary: "1 operation can't run as planned once the disruption is applied (outlined in red).",
      changes: [],
      moreChanges: 0,
      changesOutside: 0,
      machinesLeftOut: 0,
      source: { calculationRunId: 'run-1', tables: ['schedule_operation'] },
    };
    handlers.getOptionTimeline = () => TIMELINE;
    await open(COMPUTED);
    await act(async () => inRow(renderer, 'Original plan', 'Original plan').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'getOptionTimeline')?.payload).toEqual({ scenarioId: 's0' });
    const text = textOf(renderer.root.find((n) => is(n, 'Modal')));
    expect(text).toContain('The original plan, with the disruption');
    expect(text).toContain("1 operation can't run as planned");
    expect(text).toContain('Dec 9, 2026, 6 AM to 10 PM');
    expect(text).toContain('ASM-02');
    expect(text).toContain('1003');
    expect(text).toContain('Down');
    expect(text).not.toContain('ASM-02 down');
    // The original plan alone: one card, no "after".
    const before = renderer.root.find((n) => n.props.testId === 'qorren-timeline-before' && is(n, 'Box'));
    expect(textOf(before)).toContain('The original plan');
    expect(textOf(before)).toContain('1003');
    expect(renderer.root.findAll((n) => n.props.testId === 'qorren-timeline-after')).toHaveLength(0);
    await act(async () => button(renderer, 'Close').props.onClick());
    expect(renderer.root.findAll((n) => is(n, 'Modal'))).toHaveLength(0);
  });

  it('draws before and after in two cards, so the two plans read apart', async () => {
    const segments = (label: string, state: 'SAME' | 'MOVED') => [
      { kind: 'BAR' as const, width: '40.000%', bar: { label, state, late: false }, showLabel: true },
      { kind: 'GAP' as const, width: '60.000%' },
    ];
    const timeline: OptionTimeline = {
      scenarioName: 'Move to other machines',
      isOriginal: false,
      timezone: 'UTC',
      machines: ['ASM-01'],
      days: [
        {
          label: 'Dec 9, 2026, 6 AM to 10 PM',
          tab: 'Dec 9',
          changed: 1,
          before: [{ machine: 'ASM-01', segments: segments('1018', 'SAME'), down: null }],
          after: [{ machine: 'ASM-01', segments: segments('1009', 'MOVED'), down: null }],
        },
      ],
      summary: '1 operation moves.',
      changes: [],
      moreChanges: 0,
      changesOutside: 0,
      machinesLeftOut: 0,
      source: { calculationRunId: 'run-1', tables: ['schedule_operation'] },
    };
    let view!: ReactTestRenderer;
    await act(async () => {
      view = TestRenderer.create(<TimelineBody timeline={timeline} />);
    });
    const card = (testId: string) => view.root.find((n) => n.props.testId === testId && is(n, 'Box'));
    const before = card('qorren-timeline-before');
    const after = card('qorren-timeline-after');
    expect(textOf(before)).toContain('Before: the original plan');
    expect(textOf(before)).toContain('1018');
    expect(textOf(before)).not.toContain('1009');
    expect(textOf(after)).toContain('After: Move to other machines');
    expect(textOf(after)).toContain('1009');
    expect(textOf(after)).not.toContain('Before: the original plan');
    for (const c of [before, after]) expect(c.props.xcss).toMatchObject({ borderStyle: 'solid', borderColor: 'color.border' });
    // Each plan's name and its hours share one line, and the note on working days sits under the tabs.
    const titleLine = after.find((n) => is(n, 'Inline') && n.props.spread === 'space-between');
    expect(textOf(titleLine).replace(/\s+/g, ' ').trim()).toBe('After: Move to other machines Dec 9, 2026, 6 AM to 10 PM');
    const body = textOf(view.root);
    expect(body.indexOf('One working day per tab')).toBeGreaterThan(body.indexOf('After: Move to other machines'));
  });

  it('says so plainly when the rows do not add up to the figure shown', async () => {
    handlers.getFigureWorking = () => ({ ...FIGURE, check: { ...FIGURE.check, recomputed: '180.0000' } });
    await open(COMPUTED);
    await act(async () => inRow(renderer, 'Keep the sequence', '120 min').props.onClick());
    await flush();
    const text = all(renderer);
    expect(text).toContain('Does not match the figure shown');
    expect(text).toContain('These add up to 180 min, but the figure shown is 120 min.');
  });

  it("opens an affected order's rows step by step: what breaks, material, stock over time, operations and finish", async () => {
    handlers.getOrderImpact = () => IMPACT;
    await open(COMPUTED);
    expect(all(renderer)).toContain('Select an order to see the rows behind it, step by step.');
    await act(async () => inRow(renderer, 'Short of HSG-200', 'MO-1002').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'getOrderImpact')?.payload).toEqual({ disruptionId: 'd-old', orderId: 'mo-1002' });
    const modal = renderer.root.find((n) => is(n, 'Modal'));
    const text = textOf(modal).replace(/\s+/g, ' ');
    expect(text).toContain('How MO-1002 is affected');
    expect(text).toContain('MO-1002: 15 EA of PMP-200, priority 1');
    expect(text).toContain('Risk: material high, capacity none, delivery high. Short 7 of HSG-200.');
    expect(text).toContain('MO-1002 op 10 needs 7 HSG-200 that is not there.');
    const material = modal.find((n) => is(n, 'DynamicTable') && n.props.label === 'Material for MO-1002');
    expect(textOf(material.find((n) => is(n, 'row'))).replace(/\s+/g, ' ')).toBe('HSG-200 15 EA Dec 8, 2026, 14:00 8 EA 8 EA 7 EA 5 EA');
    const stock = modal.find((n) => is(n, 'DynamicTable') && n.props.label === 'HSG-200 over time');
    expect(stock.findAll((n) => is(n, 'row')).map((r) => textOf(r).replace(/\s+/g, ' ').trim())).toEqual([
      'Dec 8, 2026, 06:00 Stock at the planning start 24',
      'Dec 8, 2026, 14:00 Needed by MO-1002 (15) MO-1002 15 -7 5',
      'Dec 9, 2026, 08:00 Receipt POL-3001 (24), moved 1,080 minutes later by the disruption 24 17',
    ]);
    expect(text).toContain('ASM-01, Dec 8, 2026, 14:00 to Dec 8, 2026, 20:00');
    expect(text).toContain('60 + 0 + 300 min');
    expect(text).toContain('75% busy in the shift from Dec 8, 2026, 14:00: 360 of 480 min.');
    expect(text).toContain('5. Its finish');
    expect(text).toContain('It finishes Dec 9, 2026, 10:00, 120 min after it is due (Dec 9, 2026, 08:00).');
  });

  it('says the order is gone when the options were computed again', async () => {
    handlers.getOrderImpact = () => null;
    await open(COMPUTED);
    await act(async () => inRow(renderer, 'Short of HSG-200', 'MO-1002').props.onClick());
    await flush();
    expect(all(renderer)).toContain('This order is no longer in the original plan.');
  });
});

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
      scenarioName: 'Keep the sequence',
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
    expect(renderer.root.findAll((n) => is(n, 'EmptyState')).map((n) => n.props.header)).toContain('No similar past cases yet');
    expect(all(renderer)).toContain("Teamwork Graph isn't set up for Qorren yet");
    expect(all(renderer)).toContain("Qorren's own links");
  });

  it('lists a past decision with how it matched, the option chosen, its reason, figures and action status', async () => {
    handlers.getSimilarDecisions = () => [PAST];
    await open(COMPUTED);
    const text = all(renderer);
    for (const expected of ['Close match', 'Same supplier (SUP-CAST)', 'Keep the sequence', 'Chosen over the recommendation', 'The customer accepts MO-1002 two hours late.', 'Late orders', 'Done', 'Open', '1 still open']) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain('Utilization');
  });

  it('lists related issues and pages from Teamwork Graph', async () => {
    handlers.getRelatedWork = () => ({
      work: {
        source: 'GRAPH',
        message: null,
        items: [
          { kind: 'ISSUE', id: 'QRN-1', title: 'POL-3001 late', href: '/browse/QRN-1', via: 'Qorren disruption issue' },
          { kind: 'PAGE', id: '777', title: 'Supplier SUP-CAST', href: 'https://x.atlassian.net/wiki/p/777', via: 'Teamwork Graph, linked to QRN-1' },
        ],
      },
      graph: { nodes: [], edges: [], graphRead: true },
    });
    await open(COMPUTED);
    const text = all(renderer);
    expect(text).toContain('From Teamwork Graph');
    expect(text).toContain('QRN-1: POL-3001 late');
    expect(text).toContain('Supplier SUP-CAST');
    expect(text).toContain('Teamwork Graph, linked to QRN-1');
  });

  it('draws related work as a diagram in a Frame, answers only its Frame, and opens what a box leads to', async () => {
    const node = (id: string, kind: string, lane: string, title: string, target: unknown, group = 0, row = 0) => ({ id, kind, lane, title, detail: '', state: 'DONE', target, group, row });
    const graph = {
      nodes: [
        node('disruption', 'DISRUPTION', 'CENTER', 'QRN-1', { type: 'ISSUE', key: 'QRN-1', href: '/browse/QRN-1' }),
        node('decision', 'DECISION', 'CENTER', 'Decision', { type: 'SECTION', section: 'APPROVAL' }, 0, 1),
        node('order:mo-1002', 'ORDER', 'ORDERS', 'MO-1002', { type: 'ORDER', orderId: 'mo-1002', orderNumber: 'MO-1002' }),
        node('g0:machine:eq-2', 'MACHINE', 'PLANT', 'ASM-02', { type: 'TIMELINE', scenarioId: 's0' }, 0, 2),
        node('g0:policy:9002', 'POLICY', 'PLANT', 'Changeover rules', { type: 'PAGE', pageId: '9002', href: '/wiki/pages/viewpage.action?pageId=9002' }),
      ],
      edges: [{ from: 'disruption', to: 'decision', label: 'Decided', source: 'QORREN' }],
      graphRead: false,
    };
    handlers.getRelatedWork = () => ({ work: { source: 'STORED', message: null, items: [{ kind: 'ISSUE', id: 'QRN-1', title: 'ASM-02 down', href: '/browse/QRN-1', via: 'Qorren disruption issue' }] }, graph });
    handlers.getOrderImpact = () => null;
    handlers.getOptionTimeline = () => null;
    await open(COMPUTED);
    await openSection('Related work');
    const frame = renderer.root.find((n) => is(n, 'Frame'));
    expect(frame.props.resource).toBe('related-graph');
    // Sized from the same layout the Frame draws with, so nothing is cut off behind a scrollbar.
    expect(frame.props.height).toBe(`${frameHeight(graph as never)}px`);
    // The list stays, as the text alternative and the fallback.
    expect(all(renderer)).toContain('QRN-1: ASM-02 down');
    // Nothing is sent until the Frame says it is ready, and then only to that Frame.
    expect(emitted).toEqual([]);
    const nonce = 'f0e1d2c3-b4a5-4697-8879-6a5b4c3d2e1f';
    await act(async () => listeners.get('qorren.related-graph.ready')!({ nonce }));
    await act(async () => listeners.get('qorren.related-graph.ready')!({ nonce: '<not a nonce>' }));
    expect(emitted).toHaveLength(1);
    const sent = emitted[0].payload as { nonce: string; token: string; graph: unknown };
    expect(emitted[0].name).toBe('qorren.related-graph.graph');
    expect(sent.nonce).toBe(nonce);
    expect(sent.graph).toEqual(graph);
    const select = (target: unknown, token = sent.token) => act(async () => listeners.get('qorren.related-graph.open')!({ token, target }));

    // Another token, or a link off the site: nothing opens.
    await select({ type: 'ISSUE', key: 'QRN-1', href: '/browse/QRN-1' }, 'someone-elses-token');
    await select({ type: 'PAGE', pageId: '1', href: 'https://evil.example/x' });
    expect([navigated.length, openedTabs.length]).toEqual([0, 0]);

    await select({ type: 'ISSUE', key: 'QRN-1', href: '/browse/QRN-1' });
    expect(navigated).toEqual(['/browse/QRN-1']);
    await select({ type: 'PAGE', pageId: '9002', href: '/wiki/pages/viewpage.action?pageId=9002' });
    expect(openedTabs).toEqual(['/wiki/pages/viewpage.action?pageId=9002']);
    await select({ type: 'ORDER', orderId: 'mo-1002', orderNumber: 'MO-1002' });
    expect(calls.find((c) => c.name === 'getOrderImpact')?.payload).toEqual({ disruptionId: 'd-old', orderId: 'mo-1002' });
    await select({ type: 'TIMELINE', scenarioId: 's0' });
    expect(calls.find((c) => c.name === 'getOptionTimeline')?.payload).toEqual({ scenarioId: 's0' });
    await select({ type: 'SECTION', section: 'APPROVAL' });
    await flush();
    expect(openedSection()).toBe('Final approval');
  });

  it('shows no diagram when there is nothing to draw', async () => {
    await open(COMPUTED);
    expect(renderer.root.findAll((n) => is(n, 'Frame'))).toHaveLength(0);
    expect(all(renderer)).toContain("Teamwork Graph isn't set up for Qorren yet");
  });

  it('offers "Ask Rovo" only when Rovo is on, and opens the Qorren planner without sending a question', async () => {
    await open(COMPUTED);
    expect(renderer.root.findAll((n) => is(n, 'Button') && textOf(n).trim() === 'Ask Rovo')).toHaveLength(0);
    act(() => renderer.unmount());
    rovoEnabled = true;
    await open(COMPUTED);
    expect(button(renderer, 'Ask Rovo').props.appearance).toBe('primary');
    await act(async () => button(renderer, 'Ask Rovo').props.onClick());
    // No prompt: rovo.open would send it at once, and the planner wants to type their own question.
    expect(rovoOpened).toEqual([{ type: 'forge', agentKey: 'qorren-agent', agentName: 'Qorren planner' }]);
    expect(flags).toEqual(['Qorren planner is open in Rovo']);
    expect(flagDescriptions[0]).toContain('mention QOR-7');
  });

  it('names the disruption for Rovo by its Jira issue, or else the plant code it is about', () => {
    expect(rovoReference('QOR-7', ['POL-3001 (HSG-200) 1,080 minutes late'])).toBe('QOR-7');
    expect(rovoReference(null, ['POL-3001 (HSG-200) 1,080 minutes late'])).toBe('POL-3001');
    expect(rovoReference(null, ['No active effects'])).toBeNull();
    expect(rovoReference(null, [])).toBeNull();
  });

  it("opens the form filled in from the agent's draft, says it came from a link, and records only when the planner saves", async () => {
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'disruptions' }, { plantId: PLANT, type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-3001', deltaMinutes: '1080', jiraIssueKey: 'QRN-9' }));
    });
    await flush();
    expect(all(renderer)).toContain('Filled in from a link');
    // 1,080 minutes is a whole 18 hours, so the form shows it in hours.
    expect(renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-delay').props.value).toBe('18');
    expect(calls.some((c) => c.name === 'recordDisruption')).toBe(false);
    await act(async () => modalButton(renderer, 'Record disruption').props.onClick());
    expect(calls.find((c) => c.name === 'recordDisruption')?.payload).toMatchObject({ plantId: PLANT, type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-3001', deltaMinutes: 1_080, jiraIssueKey: 'QRN-9' });
  });
});

describe('the decision and its Jira actions', () => {
  it('approves the recommended option, saying the decision is recorded in Qorren only', async () => {
    handlers.decide = () => ({ ok: true, id: 'dec-1' });
    await open(COMPUTED);
    expect(all(renderer)).toContain('Approving records the decision in Qorren only');
    // The choice: a radio button with each option's name, its rank and its figures in columns, the
    // recommended one chosen at first, tagged and highlighted; no question above it, the step says it.
    expect(all(renderer)).not.toContain('Which option do you approve?');
    const choice = choiceList();
    const radios = choice.findAll((n) => is(n, 'Radio'));
    expect(radios.map((r) => `${r.props.label}${r.props.isChecked ? ' (chosen)' : ''}`)).toEqual(['Earliest due date first (chosen)', 'Keep the sequence']);
    expect(radios.every((r) => r.props.name === 'qorren-decide-option')).toBe(true);
    expect(textOf(choiceHead()).replace(/\s+/g, ' ').trim()).toBe('Option Rank Late orders Total lateness Below safety stock Operations moved');
    expect(choiceRows().map((r) => textOf(r).replace(/\s+/g, ' ').trim())).toEqual(['Recommended 1 0 0 min 0 2', '2 1 120 min 2 1']);
    expect(chosenRows()).toEqual([0]);
    // Every row is the same height, so five fill the list exactly; two options don't scroll.
    expect(choiceRows().every((r) => r.props.xcss.height === '48px')).toBe(true);
    expect(choice.findAll((n) => is(n, 'Box') && n.props.xcss?.overflowY === 'auto')).toHaveLength(0);
    // The steps, as a list in the style of Jira's setup lists: one card, a circle per step on a dashed line,
    // the step to do now ringed in blue, a later one greyed out with a lock until an option is approved.
    expect(renderer.root.findAll((n) => is(n, 'ProgressTracker'))).toHaveLength(0);
    const card = renderer.root.find((n) => n.props.testId === 'qorren-final-approval' && is(n, 'Box'));
    expect(card.props.xcss).toMatchObject({ backgroundColor: 'elevation.surface.raised', boxShadow: 'elevation.shadow.raised' });
    const stepRows = card.findAll((n) => is(n, 'Box') && String(n.props.testId ?? '').startsWith('qorren-step-'));
    expect(stepRows.map((r) => r.props.testId)).toEqual(['qorren-step-approve', 'qorren-step-actions']);
    const titles = stepRows.map((r) => textOf(r.find((n) => is(n, 'Heading'))).trim());
    expect(titles).toEqual(['Approve an option', 'Create Jira actions']);
    const circle = (r: ReactTestInstance) => r.find((n) => is(n, 'Box') && n.props.xcss?.borderRadius === 'radius.full');
    expect(circle(stepRows[0]).props.xcss.borderColor).toBe('color.border.brand');
    expect(circle(stepRows[1]).props.xcss.opacity).toBe('opacity.disabled');
    expect(textOf(stepRows[1])).toContain('Opens once an option is approved');
    expect(stepRows[1].find((n) => is(n, 'Icon')).props.glyph).toBe('lock');
    // The dashed line runs from the first circle down to the next; nothing above the first or below the last.
    const dashes = (r: ReactTestInstance) => r.findAll((n) => is(n, 'Box') && n.props.xcss?.borderRightStyle === 'dashed').length;
    expect(stepRows.map(dashes)).toEqual([1, 1]);
    // The form is in the first step, and the decision buttons come straight after it.
    expect(stepRows[0].findAll((n) => is(n, 'Radio'))).toHaveLength(2);
    await act(async () => button(renderer, 'Approve this option').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'decide')?.payload).toEqual({ disruptionId: 'd-new', scenarioId: 'sB', verdict: 'APPROVE', rationale: '' });
    expect(flags).toHaveLength(1);
  });

  it('offers a feasible what-if by its short name, with its changes under it and its figures in the columns', async () => {
    const whatIf = card({
      scenarioId: 's-w1', name: 'What-if 1 · MO-1001 op 10 (ASM) on ASM-02', strategy: 'MANUAL', rank: 3, changes: ['MO-1001 op 10 (ASM) on ASM-02'],
      kpis: kpis('2.0000', '4780.0000', '0.0000', '57.0000', '0.0000', '93.3000'),
    });
    await open({ ...COMPUTED, scenarios: [...COMPUTED.scenarios, whatIf] });
    expect(choiceList().findAll((n) => is(n, 'Radio')).map((r) => r.props.label)).toEqual(['Earliest due date first', 'Keep the sequence', 'What-if 1']);
    expect(textOf(choiceRows()[2]).replace(/\s+/g, ' ').trim()).toBe('MO-1001 op 10 (ASM) on ASM-02 3 2 4,780 min 0 57');
    // The change is on one line, cut short with its whole text on hover, so the row keeps its height.
    const change = choiceRows()[2].find((n) => is(n, 'Text') && n.props.maxLines === 1);
    expect(textOf(change).trim()).toBe('MO-1001 op 10 (ASM) on ASM-02');
    expect(choiceRows()[2].find((n) => is(n, 'Tooltip')).props.content).toBe('MO-1001 op 10 (ASM) on ASM-02');
  });

  it('shows the best five options and scrolls the rest under the column names', async () => {
    const whatIfs = [1, 2, 3, 4, 5].map((i) =>
      card({ scenarioId: `s-w${i}`, name: `What-if ${i} · MO-100${i} op 10 (ASM) on ASM-02`, strategy: 'MANUAL', rank: i + 2, changes: [`MO-100${i} op 10 (ASM) on ASM-02`], kpis: kpis('2.0000', '4780.0000', '0.0000', '57.0000', '0.0000', '93.3000') }),
    );
    await open({ ...COMPUTED, scenarios: [...COMPUTED.scenarios, ...whatIfs] });
    expect(choiceRows()).toHaveLength(7);
    // The rows sit in a box five rows high that scrolls; the column names stay above it, with room at
    // their end for the scroll bar so the figures stay under their names.
    const scroller = choiceList().find((n) => is(n, 'Box') && n.props.xcss?.overflowY === 'auto');
    expect(scroller.props.xcss.maxHeight).toBe(`${5 * 48}px`);
    expect(scroller.findAll((n) => n.props.testId === 'qorren-choice' && is(n, 'Box'))).toHaveLength(7);
    expect(textOf(scroller)).not.toContain('Late orders');
    const head = choiceHead();
    expect(textOf(head)).toContain('Late orders');
    expect(head.findAll((n) => is(n, 'Box') && n.props.xcss?.width === '15px')).toHaveLength(1);
    expect(button(renderer, 'Approve this option')).toBeDefined();
  });

  it('keeps the width its columns need and scrolls sideways in a narrow space, so no name runs into the next row', async () => {
    await open(COMPUTED);
    expect(choiceList().props.xcss.overflowX).toBe('auto');
    // The column names and the rows scroll together, inside one box that never gets narrower than its columns.
    const inner = choiceList().find((n) => is(n, 'Box') && n.props.xcss?.minWidth === '800px');
    expect(textOf(inner)).toContain('Late orders');
    expect(inner.findAll((n) => n.props.testId === 'qorren-choice' && is(n, 'Box'))).toHaveLength(choiceRows().length);
  });

  it('asks for a reason before approving another option or rejecting, and sends none without one', async () => {
    handlers.decide = () => ({ ok: true, id: 'dec-1' });
    await open(COMPUTED);
    await act(async () => button(renderer, 'Reject the recommendation').props.onClick());
    expect(all(renderer)).toContain('Say why you are rejecting the recommendation.');
    const radio = (value: string) => renderer.root.find((n) => is(n, 'Radio') && n.props.value === value);
    act(() => radio('sA').props.onChange({ target: { value: 'sA' } }));
    // The chosen row moves with the choice.
    expect(radio('sA').props.isChecked).toBe(true);
    expect(radio('sB').props.isChecked).toBe(false);
    expect(chosenRows()).toEqual([1]);
    expect(renderer.root.findAll((n) => (is(n, 'LoadingButton') || is(n, 'Button')) && textOf(n).trim() === 'Reject the recommendation')).toHaveLength(0);
    await act(async () => button(renderer, 'Approve this option').props.onClick());
    expect(all(renderer)).toContain('Say why you are choosing this option instead of the recommended one.');
    expect(calls.some((c) => c.name === 'decide')).toBe(false);
    const reason = renderer.root.find((n) => is(n, 'TextArea') && n.props.id === 'qorren-decide-reason');
    act(() => reason.props.onChange({ target: { value: 'Keep the floor stable.' } }));
    await act(async () => button(renderer, 'Approve this option').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'decide')?.payload).toEqual({ disruptionId: 'd-new', scenarioId: 'sA', verdict: 'APPROVE', rationale: 'Keep the floor stable.' });
  });

  it('lists the actions to create and sends only the ticked ones, by key, after the planner confirms', async () => {
    handlers.getActionProposals = () => PROPOSALS;
    handlers.confirmActions = () => ({ ok: true, message: 'Created QRN-1, QRN-2.', created: ['QRN-1', 'QRN-2'] });
    await open(APPROVED);
    expect(all(renderer)).toContain('Approved: Earliest due date first');
    // Approving is done: its circle is green with a tick, and creating the actions is the step to do now.
    const stepRows = renderer.root.findAll((n) => is(n, 'Box') && String(n.props.testId ?? '').startsWith('qorren-step-'));
    const circle = (r: ReactTestInstance) => r.find((n) => is(n, 'Box') && n.props.xcss?.borderRadius === 'radius.full');
    expect(circle(stepRows[0]).props.xcss.borderColor).toBe('color.border.success');
    expect(stepRows[0].find((n) => is(n, 'Image')).props.alt).toBe('Approve an option: done');
    expect(stepRows[0].find((n) => is(n, 'Icon')).props.glyph).toBe('check-circle');
    expect(circle(stepRows[1]).props.xcss.borderColor).toBe('color.border.brand');
    expect(textOf(stepRows[1])).toContain('To do');
    expect(renderer.root.findAll((n) => is(n, 'Radio'))).toHaveLength(0);
    expect(buttons(renderer, 'Try a change').every((b) => b.props.isDisabled === true)).toBe(true);
    expect(buttons(renderer, 'Review and approve')).toHaveLength(0);
    expect(renderer.root.findAll((n) => is(n, 'Lozenge') && textOf(n).trim() === 'Approved' && n.props.appearance === 'success').length).toBeGreaterThan(0);
    await act(async () => button(renderer, 'Create Jira actions').props.onClick());
    await flush();
    expect(all(renderer)).toContain('Qorren first creates the disruption');
    expect(calls.some((c) => c.name === 'confirmActions')).toBe(false);
    const boxes = renderer.root.findAll((n) => is(n, 'Checkbox'));
    expect(boxes.map((b) => b.props.label)).toEqual([PROPOSALS.actions[0].summary, PROPOSALS.actions[1].summary]);
    act(() => boxes[1].props.onChange({ target: { checked: false } }));
    const owner = renderer.root.find((n) => is(n, 'UserPicker'));
    act(() => owner.props.onChange({ id: 'acc-7', type: 'user', name: 'Sam' }));
    await act(async () => button(renderer, 'Create 1 work item in QRN').props.onClick());
    await flush();
    expect(calls.find((c) => c.name === 'confirmActions')?.payload).toEqual({ decisionId: 'dec-1', actions: [{ key: 'CONTACT_SUPPLIER:pol-3001', ownerId: 'acc-7', dueDate: '2026-12-08' }] });
    expect(flags).toEqual(['Jira work items created']);
  });

  it('says the Jira project must be set up first, and offers no create button', async () => {
    handlers.getActionProposals = () => ({ ...PROPOSALS, jiraReady: false });
    await open(APPROVED);
    await act(async () => button(renderer, 'Create Jira actions').props.onClick());
    await flush();
    expect(all(renderer)).toContain('No Jira project yet');
    expect(renderer.root.findAll((n) => is(n, 'LoadingButton') && textOf(n).includes('Create 2 work items'))).toHaveLength(0);
  });

  it('hides the Confluence decision record without Confluence, and offers it with Confluence', async () => {
    await open(APPROVED);
    expect(all(renderer)).not.toContain('Confluence');
    act(() => renderer.unmount());
    handlers.writeDecisionPage = () => ({ ok: true, message: 'Wrote it.', page: { id: '1', href: '/wiki/pages/viewpage.action?pageId=1' } });
    await open({ ...APPROVED, confluence: true });
    // Three steps with Confluence; writing the record can be done now, though the actions come first.
    const stepRows = renderer.root.findAll((n) => is(n, 'Box') && String(n.props.testId ?? '').startsWith('qorren-step-'));
    expect(stepRows.map((r) => r.props.testId)).toEqual(['qorren-step-approve', 'qorren-step-actions', 'qorren-step-record']);
    expect(button(renderer, 'Write the decision record').props.appearance).toBe('default');
    await act(async () => button(renderer, 'Write the decision record').props.onClick());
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

  it('shows an empty state on a work item Qorren does not track', async () => {
    await mount({ state: 'NOT_LINKED' });
    expect(renderer.root.find((n) => is(n, 'EmptyState')).props.header).toBe('Not linked to Qorren');
    expect(calls.find((c) => c.name === 'getIssuePanel')?.payload).toBeUndefined();
  });

  it('shows the disruption, the decision, three figures against the original plan and the first affected orders on a linked work item', async () => {
    await mount({
      state: 'LINKED', role: 'ACTION', timezone: 'Asia/Manila',
      disruption: { disruptionId: 'd-new', type: 'MATERIAL_DELAY', title: 'POL-3001 (HSG-200) 1,080 minutes late', status: 'OPEN', issueKey: 'QRN-1', createdAt: '2026-11-15 09:00:00' },
      action: { actionId: 'a1', type: 'CONTACT_SUPPLIER', summary: 'Confirm POL-3001', description: 'It was expected Dec 8.', ownerId: null, dueDate: null, jiraIssueKey: 'QRN-2', status: 'OPEN' },
      decision: DECISION,
      scenario: { name: 'Earliest due date first', feasible: true, kpis: COMPUTED.scenarios[1].kpis, originalKpis: COMPUTED.scenarios[0].kpis, recommended: false },
      recommendation: null,
      affectedOrders: COMPUTED.affectedOrders,
      affectedTotal: 4,
      agent: { summary: null, steps: [] },
    });
    const text = all(renderer).replace(/\s+/g, ' ');
    expect(text).toContain('Follow-up action of the disruption');
    expect(text).toContain('POL-3001 (HSG-200) 1,080 minutes late');
    expect(renderer.root.findAll((n) => is(n, 'Link')).map((n) => n.props.href)).toContain('/browse/QRN-1');
    expect(renderer.root.find((n) => is(n, 'Lozenge') && textOf(n).trim() === 'Approved').props.appearance).toBe('success');
    expect(text).toContain('Approved: Earliest due date first');
    expect(text).toContain('Late orders 0 Original plan: 1');
    expect(text).toContain('Total lateness 0 min Original plan: 120 min');
    expect(text).not.toContain('Operations moved');
    expect(text).toContain('Affected orders (4)');
    expect(text).toContain('MO-1002');
    expect(text).toContain('and 3 more in Qorren');
    expect(text).toContain('It was expected Dec 8.');
    expect(text).toContain('The Qorren planner agent has not worked on this disruption yet.');
    await act(async () => button(renderer, 'Open in Qorren').props.onClick());
    expect(navigated).toEqual([{ target: 'module', moduleKey: 'qorren-global-page', path: '/disruptions/d-new' }]);
  });

  it("shows the agent's summary with the number no action returned marked, and its steps", async () => {
    await mount({
      state: 'LINKED', role: 'DISRUPTION', timezone: 'Asia/Manila',
      disruption: { disruptionId: 'd-new', type: 'MATERIAL_DELAY', title: 'POL-3001 (HSG-200) 1,080 minutes late', status: 'OPEN', issueKey: 'QRN-1', createdAt: '2026-11-15 09:00:00' },
      action: null, decision: null, scenario: null, recommendation: null, affectedOrders: [], affectedTotal: 0,
      agent: AGENT_ACTIVITY,
    });
    const text = all(renderer);
    // The agent's work is Rovo's, so it sits in the purple card.
    const agentCard = renderer.root.find((n) => is(n, 'Box') && n.props.testId === 'qorren-agent-summary');
    expect(textOf(agentCard)).toContain('Rovo agent');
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

    // Where each number came from: hidden until asked for, then one row per number, in order.
    expect(text).not.toContain('Returned by');
    await act(async () => button(renderer, 'Where each number came from (4)').props.onClick());
    const table = renderer.root.find((n) => is(n, 'DynamicTable') && n.props.label === 'Where each number came from');
    const sources = table.findAll((n) => is(n, 'row')).map((r) => textOf(r).replace(/\s+/g, ' ').trim());
    expect(sources).toEqual([
      'MO-1002 is short 7 of HSG-200; B leaves 0… Read the brief, Nov 16, 2026, 09:57 Short: 7 · MO-1002 (schedule_constraint_violation, run 5c19bb90…)',
      '…HSG-200; B leaves 0 orders late and moves 8… Read the brief, Nov 16, 2026, 09:57 Late orders: 0 · Earliest due date first (schedule_kpi, run 367b9f90…)',
      "…orders late and moves 8 operations, A leaves… Tested a what-if, Nov 16, 2026, 09:59 In the step's full answer to the agent",
      '…, A leaves MO-1002 999 minutes late. No action returned it',
    ]);
    expect(table.findAll((n) => is(n, 'Text') && n.props.as === 'strong').map((n) => textOf(n))).toEqual(['7', '0', '8', '999']);
    await act(async () => button(renderer, 'Hide where each number came from').props.onClick());
    expect(all(renderer)).not.toContain('Returned by');
  });
});

const AGENT_ACTIVITY: AgentActivity = {
  summary: {
    segments: [{ text: 'MO-1002 is short 7 of HSG-200; B leaves 0 orders late and moves 8 operations, A leaves MO-1002 ' }, { text: '999', unchecked: true }, { text: ' minutes late.\nNext: confirm the new arrival.' }],
    checked: 3,
    unchecked: ['999'],
    savedBy: 'acc-1',
    savedAt: '2026-11-16 02:00:00',
    sources: [
      { before: 'MO-1002 is short ', number: '7', after: ' of HSG-200; B leaves 0…', source: { stepId: 's0', actionKey: 'get-disruption-brief', createdAt: '2026-11-16 01:57:00', via: 'FIGURE', figure: { name: 'short_qty', value: '7', unit: 'QUANTITY', about: 'MO-1002', table: 'schedule_constraint_violation', runId: '5c19bb90-1111-2222' } } },
      { before: '…HSG-200; B leaves ', number: '0', after: ' orders late and moves 8…', source: { stepId: 's0', actionKey: 'get-disruption-brief', createdAt: '2026-11-16 01:57:00', via: 'FIGURE', figure: { name: 'LATE_ORDERS', value: '0', unit: 'COUNT', about: 'Earliest due date first', table: 'schedule_kpi', runId: '367b9f90-1111-2222' } } },
      { before: '…orders late and moves ', number: '8', after: ' operations, A leaves…', source: { stepId: 's2', actionKey: 'test-what-if', createdAt: '2026-11-16 01:59:00', via: 'ANSWER', figure: null } },
      { before: '…, A leaves MO-1002 ', number: '999', after: ' minutes late.', source: null },
    ],
    sourcesLeftOut: 0,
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

describe('the Overview', () => {
  it('shows the five figures, what waits for a decision, the open follow-up actions and the latest decisions', async () => {
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'overview' }));
    });
    await flush();
    const tiles = renderer.root.findAll((n) => is(n, 'Heading') && n.props.as === 'h3' && n.props.size === 'xlarge').map((n) => textOf(n).trim());
    // Open disruptions, waiting for a decision, orders at risk, open follow-up actions, data quality.
    expect(tiles).toEqual(['1', '1', '1', '3', '2 rejected rows']);
    const text = all(renderer).replace(/\s+/g, ' ');
    expect(text).toContain("Sample plant. Times are in the plant's time zone, Asia/Manila.");
    expect(text).toContain('1 warning · last import Nov 13, 2026, 09:00');
    expect(rowsOf('Disruptions waiting for a decision')).toEqual(['CNC-02 down from Dec 9, 2026, 6 AM, until further notice Machine down 1 Earliest due date first Nov 14, 2026, 16:00']);
    expect(rowsOf('Open follow-up actions')).toEqual(['QRN-2 Confirm the new arrival of POL-3001 CNC-02 down from Dec 9, 2026, 6 AM, until further notice 2026-12-08 In progress']);
    expect(text).toContain('Showing the 1 due first, of 3 open.');
    expect(rowsOf('Recent decisions')).toEqual(['CNC-02 down from Dec 9, 2026, 6 AM, until further notice Keep the sequence Approved, not the recommendation Nov 14, 2026, 17:00']);
  });

  it('opens a disruption from its list, and the full list from "View all disruptions"', async () => {
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'overview' }));
    });
    await flush();
    await act(async () => routeLink(renderer, 'View all disruptions').props.onClick());
    await flush();
    expect(renderer.root.find((n) => is(n, 'Heading') && n.props.as === 'h1').children.join('')).toBe('Disruptions');
  });

  it('shows times in UTC when there are several plants, as the Disruptions page does', async () => {
    handlers.listDisruptions = () => ({ ...LIST, plants: [...LIST.plants, { plantId: 'plant-2', name: 'Second plant', timezone: 'America/Chicago' }] });
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'overview' }));
    });
    await flush();
    expect(all(renderer)).toContain('2 plants. Times are in UTC.');
    expect(rowsOf('Recent decisions')[0]).toContain('Nov 14, 2026, 09:00');
  });

  it('says how to load plant data before there is any', async () => {
    handlers.listDisruptions = () => ({ plants: [], disruptions: [], truncated: false, ordersAtRisk: 0 });
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'overview' }));
    });
    await flush();
    expect(renderer.root.find((n) => is(n, 'EmptyState')).props.header).toBe('No plant data yet');
    expect(buttons(renderer, 'Record disruption')).toHaveLength(0);
  });
});

describe("the agent's draft", () => {
  it('opens the Disruptions page with the dialog, and is dropped when the planner leaves the page', async () => {
    let go: ((route: Route) => void) | undefined;
    const Probe = () => {
      go = useNavigation().navigate;
      return null;
    };
    await act(async () => {
      renderer = TestRenderer.create(
        <RouterProvider initial={{ page: 'overview' }}>
          <Probe />
          <Routed urlDraft={{ plantId: PLANT, type: 'PRIORITY_CHANGE', orderId: 'mo-1001', newPriority: '1' }} />
        </RouterProvider>,
      );
    });
    await flush();
    expect(renderer.root.find((n) => is(n, 'Heading') && n.props.as === 'h1').children.join('')).toBe('Disruptions');
    expect(renderer.root.findAll((n) => is(n, 'Modal'))).toHaveLength(1);
    // Jira's sidebar is outside the dialog: leaving and coming back doesn't open it again.
    await act(async () => go!({ page: 'orders' }));
    await flush();
    await act(async () => go!({ page: 'disruptions' }));
    await flush();
    expect(renderer.root.findAll((n) => is(n, 'Modal'))).toHaveLength(0);
  });

  it('is used once: closing the dialog says so, so it does not open again', async () => {
    const done = vi.fn();
    await act(async () => {
      renderer = TestRenderer.create(
        <RouterProvider initial={{ page: 'disruptions' }}>
          <Pages draft={{ plantId: PLANT, type: 'PRIORITY_CHANGE', orderId: 'mo-1001', newPriority: '1' }} onDraftDone={done} />
        </RouterProvider>,
      );
    });
    await flush();
    expect(renderer.root.findAll((n) => is(n, 'Modal'))).toHaveLength(1);
    await act(async () => modalButton(renderer, 'Cancel').props.onClick());
    expect(done).toHaveBeenCalledTimes(1);
    expect(renderer.root.findAll((n) => is(n, 'Modal'))).toHaveLength(0);
  });
});

const PLANT_OVERVIEW: PlantOverview = {
  plant: { name: 'Sample plant', timezone: 'Asia/Manila', plantCount: 1 },
  counts: { orders: 2, items: 9, machines: 6, workCenters: 3, purchaseLines: 4 },
  orders: [
    { orderNumber: 'MO-1001', itemCode: 'PMP-100', itemName: 'Pump', orderQty: '10.0000', remainingQty: '10.0000', dueDate: '2026-12-10 08:00:00', priority: 2, status: 'RELEASED' },
    { orderNumber: 'MO-1002', itemCode: 'PMP-200', itemName: 'Big pump', orderQty: '15.0000', remainingQty: '5.0000', dueDate: '2026-12-09 08:00:00', priority: 1, status: 'IN_PROGRESS', parentOrderNumber: 'MO-1001' },
  ],
  batches: [{ batchId: 'b1', table: 'raw_production_order', fileName: 'production_orders.csv', sourceType: 'SAMPLE', status: 'COMPLETED', received: 3, accepted: 2, rejected: 1, completedAt: '2026-11-13 01:00:00' }],
  issues: [{ issueId: 'i1', table: 'raw_production_order', fileName: 'production_orders.csv', sourceRecordId: 'MO-1003', issueType: 'MISSING_REFERENCE', severity: 'ERROR', description: 'Item XYZ is not in the item master.', createdAt: '2026-11-13 01:00:00' }],
  issueCounts: { errors: 1, warnings: 0 },
  truncated: { orders: false, batches: false, issues: false },
  job: { state: 'FINISHED', results: [] },
};

describe('the plant pages', () => {
  it('lists the production orders with a search and a status filter', async () => {
    handlers.getPlantOverview = () => PLANT_OVERVIEW;
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'orders' }));
    });
    await flush();
    expect(rowsOf('Production orders')).toEqual([
      'MO-1001 PMP-100 Pump 10 of 10 Dec 10, 2026, 16:00 2 Released',
      'MO-1002 PMP-200 Big pump 5 of 15 Dec 9, 2026, 16:00 1 In progress MO-1001',
    ]);
    const search = renderer.root.find((n) => is(n, 'Textfield') && n.props.id === 'qorren-order-search');
    act(() => search.props.onChange({ target: { value: 'big' } }));
    expect(rowsOf('Production orders').map((r) => r.split(' ')[0])).toEqual(['MO-1002']);
    act(() => search.props.onChange({ target: { value: '' } }));
    await choose(renderer, 'qorren-order-status', 'RELEASED');
    expect(rowsOf('Production orders').map((r) => r.split(' ')[0])).toEqual(['MO-1001']);
    expect(all(renderer)).toContain('· 1 of 2');
  });

  it('lists the imports, then the rows they rejected', async () => {
    handlers.getPlantOverview = () => PLANT_OVERVIEW;
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'imports' }));
    });
    await flush();
    expect(rowsOf('Import batches')).toEqual(['production_orders.csv Production orders Sample plant Completed 2 of 3 1 Nov 13, 2026, 09:00']);
    expect(rowsOf('Data quality issues')).toEqual(['Rejected production_orders.csv MO-1003 Missing reference Item XYZ is not in the item master.']);
    expect(renderer.root.find((n) => is(n, 'Lozenge') && textOf(n).trim() === 'Rejected').props.appearance).toBe('danger');
  });

  it('says how to load plant data before there is any', async () => {
    handlers.getPlantOverview = () => ({ ...PLANT_OVERVIEW, plant: undefined, counts: { orders: 0, items: 0, machines: 0, workCenters: 0, purchaseLines: 0 }, orders: [], batches: [], issues: [] });
    await act(async () => {
      renderer = TestRenderer.create(page({ page: 'orders' }));
    });
    await flush();
    expect(renderer.root.find((n) => is(n, 'EmptyState')).props.header).toBe('No plant data yet');
  });
});

describe("the admin page's Get started steps", () => {
  it('checks each step on its own and opens the tab that does it', async () => {
    rovoEnabled = true;
    handlers = {
      getPlantOverview: () => PLANT_OVERVIEW,
      getJiraSetup: () => ({ scopesGranted: true, project: null }),
      getConfluenceSetup: () => ({ connected: false, scopesGranted: true, space: null, policies: [] }),
    };
    const openTab = vi.fn();
    await act(async () => {
      renderer = TestRenderer.create(<GetStarted openTab={openTab} />);
    });
    await flush();
    const steps = renderer.root.findAll((n) => is(n, 'Box') && n.props.testId === 'qorren-start-step').map((n) => n.findAll((l) => is(l, 'Lozenge')).map((l) => textOf(l).trim())[0]);
    expect(steps).toEqual(['Done', 'To do', 'Optional', 'Done', 'To do']);
    expect(all(renderer)).toContain('Sample plant: 2 production orders, 6 machines, 4 purchase order lines.');
    await act(async () => button(renderer, 'Jira project').props.onClick());
    expect(openTab).toHaveBeenCalledWith(2);
    await act(async () => button(renderer, 'Open Qorren').props.onClick());
    expect(navigated).toEqual([{ target: 'module', moduleKey: 'qorren-global-page', path: '/disruptions' }]);
  });

  it('says a step could not be checked rather than guessing', async () => {
    handlers = { getPlantOverview: () => PLANT_OVERVIEW, getConfluenceSetup: () => ({ connected: true, scopesGranted: true, space: null, policies: [] }) };
    await act(async () => {
      renderer = TestRenderer.create(<GetStarted openTab={() => {}} />);
    });
    await flush();
    expect(all(renderer)).toContain('Could not check');
  });
});
