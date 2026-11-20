// Related work as a diagram (build plan, Phase 4.1): the UI Kit side of the Frame that draws it
// (src/frame/related-graph). The Frame only draws and reports which box was selected; this side checks
// every message and does the opening, so the Frame needs no access to the router, Jira or the resolvers.
//
// The handshake (shared/related-graph.ts, GRAPH_EVENTS): the Frame says READY with its nonce, this side
// answers GRAPH with that nonce, a token of its own and the graph, and the Frame sends OPEN with the
// token. Forge's Events API is broadcast, so a message with another token is ignored, and a target is
// checked field by field (parseOpen) before anything opens.
//
// Where a box leads:
// - a Jira work item: the issue, in this tab (router.navigate), as the list's links do;
// - a Confluence page or a person: a new tab (router.open), as the list's page links do;
// - an order, a machine or a part, the disruption without a Jira issue, the decision before its page
//   exists: a place inside this disruption (onInside), so the planner stays on the page.

import React, { useEffect, useRef, useState } from 'react';
import { Frame } from '@forge/react';
import { events, router } from '@forge/bridge';
import { GRAPH_EVENTS, parseOpen, parseReady, type GraphTarget, type RelatedGraph } from '../../../shared/related-graph';
import { frameHeight } from '../../../frame/related-graph/layout';

/** The targets that stay inside the disruption page. */
export type InsideTarget = Extract<GraphTarget, { type: 'ORDER' | 'TIMELINE' | 'SECTION' }>;

/** The Frame's resource key in manifest.yml. */
export const RELATED_GRAPH_RESOURCE = 'related-graph';

/** A random token for this section; a UUID where the runtime has one. */
export function newToken(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

/** Follows a checked target: a link on this site, or a place inside the disruption. */
export function followTarget(target: GraphTarget, onInside: (target: InsideTarget) => void): void {
  const failed = (error: unknown) => console.error('Could not open the related item', error);
  switch (target.type) {
    case 'ISSUE':
      router.navigate(target.href).catch(failed);
      return;
    case 'PAGE':
    case 'PROFILE':
      router.open(target.href).catch(failed);
      return;
    default:
      onInside(target);
  }
}

export const RelatedGraphFrame = ({ graph, onInside }: { graph: RelatedGraph; onInside: (target: InsideTarget) => void }) => {
  const [token] = useState(newToken);
  const nonce = useRef<string | null>(null);
  const latest = useRef({ graph, onInside });
  latest.current = { graph, onInside };

  const send = () => {
    if (!nonce.current) return;
    events.emit(GRAPH_EVENTS.graph, { nonce: nonce.current, token, graph: latest.current.graph }).catch((error: unknown) => console.error('Could not send the diagram', error));
  };

  useEffect(() => {
    const subscriptions = [
      events.on(GRAPH_EVENTS.ready, (payload: unknown) => {
        const n = parseReady(payload);
        if (!n) return;
        nonce.current = n;
        send();
      }),
      events.on(GRAPH_EVENTS.open, (payload: unknown) => {
        const target = parseOpen(payload, token);
        if (target) followTarget(target, (t) => latest.current.onInside(t));
      }),
    ];
    return () => {
      for (const s of subscriptions) s.then((sub) => sub.unsubscribe()).catch(() => undefined);
    };
    // send reads the latest graph through the ref, so the subscriptions are made once per token.
  }, [token]);

  // A new graph (the section loaded again) goes to the Frame that is already listening.
  useEffect(send, [graph]);

  // A set height, from the same layout the Frame draws with: Frame's auto-resize left the diagram cut off
  // behind a scrollbar on Jira (Nov 20).
  return <Frame resource={RELATED_GRAPH_RESOURCE} width="100%" height={`${frameHeight(graph)}px`} />;
};
