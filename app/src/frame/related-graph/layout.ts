// Where each box and line of the Related work diagram goes (build plan, Phase 4.1). Pure: the same graph
// always gives the same picture, so the layout is unit tested without a browser (test/related-graph.test.ts).
//
// - Lanes are columns, left to right: production orders, the plant chain of each effect, the disruption
//   with its decision below, then its Jira work items. A lane with no boxes takes no room.
// - Inside a lane, groups follow each other top to bottom and rows stack inside a group; rows are
//   compacted, so a missing row leaves no hole. Each lane is centred on the tallest one.
// - A line between lanes leaves the side of one box and enters the side of the other, turning once in
//   the gap between the lanes. Its label sits on that turn, level with the box it points to, so labels
//   of different boxes never share a spot. A line inside a lane runs straight down between neighbouring
//   rows, or loops round the lane's right side otherwise.

import type { GraphEdge, GraphLane, GraphNode, RelatedGraph } from '../../shared/related-graph';

export const LANE_ORDER: GraphLane[] = ['ORDERS', 'PLANT', 'CENTER', 'ISSUES'];
export const LANE_WIDTH: Record<GraphLane, number> = { ORDERS: 190, PLANT: 200, CENTER: 220, ISSUES: 210 };
/** Room between two lanes, for the turn of a line and its label (the longest, "Reprioritised", is about 93 wide). */
export const LANE_GAP = 100;
export const PAD = 16;
export const ROW_GAP = 34;
export const GROUP_GAP = 22;

export const NODE_HEIGHT = 56;
export const PERSON_HEIGHT = 32;
export const MORE_HEIGHT = 40;

