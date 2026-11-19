// The Disruptions page: every disruption, newest first, like a Jira list view. A filter bar (search, kind,
// status, open or all), one status per row that joins how far the options are with whether one is
// approved, and the title as the link to the disruption. "Record disruption" opens the dialog; the Rovo
// agent's link opens it filled in. The list reads itself again while any disruption is still computing.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, ButtonGroup, DynamicTable, EmptyState, Inline, Link, ModalTransition, SectionMessage, Select, Spinner, Stack, Text, Textfield, xcss } from '@forge/react';
import { DISRUPTION_TYPES, type DisruptionDraft, type DisruptionList, type DisruptionListItem, type DisruptionType } from '../../../shared/planning';
import { formatPlantTime } from '../../../shared/format';
import { failed, invoke } from '../../invoke';
import { useNavigation } from '../../router';
import { PageHeader, RouteLink } from '../page';
import { DISRUPTION_STATUSES, disruptionStatus, StatusLozenge } from '../status';
import { End, tableHead } from '../table-head';
import { RecordDisruptionModal, TYPE_CARDS } from './RecordDisruption';
import { POLL_MS, selected, textValue, type Option } from './common';

export const DISRUPTIONS_DESCRIPTION =
  'Record what went wrong on the shop floor. Qorren works out four ways to recover and ranks the ones that pass every check.';

const TYPE_FILTER: Option[] = DISRUPTION_TYPES.map((t) => ({ value: t, label: TYPE_CARDS[t].name }));
const STATUS_FILTER: Option[] = DISRUPTION_STATUSES.map((s) => ({ value: s, label: s }));

export interface Filters {
  search: string;
  type?: DisruptionType;
  status?: string;
  /** Open: no option approved yet. */
  show: 'OPEN' | 'ALL';
}

export const NO_FILTERS: Filters = { search: '', show: 'ALL' };

/** The disruptions the filters keep, in the list's order. */
export function filterDisruptions(items: DisruptionListItem[], f: Filters): DisruptionListItem[] {
  const search = f.search.trim().toLowerCase();
  return items.filter(
    (d) =>
      (!search || d.title.toLowerCase().includes(search) || (d.jiraIssueKey ?? '').toLowerCase().includes(search)) &&
      (!f.type || d.type === f.type) &&
      (!f.status || disruptionStatus(d).text === f.status) &&
      (f.show === 'ALL' || !d.approved),
  );
}

