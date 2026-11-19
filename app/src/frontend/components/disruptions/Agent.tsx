// What the Qorren planner agent did on a disruption (Phase 4, task 8): its latest saved summary, with
// every number checked against what Qorren's actions returned and the ones that are not marked, and
// the steps it took, one per action call. Shown on the disruption screen and the Jira issue panel.
// The summary is the agent's text: untrusted, shown as plain text, never as markup. Under it, on
// request, where each of its numbers came from: the step that returned it and, for a figure, which one.

import React, { useEffect, useState } from 'react';
import { Button, DynamicTable, Heading, Inline, Lozenge, SectionMessage, Spinner, Stack, Text, User } from '@forge/react';
import { figureLabel, formatKpi, formatPlantTime } from '../../../shared/format';
import { AGENT_ACTION_LABELS, type AgentActivity, type AgentNumberSource, type AgentStepView, type AgentSummaryView } from '../../../shared/planning';
import { failed, invoke } from '../../invoke';
import { Card } from '../page';
import { tableHead } from '../table-head';

const STATUS = {
  OK: { label: 'Answered', appearance: 'success' },
  REJECTED: { label: 'Refused', appearance: 'warning' },
  ERROR: { label: 'Failed', appearance: 'danger' },
} as const;

type Segment = AgentSummaryView['segments'][number];

/** The summary's segments, split into its lines, so each line is its own paragraph. */
export function summaryLines(segments: Segment[]): Segment[][] {
  const lines: Segment[][] = [[]];
  for (const s of segments) {
    const parts = s.text.split('\n');
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part !== '') lines[lines.length - 1].push(s.unchecked ? { text: part, unchecked: true } : { text: part });
    });
  }
  return lines.filter((l) => l.length > 0);
}

type Source = NonNullable<AgentNumberSource['source']>;

/** How a step returned a number, in words, for the "As" column. */
export function sourceText(source: Source): string {
  if (source.via === 'FIGURE' && source.figure) {
    const f = source.figure;
    const where = [f.table, f.runId ? `run ${f.runId.slice(0, 8)}…` : null].filter((x): x is string => !!x).join(', ');
    return `${figureLabel(f.name)}: ${formatKpi(f.value, f.unit)}${f.about ? ` · ${f.about}` : ''}${where ? ` (${where})` : ''}`;
  }
  if (source.via === 'SUMMARY') return "In the step's one-line answer";
  if (source.via === 'ANSWER') return "In the step's full answer to the agent";
  return 'In what the agent asked the step with';
}

const Sources = ({ summary, timeZone }: { summary: AgentSummaryView; timeZone: string }) => (
  <Stack space="space.100">
    <Text>
      {
        'Each number in the summary, in order, with the step that returned it to the agent. A number is matched by its value; when it could be more than one figure, the one shown is the closest by the words around it, so check it against the step.'
      }
    </Text>
    <DynamicTable
      label="Where each number came from"
      head={tableHead([
          { key: 'number', content: 'In the summary' },
          { key: 'step', content: 'Returned by' },
          { key: 'as', content: 'As' },
        ])}
      rows={summary.sources.map((n, i) => ({
        key: String(i),
        cells: [
          {
            key: 'number',
            content: (
              <Text>
                {n.before}
                <Text as="strong">{n.number}</Text>
                {n.after}
              </Text>
            ),
          },
          {
            key: 'step',
            content: n.source ? (
              `${AGENT_ACTION_LABELS[n.source.actionKey] ?? n.source.actionKey}, ${formatPlantTime(n.source.createdAt, timeZone)}`
            ) : (
              <Text color="color.text.danger">No action returned it</Text>
            ),
          },
          { key: 'as', content: n.source ? sourceText(n.source) : '' },
        ],
      }))}
    />
    {summary.sourcesLeftOut > 0 ? <Text>{`${summary.sourcesLeftOut} more number${summary.sourcesLeftOut === 1 ? '' : 's'} not listed.`}</Text> : null}
  </Stack>
);

