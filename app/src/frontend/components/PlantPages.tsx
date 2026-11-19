// The plant's two pages in Jira's sidebar: Production orders (the scheduling queue, with a search and a
// status filter) and Imports and data quality (the latest import batches, then the problems they found,
// rejected rows first). Both read the plant overview, again every few seconds while an import runs, and
// show times in the plant's time zone. Before any plant data is loaded they say how to load some.

import React, { useMemo, useState } from 'react';
import { Box, DynamicTable, EmptyState, Inline, Lozenge, SectionMessage, Select, Spinner, Stack, Text, Textfield, xcss } from '@forge/react';
import type { OverviewBatch, OverviewIssue, OverviewOrder, PlantOverview } from '../../shared/data';
import { formatPlantTime, formatQty, tableLabel } from '../../shared/format';
import { usePlantOverview } from '../usePlantOverview';
import { selected, textValue, type Option } from './disruptions/common';
import { PageHeader, PageSection, StatTile, Tiles } from './page';
import { BATCH_STATUS, ORDER_STATUS, severityStatus, StatusLozenge, words } from './status';
import { End, tableHead } from './table-head';

const ROWS_PER_PAGE = 20;

const NO_DATA = 'A Jira admin loads the sample plant or imports CSV files from Jira settings > Apps > Qorren admin.';

/** The plant and its time zone, or UTC when there is no plant yet. */
export function plantLine(plant: PlantOverview['plant']): string {
  if (!plant) return 'Times are in UTC.';
  return `${plant.name}. Times are in the plant's time zone, ${plant.timezone}.${plant.plantCount > 1 ? ` Showing ${plant.plantCount} plants together.` : ''}`;
}

