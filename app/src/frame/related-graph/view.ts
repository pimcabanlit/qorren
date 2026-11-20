// The Related work diagram as a plain tree of elements (build plan, Phase 4.1), which main.ts turns into
// DOM with createElementNS and textContent. Pure, so what is drawn, what a screen reader hears and which
// boxes can be selected are unit tested without a browser.
//
// - Every text from the graph goes into a text node, never into markup: titles and summaries come from
//   Jira and plant data and are untrusted.
// - No inline styles (the Frame's content security policy has no 'unsafe-inline'): colours come from
//   classes in style.css, which use the Atlassian design tokens, so light and dark themes both work.
// - Icons are simple shapes drawn here, not product logos.
// - A box with a target is a link: focusable, named by its texts and what it opens, and selected with a
//   click, Enter or Space. main.ts finds it by its data-index.

import { targetWords, type GraphNode, type GraphNodeKind, type RelatedGraph } from '../../shared/related-graph';
import { clip, initials, labelWidth, layoutGraph, type PlacedNode } from './layout';

export interface ViewElement {
  ns: 'svg' | 'html';
  tag: string;
  attrs: Record<string, string>;
  children: ViewNode[];
}
export type ViewNode = ViewElement | string;

const svg = (tag: string, attrs: Record<string, string | number> = {}, children: ViewNode[] = []): ViewElement => ({
  ns: 'svg',
  tag,
  attrs: Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, String(v)])),
  children,
});
const html = (tag: string, attrs: Record<string, string> = {}, children: ViewNode[] = []): ViewElement => ({ ns: 'html', tag, attrs, children });

/** 16 by 16 glyphs, stroked. */
const ICONS: Partial<Record<GraphNodeKind, string>> = {
  // A warning triangle.
  DISRUPTION: 'M8 2.5 14.5 13.5H1.5Z M8 6.5V9.5 M8 11.5V11.6',
  // A delivery truck.
  PURCHASE_ORDER_LINE: 'M1.5 4.5H10V11.5H1.5Z M10 7H13L14.5 9V11.5H10 M4.5 13A1.2 1.2 0 1 0 4.5 10.6A1.2 1.2 0 1 0 4.5 13 M12 13A1.2 1.2 0 1 0 12 10.6A1.2 1.2 0 1 0 12 13',
  // A box.
  ITEM: 'M8 1.8 14 4.8V11.2L8 14.2 2 11.2V4.8Z M2 4.8 8 7.8 14 4.8 M8 7.8V14.2',
  // A machine with a control panel.
  MACHINE: 'M1.8 5H14.2V13H1.8Z M4 5V2.5H9V5 M4.5 8H8.5 M4.5 10.5H8.5 M11.5 9.2A1 1 0 1 0 11.5 9.21',
  // A clipboard with lines.
  ORDER: 'M3 2.8H13V14.2H3Z M6 1.8H10V3.8H6Z M5.5 7H10.5 M5.5 9.5H10.5 M5.5 12H8.5',
  // A page with a folded corner and a shield line.
  POLICY: 'M3.5 1.8H10L12.5 4.3V14.2H3.5Z M10 1.8V4.3H12.5 M5.8 8H10.2 M5.8 10.5H10.2',
  // A ticked square.
  ISSUE: 'M2.2 2.2H13.8V13.8H2.2Z M5 8.2 7.2 10.4 11.2 5.8',
  // A page with lines.
  PAGE: 'M3.5 1.8H10L12.5 4.3V14.2H3.5Z M10 1.8V4.3H12.5 M5.8 7.5H10.2 M5.8 10H10.2 M5.8 12.2H8.5',
  // A tick in a circle.
  DECISION: 'M8 1.8A6.2 6.2 0 1 0 8 14.2A6.2 6.2 0 1 0 8 1.8 M5.2 8.2 7.2 10.2 10.8 6.2',
};

/** What a screen reader hears for a box, and what the tooltip shows. */
export function nodeName(node: GraphNode): string {
  const parts = [node.title, node.detail, node.badge ?? ''].filter((s) => s && s.trim()).join(', ');
  const kind = node.kind === 'PERSON' ? 'Person' : node.state === 'PENDING' ? 'Not yet' : '';
  const opens = targetWords(node.target);
  return [kind ? `${kind}: ${parts}` : parts, opens].filter(Boolean).join('. ');
}

/** Characters that fit on a line of a box, at the font sizes in style.css. */
const fits = (width: number, perChar: number) => Math.max(4, Math.floor(width / perChar));

