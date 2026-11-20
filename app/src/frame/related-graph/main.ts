// The Related work diagram's Frame (build plan, Phase 4.1): a small static page inside the disruption's
// Related work section. It draws the graph the section sends and tells the section which box was
// selected; it never calls Jira, Confluence or the app's resolvers itself, and never navigates. The
// section checks every message and does the opening (Context.tsx).
//
// The handshake, over Forge's Events API (broadcast, so each side checks it is talking to its partner):
// 1. On load the Frame picks a random nonce and says READY with it.
// 2. The section answers GRAPH with the nonce, its own token and the graph. The Frame ignores a GRAPH
//    with another nonce, and keeps the token.
// 3. A selected box sends OPEN with that token and the box's target; the section ignores any other token.

import { events, view } from '@forge/bridge';
import { GRAPH_EVENTS, parseGraphMessage, parseTarget, type GraphNode, type RelatedGraph } from '../../shared/related-graph';
import { graphView, type ViewNode } from './view';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Builds DOM from the view tree: elements and attributes by name, text only as text nodes. */
function build(node: ViewNode): Node {
  if (typeof node === 'string') return document.createTextNode(node);
  const el = node.ns === 'svg' ? document.createElementNS(SVG_NS, node.tag) : document.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs)) el.setAttribute(name, value);
  for (const child of node.children) el.appendChild(build(child));
  return el;
}

const root = document.getElementById('root') as HTMLElement;
// A browser crypto UUID; the fallback (old browsers only) is still unguessable enough for a broadcast filter.
const nonce = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `n${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
let token: string | null = null;
let linked: GraphNode[] = [];

function open(index: number) {
  const node = linked[index];
  const target = node ? parseTarget(node.target) : null;
  if (!token || !target) return;
  void events.emit(GRAPH_EVENTS.open, { token, target });
}

function indexOf(el: EventTarget | null): number | null {
  const g = el instanceof Element ? el.closest('[data-index]') : null;
  const value = g?.getAttribute('data-index');
  return value ? Number(value) : null;
}

root.addEventListener('click', (e) => {
  const i = indexOf(e.target);
  if (i !== null) open(i);
});
root.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const i = indexOf(e.target);
  if (i === null) return;
  e.preventDefault();
  open(i);
});

function draw(graph: RelatedGraph) {
  const { root: tree, nodes } = graphView(graph);
  linked = nodes;
  root.replaceChildren(build(tree));
}

async function start() {
  // Atlassian's design tokens, in the user's light or dark theme.
  await view.theme.enable().catch(() => undefined);
  await events.on(GRAPH_EVENTS.graph, (payload: unknown) => {
    const message = parseGraphMessage(payload, nonce);
    if (!message) return;
    token = message.token;
    draw(message.graph);
  });
  await events.emit(GRAPH_EVENTS.ready, { nonce });
}

void start();
