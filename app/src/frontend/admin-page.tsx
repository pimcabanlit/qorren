// The Qorren admin page (Jira settings > Apps > Qorren admin): setup status (and running setup again),
// then plant data (loading the sample plant and importing CSV files), the Jira project Qorren writes
// to, Confluence when it is connected, and the agent test set.

import React, { useState } from 'react';
import ForgeReconciler, {
  Heading,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { makeInvoke } from '@forge/bridge';
import type { AdminPageResolvers } from '../shared/setup';
import { AgentTestSet } from './components/admin/AgentTestSet';
import { ConfluenceSetup } from './components/admin/ConfluenceSetup';
import { JiraSetup } from './components/admin/JiraSetup';
import { PlantData } from './components/PlantData';
import { RovoStatus } from './components/RovoStatus';
import { SetupProgress } from './components/SetupProgress';
import { useSetupStatus } from './useSetupStatus';

const invoke = makeInvoke<AdminPageResolvers>();

const App = () => {
  const { status, loadError, reload } = useSetupStatus();
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string>();

  const runSetupAgain = async () => {
    setRunning(true);
    try {
      const result = await invoke('runSetupAgain');
      setNotice(
        result.queued
          ? 'Setup is running again.'
          : 'Setup was started less than a minute ago. It is still running.',
      );
      reload();
    } catch (error) {
      console.error('Could not run setup again', error);
      setNotice('Qorren could not start setup. Reload the page and try again.');
    } finally {
      setRunning(false);
    }
  };

  if (loadError) {
    return (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  }
  if (!status) return <Spinner size="large" label="Loading Qorren setup" />;

  return (
    <Stack space="space.300">
      <Heading as="h2" size="medium">
        Setup
      </Heading>
      {status.state === 'READY' ? (
        <SectionMessage appearance="success" title="Setup complete">
          <Text>All {status.tablesTotal} Qorren tables are ready on this site.</Text>
        </SectionMessage>
      ) : (
        <SetupProgress status={status} failureHint="Run setup again below. It picks up where it stopped." />
      )}
      {status.state === 'FAILED' ? (
        <LoadingButton appearance="primary" isLoading={running} onClick={runSetupAgain}>
          Run setup again
        </LoadingButton>
      ) : null}
      {notice ? <Text>{notice}</Text> : null}
      {status.state === 'READY' ? <PlantData /> : null}
      {status.state === 'READY' ? <JiraSetup /> : null}
      {status.state === 'READY' ? <ConfluenceSetup /> : null}
      <RovoStatus />
      {status.state === 'READY' ? <AgentTestSet /> : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
