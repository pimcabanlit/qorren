// The Qorren global page in Jira (Apps > Qorren): the planner's main screen. In Phase 1 it shows
// setup progress, then an empty state until plant data is loaded. Jira already shows the module's
// title above the page, so the page adds no heading of its own.

import React from 'react';
import ForgeReconciler, { EmptyState, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { SetupProgress } from './components/SetupProgress';
import { useSetupStatus } from './useSetupStatus';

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
        <EmptyState
          header="No plant data yet"
          description="Qorren shows your production orders, imports and data quality here once plant data is loaded. A Jira admin can load the sample plant or import CSV files from Qorren's admin page."
        />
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
