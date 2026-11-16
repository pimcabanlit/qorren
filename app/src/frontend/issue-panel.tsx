// The Qorren panel on a Jira issue (Phase 4, task 3). On a disruption's or an action's issue it shows
// the disruption, the decision, the chosen (or recommended) option's figures and the affected orders;
// on any other issue, an empty state. The resolver reads the issue from the panel's own context.

import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, DynamicTable, EmptyState, Heading, Inline, Lozenge, SectionMessage, Spinner, Stack, Text, User } from '@forge/react';
import { makeInvoke, router } from '@forge/bridge';
import type { IssuePanelData } from '../shared/integrations';
import { DISRUPTION_TYPE_LABELS } from '../shared/planning';
import { formatKpi, formatPlantTime, kpiLabel } from '../shared/format';
import type { IssuePanelResolvers } from '../shared/setup';
import { AgentActivityView } from './components/disruptions/Agent';
import { ActionsTable } from './components/disruptions/Decision';
import { tableHead } from './components/table-head';

const invoke = makeInvoke<IssuePanelResolvers>();
const KPIS_SHOWN = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY', 'OPS_MOVED', 'ON_TIME_RATE'];
const DECISION_WORDS = { APPROVED: 'Approved', MODIFIED: 'Approved instead of the recommendation', REJECTED: 'Recommendation rejected' } as const;

const openQorren = () => {
  void router.navigate({ target: 'module', moduleKey: 'qorren-global-page' }).catch((error: unknown) => console.error('Could not open Qorren', error));
};

export const Panel = () => {
  const [data, setData] = useState<IssuePanelData>();
  const [loadError, setLoadError] = useState<string>();

  useEffect(() => {
    invoke('getIssuePanel')
      .then(setData)
      .catch((error: unknown) => {
        console.error('Could not load the Qorren panel', error);
        setLoadError('Qorren could not load its details for this issue. Reload the page to try again.');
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
    return <EmptyState width="narrow" header="Not linked to Qorren" description="This issue doesn't track a Qorren disruption or action. Qorren links the issues it creates when a planner confirms a decision's actions." />;
  }

  const zone = data.timezone;
  const kpis = new Map((data.scenario?.kpis ?? []).map((k) => [k.name, k]));
  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Text size="small" weight="semibold" color="color.text.subtle">
          What happened
        </Text>
        <Inline space="space.100" alignBlock="center">
          <Heading as="h3" size="small">
            {data.disruption.title}
          </Heading>
          <Lozenge>{data.disruption.status.toLowerCase()}</Lozenge>
        </Inline>
        <Text>{`${DISRUPTION_TYPE_LABELS[data.disruption.type]}, recorded ${formatPlantTime(data.disruption.createdAt, zone)}.${data.role === 'ACTION' && data.disruption.issueKey ? ` Tracked in ${data.disruption.issueKey}.` : ''}`}</Text>
      </Stack>

      {data.action ? (
        <Stack space="space.050">
          <Heading as="h4" size="xsmall">
            This action
          </Heading>
          <Text>{data.action.description}</Text>
        </Stack>
      ) : null}

      {data.decision ? (
        <SectionMessage appearance={data.decision.status === 'REJECTED' ? 'warning' : 'success'} title={`${DECISION_WORDS[data.decision.status]}: ${data.decision.scenarioName}`}>
          <Stack space="space.050">
            <Inline space="space.050" alignBlock="center">
              <Text>By</Text>
              <User accountId={data.decision.decidedBy} />
              <Text>{`on ${formatPlantTime(data.decision.decidedAt, zone)}.`}</Text>
            </Inline>
            {data.decision.rationale ? <Text>{`Reason: ${data.decision.rationale}`}</Text> : null}
          </Stack>
        </SectionMessage>
      ) : (
        <Text>No decision yet.</Text>
      )}

      {data.scenario ? (
        <Stack space="space.050">
          <Heading as="h4" size="xsmall">
            {data.scenario.recommended ? `Recommended option: ${data.scenario.name}` : data.scenario.name}
          </Heading>
          {data.scenario.recommended && data.recommendation ? <Text>{data.recommendation}</Text> : null}
          <DynamicTable
            label="Figures"
            head={tableHead(KPIS_SHOWN.map((k) => ({ key: k, content: kpiLabel(k) })))}
            rows={[{ key: 'kpis', cells: KPIS_SHOWN.map((k) => ({ key: k, content: kpis.get(k) ? formatKpi(kpis.get(k)!.value, kpis.get(k)!.unit) : '' })) }]}
          />
        </Stack>
      ) : null}

      <Stack space="space.050">
        <Heading as="h4" size="xsmall">
          Affected orders
        </Heading>
        {data.affectedOrders.length === 0 ? (
          <Text>None in the original plan.</Text>
        ) : (
          <DynamicTable
            label="Affected orders"
            rowsPerPage={10}
            head={tableHead([{ key: 'order', content: 'Order' }, { key: 'item', content: 'Item' }, { key: 'due', content: 'Due' }, { key: 'problem', content: 'What breaks' }])}
            rows={data.affectedOrders.map((o) => ({
              key: o.orderNumber,
              cells: [
                { key: 'order', content: o.orderNumber },
                { key: 'item', content: o.itemCode },
                { key: 'due', content: formatPlantTime(o.due, zone) },
                { key: 'problem', content: o.problem },
              ],
            }))}
          />
        )}
      </Stack>

      {data.role === 'DISRUPTION' && data.decision && data.decision.actions.length > 0 ? (
        <Stack space="space.050">
          <Heading as="h4" size="xsmall">
            Follow-up actions
          </Heading>
          <ActionsTable actions={data.decision.actions} />
        </Stack>
      ) : null}

      <Stack space="space.100">
        <Heading as="h4" size="xsmall">
          The Qorren planner agent
        </Heading>
        <AgentActivityView activity={data.agent} timeZone={zone} />
      </Stack>

      <Inline>
        <Button onClick={openQorren}>Open Qorren</Button>
      </Inline>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
