// The Disruptions tab of the global page: the plant's disruptions, newest first, with the state of
// their scenarios. From here the planner records a disruption or opens one to compare the options.
// The list reads itself again while any disruption is still computing.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, DynamicTable, EmptyState, Inline, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { DISRUPTION_TYPE_LABELS, type DisruptionDraft, type DisruptionList } from '../../../shared/planning';
import { formatPlantTime } from '../../../shared/format';
import { failed, invoke } from '../../invoke';
import { DisruptionDetailView } from './DisruptionDetail';
import { RecordDisruption } from './RecordDisruption';
import { POLL_MS, StateLozenge } from './common';
import { tableHead } from '../table-head';

type View = { kind: 'list' } | { kind: 'record' } | { kind: 'detail'; disruptionId: string };

export const Disruptions = ({ draft = null }: { draft?: DisruptionDraft | null }) => {
  const [view, setView] = useState<View>(draft ? { kind: 'record' } : { kind: 'list' });
  // The agent's draft fills the form once; cancelling or saving it clears it.
  const [formDraft, setFormDraft] = useState<DisruptionDraft | null>(draft);
  const seen = useRef<DisruptionDraft | null>(draft);
  useEffect(() => {
    if (!draft || seen.current === draft) return;
    seen.current = draft;
    setFormDraft(draft);
    setView({ kind: 'record' });
  }, [draft]);
  const back = useCallback(() => {
    setFormDraft(null);
    setView({ kind: 'list' });
  }, []);

  if (view.kind === 'record') {
    return (
      <RecordDisruption
        draft={formDraft}
        onCancel={back}
        onRecorded={(disruptionId) => {
          setFormDraft(null);
          setView({ kind: 'detail', disruptionId });
        }}
      />
    );
  }
  if (view.kind === 'detail') return <DisruptionDetailView disruptionId={view.disruptionId} onBack={back} />;
  return <DisruptionsList onRecord={() => setView({ kind: 'record' })} onOpen={(disruptionId) => setView({ kind: 'detail', disruptionId })} />;
};

const DisruptionsList = ({ onRecord, onOpen }: { onRecord: () => void; onOpen: (id: string) => void }) => {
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

  if (loadError) {
    return (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  }
  if (!list) return <Spinner size="large" label="Loading the disruptions" />;
  if (list.plants.length === 0) {
    return <EmptyState header="No plant data yet" description="A Jira admin loads the sample plant or imports CSV files from Jira settings > Apps > Qorren admin." />;
  }

  return (
    <Stack space="space.200">
      <Text>
        Record what went wrong on the shop floor. Qorren checks the original plan against it, works out four ways to recover, and ranks
        the ones that pass every check.
      </Text>
      <Inline>
        <Button appearance="primary" onClick={onRecord}>
          Record a disruption
        </Button>
      </Inline>
      {list.disruptions.length === 0 ? (
        <EmptyState header="No disruptions recorded" description="When a delivery is late, a machine is down, stock is on hold or an order changes priority, record it here." />
      ) : (
        <DynamicTable
          label="Disruptions"
          rowsPerPage={20}
          head={tableHead([
              { key: 'what', content: 'What happened' },
              { key: 'type', content: 'Type' },
              { key: 'state', content: 'Options' },
              { key: 'jira', content: 'Jira issue' },
              { key: 'when', content: 'Recorded' },
              { key: 'open', content: '' },
            ])}
          rows={list.disruptions.map((d) => ({
            key: d.disruptionId,
            cells: [
              { key: 'what', content: d.title },
              { key: 'type', content: DISRUPTION_TYPE_LABELS[d.type] },
              { key: 'state', content: <StateLozenge state={d.state} /> },
              { key: 'jira', content: d.jiraIssueKey ?? '' },
              { key: 'when', content: formatPlantTime(d.createdAt) },
              {
                key: 'open',
                content: (
                  <Button appearance="subtle" onClick={() => onOpen(d.disruptionId)}>
                    Open
                  </Button>
                ),
              },
            ],
          }))}
        />
      )}
      {list.truncated ? <Text>Only the newest disruptions are shown.</Text> : null}
    </Stack>
  );
};
