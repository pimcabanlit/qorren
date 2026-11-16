// The Qorren global page in Jira (Apps > Qorren): the planner's main screen. It shows setup progress,
// then two tabs: Plant (the plant overview, an empty state until plant data is loaded) and Disruptions
// (record one, compare the options, try a change). Jira already shows the module's title above the
// page, so the page adds no top heading of its own. A link from the Rovo agent's propose-disruption
// carries a draft in its address (shared/planning.ts, draftFromUrl): the page then opens the Disruptions
// tab on a form filled in from it, for the planner to check and save.

import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, { Box, SectionMessage, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text, useProductContext } from '@forge/react';
import { draftFromUrl } from '../shared/planning';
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

const DISRUPTIONS_TAB = 1;

const App = () => {
  const { status, loadError } = useSetupStatus();
  const context = useProductContext();
  const location = (context?.extension as { location?: unknown } | undefined)?.location;
  const draft = useMemo(() => draftFromUrl(location), [location]);
  const [tab, setTab] = useState(0);
  useEffect(() => {
    if (draft) setTab(DISRUPTIONS_TAB);
  }, [draft]);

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
        <Tabs id="qorren-global-tabs" selected={tab} onChange={(index: number) => setTab(index)}>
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
              <Disruptions draft={draft} />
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
