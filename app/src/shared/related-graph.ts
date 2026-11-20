// Related work as a diagram (build plan, Phase 4.1): the contract between the server, which builds the
// boxes and lines from stored rows, Jira and the Teamwork Graph answer (src/graph/related-graph.ts), the
// UI Kit section that shows it (Context.tsx), and the Frame that draws it (src/frame/related-graph/).
// Imported by all three, so a mismatch fails the type check. Every text here is shown as text, never as
// markup: titles and summaries come from Jira and plant data, and are untrusted.

import type { RelatedWork } from './planning';

/** What a box stands for, which sets its icon and its colour. */
export type GraphNodeKind =
  | 'DISRUPTION'
  | 'PURCHASE_ORDER_LINE'
  | 'ITEM'
  | 'MACHINE'
  | 'ORDER'
  | 'POLICY'
  | 'ISSUE'
  | 'PAGE'
  | 'DECISION'
  | 'PERSON'
  | 'MORE';

/**
 * Where a box goes. The layout reads left to right: production orders, then the plant chain of each
 * effect (a policy above the part or machine it governs, a part above the purchase order line that
 * supplies it), the disruption with its decision and the person who decided below it, then its Jira
 * work items with their assignees under each.
 */
export type GraphLane = 'ORDERS' | 'PLANT' | 'CENTER' | 'ISSUES';

/** Qorren's own sections of the disruption, which some boxes open. */
export type GraphSection = 'OVERVIEW' | 'AFFECTED' | 'OPTIONS' | 'APPROVAL';

/** What selecting a box opens. External targets carry a site-relative link built and checked on the server. */
export type GraphTarget =
  | { type: 'ISSUE'; key: string; href: string }
  | { type: 'PAGE'; pageId: string; href: string }
  | { type: 'PROFILE'; accountId: string; href: string }
  | { type: 'ORDER'; orderId: string; orderNumber: string }
  | { type: 'TIMELINE'; scenarioId: string }
  | { type: 'SECTION'; section: GraphSection };

export interface GraphNode {
  /** Unique in the graph, stable for the same data, such as `order:<id>` or `issue:QRN-2`. */
  id: string;
  kind: GraphNodeKind;
  lane: GraphLane;
  /** The first line, in bold: a code or key, such as POL-3001, ASM-02 or QRN-2. */
  title: string;
  /** The second line: what it is, such as an issue summary or "HSG-200, due Dec 10". May be empty. */
  detail: string;
  /** PENDING: a step that hasn't happened yet (no decision, no actions), drawn faded. */
  state: 'DONE' | 'PENDING';
  /** A short warning drawn in red at the box's corner and read out with it, such as "At risk". */
  badge?: string;
  target: GraphTarget | null;
  /**
   * Where in its lane, top to bottom: groups follow each other, and rows stack inside a group. A plant
   * chain is one group (who keeps the policy, policy, part, purchase order line); an action and its
   * assignee are one group; the disruption's assignee, the disruption, its decision and the person who
   * decided are rows -1 to 2 of the centre.
   */
  group: number;
  row: number;
}

/** GRAPH: Teamwork Graph returned this link or this person. QORREN: from Qorren's own rows, or read from Jira. */
export type GraphEdgeSource = 'GRAPH' | 'QORREN';

export interface GraphEdge {
  from: string;
  to: string;
  /** A short word or two on the line, such as "Delayed" or "Needed by". */
  label: string;
  source: GraphEdgeSource;
}

export interface RelatedGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Teamwork Graph answered for at least one of the disruption's issues. */
  graphRead: boolean;
}

/** What the Related work section reads: the list (the fallback and text alternative) and the diagram. */
export interface RelatedWorkView {
  work: RelatedWork;
  graph: RelatedGraph;
}

/** At most this many boxes in a lane; the rest are counted in one "+N more" box. */
export const LANE_CAP = { chains: 3, orders: 3, issues: 3 } as const;

/** The labels on the lines, by what they join. */
export const EDGE_LABELS = {
  DELAY_RECEIPT: 'Delayed',
  EQUIPMENT_UNAVAILABLE: 'Down',
  QUALITY_BLOCK: 'On hold',
  PRIORITY_CHANGE: 'Reprioritised',
  supplies: 'Supplies',
  neededBy: 'Needed by',
  plannedOn: 'Planned on it',
  pushesBack: 'Pushes back',
  governedBy: 'Governed by',
  linked: 'Linked',
  decidedIn: 'Decided in',
  decided: 'Decided',
  approvedBy: 'Approved by',
  chosenBy: 'Chosen by',
  assignee: 'Assignee',
  maintainedBy: 'Maintained by',
  notYet: 'Not yet',
} as const;

/**
 * The events between the UI Kit section and the Frame. Forge's Events API is broadcast, so each side
 * checks it is talking to its partner: the Frame says READY with a random nonce when it loads; the
 * section answers GRAPH with that nonce, its own random token and the graph; a selected box sends OPEN
 * with the token. A message with another nonce or token is ignored.
 */
export const GRAPH_EVENTS = {
  ready: 'qorren.related-graph.ready',
  graph: 'qorren.related-graph.graph',
  open: 'qorren.related-graph.open',
} as const;

export interface ReadyMessage {
  nonce: string;
}

export interface GraphMessage {
  nonce: string;
  token: string;
  graph: RelatedGraph;
}

export interface OpenMessage {
  token: string;
  target: GraphTarget;
}

const SITE_PATH = /^\/(?!\/)[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]*$/;

/** A link the diagram may follow: a path on this site (never another origin, never a script). */
export function isSitePath(href: unknown): href is string {
  return typeof href === 'string' && href.length <= 512 && SITE_PATH.test(href);
}

