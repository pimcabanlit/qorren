// The Overview, Qorren's home in Jira's sidebar: what needs the planner now. Five figures (open
// disruptions, waiting for a decision, orders at risk, open follow-up actions, data quality), then the
// disruptions waiting for a decision, the follow-up actions still open in Jira and the latest decisions.
// Each list is short and links to the page with the rest.

import React, { useEffect, useState } from 'react';
import { Button, DynamicTable, EmptyState, Link, SectionMessage, Spinner, Stack, Text, User } from '@forge/react';
import type { HomeView } from '../../shared/planning';
import { formatPlantTime } from '../../shared/format';
import { failed, invoke } from '../invoke';
import { useDisruptionList, useRecordDialog } from './disruptions/Disruptions';
import { TYPE_CARDS } from './disruptions/RecordDisruption';
import { PageHeader, PageSection, RouteLink, StatTile, Tiles } from './page';
import { actionStatus, disruptionStatus, StatusLozenge, type Status } from './status';
import { End, tableHead } from './table-head';

/** Rows in the "Needs a decision" list; the Disruptions page has the rest. */
export const WAITING_SHOWN = 5;

const DECISION_STATUS: Record<HomeView['recentDecisions'][number]['status'], Status> = {
  APPROVED: { text: 'Approved', appearance: 'success' },
  MODIFIED: { text: 'Approved, not the recommendation', appearance: 'success' },
  REJECTED: { text: 'Rejected', appearance: 'danger' },
};