function nodeView(p: PlacedNode, index: number): ViewElement {
  const { node, w, h } = p;
  const name = nodeName(node);
  const link = node.target !== null;
  const classes = ['node', `kind-${node.kind.toLowerCase().replace(/_/g, '-')}`, `state-${node.state.toLowerCase()}`, link ? 'is-link' : ''].filter(Boolean).join(' ');
  const attrs: Record<string, string | number> = {
    class: classes,
    transform: `translate(${p.x} ${p.y})`,
    'aria-label': name,
    'data-id': node.id,
  };
  if (link) {
    attrs.role = 'link';
    attrs.tabindex = 0;
    attrs['data-index'] = index;
  } else {
    attrs.role = 'img';
  }
  const children: ViewNode[] = [svg('title', {}, [name])];
  children.push(svg('rect', { class: 'focus-ring', x: -3, y: -3, width: w + 6, height: h + 6, rx: node.kind === 'PERSON' ? (h + 6) / 2 : 11 }));

  if (node.kind === 'PERSON') {
    children.push(svg('rect', { class: 'box', width: w, height: h, rx: h / 2 }));
    children.push(svg('circle', { class: 'avatar', cx: h / 2, cy: h / 2, r: h / 2 - 4 }));
    children.push(svg('text', { class: 'avatar-text', x: h / 2, y: h / 2 + 4, 'text-anchor': 'middle' }, [initials(node.title)]));
    children.push(svg('text', { class: 'title', x: h + 4, y: h / 2 + 4 }, [clip(node.title, fits(w - h - 14, 7))]));
    return svg('g', attrs, children);
  }
  children.push(svg('rect', { class: 'box', width: w, height: h, rx: 8 }));
  if (node.kind === 'MORE') {
    children.push(svg('text', { class: 'title', x: w / 2, y: node.detail ? 17 : 24, 'text-anchor': 'middle' }, [clip(node.title, fits(w - 16, 7))]));
    if (node.detail) children.push(svg('text', { class: 'detail', x: w / 2, y: 32, 'text-anchor': 'middle' }, [clip(node.detail, fits(w - 16, 6.2))]));
    return svg('g', attrs, children);
  }
  const glyph = ICONS[node.kind];
  const textX = glyph ? 44 : 12;
  if (glyph) {
    children.push(
      svg('g', { class: 'icon', transform: `translate(12 ${h / 2 - 12})`, 'aria-hidden': 'true' }, [
        svg('rect', { class: 'icon-bg', width: 24, height: 24, rx: 6 }),
        svg('path', { class: 'icon-glyph', d: glyph, transform: 'translate(4 4)' }),
      ]),
    );
  }
  const room = w - textX - 10;
  // A badge sits at the top right, beside the title, which gives it room.
  let titleRoom = room;
  if (node.badge) {
    const bw = Math.ceil([...node.badge].length * 6) + 12;
    titleRoom = room - bw - 6;
    children.push(
      svg('g', { class: 'badge', transform: `translate(${w - bw - 8} ${node.detail ? 10 : h / 2 - 8})`, 'aria-hidden': 'true' }, [
        svg('rect', { width: bw, height: 16, rx: 3 }),
        svg('text', { x: bw / 2, y: 11.5, 'text-anchor': 'middle' }, [node.badge]),
      ]),
    );
  }
  if (node.detail) {
    children.push(svg('text', { class: 'title', x: textX, y: 23 }, [clip(node.title, fits(titleRoom, 7.4))]));
    children.push(svg('text', { class: 'detail', x: textX, y: 41 }, [clip(node.detail, fits(room, 6.4))]));
  } else {
    children.push(svg('text', { class: 'title', x: textX, y: h / 2 + 4.5 }, [clip(node.title, fits(titleRoom, 7.4))]));
  }
  return svg('g', attrs, children);
}

/** The diagram: an SVG with the lines under the boxes, then the legend. */
export function graphView(graph: RelatedGraph): { root: ViewElement; nodes: GraphNode[] } {
  const layout = layoutGraph(graph);
  const linked: GraphNode[] = [];
  const nodeViews = layout.nodes.map((p) => {
    const index = p.node.target ? linked.push(p.node) - 1 : -1;
    return nodeView(p, index);
  });
  const edgeViews = layout.edges.map((e) =>
    svg('path', { class: `edge source-${e.edge.source.toLowerCase()}`, d: e.d, 'marker-end': 'url(#qorren-arrow)', 'data-from': e.edge.from, 'data-to': e.edge.to }),
  );
  const labelViews = layout.labels.map((l) => {
    const w = labelWidth(l.text);
    return svg('g', { class: 'edge-label', transform: `translate(${l.x - w / 2} ${l.y - 9})`, 'aria-hidden': 'true' }, [
      svg('rect', { width: w, height: 18, rx: 9 }),
      svg('text', { x: w / 2, y: 12.5, 'text-anchor': 'middle' }, [l.text]),
    ]);
  });
  const lines = layout.edges.length;
  const confirmed = layout.edges.filter((e) => e.edge.source === 'GRAPH').length;
  const diagram = svg(
    'svg',
    {
      class: 'diagram',
      viewBox: `0 0 ${layout.width} ${layout.height}`,
      width: layout.width,
      height: layout.height,
      role: 'group',
      'aria-label': `Related work diagram: ${layout.nodes.length} boxes and ${lines} links, ${confirmed} confirmed by Teamwork Graph. The list below has the same items.`,
    },
    [
      svg('defs', {}, [
        svg('marker', { id: 'qorren-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, [
          svg('path', { class: 'arrow', d: 'M0 0.8 7 4 0 7.2Z' }),
        ]),
      ]),
      svg('g', { class: 'edges', 'aria-hidden': 'true' }, edgeViews),
      svg('g', { class: 'labels' }, labelViews),
      svg('g', { class: 'nodes' }, nodeViews),
    ],
  );
  const sample = (source: 'graph' | 'qorren') =>
    svg('svg', { class: 'legend-sample', width: 28, height: 8, viewBox: '0 0 28 8', 'aria-hidden': 'true' }, [svg('path', { class: `edge source-${source}`, d: 'M1 4H27' })]);
  const legend = html('div', { class: 'legend' }, [
    html('span', { class: 'legend-item' }, [sample('graph'), 'Confirmed by Teamwork Graph']),
    html('span', { class: 'legend-item' }, [sample('qorren'), "From Qorren's records and Jira"]),
    html('span', { class: 'legend-item legend-hint' }, ['Select a box to open it']),
  ]);
  const root = html('div', { class: 'graph' }, [html('div', { class: 'scroller' }, [diagram]), legend]);
  return { root, nodes: linked };
}