const Summary = ({ summary, timeZone }: { summary: AgentSummaryView; timeZone: string }) => {
  const [showSources, setShowSources] = useState(false);
  const total = summary.checked + summary.unchecked.length;
  return (
    <Stack space="space.100">
      <Inline space="space.050" alignBlock="center">
        <Text>Saved by</Text>
        <User accountId={summary.savedBy} />
        <Text>{`on ${formatPlantTime(summary.savedAt, timeZone)}.`}</Text>
      </Inline>
      {summary.unchecked.length === 0 ? (
        <SectionMessage appearance="success" title={total === 0 ? 'No numbers to check' : `Every number checked (${total})`}>
          <Text>
            {total === 0
              ? 'This summary states no figures.'
              : `All ${total} numbers in this summary match what Qorren's actions returned to the agent.`}
          </Text>
        </SectionMessage>
      ) : (
        <SectionMessage appearance="warning" title={`${summary.unchecked.length} number${summary.unchecked.length === 1 ? '' : 's'} not checked`}>
          <Text>
            {`${summary.unchecked.join(', ')} ${summary.unchecked.length === 1 ? 'is' : 'are'} not among what Qorren's actions returned, so ${summary.unchecked.length === 1 ? "it's" : "they're"} marked below. ${summary.checked} other number${summary.checked === 1 ? '' : 's'} checked.`}
          </Text>
        </SectionMessage>
      )}
      <Stack space="space.050">
        {summaryLines(summary.segments).map((line, i) => (
          <Text key={i}>
            {line.map((s, j) =>
              s.unchecked ? (
                <Text key={j} as="strong" color="color.text.danger">
                  {`${s.text} (not checked)`}
                </Text>
              ) : (
                s.text
              ),
            )}
          </Text>
        ))}
      </Stack>
      {summary.sources.length > 0 ? (
        <Inline>
          <Button onClick={() => setShowSources(!showSources)}>{showSources ? 'Hide where each number came from' : `Where each number came from (${total})`}</Button>
        </Inline>
      ) : null}
      {showSources ? <Sources summary={summary} timeZone={timeZone} /> : null}
    </Stack>
  );
};

const Steps = ({ steps, timeZone }: { steps: AgentStepView[]; timeZone: string }) => (
  <DynamicTable
    label="The agent's steps"
    rowsPerPage={10}
    head={tableHead([
        { key: 'when', content: 'When' },
        { key: 'step', content: 'Step' },
        { key: 'input', content: 'Asked with' },
        { key: 'result', content: 'Qorren answered' },
        { key: 'status', content: 'Status' },
        { key: 'who', content: 'For' },
      ])}
    rows={steps.map((s) => ({
      key: s.stepId,
      cells: [
        { key: 'when', content: formatPlantTime(s.createdAt, timeZone) },
        { key: 'step', content: AGENT_ACTION_LABELS[s.actionKey] ?? s.actionKey },
        { key: 'input', content: s.input ?? '' },
        { key: 'result', content: s.result },
        { key: 'status', content: <Lozenge appearance={STATUS[s.status].appearance}>{STATUS[s.status].label}</Lozenge> },
        { key: 'who', content: <User accountId={s.accountId} /> },
      ],
    }))}
  />
);

/** The agent's summary and steps, from data already loaded (the issue panel's). */
export const AgentActivityView = ({ activity, timeZone }: { activity: AgentActivity; timeZone: string }) => {
  if (!activity.summary && activity.steps.length === 0) {
    return <Text>The Qorren planner agent has not worked on this disruption yet.</Text>;
  }
  return (
    <Stack space="space.200">
      {/* Purple is kept for Rovo's work, so the agent's words never look like the engine's figures. */}
      <Card tone="discovery" testId="qorren-agent-summary">
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance="discovery">Rovo agent</Lozenge>
            <Heading as="h4" size="xsmall">
              Its summary
            </Heading>
          </Inline>
          {activity.summary ? <Summary summary={activity.summary} timeZone={timeZone} /> : <Text>The agent has not saved a summary yet.</Text>}
        </Stack>
      </Card>
      {activity.steps.length > 0 ? (
        <Stack space="space.100">
          <Heading as="h4" size="xsmall">
            {`Its steps (latest ${activity.steps.length})`}
          </Heading>
          <Text>{"Each row is one call the agent made to a Qorren action. The agent's reasoning and chat stay in Rovo."}</Text>
          <Steps steps={activity.steps} timeZone={timeZone} />
        </Stack>
      ) : null}
    </Stack>
  );
};

/** The disruption screen's section: loads the activity, then shows it. */
export const AgentActivitySection = ({ disruptionId, timeZone }: { disruptionId: string; timeZone: string }) => {
  const [activity, setActivity] = useState<AgentActivity>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    invoke('getAgentActivity', { disruptionId }).then(
      (result) => {
        if (!cancelled) setActivity(result);
      },
      (e: unknown) => {
        if (!cancelled) setError(failed("load the agent's work", e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [disruptionId]);

  return (
    <Stack space="space.100">
      <Heading as="h2" size="small">
        The agent&apos;s work
      </Heading>
      {error ? <Text>{error}</Text> : null}
      {!error && activity === undefined ? <Spinner label="Loading the agent's work" /> : null}
      {activity ? <AgentActivityView activity={activity} timeZone={timeZone} /> : null}
    </Stack>
  );
};