/** Reads the overview's own lists once: open actions, recent decisions and data quality. */
function useHome(): { home?: HomeView; error?: string } {
  const [home, setHome] = useState<HomeView>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    invoke('getHome').then(
      (result) => {
        if (!cancelled) setHome(result);
      },
      (e: unknown) => {
        if (!cancelled) setError(failed('load the overview', e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return { home, error };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const OverviewPage = () => {
  const { list, loadError } = useDisruptionList();
  const { home, error: homeError } = useHome();
  const { openDialog, dialog } = useRecordDialog(null, undefined, list?.plants);
  // One plant: its time zone, as on the Disruptions page. Several: UTC, so a time never reads in another plant's zone.
  const plants = list?.plants ?? [];
  const zone = plants.length === 1 ? plants[0].timezone : undefined;

  const description =
    plants.length === 1
      ? `${plants[0].name}. Times are in the plant's time zone, ${plants[0].timezone}.`
      : plants.length > 1
        ? `${plants.length} plants. Times are in UTC.`
        : 'What needs your attention across the plant.';

  const header = (
    <PageHeader
      breadcrumbs={[{ text: 'Qorren', route: { page: 'overview' } }]}
      title="Overview"
      description={description}
      actions={
        list && list.plants.length > 0 ? (
          <Button appearance="primary" onClick={openDialog}>
            Record disruption
          </Button>
        ) : null
      }
    />
  );

  const error = loadError ?? homeError;
  let body: React.ReactNode;
  if (error) {
    body = (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{error}</Text>
      </SectionMessage>
    );
  } else if (!list || !home) {
    body = <Spinner size="large" label="Loading the overview" />;
  } else if (list.plants.length === 0) {
    body = <EmptyState header="No plant data yet" description="A Jira admin loads the sample plant or imports CSV files from Jira settings > Apps > Qorren admin." />;
  } else {
    const open = list.disruptions.filter((d) => !d.approved);
    const computing = open.filter((d) => d.state === 'COMPUTING').length;
    const waiting = list.disruptions.filter((d) => disruptionStatus(d).text === 'Needs decision');
    const { errors, warnings, lastImport } = home.dataQuality;

    body = (
      <Stack space="space.400">
        <Tiles>
          <StatTile label="Open disruptions" value={String(open.length)} hint={computing > 0 ? `${computing} still computing` : 'Recorded, none approved yet'} />
          <StatTile label="Waiting for a decision" value={String(waiting.length)} hint="Options ready to review" tone={waiting.length > 0 ? 'warning' : 'neutral'} />
          <StatTile label="Orders at risk" value={String(list.ordersAtRisk)} hint="Late in the original plan, not yet decided" />
          <StatTile label="Open follow-up actions" value={String(home.openActionCount)} hint="Jira work items not done yet" />
          <StatTile
            label="Data quality"
            value={plural(errors, 'rejected row')}
            hint={`${plural(warnings, 'warning')}${lastImport ? ` · last import ${formatPlantTime(lastImport, zone)}` : ''}`}
            tone={errors > 0 ? 'warning' : 'neutral'}
          />
        </Tiles>

        <PageSection title="Needs a decision" action={<RouteLink route={{ page: 'disruptions' }}>View all disruptions</RouteLink>}>
          {waiting.length === 0 ? (
            <Text color="color.text.subtle">Nothing is waiting for a decision. When a disruption&apos;s options are ready, it is listed here.</Text>
          ) : (
            <DynamicTable
              label="Disruptions waiting for a decision"
              head={tableHead([
                { key: 'what', content: 'Disruption' },
                { key: 'type', content: 'Type' },
                { key: 'affected', content: <End>Affected orders</End> },
                { key: 'option', content: 'Recommended option' },
                { key: 'when', content: 'Recorded' },
              ])}
              rows={waiting.slice(0, WAITING_SHOWN).map((d) => ({
                key: d.disruptionId,
                cells: [
                  { key: 'what', content: <RouteLink route={{ page: 'disruption', disruptionId: d.disruptionId }}>{d.title}</RouteLink> },
                  { key: 'type', content: TYPE_CARDS[d.type].name },
                  { key: 'affected', content: <End>{d.affectedOrders === null ? '–' : String(d.affectedOrders)}</End> },
                  { key: 'option', content: d.recommended ?? '–' },
                  { key: 'when', content: formatPlantTime(d.createdAt, zone) },
                ],
              }))}
            />
          )}
          {waiting.length > WAITING_SHOWN ? <Text size="small" color="color.text.subtlest">{`Showing ${WAITING_SHOWN} of ${waiting.length}, newest first.`}</Text> : null}
        </PageSection>

        <PageSection title="Open follow-up actions">
          {home.openActions.length === 0 ? (
            <Text color="color.text.subtle">No follow-up actions are open. Approving an option drafts them, and they are created in Jira when you confirm.</Text>
          ) : (
            <DynamicTable
              label="Open follow-up actions"
              head={tableHead([
                { key: 'key', content: 'Work item' },
                { key: 'summary', content: 'Summary' },
                { key: 'disruption', content: 'Disruption' },
                { key: 'due', content: 'Due' },
                { key: 'status', content: 'Status' },
              ])}
              rows={home.openActions.map((a) => ({
                key: a.actionId,
                cells: [
                  { key: 'key', content: a.jiraIssueKey ? <Link href={`/browse/${a.jiraIssueKey}`}>{a.jiraIssueKey}</Link> : 'Not created' },
                  { key: 'summary', content: a.summary },
                  { key: 'disruption', content: <RouteLink route={{ page: 'disruption', disruptionId: a.disruptionId }}>{a.disruptionTitle}</RouteLink> },
                  { key: 'due', content: a.dueDate ?? '–' },
                  { key: 'status', content: <StatusLozenge status={actionStatus(a.status)} /> },
                ],
              }))}
            />
          )}
          {home.openActionCount > home.openActions.length ? (
            <Text size="small" color="color.text.subtlest">{`Showing the ${home.openActions.length} due first, of ${home.openActionCount} open.`}</Text>
          ) : null}
        </PageSection>

        <PageSection title="Recent decisions">
          {home.recentDecisions.length === 0 ? (
            <Text color="color.text.subtle">No decisions yet. Approved and rejected options are listed here, newest first.</Text>
          ) : (
            <DynamicTable
              label="Recent decisions"
              head={tableHead([
                { key: 'disruption', content: 'Disruption' },
                { key: 'option', content: 'Option' },
                { key: 'outcome', content: 'Outcome' },
                { key: 'who', content: 'Decided by' },
                { key: 'when', content: 'When' },
              ])}
              rows={home.recentDecisions.map((d) => ({
                key: d.decisionId,
                cells: [
                  { key: 'disruption', content: <RouteLink route={{ page: 'disruption', disruptionId: d.disruptionId }}>{d.disruptionTitle}</RouteLink> },
                  { key: 'option', content: d.scenarioName },
                  { key: 'outcome', content: <StatusLozenge status={DECISION_STATUS[d.status]} /> },
                  { key: 'who', content: <User accountId={d.decidedBy} /> },
                  { key: 'when', content: formatPlantTime(d.decidedAt, zone) },
                ],
              }))}
            />
          )}
        </PageSection>
      </Stack>
    );
  }

  return (
    <Stack space="space.300">
      {header}
      {body}
      {dialog}
    </Stack>
  );
};
