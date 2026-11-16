// What surrounds a disruption on its screen (Phase 4): similar past decisions (task 7, scored in code
// on the server), related Jira issues and Confluence pages (task 6, from Teamwork Graph when it can be
// read), and "Ask Rovo", which opens the Qorren planner agent on this disruption. Each section loads on
// its own, so a slow graph never holds up the comparison.

import React, { useEffect, useState } from 'react';
import { Box, Button, DynamicTable, EmptyState, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { rovo } from '@forge/bridge';
import type { RelatedWork, SimilarDecision } from '../../../shared/planning';
import { formatKpi, formatPlantTime, kpiLabel } from '../../../shared/format';
import { failed, invoke } from '../../invoke';
import { ACTION_STATUS } from './Decision';

/** The Qorren planner agent (manifest.yml, rovo:agent). */
export const AGENT = { key: 'qorren-agent', name: 'Qorren planner' } as const;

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
      <Heading as="h3" size="small">
        Similar past decisions
      </Heading>
      {error ? <Text>{error}</Text> : null}
      {!error && items === undefined ? <Spinner label="Loading similar past decisions" /> : null}
      {items && items.length === 0 ? (
        <EmptyState
          header="No similar past decisions yet"
          description="Once a disruption like this one is decided in this plant, what was chosen, why, and how its actions went are shown here."
        />
      ) : null}
      {items && items.length > 0 ? (
        <DynamicTable
          label="Similar past decisions"
          head={{
            cells: [
              { key: 'disruption', content: 'Disruption' },
              { key: 'chosen', content: 'Chosen option' },
              { key: 'figures', content: 'Figures then' },
              { key: 'reason', content: 'Reason' },
              { key: 'actions', content: 'Actions' },
            ],
          }}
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
                      <Lozenge appearance={s.score === 3 ? 'success' : s.score === 2 ? 'inprogress' : 'default'}>{SCORE_WORDS[s.score]}</Lozenge>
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
                    'No Jira actions'
                  ) : (
                    <Stack space="space.050">
                      {s.decision.actions.map((a) => (
                        <Inline key={a.actionId} space="space.050" alignBlock="center">
                          <Lozenge appearance={ACTION_STATUS[a.status]?.appearance ?? 'default'}>{ACTION_STATUS[a.status]?.text ?? a.status}</Lozenge>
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

export const RelatedWorkSection = ({ disruptionId }: { disruptionId: string }) => {
  const [work, setWork] = useState<RelatedWork>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    invoke('getRelatedWork', { disruptionId }).then(
      (result) => {
        if (!cancelled) setWork(result);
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
        <Heading as="h3" size="small">
          Related work
        </Heading>
        {work ? <Lozenge appearance={work.source === 'GRAPH' ? 'new' : 'default'}>{work.source === 'GRAPH' ? 'From Teamwork Graph' : "Qorren's own links"}</Lozenge> : null}
      </Inline>
      {error ? <Text>{error}</Text> : null}
      {!error && work === undefined ? <Spinner label="Looking up related work" /> : null}
      {work?.message ? (
        <SectionMessage appearance="information">
          <Text>{work.message}</Text>
        </SectionMessage>
      ) : null}
      {work && work.items.length > 0 ? (
        <DynamicTable
          label="Related work"
          head={{
            cells: [
              { key: 'kind', content: 'Type' },
              { key: 'item', content: 'Issue or page' },
              { key: 'via', content: 'Found through' },
            ],
          }}
          rows={work.items.map((i) => ({
            key: `${i.kind}:${i.id}`,
            cells: [
              { key: 'kind', content: i.kind === 'ISSUE' ? 'Jira issue' : 'Confluence page' },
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

/** Opens the Qorren planner in the Rovo chat on this disruption; hidden where Rovo is off. */
export const AskRovo = ({ disruptionId, title }: { disruptionId: string; title: string }) => {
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
  const open = () =>
    rovo
      .open({ type: 'forge', agentKey: AGENT.key, agentName: AGENT.name, prompt: `Investigate the disruption "${title}" (Qorren disruption ${disruptionId}): which orders are affected and what are our options?` })
      .catch((e: unknown) => console.error('Could not open Rovo', e));
  return <Button onClick={open}>Ask Rovo</Button>;
};
