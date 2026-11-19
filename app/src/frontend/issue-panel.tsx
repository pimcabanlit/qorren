// The Qorren panel on a Jira work item (Phase 4, task 3). Jira's issue panels are narrow, so it is
// compact: which disruption the work item tracks (or which follow-up action it is) with "Open in Qorren",
// the decision, three figures of the chosen (or recommended) option against the original plan, the first
// few affected orders, the follow-up actions, and the Rovo agent's checked summary in its purple card.
// On any other work item, an empty state. The resolver reads the work item from the panel's own context.

import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Button, EmptyState, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, User, xcss } from '@forge/react';
import { makeInvoke, router } from '@forge/bridge';
import type { IssuePanelData } from '../shared/integrations';
import { DISRUPTION_TYPE_LABELS, type KpiValue } from '../shared/planning';
import { formatKpi, formatPlantTime, kpiLabel } from '../shared/format';
import type { IssuePanelResolvers } from '../shared/setup';
import { AgentActivityView } from './components/disruptions/Agent';
import { Card, StatTile, Tiles } from './components/page';
import { actionStatus, StatusLozenge, words, type Status } from './components/status';
import { routePath } from './routing';

const invoke = makeInvoke<IssuePanelResolvers>();

/** The figures a planner compares first; the rest are one click away in Qorren. */
export const PANEL_KPIS = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY'];

const DECISION_WORDS = { APPROVED: 'Approved', MODIFIED: 'Approved instead of the recommendation', REJECTED: 'Recommendation rejected' } as const;

type Linked = Extract<IssuePanelData, { state: 'LINKED' }>;

/** The disruption's status as the panel shows it: approved, waiting for a decision, or as recorded. */
export function panelStatus(data: Linked): Status {
  if (data.decision && data.decision.status !== 'REJECTED') return { text: 'Approved', appearance: 'success' };
  if (data.scenario?.recommended) return { text: 'Needs decision', appearance: 'warning' };
  return { text: words(data.disruption.status), appearance: 'neutral' };
}

const figure = (kpis: KpiValue[], name: string) => {
  const k = kpis.find((x) => x.name === name);
  return k ? formatKpi(k.value, k.unit) : '–';
};

const openInQorren = (disruptionId: string) => {
  router
    .navigate({ target: 'module', moduleKey: 'qorren-global-page', path: routePath({ page: 'disruption', disruptionId }) })
    .catch((error: unknown) => console.error('Could not open Qorren', error));
};

const row = xcss({ paddingBlock: 'space.050' });

