// The Qorren admin page (Jira settings > Apps > Qorren admin). While setup runs, or after it fails, it
// shows setup's progress and "Run setup again". Once setup is done it shows one tab per job, so nothing
// needs a long scroll: Get started (the steps in order, each with whether it is done), plant data (the sample plant and CSV imports), Jira (the project Qorren writes
// to), Confluence (the space for decision records and the policy pages), and the Rovo agent (whether
// Rovo is on, and the agent test set).

import React, { useState } from 'react';
import ForgeReconciler, {
  Box,
  Heading,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
} from '@forge/react';
import { makeInvoke } from '@forge/bridge';
import type { AdminPageResolvers } from '../shared/setup';
import { AgentTestSet } from './components/admin/AgentTestSet';
import { GetStarted } from './components/admin/GetStarted';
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
  const [tab, setTab] = useState(0);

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
      {status.state === 'READY' ? null : (
        <>
          <Heading as="h2" size="medium">
            Setup
          </Heading>
          <SetupProgress status={status} failureHint="Run setup again below. It picks up where it stopped." />
        </>
      )}
      {status.state === 'FAILED' ? (
        <LoadingButton appearance="primary" isLoading={running} onClick={runSetupAgain}>
          Run setup again
        </LoadingButton>
      ) : null}
      {notice ? <Text>{notice}</Text> : null}
      {status.state === 'READY' ? (
        <Tabs id="qorren-admin-tabs" selected={tab} onChange={(index: number) => setTab(index)}>
          <TabList>
            <Tab>Get started</Tab>
            <Tab>Plant data</Tab>
            <Tab>Jira</Tab>
            <Tab>Confluence</Tab>
            <Tab>Rovo agent</Tab>
          </TabList>
          <TabPanel>
            <Box paddingBlock="space.200">
              <GetStarted openTab={setTab} />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <PlantData />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <JiraSetup />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <ConfluenceSetup />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Stack space="space.300">
                <RovoStatus />
                <AgentTestSet />
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>
      ) : (
        <RovoStatus />
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