/** A target as received from the other side of the Frame, checked field by field; null if anything is off. */
export function parseTarget(value: unknown): GraphTarget | null {
  if (typeof value !== 'object' || value === null) return null;
  const t = value as Record<string, unknown>;
  const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(v);
  switch (t.type) {
    case 'ISSUE':
      return id(t.key) && isSitePath(t.href) ? { type: 'ISSUE', key: t.key as string, href: t.href } : null;
    case 'PAGE':
      return id(t.pageId) && isSitePath(t.href) ? { type: 'PAGE', pageId: t.pageId as string, href: t.href } : null;
    case 'PROFILE':
      return id(t.accountId) && isSitePath(t.href) ? { type: 'PROFILE', accountId: t.accountId as string, href: t.href } : null;
    case 'ORDER':
      return id(t.orderId) && typeof t.orderNumber === 'string' && t.orderNumber.length <= 64 ? { type: 'ORDER', orderId: t.orderId as string, orderNumber: t.orderNumber } : null;
    case 'TIMELINE':
      return id(t.scenarioId) ? { type: 'TIMELINE', scenarioId: t.scenarioId as string } : null;
    case 'SECTION':
      return t.section === 'OVERVIEW' || t.section === 'AFFECTED' || t.section === 'OPTIONS' || t.section === 'APPROVAL' ? { type: 'SECTION', section: t.section } : null;
    default:
      return null;
  }
}

/** What a box opens, in words, for screen readers and the tooltip. */
export function targetWords(target: GraphTarget | null): string {
  if (!target) return '';
  switch (target.type) {
    case 'ISSUE':
      return 'Opens the Jira work item';
    case 'PAGE':
      return 'Opens the Confluence page in a new tab';
    case 'PROFILE':
      return 'Opens their profile in a new tab';
    case 'ORDER':
      return "Shows this order's working";
    case 'TIMELINE':
      return "Shows the option's schedule before and after";
    case 'SECTION':
      return { OVERVIEW: 'Goes to Disruption Issue', AFFECTED: 'Goes to Affected orders', OPTIONS: 'Goes to Scenario Analysis', APPROVAL: 'Goes to Final approval' }[target.section];
  }
}

/** A nonce or token: what a random UUID looks like, or close to it. */
export const isToken = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._-]{8,128}$/.test(v);

/** The nonce of a READY message, or null. */
export function parseReady(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const nonce = (value as Record<string, unknown>).nonce;
  return isToken(nonce) ? nonce : null;
}

/** An OPEN message, if it carries this token and a well-formed target. */
export function parseOpen(value: unknown, token: string): GraphTarget | null {
  if (typeof value !== 'object' || value === null) return null;
  const m = value as Record<string, unknown>;
  return m.token === token ? parseTarget(m.target) : null;
}

const KINDS: readonly GraphNodeKind[] = ['DISRUPTION', 'PURCHASE_ORDER_LINE', 'ITEM', 'MACHINE', 'ORDER', 'POLICY', 'ISSUE', 'PAGE', 'DECISION', 'PERSON', 'MORE'];
const LANES: readonly GraphLane[] = ['ORDERS', 'PLANT', 'CENTER', 'ISSUES'];
/** More than a capped graph ever has (LANE_CAP), so a bigger message is not ours. */
const MAX_NODES = 120;
const MAX_EDGES = 240;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
const place = (v: unknown, min = 0) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= 1000 ? v : null);

/** A graph as received from the other side of the Frame, checked field by field; a bad box or line is dropped. */
export function parseGraph(value: unknown): RelatedGraph | null {
  if (typeof value !== 'object' || value === null) return null;
  const g = value as Record<string, unknown>;
  if (!Array.isArray(g.nodes) || !Array.isArray(g.edges) || g.nodes.length > MAX_NODES || g.edges.length > MAX_EDGES) return null;
  const nodes: GraphNode[] = [];
  for (const raw of g.nodes as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const n = raw as Record<string, unknown>;
    const id = str(n.id, 200);
    const title = str(n.title, 300);
    const detail = str(n.detail, 300);
    const group = place(n.group);
    // Row -1 is a person above the first box of a group: the disruption's assignee, a policy's writer.
    const row = place(n.row, -1);
    const kind = KINDS.find((k) => k === n.kind);
    const lane = LANES.find((l) => l === n.lane);
    const state = n.state === 'DONE' || n.state === 'PENDING' ? n.state : null;
    if (!id || title === null || detail === null || group === null || row === null || !kind || !lane || !state) continue;
    if (nodes.some((x) => x.id === id)) continue;
    const badge = n.badge === undefined ? undefined : str(n.badge, 24);
    if (badge === null) continue;
    nodes.push({ id, kind, lane, title, detail, state, ...(badge ? { badge } : {}), target: n.target === null ? null : parseTarget(n.target), group, row });
  }
  const ids = new Set(nodes.map((n) => n.id));
  const edges: GraphEdge[] = [];
  for (const raw of g.edges as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const e = raw as Record<string, unknown>;
    const from = str(e.from, 200);
    const to = str(e.to, 200);
    const label = str(e.label, 40);
    const source = e.source === 'GRAPH' || e.source === 'QORREN' ? e.source : null;
    if (!from || !to || !ids.has(from) || !ids.has(to) || label === null || !source) continue;
    edges.push({ from, to, label, source });
  }
  return { nodes, edges, graphRead: g.graphRead === true };
}

/** A GRAPH message for the Frame that sent this nonce, or null. */
export function parseGraphMessage(value: unknown, nonce: string): { token: string; graph: RelatedGraph } | null {
  if (typeof value !== 'object' || value === null) return null;
  const m = value as Record<string, unknown>;
  if (m.nonce !== nonce || !isToken(m.token)) return null;
  const graph = parseGraph(m.graph);
  return graph ? { token: m.token, graph } : null;
}
