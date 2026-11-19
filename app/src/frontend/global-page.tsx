// The Qorren global page in Jira (Apps > Qorren): the planner's main screen. Until the installation's
// tables are ready it shows setup progress. Then Jira's sidebar lists Qorren's pages (manifest.yml,
// sections) and the router shows the one the address names (router.tsx, components/Pages.tsx). Each page
// draws its own header, so the page uses the basic layout. That layout leaves a 40px margin on the left
// and none on the right, so the page keeps the same 40px clear on its right. A link from the Rovo agent's
// propose-disruption carries a draft in its address (shared/planning.ts, draftFromUrl): the app then
// opens the Disruptions page with the record dialog filled in from it, for the planner to check and save.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import ForgeReconciler, { Box, SectionMessage, Spinner, Text, useProductContext } from '@forge/react';
import { draftFromUrl, type DisruptionDraft } from '../shared/planning';
import { Pages } from './components/Pages';
import { SetupProgress } from './components/SetupProgress';
import { RouterProvider, useNavigation } from './router';
import { useSetupStatus } from './useSetupStatus';

/** The pages, after sending a draft from the address to the Disruptions page once. */
export const Routed = ({ urlDraft }: { urlDraft: DisruptionDraft | null }) => {
  const { route, navigate } = useNavigation();
  const [draft, setDraft] = useState<DisruptionDraft | null>(null);
  const handled = useRef<DisruptionDraft | null>(null);
  /** True once the Disruptions page has shown the draft, so leaving it (Jira's sidebar is outside the dialog) drops the draft. */
  const shown = useRef(false);
  useEffect(() => {
    if (!urlDraft || handled.current === urlDraft) return;
    handled.current = urlDraft;
    shown.current = false;
    setDraft(urlDraft);
    navigate({ page: 'disruptions' }, { replace: true });
  }, [urlDraft, navigate]);
  useEffect(() => {
    if (!draft) return;
    if (route.page === 'disruptions') shown.current = true;
    else if (shown.current) setDraft(null);
  }, [draft, route]);
  return <Pages draft={draft} onDraftDone={() => setDraft(null)} />;
};

const App = () => {
  const { status, loadError } = useSetupStatus();
  const context = useProductContext();
  const location = (context?.extension as { location?: unknown } | undefined)?.location;
  const urlDraft = useMemo(() => draftFromUrl(location), [location]);

  if (loadError) {
    return (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  }
  if (!status) return <Spinner size="large" label="Loading Qorren" />;
  if (status.state !== 'READY') {
    return <SetupProgress status={status} failureHint="A Jira admin can run setup again from Jira settings > Apps > Qorren admin." />;
  }
  return (
    <RouterProvider>
      <Routed urlDraft={urlDraft} />
    </RouterProvider>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Box paddingInlineEnd="space.500">
      <App />
    </Box>
  </React.StrictMode>,
);
