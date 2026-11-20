// What surrounds a disruption on its screen (Phase 4): similar past decisions (task 7, scored in code
// on the server), related Jira issues and Confluence pages (task 6, from Teamwork Graph when it can be
// read), and "Ask Rovo", which opens the Qorren planner agent for the planner's own question. Each
// section loads on its own, so a slow graph never holds up the comparison.

import React, { useEffect, useState } from 'react';
import { Box, Button, DynamicTable, EmptyState, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, Tooltip } from '@forge/react';
import { rovo } from '@forge/bridge';
import { QORREN_AGENT as AGENT, type SimilarDecision } from '../../../shared/planning';
import type { RelatedWorkView } from '../../../shared/related-graph';
import { formatKpi, formatPlantTime, kpiLabel } from '../../../shared/format';
import { flag } from '../../flags';
import { failed, invoke } from '../../invoke';
import { actionStatus, StatusLozenge } from '../status';
import { tableHead } from '../table-head';
import { RelatedGraphFrame, type InsideTarget } from './RelatedGraph';

/** KPIs shown for a past decision: the ones a planner compares first. */
const SIMILAR_KPIS = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY'];

const SCORE_WORDS: Record<number, string> = { 3: 'Closest match', 2: 'Close match', 1: 'Same kind' };

export const SimilarDecisions = ({ disruptionId, timeZone }: { disruptionId: string; timeZone: string }) => {
  const [items, setItems] = useState<SimilarDecision[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    invoke('getSimilarDecisions', { disruptionId }).then(
      (result) => {
        if (!cancelled) setItems(result);
      },
      (e: unknown) => {
        if (!cancelled) setError(failed('load similar past decisions', e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [disruptionId]);

  return (
    <Stack space="space.100">
      <Heading as="h2" size="small">
        Similar past cases
      </Heading>
      {error ? <Text>{error}</Text> : null}
      {!error && items === undefined ? <Spinner label="Loading similar past cases" /> : null}
      {items && items.length === 0 ? (
        <EmptyState
          header="No similar past cases yet"
          description="Once a disruption like this one is decided in this plant, what was chosen, why, and how its actions went are shown here."
        />
      ) : null}
      {items && items.length > 0 ? (
        <DynamicTable
          label="Similar past cases"
          head={tableHead([
              { key: 'disruption', content: 'Disruption' },
              { key: 'chosen', content: 'Chosen option' },
              { key: 'figures', content: 'Figures then' },
              { key: 'reason', content: 'Reason' },
              { key: 'actions', content: 'Actions' },
            ])}
          rows={items.map((s) => ({
            key: s.disruptionId,
            cells: [
              {
                key: 'disruption',
                content: (
                  <Stack space="space.050">
                    <Text weight="medium">{s.title}</Text>
                    {/* Stacked, not inline: in a narrow column an inline lozenge is cut to "Closest ...". */}
                    <Box>
                      <Lozenge appearance={s.score === 3 ? 'success' : s.score === 2 ? 'information' : 'neutral'}>{SCORE_WORDS[s.score]}</Lozenge>
                    </Box>
                    <Text size="small">{s.match}</Text>
                    {s.jiraIssueKey ? <Link href={`/browse/${s.jiraIssueKey}`}>{s.jiraIssueKey}</Link> : null}
                  </Stack>
                ),
              },
              {
                key: 'chosen',
                content: (
                  <Stack space="space.050">
                    <Text>{s.decision.scenarioName}</Text>
                    <Text size="small">{`${s.decision.status === 'MODIFIED' ? 'Chosen over the recommendation' : 'Approved'}, ${formatPlantTime(s.decision.decidedAt, timeZone)}`}</Text>
                    {s.decision.page ? (
                      <Link href={s.decision.page.href} openNewTab>
                        Decision record
                      </Link>
                    ) : null}
                  </Stack>
                ),
              },
              {
                key: 'figures',
                content: (
                  <Stack space="space.050">
                    {s.kpis
                      .filter((k) => SIMILAR_KPIS.includes(k.name))
                      .map((k) => (
                        <Text key={k.name} size="small">{`${kpiLabel(k.name)}: ${formatKpi(k.value, k.unit)}`}</Text>
                      ))}
                  </Stack>
                ),
              },
              { key: 'reason', content: s.decision.rationale ?? 'No reason given (the recommendation was approved).' },
              {
                key: 'actions',
                content:
                  s.decision.actions.length === 0 ? (
                    'No Jira work items'
                  ) : (
                    <Stack space="space.050">
                      {s.decision.actions.map((a) => (
                        <Inline key={a.actionId} space="space.050" alignBlock="center">
                          <StatusLozenge status={actionStatus(a.status)} />
                          {a.jiraIssueKey ? <Link href={`/browse/${a.jiraIssueKey}`}>{a.jiraIssueKey}</Link> : <Text size="small">Not created</Text>}
                        </Inline>
                      ))}
                      {s.openActions > 0 ? <Text size="small">{`${s.openActions} still open, so the outcome isn't known yet.`}</Text> : null}
                    </Stack>
                  ),
              },
            ],
          }))}
        />
      ) : null}
    </Stack>
  );
};

/**
 * Related work: the diagram (Phase 4.1), then the list, which is also the diagram's text alternative and
 * what shows if the diagram can't load. A box that leads inside this disruption calls onInside.
 */
export const RelatedWorkSection = ({ disruptionId, onInside }: { disruptionId: string; onInside: (target: InsideTarget) => void }) => {
  const [related, setRelated] = useState<RelatedWorkView>();
  const [error, setError] = useState<string>();
  const work = related?.work;

  useEffect(() => {
    let cancelled = false;
    invoke('getRelatedWork', { disruptionId }).then(
      (result) => {
        if (!cancelled) setRelated(result);
      },
      (e: unknown) => {
        if (!cancelled) setError(failed('load the related work', e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [disruptionId]);

  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Heading as="h2" size="small">
          Related work
        </Heading>
        {work ? <Lozenge appearance={work.source === 'GRAPH' ? 'information' : 'neutral'}>{work.source === 'GRAPH' ? 'From Teamwork Graph' : "Qorren's own links"}</Lozenge> : null}
      </Inline>
      {error ? <Text>{error}</Text> : null}
      {!error && work === undefined ? <Spinner label="Looking up related work" /> : null}
      {work?.message ? (
        <SectionMessage appearance="information">
          <Text>{work.message}</Text>
        </SectionMessage>
      ) : null}
      {related && related.graph.nodes.length > 0 ? <RelatedGraphFrame graph={related.graph} onInside={onInside} /> : null}
      {work && work.items.length > 0 ? (
        <DynamicTable
          label="Related work"
          head={tableHead([
              { key: 'kind', content: 'Type' },
              { key: 'item', content: 'Work item or page' },
              { key: 'via', content: 'Found through' },
            ])}
          rows={work.items.map((i) => ({
            key: `${i.kind}:${i.id}`,
            cells: [
              { key: 'kind', content: i.kind === 'ISSUE' ? 'Jira work item' : 'Confluence page' },
              {
                key: 'item',
                content: i.href ? (
                  <Link href={i.href} openNewTab={i.kind === 'PAGE'}>
                    {i.kind === 'ISSUE' ? `${i.id}${i.title ? `: ${i.title}` : ''}` : i.title ?? `Page ${i.id}`}
                  </Link>
                ) : (
                  <Text>{i.title ?? i.id}</Text>
                ),
              },
              { key: 'via', content: i.via },
            ],
          }))}
        />
      ) : null}
    </Stack>
  );
};

/**
 * How the planner names this disruption in Rovo chat so the agent finds it: its Jira issue key, or else
 * the plant code its first effect starts with (the purchase order line, machine, item or order), which
 * the agent's actions also accept. Null when neither is there.
 */
export function rovoReference(jiraIssueKey: string | null, effects: string[]): string | null {
  if (jiraIssueKey) return jiraIssueKey;
  const code = effects[0]?.trim().split(/\s+/)[0] ?? '';
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(code) && /\d/.test(code) ? code : null;
}

/**
 * Opens Rovo chat with the Qorren planner selected and an empty message box, so the planner types their
 * own question; nothing is sent for them. (`rovo.open` sends any `prompt` it is given straight away and
 * has no way to only fill the box in.) A flag then says how to name this disruption in the question,
 * since the chat doesn't know which Qorren page it was opened from. Hidden where Rovo is off.
 */
export const AskRovo = ({ jiraIssueKey, effects }: { jiraIssueKey: string | null; effects: string[] }) => {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    // Rovo must be activated on the site; anything else hides the button.
    Promise.resolve()
      .then(() => rovo.isEnabled())
      .then(
        (on) => {
          if (!cancelled) setEnabled(on === true);
        },
        () => {
          if (!cancelled) setEnabled(false);
        },
      );
    return () => {
      cancelled = true;
    };
  }, []);
  if (!enabled) return null;
  const reference = rovoReference(jiraIssueKey, effects);
  const open = () =>
    rovo.open({ type: 'forge', agentKey: AGENT.key, agentName: AGENT.name }).then(
      () =>
        flag(
          'info',
          'Qorren planner is open in Rovo',
          reference ? `Type your question in the chat and mention ${reference} so it looks at this disruption.` : 'Type your question in the chat and say which disruption you mean.',
        ),
      (e: unknown) => {
        console.error('Could not open Rovo', e);
        flag('error', 'Rovo chat could not be opened', 'Open Rovo from the top bar and choose Qorren planner.');
      },
    );
  return (
    <Tooltip content="Opens Rovo chat with the Qorren planner. Nothing is sent until you type a question.">
      <Button appearance="primary" onClick={open}>
        Ask Rovo
      </Button>
    </Tooltip>
  );
};