/** Reads the list, and again every few seconds while anything is computing. */
export function useDisruptionList(): { list?: DisruptionList; loadError?: string; reload: () => void } {
  const [list, setList] = useState<DisruptionList>();
  const [loadError, setLoadError] = useState<string>();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    invoke('listDisruptions')
      .then((result) => {
        if (cancelled) return;
        setList(result);
        setLoadError(undefined);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(failed('load the disruptions', error));
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const computing = list?.disruptions.some((d) => d.state === 'COMPUTING') ?? false;
  useEffect(() => {
    if (!computing) return undefined;
    const timer = setTimeout(() => setTick((t) => t + 1), POLL_MS);
    return () => clearTimeout(timer);
  }, [computing, list]);

  return { list, loadError, reload: () => setTick((t) => t + 1) };
}

/**
 * The record dialog, opened by a button or by the agent's link; on save it opens the new disruption.
 * `onDraftDone` is told when a dialog filled from the agent's draft is closed or saved.
 */
export function useRecordDialog(draft: DisruptionDraft | null, onDraftDone?: () => void, plants?: DisruptionList['plants']) {
  const { navigate } = useNavigation();
  const [open, setOpen] = useState(draft !== null);
  // The agent's draft fills the form once; closing or saving it clears it.
  const [formDraft, setFormDraft] = useState<DisruptionDraft | null>(draft);
  const seen = useRef<DisruptionDraft | null>(draft);
  useEffect(() => {
    if (!draft || seen.current === draft) return;
    seen.current = draft;
    setFormDraft(draft);
    setOpen(true);
  }, [draft]);
  const close = () => {
    if (formDraft) onDraftDone?.();
    setFormDraft(null);
    setOpen(false);
  };
  const dialog = (
    <ModalTransition>
      {open ? (
        <RecordDisruptionModal
          draft={formDraft}
          plants={plants}
          onClose={close}
          onRecorded={(disruptionId) => {
            close();
            navigate({ page: 'disruption', disruptionId });
          }}
        />
      ) : null}
    </ModalTransition>
  );
  return { openDialog: () => setOpen(true), dialog };
}

const filterField = xcss({ width: '200px' });
const searchField = xcss({ width: '260px' });

export const DisruptionsPage = ({ draft = null, onDraftDone }: { draft?: DisruptionDraft | null; onDraftDone?: () => void }) => {
  const { list, loadError } = useDisruptionList();
  const { openDialog, dialog } = useRecordDialog(draft, onDraftDone, list?.plants);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const shown = useMemo(() => (list ? filterDisruptions(list.disruptions, filters) : []), [list, filters]);
  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const filtered = filters.search.trim() !== '' || !!filters.type || !!filters.status || filters.show === 'OPEN';
  const zone = list?.plants.length === 1 ? list.plants[0].timezone : undefined;

  const header = (
    <PageHeader
      breadcrumbs={[{ text: 'Qorren', route: { page: 'overview' } }, { text: 'Disruptions', route: { page: 'disruptions' } }]}
      title="Disruptions"
      description={DISRUPTIONS_DESCRIPTION}
      actions={
        list && list.plants.length > 0 ? (
          <Button appearance="primary" onClick={openDialog}>
            Record disruption
          </Button>
        ) : null
      }
    />
  );

  let body: React.ReactNode;
  if (loadError) {
    body = (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  } else if (!list) {
    body = <Spinner size="large" label="Loading the disruptions" />;
  } else if (list.plants.length === 0) {
    body = <EmptyState header="No plant data yet" description="A Jira admin loads the sample plant or imports CSV files from Jira settings > Apps > Qorren admin." />;
  } else if (list.disruptions.length === 0) {
    body = (
      <EmptyState
        header="No disruptions recorded"
        description="When a delivery is late, a machine is down, stock is on hold or an order changes priority, record it here."
        primaryAction={
          <Button appearance="primary" onClick={openDialog}>
            Record disruption
          </Button>
        }
      />
    );
  } else {
    body = (
      <Stack space="space.200">
        <Inline space="space.100" rowSpace="space.100" alignBlock="center" shouldWrap>
          <Box xcss={searchField}>
            <Textfield id="qorren-disruption-search" placeholder="Search disruptions" value={filters.search} onChange={(e) => set({ search: textValue(e) })} />
          </Box>
          <Box xcss={filterField}>
            <Select inputId="qorren-filter-type" placeholder="Type" isClearable options={TYPE_FILTER} value={selected(TYPE_FILTER, filters.type)} onChange={(o: Option | null) => set({ type: o?.value as DisruptionType | undefined })} />
          </Box>
          <Box xcss={filterField}>
            <Select inputId="qorren-filter-status" placeholder="Status" isClearable options={STATUS_FILTER} value={selected(STATUS_FILTER, filters.status)} onChange={(o: Option | null) => set({ status: o?.value })} />
          </Box>
          <ButtonGroup label="Which disruptions">
            <Button isSelected={filters.show === 'OPEN'} onClick={() => set({ show: 'OPEN' })}>
              Open
            </Button>
            <Button isSelected={filters.show === 'ALL'} onClick={() => set({ show: 'ALL' })}>
              All
            </Button>
          </ButtonGroup>
        </Inline>
        <DynamicTable
          label="Disruptions"
          rowsPerPage={20}
          emptyView={
            <EmptyState
              header="No disruptions match"
              description="Try another search or filter."
              primaryAction={<Button onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button>}
            />
          }
          head={tableHead([
            { key: 'jira', content: 'Work item' },
            { key: 'what', content: 'Disruption' },
            { key: 'type', content: 'Type' },
            { key: 'status', content: 'Status' },
            { key: 'affected', content: <End>Affected orders</End> },
            { key: 'option', content: 'Recommended or approved' },
            { key: 'when', content: 'Recorded' },
          ])}
          rows={shown.map((d) => ({
            key: d.disruptionId,
            cells: [
              { key: 'jira', content: d.jiraIssueKey ? <Link href={`/browse/${d.jiraIssueKey}`}>{d.jiraIssueKey}</Link> : '–' },
              { key: 'what', content: <RouteLink route={{ page: 'disruption', disruptionId: d.disruptionId }}>{d.title}</RouteLink> },
              { key: 'type', content: TYPE_CARDS[d.type].name },
              { key: 'status', content: <StatusLozenge status={disruptionStatus(d)} /> },
              { key: 'affected', content: <End>{d.affectedOrders === null ? '–' : String(d.affectedOrders)}</End> },
              { key: 'option', content: d.approved ?? d.recommended ?? (d.state === 'COMPUTING' ? 'Working out options' : '–') },
              { key: 'when', content: formatPlantTime(d.createdAt, zone) },
            ],
          }))}
        />
        <Text size="small" color="color.text.subtlest">
          {`Newest first · ${shown.length} of ${list.disruptions.length}${filtered ? ', filtered' : ''}${list.truncated ? '. Only the newest disruptions are shown.' : ''}`}
        </Text>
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
