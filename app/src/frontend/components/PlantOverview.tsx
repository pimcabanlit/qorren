// The plant overview on the global page: production orders with due dates, priorities and status,
// then the import batches and the data quality issues they found. Times are shown in the plant's time
// zone. Before any plant data is loaded it shows an empty state that says how to load some.

import React from 'react';
import { DynamicTable, EmptyState, Heading, Inline, Lozenge, SectionMessage, Stack, Text } from '@forge/react';
import type { OverviewBatch, OverviewIssue, OverviewOrder, PlantOverview as Overview } from '../../shared/data';
import { formatPlantTime, formatQty, tableLabel } from '../../shared/format';

const ROWS_PER_PAGE = 20;

type LozengeAppearance = 'default' | 'success' | 'removed' | 'inprogress' | 'new' | 'moved';

const ORDER_STATUS: Record<string, LozengeAppearance> = {
  RELEASED: 'new',
  IN_PROGRESS: 'inprogress',
  COMPLETED: 'success',
  CANCELLED: 'removed',
};
const BATCH_STATUS: Record<string, LozengeAppearance> = {
  COMPLETED: 'success',
  PROCESSING: 'inprogress',
  PENDING: 'default',
  FAILED: 'removed',
};
const words = (status: string) => status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ');

function ordersTable(orders: OverviewOrder[], timeZone?: string) {
  return (
    <DynamicTable
      label="Production orders"
      rowsPerPage={ROWS_PER_PAGE}
      head={{
        cells: [
          { key: 'order', content: 'Order' },
          { key: 'item', content: 'Item' },
          { key: 'qty', content: 'Remaining' },
          { key: 'due', content: 'Due' },
          { key: 'priority', content: 'Priority' },
          { key: 'status', content: 'Status' },
          { key: 'feeds', content: 'Feeds' },
        ],
      }}
      rows={orders.map((o) => ({
        key: o.orderNumber,
        cells: [
          { key: 'order', content: o.orderNumber },
          { key: 'item', content: `${o.itemCode} ${o.itemName}` },
          { key: 'qty', content: `${formatQty(o.remainingQty)} of ${formatQty(o.orderQty)}` },
          { key: 'due', content: formatPlantTime(o.dueDate, timeZone) },
          { key: 'priority', content: String(o.priority) },
          { key: 'status', content: <Lozenge appearance={ORDER_STATUS[o.status] ?? 'default'}>{words(o.status)}</Lozenge> },
          { key: 'feeds', content: o.parentOrderNumber ?? '' },
        ],
      }))}
    />
  );
}

function batchesTable(batches: OverviewBatch[], timeZone?: string) {
  return (
    <DynamicTable
      label="Import batches"
      rowsPerPage={ROWS_PER_PAGE}
      head={{
        cells: [
          { key: 'file', content: 'File' },
          { key: 'contents', content: 'Contents' },
          { key: 'source', content: 'Source' },
          { key: 'status', content: 'Status' },
          { key: 'rows', content: 'Rows accepted' },
          { key: 'rejected', content: 'Rejected' },
          { key: 'when', content: 'Imported' },
        ],
      }}
      rows={batches.map((b) => ({
        key: b.batchId,
        cells: [
          { key: 'file', content: b.fileName ?? '' },
          { key: 'contents', content: tableLabel(b.table) },
          { key: 'source', content: b.sourceType === 'SAMPLE' ? 'Sample plant' : b.sourceType === 'CSV' ? 'CSV upload' : (b.sourceType ?? '') },
          { key: 'status', content: <Lozenge appearance={BATCH_STATUS[b.status] ?? 'default'}>{words(b.status)}</Lozenge> },
          { key: 'rows', content: `${b.accepted} of ${b.received}` },
          { key: 'rejected', content: String(b.rejected) },
          { key: 'when', content: formatPlantTime(b.completedAt ?? b.startedAt, timeZone) },
        ],
      }))}
    />
  );
}