/** The page's body once the overview is read: an error, a spinner, the empty state, or the page. */
const PlantBody = ({ render }: { render: (overview: PlantOverview) => React.ReactNode }) => {
  const { overview, loadError } = usePlantOverview();
  if (loadError) {
    return (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  }
  if (!overview) return <Spinner size="large" label="Loading the plant data" />;
  const busy = overview.job.state === 'QUEUED' || overview.job.state === 'RUNNING';
  const done = overview.job.results.length;
  const empty = overview.batches.length === 0 && overview.counts.orders === 0;
  return (
    <Stack space="space.300">
      {busy ? (
        <SectionMessage appearance="information" title="Importing plant data">
          <Text>
            {`${overview.job.kind === 'SAMPLE_PLANT' ? 'The sample plant is loading' : 'A CSV file is importing'}. This page updates by itself${
              done > 0 ? ` (${done} files done so far)` : ''
            }.`}
          </Text>
        </SectionMessage>
      ) : null}
      {empty ? (
        <EmptyState header="No plant data yet" description={NO_DATA} />
      ) : (
        <Stack space="space.300">
          <Text color="color.text.subtle">{plantLine(overview.plant)}</Text>
          {render(overview)}
        </Stack>
      )}
    </Stack>
  );
};

const ORDER_STATUS_FILTER: Option[] = Object.keys(ORDER_STATUS).map((s) => ({ value: s, label: words(s) }));
const searchField = xcss({ width: '260px' });
const filterField = xcss({ width: '200px' });

/** The orders a search and a status keep, in the queue's order. */
export function filterOrders(orders: OverviewOrder[], search: string, status?: string): OverviewOrder[] {
  const s = search.trim().toLowerCase();
  return orders.filter(
    (o) =>
      (!s || o.orderNumber.toLowerCase().includes(s) || o.itemCode.toLowerCase().includes(s) || o.itemName.toLowerCase().includes(s)) &&
      (!status || o.status === status),
  );
}

const OrdersTable = ({ orders, timeZone }: { orders: OverviewOrder[]; timeZone?: string }) => (
  <DynamicTable
    label="Production orders"
    rowsPerPage={ROWS_PER_PAGE}
    emptyView={<EmptyState header="No orders match" description="Try another search or status." />}
    head={tableHead([
      { key: 'order', content: 'Order' },
      { key: 'item', content: 'Item' },
      { key: 'qty', content: <End>Remaining</End> },
      { key: 'due', content: 'Due' },
      { key: 'priority', content: <End>Priority</End> },
      { key: 'status', content: 'Status' },
      { key: 'feeds', content: 'Feeds' },
    ])}
    rows={orders.map((o) => ({
      key: o.orderNumber,
      cells: [
        { key: 'order', content: o.orderNumber },
        { key: 'item', content: `${o.itemCode} ${o.itemName}` },
        { key: 'qty', content: <End>{`${formatQty(o.remainingQty)} of ${formatQty(o.orderQty)}`}</End> },
        { key: 'due', content: formatPlantTime(o.dueDate, timeZone) },
        { key: 'priority', content: <End>{String(o.priority)}</End> },
        { key: 'status', content: <Lozenge appearance={ORDER_STATUS[o.status] ?? 'neutral'}>{words(o.status)}</Lozenge> },
        { key: 'feeds', content: o.parentOrderNumber ?? '' },
      ],
    }))}
  />
);

const Orders = ({ overview }: { overview: PlantOverview }) => {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string>();
  const shown = useMemo(() => filterOrders(overview.orders, search, status), [overview.orders, search, status]);
  const { counts, truncated } = overview;
  return (
    <Stack space="space.300">
      <Tiles>
        <StatTile label="Production orders" value={String(counts.orders)} />
        <StatTile label="Items" value={String(counts.items)} />
        <StatTile label="Machines" value={String(counts.machines)} hint={`In ${counts.workCenters} work centers`} />
        <StatTile label="Purchase order lines" value={String(counts.purchaseLines)} />
      </Tiles>
      <Stack space="space.200">
        <Inline space="space.100" rowSpace="space.100" alignBlock="center" shouldWrap>
          <Box xcss={searchField}>
            <Textfield id="qorren-order-search" placeholder="Search orders or items" value={search} onChange={(e) => setSearch(textValue(e))} />
          </Box>
          <Box xcss={filterField}>
            <Select
              inputId="qorren-order-status"
              placeholder="Status"
              isClearable
              options={ORDER_STATUS_FILTER}
              value={selected(ORDER_STATUS_FILTER, status)}
              onChange={(o: Option | null) => setStatus(o?.value)}
            />
          </Box>
        </Inline>
        <OrdersTable orders={shown} timeZone={overview.plant?.timezone} />
        <Text size="small" color="color.text.subtlest">
          {`Open orders first, by due date, then priority (1 is the highest) · ${shown.length} of ${overview.orders.length}${
            truncated.orders ? `. Only the first ${overview.orders.length} orders are read.` : ''
          }`}
        </Text>
      </Stack>
    </Stack>
  );
};

export const ProductionOrdersPage = () => (
  <Stack space="space.300">
    <PageHeader
      breadcrumbs={[
        { text: 'Qorren', route: { page: 'overview' } },
        { text: 'Production orders', route: { page: 'orders' } },
      ]}
      title="Production orders"
      description="The plant's production orders as imported: what is due, how much is left to make, and which order each one feeds."
    />
    <PlantBody render={(overview) => <Orders overview={overview} />} />
  </Stack>
);

const BatchesTable = ({ batches, timeZone }: { batches: OverviewBatch[]; timeZone?: string }) => (
  <DynamicTable
    label="Import batches"
    rowsPerPage={ROWS_PER_PAGE}
    head={tableHead([
      { key: 'file', content: 'File' },
      { key: 'contents', content: 'Contents' },
      { key: 'source', content: 'Source' },
      { key: 'status', content: 'Status' },
      { key: 'rows', content: <End>Rows accepted</End> },
      { key: 'rejected', content: <End>Rejected</End> },
      { key: 'when', content: 'Imported' },
    ])}
    rows={batches.map((b) => ({
      key: b.batchId,
      cells: [
        { key: 'file', content: b.fileName ?? '' },
        { key: 'contents', content: tableLabel(b.table) },
        { key: 'source', content: b.sourceType === 'SAMPLE' ? 'Sample plant' : b.sourceType === 'CSV' ? 'CSV upload' : (b.sourceType ?? '') },
        { key: 'status', content: <Lozenge appearance={BATCH_STATUS[b.status] ?? 'neutral'}>{words(b.status)}</Lozenge> },
        { key: 'rows', content: <End>{`${b.accepted} of ${b.received}`}</End> },
        { key: 'rejected', content: <End>{String(b.rejected)}</End> },
        { key: 'when', content: formatPlantTime(b.completedAt ?? b.startedAt, timeZone) },
      ],
    }))}
  />
);

const IssuesTable = ({ issues }: { issues: OverviewIssue[] }) => (
  <DynamicTable
    label="Data quality issues"
    rowsPerPage={ROWS_PER_PAGE}
    head={tableHead([
      { key: 'severity', content: 'Severity' },
      { key: 'file', content: 'File' },
      { key: 'record', content: 'Record' },
      { key: 'type', content: 'Problem' },
      { key: 'description', content: 'What to fix' },
    ])}
    rows={issues.map((i) => ({
      key: i.issueId,
      cells: [
        { key: 'severity', content: <StatusLozenge status={severityStatus(i.severity, 'Rejected')} /> },
        { key: 'file', content: i.fileName ?? tableLabel(i.table) },
        { key: 'record', content: i.sourceRecordId ?? '' },
        { key: 'type', content: words(i.issueType) },
        { key: 'description', content: i.description },
      ],
    }))}
  />
);

const Imports = ({ overview }: { overview: PlantOverview }) => {
  const { batches, issues, issueCounts, truncated, plant } = overview;
  const zone = plant?.timezone;
  const lastAt = batches[0]?.completedAt ?? batches[0]?.startedAt;
  return (
    <Stack space="space.400">
      <Tiles>
        <StatTile label="Imports" value={String(batches.length)} hint={lastAt ? `Last ${formatPlantTime(lastAt, zone)}` : undefined} />
        <StatTile label="Rejected rows" value={String(issueCounts.errors)} hint="Not imported: fix them and import again" tone={issueCounts.errors > 0 ? 'warning' : 'neutral'} />
        <StatTile label="Warnings" value={String(issueCounts.warnings)} hint="Imported, worth a look" />
      </Tiles>
      <PageSection title="Imports">
        <BatchesTable batches={batches} timeZone={zone} />
        {truncated.batches ? <Text size="small" color="color.text.subtlest">{`Showing the latest ${batches.length} imports.`}</Text> : null}
      </PageSection>
      <PageSection title="Data quality">
        {issues.length > 0 ? <IssuesTable issues={issues} /> : <Text color="color.text.subtle">No problems found in these imports: every row was accepted.</Text>}
        {truncated.issues ? <Text size="small" color="color.text.subtlest">{`Showing the first ${issues.length} issues, rejected rows first.`}</Text> : null}
      </PageSection>
    </Stack>
  );
};

export const ImportsPage = () => (
  <Stack space="space.300">
    <PageHeader
      breadcrumbs={[
        { text: 'Qorren', route: { page: 'overview' } },
        { text: 'Imports and data quality', route: { page: 'imports' } },
      ]}
      title="Imports and data quality"
      description="Every plant data import, and the rows it rejected or warned about. A Jira admin imports files from Jira settings > Apps > Qorren admin."
    />
    <PlantBody render={(overview) => <Imports overview={overview} />} />
  </Stack>
);