export interface PlacedNode {
  node: GraphNode;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EdgeLabel {
  text: string;
  /** The label's centre. */
  x: number;
  y: number;
}

export interface PlacedEdge {
  edge: GraphEdge;
  /** An SVG path, in whole or half pixels. */
  d: string;
}

export interface GraphLayout {
  width: number;
  height: number;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  /** One per distinct label and spot: two lines that say the same thing into the same box share one. */
  labels: EdgeLabel[];
}

export function nodeHeight(node: GraphNode): number {
  if (node.kind === 'PERSON') return PERSON_HEIGHT;
  if (node.kind === 'MORE') return MORE_HEIGHT;
  return NODE_HEIGHT;
}

const round = (n: number) => Math.round(n * 2) / 2;

/** An orthogonal path through the points, with small rounded corners. */
function polyline(points: Array<[number, number]>): string {
  const r = 6;
  const pts = points.filter((p, i) => i === 0 || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
  let d = `M${round(pts[0][0])} ${round(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = pts[i];
    const next = pts[i + 1];
    if (!next) {
      d += ` L${round(x)} ${round(y)}`;
      break;
    }
    const [px, py] = pts[i - 1];
    // Shorten the corner by up to r on each side, so short segments don't overshoot.
    const inLen = Math.abs(x - px) + Math.abs(y - py);
    const outLen = Math.abs(next[0] - x) + Math.abs(next[1] - y);
    const c = Math.min(r, inLen / 2, outLen / 2);
    const ax = x - Math.sign(x - px) * c;
    const ay = y - Math.sign(y - py) * c;
    const bx = x + Math.sign(next[0] - x) * c;
    const by = y + Math.sign(next[1] - y) * c;
    d += ` L${round(ax)} ${round(ay)} Q${round(x)} ${round(y)} ${round(bx)} ${round(by)}`;
  }
  return d;
}

/** Lays out a graph. Nodes in an unknown lane, and lines to a box that isn't there, are left out. */
export function layoutGraph(graph: RelatedGraph): GraphLayout {
  const lanes = LANE_ORDER.filter((lane) => graph.nodes.some((n) => n.lane === lane));

  // Columns: only the lanes that have boxes.
  const laneX = new Map<GraphLane, number>();
  let x = PAD;
  for (const lane of lanes) {
    laneX.set(lane, x);
    x += LANE_WIDTH[lane] + LANE_GAP;
  }

  // Rows: per lane, groups in order and rows compacted inside each.
  const placed = new Map<string, PlacedNode>();
  const slot = new Map<string, { lane: GraphLane; group: number; index: number }>();
  const laneHeights = new Map<GraphLane, number>();
  const byLane = new Map<GraphLane, PlacedNode[]>();
  for (const lane of lanes) {
    const inLane = graph.nodes.filter((n) => n.lane === lane);
    const groups = [...new Set(inLane.map((n) => n.group))].sort((a, b) => a - b);
    let y = 0;
    const list: PlacedNode[] = [];
    groups.forEach((group, gi) => {
      if (gi > 0) y += GROUP_GAP;
      const members = inLane.filter((n) => n.group === group).sort((a, b) => a.row - b.row || a.id.localeCompare(b.id));
      members.forEach((node, i) => {
        if (i > 0) y += ROW_GAP;
        const h = nodeHeight(node);
        const p: PlacedNode = { node, x: laneX.get(lane)!, y, w: LANE_WIDTH[lane], h };
        if (!placed.has(node.id)) {
          placed.set(node.id, p);
          slot.set(node.id, { lane, group, index: i });
          list.push(p);
        }
        y += h;
      });
    });
    laneHeights.set(lane, y);
    byLane.set(lane, list);
  }
  const contentHeight = Math.max(0, ...laneHeights.values());
  for (const lane of lanes) {
    const offset = PAD + Math.floor((contentHeight - laneHeights.get(lane)!) / 2);
    for (const p of byLane.get(lane)!) p.y += offset;
  }
  const height = contentHeight + PAD * 2;

  // Lines and their labels.
  const edges: PlacedEdge[] = [];
  const labels: EdgeLabel[] = [];
  const addLabel = (text: string, lx: number, ly: number) => {
    if (!text) return;
    if (labels.some((l) => l.text === text && l.x === lx && l.y === ly)) return;
    // A different label already on this spot (one box, two reasons): stack this one below it.
    let y = ly;
    while (labels.some((l) => l.x === lx && l.y === y)) y += 20;
    labels.push({ text, x: lx, y });
  };
  const loops = new Map<GraphLane, number>();
  for (const edge of graph.edges) {
    const a = placed.get(edge.from);
    const b = placed.get(edge.to);
    if (!a || !b || a === b) continue;
    const sa = slot.get(edge.from)!;
    const sb = slot.get(edge.to)!;
    const cy = (p: PlacedNode) => p.y + p.h / 2;
    const cx = (p: PlacedNode) => p.x + p.w / 2;
    if (sa.lane !== sb.lane) {
      const [left, right] = a.x < b.x ? [a, b] : [b, a];
      const x1 = left.x + left.w;
      const x2 = right.x;
      const xm = round((x1 + x2) / 2);
      const from: [number, number] = a === left ? [x1, cy(a)] : [x2, cy(a)];
      const to: [number, number] = b === left ? [x1, cy(b)] : [x2, cy(b)];
      edges.push({ edge, d: polyline([from, [xm, from[1]], [xm, to[1]], to]) });
      addLabel(edge.label, xm, round(cy(b)));
    } else if (sa.group === sb.group && Math.abs(sa.index - sb.index) === 1) {
      const [upper, lower] = a.y < b.y ? [a, b] : [b, a];
      const lx = round(cx(upper));
      const y1 = upper.y + upper.h;
      const y2 = lower.y;
      const from: [number, number] = a === upper ? [lx, y1] : [lx, y2];
      const to: [number, number] = a === upper ? [lx, y2] : [lx, y1];
      edges.push({ edge, d: polyline([from, to]) });
      addLabel(edge.label, lx, round((y1 + y2) / 2));
    } else {
      // Round the lane's right side; each loop in a lane a little further out.
      const n = loops.get(sa.lane) ?? 0;
      loops.set(sa.lane, n + 1);
      const right = a.x + a.w;
      const xo = right + 12 + Math.min(n, 3) * 4;
      edges.push({ edge, d: polyline([[right, cy(a)], [xo, cy(a)], [xo, cy(b)], [right, cy(b)]]) });
      addLabel(edge.label, xo, round((cy(a) + cy(b)) / 2));
    }
  }

  // Wide enough for the last lane, and for a line that loops round it with its label.
  const right = Math.max(PAD, ...[...placed.values()].map((p) => p.x + p.w), ...labels.map((l) => l.x + labelWidth(l.text) / 2));
  return { width: Math.ceil(right + PAD), height, nodes: [...placed.values()], edges, labels };
}

/** A label's pill width, at the font size in style.css. */
export const labelWidth = (text: string) => Math.ceil([...text].length * 6.1) + 14;

/**
 * Room in the Frame beside the diagram itself: the legend under it (one line of 12px text and the gap above
 * it), the scroller's padding, and a horizontal scrollbar when the section is narrower than the diagram.
 * Kept generous: too little hides the legend, too much only adds white space.
 */
export const FRAME_CHROME = 60;

/**
 * The Frame's height for a graph, in pixels. The section sets it on the Frame (Frame's own auto-resize
 * didn't fit the diagram on Jira, Nov 20), and the diagram is drawn at its own size, never scaled, so
 * this height is exact whatever the section's width.
 */
export const frameHeight = (graph: RelatedGraph): number => layoutGraph(graph).height + FRAME_CHROME;

/** Shortens a text to about `max` characters, ending in an ellipsis when cut. */
export function clip(text: string, max: number): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`;
}

/** Up to two initials for a person's circle: "Ana Reyes" is AR, "planner" is P. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((w) => [...w][0] ?? '');
  const out = letters.join('').toUpperCase();
  return out || '?';
}
