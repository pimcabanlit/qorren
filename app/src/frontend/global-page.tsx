// The Qorren global page in Jira (Apps > Qorren): the planner's main screen. It shows setup progress,
// then two tabs: Plant (the plant overview, an empty state until plant data is loaded) and Disruptions
// (record one, compare the options, try a change). Jira already shows the module's title above the
// page, so the page adds no top heading of its own.

import React from 'react';
import ForgeReconciler, { Box, SectionMessage, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text } from '@forge/react';
import { Disruptions } from './components/disruptions/Disruptions';
import { PlantOverview } from './components/PlantOverview';
import { SetupProgress } from './components/SetupProgress';
import { usePlantOverview } from './usePlantOverview';
import { useSetupStatus } from './useSetupStatus';

const Overview = () => {
  const { overview, loadError } = usePlantOverview();
  if (loadError) {
    return (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  }
  if (!overview) return <Spinner size="large" label="Loading the plant overview" />;
  return <PlantOverview overview={overview} />;
};

const App = () => {
  const { status, loadError } = useSetupStatus();

  if (loadError) {
    return (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  }
  if (!status) return <Spinner size="large" label="Loading Qorren" />;

  return (
    <Stack space="space.300">
      {status.state === 'READY' ? (
        <Tabs id="qorren-global-tabs">
          <TabList>
            <Tab>Plant</Tab>
            <Tab>Disruptions</Tab>
          </TabList>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Overview />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlock="space.200">
              <Disruptions />
            </Box>
          </TabPanel>
        </Tabs>
      ) : (
        <SetupProgress
          status={status}
          failureHint="A Jira admin can run setup again from Jira settings > Apps > Qorren admin."
        />
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
