// The admin page's first tab: the steps to get Qorren working on this site, in order, each with whether
// it is done and a button to the tab that does it. Plant data and the Jira project are needed; a
// Confluence space and Rovo are optional (without them there are no decision record pages, or no
// agent). Each step is checked on its own, so one slow read never holds up the rest.

import React, { useEffect, useState } from 'react';
import { Box, Button, Heading, Inline, Stack, Text, xcss } from '@forge/react';
import { makeInvoke, rovo, router } from '@forge/bridge';
import type { AdminPageResolvers } from '../../../shared/setup';
import { routePath } from '../../routing';
import { Card } from '../page';
import { StatusLozenge, type Status } from '../status';

const invoke = makeInvoke<AdminPageResolvers>();

/** The admin page's tabs, in order, so a step can open the one that does it. */
export const ADMIN_TABS = { start: 0, plant: 1, jira: 2, confluence: 3, rovo: 4 } as const;

type Check = 'DONE' | 'TODO' | 'OPTIONAL' | 'UNKNOWN';

const CHECK_STATUS: Record<Check, Status> = {
  DONE: { text: 'Done', appearance: 'success' },
  TODO: { text: 'To do', appearance: 'neutral' },
  OPTIONAL: { text: 'Optional', appearance: 'neutral' },
  UNKNOWN: { text: 'Could not check', appearance: 'neutral' },
};

/** Runs a check once; undefined while it runs, UNKNOWN when it fails. */
function useCheck(read: () => Promise<{ check: Check; detail: string }>): { check: Check; detail: string } | undefined {
  const [result, setResult] = useState<{ check: Check; detail: string }>();
  useEffect(() => {
    let cancelled = false;
    read().then(
      (r) => {
        if (!cancelled) setResult(r);
      },
      (error: unknown) => {
        console.error('Could not check a setup step', error);
        if (!cancelled) setResult({ check: 'UNKNOWN', detail: 'Qorren could not read this step. Open its tab to check.' });
      },
    );
    return () => {
      cancelled = true;
    };
    // Each check runs once, when the tab opens.
  }, []);
  return result;
}

const number = xcss({ minWidth: '24px' });

const Step = ({ n, title, what, result, action }: { n: number; title: string; what: string; result?: { check: Check; detail: string }; action: React.ReactNode }) => (
  <Card testId="qorren-start-step">
    <Inline space="space.150" alignBlock="start" spread="space-between" shouldWrap>
      <Inline space="space.150" alignBlock="start">
        <Box xcss={number}>
          <Heading as="h3" size="small">
            {String(n)}
          </Heading>
        </Box>
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center">
            <Heading as="h3" size="small">
              {title}
            </Heading>
            {result ? <StatusLozenge status={CHECK_STATUS[result.check]} /> : <StatusLozenge status={{ text: 'Checking', appearance: 'neutral' }} />}
          </Inline>
          <Text>{what}</Text>
          {result ? (
            <Text size="small" color="color.text.subtle">
              {result.detail}
            </Text>
          ) : null}
        </Stack>
      </Inline>
      {action}
    </Inline>
  </Card>
);

const openQorren = () => {
  router
    .navigate({ target: 'module', moduleKey: 'qorren-global-page', path: routePath({ page: 'disruptions' }) })
    .catch((error: unknown) => console.error('Could not open Qorren', error));
};

export const GetStarted = ({ openTab }: { openTab: (index: number) => void }) => {
  const plant = useCheck(async () => {
    const o = await invoke('getPlantOverview');
    if (o.counts.orders > 0) {
      return { check: 'DONE', detail: `${o.plant ? `${o.plant.name}: ` : ''}${o.counts.orders} production orders, ${o.counts.machines} machines, ${o.counts.purchaseLines} purchase order lines.` };
    }
    return { check: 'TODO', detail: 'No plant data yet. Load the sample plant to try Qorren, or import your own CSV files.' };
  });
  const jira = useCheck(async () => {
    const j = await invoke('getJiraSetup');
    if (!j.scopesGranted) return { check: 'TODO', detail: "This version's permissions are waiting for a Jira admin to accept them." };
    return j.project
      ? { check: 'DONE', detail: `Disruptions and follow-up actions go to ${j.project.name} (${j.project.key}).` }
      : { check: 'TODO', detail: 'No project yet. Create one, or map an existing project and its work types.' };
  });
  const confluence = useCheck(async () => {
    const c = await invoke('getConfluenceSetup');
    if (!c.connected) return { check: 'OPTIONAL', detail: 'Qorren is not installed in Confluence on this site, so decision records stay in Jira.' };
    return c.space
      ? { check: 'DONE', detail: `Decision records are written to ${c.space.name}. ${c.policies.length} policy page${c.policies.length === 1 ? '' : 's'} linked.` }
      : { check: 'OPTIONAL', detail: 'No space yet. Choose one to write decision records and link policy pages.' };
  });
  const agent = useCheck(async () => {
    const on = await rovo.isEnabled();
    return on
      ? { check: 'DONE', detail: 'Rovo is on, so planners can ask the Qorren planner agent.' }
      : { check: 'OPTIONAL', detail: "Rovo is off on this site. Qorren works without it; the planner agent needs it." };
  });

  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Heading as="h2" size="medium">
          Get started
        </Heading>
        <Text color="color.text.subtle">Four steps to set Qorren up on this site, then record a disruption to see it work.</Text>
      </Stack>
      <Step n={1} title="Load plant data" what="Production orders, routings, machines, stock and purchase orders, from the sample plant or CSV files." result={plant} action={<Button onClick={() => openTab(ADMIN_TABS.plant)}>Plant data</Button>} />
      <Step n={2} title="Connect a Jira project" what="Where Qorren creates a work item for each disruption and its follow-up actions." result={jira} action={<Button onClick={() => openTab(ADMIN_TABS.jira)}>Jira project</Button>} />
      <Step n={3} title="Choose a Confluence space" what="Where approved decisions are written up, next to the policy pages Qorren reads." result={confluence} action={<Button onClick={() => openTab(ADMIN_TABS.confluence)}>Confluence space</Button>} />
      <Step n={4} title="Check the Rovo agent" what="The Qorren planner agent investigates a disruption and proposes options in Rovo chat." result={agent} action={<Button onClick={() => openTab(ADMIN_TABS.rovo)}>Rovo agent</Button>} />
      <Step
        n={5}
        title="Record a disruption"
        what="In Qorren, record what went wrong. Qorren works out four ways to recover and ranks the ones that pass every check."
        result={{ check: 'TODO', detail: 'Planners do this from Apps > Qorren.' }}
        action={
          <Button appearance="primary" onClick={openQorren}>
            Open Qorren
          </Button>
        }
      />
    </Stack>
  );
};
