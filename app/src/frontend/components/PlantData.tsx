// The admin page's plant data section: load the sample plant, or import one CSV file, and see how the
// last import went. Both run as a background job through the same import; this section checks on it
// every few seconds while it runs.

import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  DynamicTable,
  FilePicker,
  Heading,
  Inline,
  Label,
  LoadingButton,
  Lozenge,
  Select,
  Stack,
  Text,
} from '@forge/react';
import { makeInvoke } from '@forge/bridge';
import { MAX_UPLOAD_BYTES, RAW_TABLE_LABELS, RAW_TABLE_NAMES, type DataJobStatus, type RawTableName } from '../../shared/data';
import type { AdminPageResolvers } from '../../shared/setup';
import { tableHead } from './table-head';

const invoke = makeInvoke<AdminPageResolvers>();
const POLL_MS = 5_000;

const TABLE_OPTIONS = RAW_TABLE_NAMES.map((table) => ({ label: RAW_TABLE_LABELS[table], value: table }));

interface PickedFile {
  name: string;
  size: number;
  data: string;
}

const STATE_TEXT: Record<DataJobStatus['state'], { text: string; appearance: 'neutral' | 'information' | 'success' | 'danger' }> = {
  IDLE: { text: 'No imports yet', appearance: 'neutral' },
  QUEUED: { text: 'Waiting to start', appearance: 'neutral' },
  RUNNING: { text: 'Importing', appearance: 'information' },
  FINISHED: { text: 'Finished', appearance: 'success' },
  FAILED: { text: 'Failed', appearance: 'danger' },
};

const OUTCOME_TEXT = { IMPORTED: 'Imported', SKIPPED: 'Skipped', FAILED: 'Failed' } as const;

export const PlantData = () => {
  const [job, setJob] = useState<DataJobStatus>();
  const [table, setTable] = useState<RawTableName>();
  const [file, setFile] = useState<PickedFile>();
  const [starting, setStarting] = useState<'sample' | 'upload'>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    try {
      setJob(await invoke('getDataJobStatus'));
    } catch (error) {
      console.error('Could not read the data import status', error);
      setNotice('Qorren could not read the status of the last import. Reload the page to try again.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (job?.state !== 'QUEUED' && job?.state !== 'RUNNING') return undefined;
    const timer = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(timer);
  }, [job, load]);

  const busy = job?.state === 'QUEUED' || job?.state === 'RUNNING';

  const loadSample = async () => {
    setStarting('sample');
    try {
      const result = await invoke('loadSamplePlant');
      setNotice(result.queued ? 'The sample plant is loading. It takes about a minute.' : result.message);
      await load();
    } catch (error) {
      console.error('Could not start the sample plant load', error);
      setNotice('Qorren could not start loading the sample plant. Try again.');
    } finally {
      setStarting(undefined);
    }
  };

  const upload = async () => {
    if (!table || !file) return;
    setStarting('upload');
    try {
      const result = await invoke('uploadCsv', { table, fileName: file.name, data: file.data });
      setNotice(result.queued ? `${file.name} is importing.` : result.message);
      await load();
    } catch (error) {
      console.error('Could not start the CSV import', error);
      setNotice('Qorren could not start the import. Try again.');
    } finally {
      setStarting(undefined);
    }
  };

  const onFiles = (files: PickedFile[]) => {
    const picked = files[0];
    if (!picked) {
      setFile(undefined);
      return;
    }
    if (picked.size > MAX_UPLOAD_BYTES) {
      setFile(undefined);
      setNotice(`${picked.name} is ${Math.ceil(picked.size / 1000)} KB; the limit is ${MAX_UPLOAD_BYTES / 1000} KB. Split it into smaller files.`);
      return;
    }
    setNotice(undefined);
    setFile({ name: picked.name, size: picked.size, data: picked.data });
  };

  const state = job ? STATE_TEXT[job.state] : undefined;
  return (
    <Stack space="space.200">
      <Heading as="h2" size="medium">
        Plant data
      </Heading>

      <Stack space="space.100">
        <Heading as="h3" size="small">
          Sample plant
        </Heading>
        <Text>
          A small pump plant with 30 production orders, 10 machines and two weeks of shifts, imported through the same CSV
          import as your own data. Loading it again changes nothing: files that imported cleanly before are skipped.
        </Text>
        <Text>
          It assumes the plant runs two 8-hour shifts, 6 AM to 10 PM, Monday to Friday. Nights and weekends are off, so no work is
          scheduled then, and a breakdown pushes work into the evening shift or the next working day.
        </Text>
        <Inline>
          <LoadingButton appearance="primary" isLoading={starting === 'sample'} isDisabled={busy || starting !== undefined} onClick={loadSample}>
            Load sample plant
          </LoadingButton>
        </Inline>
      </Stack>

      <Stack space="space.100">
        <Heading as="h3" size="small">
          Import a CSV file
        </Heading>
        <Text>
          One file per import, UTF-8, with a header row naming the columns of the data dictionary, up to {MAX_UPLOAD_BYTES / 1000} KB.
          Import files in the order of this list, so each file finds the records it refers to.
        </Text>
        <Label labelFor="qorren-import-table">What the file contains</Label>
        <Select
          inputId="qorren-import-table"
          options={TABLE_OPTIONS}
          value={table ? TABLE_OPTIONS.find((o) => o.value === table) : null}
          onChange={(option: { value: RawTableName } | null) => setTable(option?.value)}
          placeholder="Choose a table"
        />
        <FilePicker label="CSV file" description={`UTF-8 text, up to ${MAX_UPLOAD_BYTES / 1000} KB`} onChange={onFiles} />
        <Inline>
          <Button isDisabled={!table || !file || busy || starting !== undefined} onClick={upload}>
            Import file
          </Button>
        </Inline>
      </Stack>

      {notice ? <Text>{notice}</Text> : null}

      {job && state ? (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Heading as="h3" size="small">
              Last import
            </Heading>
            <Lozenge appearance={state.appearance}>{state.text}</Lozenge>
          </Inline>
          {job.error ? <Text>{job.error}</Text> : null}
          {job.results.length > 0 ? (
            <DynamicTable
              label="Files in the last import"
              head={tableHead([
                  { key: 'file', content: 'File' },
                  { key: 'outcome', content: 'Result' },
                  { key: 'accepted', content: 'Accepted' },
                  { key: 'rejected', content: 'Rejected' },
                  { key: 'warnings', content: 'Warnings' },
                  { key: 'message', content: 'Note' },
                ])}
              rows={job.results.map((r, index) => ({
                key: `${index}-${r.fileName}`,
                cells: [
                  { key: 'file', content: `${r.fileName} (${RAW_TABLE_LABELS[r.table]})` },
                  { key: 'outcome', content: OUTCOME_TEXT[r.outcome] },
                  { key: 'accepted', content: `${r.accepted} of ${r.received}` },
                  { key: 'rejected', content: String(r.rejected) },
                  { key: 'warnings', content: String(r.warnings) },
                  { key: 'message', content: r.message ?? '' },
                ],
              }))}
            />
          ) : null}
          {job.state === 'FINISHED' ? <Text>Rejected rows and warnings are listed on the Qorren page (Apps &gt; Qorren).</Text> : null}
        </Stack>
      ) : null}
    </Stack>
  );
};