function issuesTable(issues: OverviewIssue[]) {
  return (
    <DynamicTable
      label="Data quality issues"
      rowsPerPage={ROWS_PER_PAGE}
      head={{
        cells: [
          { key: 'severity', content: 'Severity' },
          { key: 'file', content: 'File' },
          { key: 'record', content: 'Record' },
          { key: 'type', content: 'Problem' },
          { key: 'description', content: 'What to fix' },
        ],
      }}
      rows={issues.map((i) => ({
        key: i.issueId,
        cells: [
          {
            key: 'severity',
            content: <Lozenge appearance={i.severity === 'ERROR' ? 'removed' : 'moved'}>{i.severity === 'ERROR' ? 'Rejected' : 'Warning'}</Lozenge>,
          },
          { key: 'file', content: i.fileName ?? tableLabel(i.table) },
          { key: 'record', content: i.sourceRecordId ?? '' },
          { key: 'type', content: words(i.issueType) },
          { key: 'description', content: i.description },
        ],
      }))}
    />
  );
}

export const PlantOverview = ({ overview }: { overview: Overview }) => {
  const { plant, counts, orders, batches, issues, issueCounts, truncated, job } = overview;
  const busy = job.state === 'QUEUED' || job.state === 'RUNNING';
  const zone = plant?.timezone;

  const jobNotice = busy ? (
    <SectionMessage appearance="information" title="Importing plant data">
      <Text>
        {job.kind === 'SAMPLE_PLANT' ? 'The sample plant is loading' : 'A CSV file is importing'}. This page updates by itself
        {job.results.length > 0 ? ` (${job.results.length} files done so far)` : ''}.
      </Text>
    </SectionMessage>
  ) : null;

  if (batches.length === 0 && counts.orders === 0) {
    return (
      <Stack space="space.300">
        {jobNotice}
        <EmptyState
          header="No plant data yet"
          description="Qorren shows your production orders, imports and data quality here once plant data is loaded. A Jira admin can load the sample plant or import CSV files from Qorren's admin page."
        />
      </Stack>
    );
  }

  return (
    <Stack space="space.300">
      {jobNotice}
      <Stack space="space.100">
        <Heading as="h2" size="medium">
          {plant ? plant.name : 'Plant'}
        </Heading>
        <Text>
          {counts.orders} production orders, {counts.items} items, {counts.machines} machines in {counts.workCenters} work centers,{' '}
          {counts.purchaseLines} purchase order lines.{' '}
          {plant ? `Times are in the plant's time zone, ${plant.timezone}.` : 'Times are in UTC.'}
          {plant && plant.plantCount > 1 ? ` Showing ${plant.plantCount} plants together.` : ''}
        </Text>
      </Stack>

      <Stack space="space.100">
        <Heading as="h3" size="small">
          Production orders
        </Heading>
        <Text>Open orders first, by due date, then priority (1 is the highest).</Text>
        {orders.length > 0 ? ordersTable(orders, zone) : <Text>No production orders imported yet.</Text>}
        {truncated.orders ? <Text>Showing the first {orders.length} orders.</Text> : null}
      </Stack>

      <Stack space="space.100">
        <Heading as="h3" size="small">
          Imports
        </Heading>
        {batchesTable(batches, zone)}
        {truncated.batches ? <Text>Showing the latest {batches.length} imports.</Text> : null}
      </Stack>

      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Heading as="h3" size="small">
            Data quality
          </Heading>
          <Lozenge appearance={issueCounts.errors > 0 ? 'removed' : 'success'}>{`${issueCounts.errors} rejected`}</Lozenge>
          <Lozenge appearance={issueCounts.warnings > 0 ? 'moved' : 'default'}>{`${issueCounts.warnings} warnings`}</Lozenge>
        </Inline>
        {issues.length > 0 ? (
          issuesTable(issues)
        ) : (
          <Text>No problems found in these imports: every row was accepted.</Text>
        )}
        {truncated.issues ? <Text>Showing the first {issues.length} issues, rejected rows first.</Text> : null}
      </Stack>
    </Stack>
  );
};
