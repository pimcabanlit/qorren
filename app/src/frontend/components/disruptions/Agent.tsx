// What the Qorren planner agent did on a disruption (Phase 4, task 8): its latest saved summary, with
// every number checked against what Qorren's actions returned and the ones that are not marked, and
// the steps it took, one per action call. Shown on the disruption screen and the Jira issue panel.
// The summary is the agent's text: untrusted, shown as plain text, never as markup.

import React, { useEffect, useState } from 'react';
import { DynamicTable, Heading, Inline, Lozenge, SectionMessage, Spinner, Stack, Text, User } from '@forge/react';
import { formatPlantTime } from '../../../shared/format';
import { AGENT_ACTION_LABELS, type AgentActivity, type AgentStepView, type AgentSummaryView } from '../../../shared/planning';
import { failed, invoke } from '../../invoke';

const STATUS = {
  OK: { label: 'Answered', appearance: 'success' },
  REJECTED: { label: 'Refused', appearance: 'moved' },
  ERROR: { label: 'Failed', appearance: 'removed' },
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

const Summary = ({ summary, timeZone }: { summary: AgentSummaryView; timeZone: string }) => {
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
    </Stack>
  );
};

const Steps = ({ steps, timeZone }: { steps: AgentStepView[]; timeZone: string }) => (
  <DynamicTable
    label="The agent's steps"
    rowsPerPage={10}
    head={{
      cells: [
        { key: 'when', content: 'When' },
        { key: 'step', content: 'Step' },
        { key: 'input', content: 'Asked with' },
        { key: 'result', content: 'Qorren answered' },
        { key: 'status', content: 'Status' },
        { key: 'who', content: 'For' },
      ],
    }}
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
      <Stack space="space.100">
        <Heading as="h4" size="xsmall">
          Its summary
        </Heading>
        {activity.summary ? <Summary summary={activity.summary} timeZone={timeZone} /> : <Text>The agent has not saved a summary yet.</Text>}
      </Stack>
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
      <Heading as="h3" size="small">
        The agent&apos;s work
      </Heading>
      {error ? <Text>{error}</Text> : null}
      {!error && activity === undefined ? <Spinner label="Loading the agent's work" /> : null}
      {activity ? <AgentActivityView activity={activity} timeZone={timeZone} /> : null}
    </Stack>
  );
};
