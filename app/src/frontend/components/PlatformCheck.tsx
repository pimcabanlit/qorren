// Phase 1 spike (development only): starts the platform check and shows its last result, plus
// whether Rovo is on for this site. It goes once the spike questions are answered in forge-setup.md.

import React, { useCallback, useEffect, useState } from 'react';
import { Heading, Inline, LoadingButton, Lozenge, Stack, Text } from '@forge/react';
import { makeInvoke, rovo } from '@forge/bridge';
import type { AdminPageResolvers } from '../../shared/setup';
import type { PlatformCheckRecord } from '../../shared/platform-check';

const invoke = makeInvoke<AdminPageResolvers>();
const POLL_MS = 10_000;

function isRunning(record: PlatformCheckRecord): boolean {
  if (!record.queuedAt) return false;
  return !record.finishedAt || Date.parse(record.finishedAt) < Date.parse(record.queuedAt);
}

export const PlatformCheck = () => {
  const [record, setRecord] = useState<PlatformCheckRecord>();
  const [rovoEnabled, setRovoEnabled] = useState<boolean | 'unknown'>();
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    try {
      setRecord(await invoke('getPlatformCheck'));
    } catch (error) {
      console.error('Could not read the platform check', error);
      setNotice('Qorren could not read the last platform check.');
    }
  }, []);

  useEffect(() => {
    void load();
    rovo.isEnabled().then(setRovoEnabled, (error: unknown) => {
      console.error('Could not ask whether Rovo is enabled', error);
      setRovoEnabled('unknown');
    });
  }, [load]);

  useEffect(() => {
    if (!record || !isRunning(record)) return undefined;
    const timer = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(timer);
  }, [record, load]);

  const start = async () => {
    setStarting(true);
    try {
      const result = await invoke('runPlatformCheck');
      setNotice(result.queued ? 'Platform check queued. It takes about four minutes.' : 'A platform check is already running.');
      await load();
    } catch (error) {
      console.error('Could not start the platform check', error);
      setNotice('Qorren could not start the platform check.');
    } finally {
      setStarting(false);
    }
  };

  const running = record ? isRunning(record) : false;
  return (
    <Stack space="space.150">
      <Heading as="h2" size="medium">
        Platform checks (development)
      </Heading>
      <Text>
        Rovo on this site:{' '}
        {rovoEnabled === undefined ? 'checking' : rovoEnabled === 'unknown' ? 'could not tell' : rovoEnabled ? 'on' : 'off'}
      </Text>
      <Text>
        Writes test rows to Qorren&apos;s own tables, times the reads and writes of an engine-sized run, keeps a
        background job busy for three minutes, then deletes every test row.
      </Text>
      <Inline>
        <LoadingButton isLoading={starting} isDisabled={running} onClick={start}>
          Run platform checks
        </LoadingButton>
      </Inline>
      {notice ? <Text>{notice}</Text> : null}
      {running ? <Text>Running since {record?.startedAt ?? record?.queuedAt}.</Text> : null}
      {record?.steps?.map((step) => (
        <Inline key={step.name} space="space.100" alignBlock="center">
          <Lozenge appearance={step.ok ? 'success' : 'removed'}>{step.ok ? 'ok' : 'failed'}</Lozenge>
          <Text>
            {step.name}: {step.ms} ms. {step.detail}
          </Text>
        </Inline>
      ))}
      {record?.finishedAt ? <Text>Last finished {record.finishedAt}.</Text> : null}
    </Stack>
  );
};