export const Panel = () => {
  const [data, setData] = useState<IssuePanelData>();
  const [loadError, setLoadError] = useState<string>();

  useEffect(() => {
    invoke('getIssuePanel')
      .then(setData)
      .catch((error: unknown) => {
        console.error('Could not load the Qorren panel', error);
        setLoadError('Qorren could not load its details for this work item. Reload the page to try again.');
      });
  }, []);

  if (loadError) {
    return (
      <SectionMessage appearance="error">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  }
  if (!data) return <Spinner label="Loading Qorren" />;
  if (data.state === 'SETTING_UP') return <EmptyState width="narrow" header="Qorren is setting up" description="Its tables are still being created on this site. Open this panel again in a minute." />;
  if (data.state === 'NOT_LINKED') {
    return (
      <EmptyState
        width="narrow"
        header="Not linked to Qorren"
        description="This work item doesn't track a Qorren disruption or follow-up action. Qorren links the work items it creates when a planner confirms a decision's actions."
      />
    );
  }

  const zone = data.timezone;
  const { disruption, decision, scenario, action } = data;
  const actions = data.role === 'DISRUPTION' ? (decision?.actions ?? []) : [];
  const more = data.affectedTotal - data.affectedOrders.length;

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="start" spread="space-between">
        <Stack space="space.050">
          <Text size="small" weight="medium" color="color.text.subtle">
            {data.role === 'ACTION' ? 'Follow-up action of the disruption' : 'Tracks the disruption'}
          </Text>
          <Heading as="h3" size="small">
            {disruption.title}
          </Heading>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <StatusLozenge status={panelStatus(data)} />
            <Text size="small" color="color.text.subtle">
              {`${DISRUPTION_TYPE_LABELS[disruption.type]} · recorded ${formatPlantTime(disruption.createdAt, zone)}`}
            </Text>
            {data.role === 'ACTION' && disruption.issueKey ? <Link href={`/browse/${disruption.issueKey}`}>{disruption.issueKey}</Link> : null}
          </Inline>
        </Stack>
        <Button appearance="primary" onClick={() => openInQorren(disruption.disruptionId)}>
          Open in Qorren
        </Button>
      </Inline>

      {action ? (
        <Stack space="space.050">
          <Text size="small" weight="medium" color="color.text.subtle">
            This action
          </Text>
          <Text>{action.description || action.summary}</Text>
        </Stack>
      ) : null}

      {decision ? (
        <Card tone={decision.status === 'REJECTED' ? 'warning' : 'success'}>
          <Stack space="space.050">
            <Text weight="bold">{`${DECISION_WORDS[decision.status]}: ${decision.scenarioName}`}</Text>
            <Inline space="space.050" alignBlock="center" shouldWrap>
              <Text size="small">By</Text>
              <User accountId={decision.decidedBy} />
              <Text size="small">{`on ${formatPlantTime(decision.decidedAt, zone)}.`}</Text>
            </Inline>
            {decision.rationale ? <Text size="small">{`Reason: ${decision.rationale}`}</Text> : null}
          </Stack>
        </Card>
      ) : (
        <Text color="color.text.subtle">No decision yet. The planner reviews and approves an option in Qorren.</Text>
      )}

      {scenario ? (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading as="h4" size="xsmall">
              {scenario.name}
            </Heading>
            {scenario.recommended ? <Lozenge appearance="success">Recommended</Lozenge> : null}
          </Inline>
          {scenario.recommended && data.recommendation ? <Text size="small">{data.recommendation}</Text> : null}
          <Tiles>
            {PANEL_KPIS.map((k) => (
              <StatTile key={k} label={kpiLabel(k)} value={figure(scenario.kpis, k)} hint={scenario.originalKpis.length > 0 ? `Original plan: ${figure(scenario.originalKpis, k)}` : undefined} />
            ))}
          </Tiles>
        </Stack>
      ) : null}

      <Stack space="space.050">
        <Heading as="h4" size="xsmall">
          {`Affected orders (${data.affectedTotal})`}
        </Heading>
        {data.affectedOrders.length === 0 ? (
          <Text color="color.text.subtle">None in the original plan.</Text>
        ) : (
          <Stack space="space.0">
            {data.affectedOrders.map((o) => (
              <Box key={o.orderNumber} xcss={row}>
                <Stack space="space.025">
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Text weight="bold">{o.orderNumber}</Text>
                    <Text size="small" color="color.text.subtle">{`${o.itemCode} · due ${formatPlantTime(o.due, zone)}`}</Text>
                  </Inline>
                  <Text size="small">{o.problem}</Text>
                </Stack>
              </Box>
            ))}
            {more > 0 ? <Text size="small" color="color.text.subtlest">{`and ${more} more in Qorren`}</Text> : null}
          </Stack>
        )}
      </Stack>

      {actions.length > 0 ? (
        <Stack space="space.050">
          <Heading as="h4" size="xsmall">
            Follow-up actions
          </Heading>
          {actions.map((a) => (
            <Inline key={a.actionId} space="space.100" alignBlock="center" shouldWrap>
              <StatusLozenge status={actionStatus(a.status)} />
              {a.jiraIssueKey ? <Link href={`/browse/${a.jiraIssueKey}`}>{a.jiraIssueKey}</Link> : <Text size="small">Not created</Text>}
              <Text size="small">{a.summary}</Text>
            </Inline>
          ))}
        </Stack>
      ) : null}

      <Stack space="space.100">
        <Heading as="h4" size="xsmall">
          The Qorren planner agent
        </Heading>
        <AgentActivityView activity={data.agent} timeZone={zone} />
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
