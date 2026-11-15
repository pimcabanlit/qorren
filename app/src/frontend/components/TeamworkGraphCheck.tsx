// Phase 1 spike (development only): reads the signed-in admin's recent Jira work items and Confluence
// pages through Teamwork Graph, to show Qorren can reach both products' data. It runs in the browser
// as the admin, so it only returns what that admin can see. It goes with the other spike panels.

import React, { useState } from 'react';
import { Heading, Inline, LoadingButton, Lozenge, Stack, Text } from '@forge/react';
import { requestTeamworkGraph, view } from '@forge/bridge';
import {
  ECHO_QUERY,
  USER_WORK_QUERY,
  errorMessages,
  readUserWork,
  summariseUserWork,
  userAri,
  type UserWorkSummary,
} from '../../spikes/teamwork-graph';

interface CheckResult {
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

async function timed(name: string, work: () => Promise<string>): Promise<CheckResult> {
  const started = Date.now();
  try {
    const detail = await work();
    return { name, ok: true, ms: Date.now() - started, detail };
  } catch (error) {
    console.error(`[qorren-twg] ${name} failed`, error);
    return { name, ok: false, ms: Date.now() - started, detail: error instanceof Error ? error.message : String(error) };
  }
}

function describe(summary: UserWorkSummary): string {
  const other = Object.entries(summary.other).map(([type, count]) => `${count} ${type}`);
  const parts = [`${summary.jiraWorkItems} Jira work items`, `${summary.confluencePages} Confluence pages`, ...other];
  const examples = summary.examples.length ? ` Examples: ${summary.examples.join('; ')}.` : '';
  return `${parts.join(', ')}${summary.hasNextPage ? ' (more available)' : ''}.${examples}`;
}

export const TeamworkGraphCheck = () => {
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<CheckResult[]>([]);

  const run = async () => {
    setRunning(true);
    const next: CheckResult[] = [];
    next.push(
      await timed('Connect (echo)', async () => {
        const { data, errors } = await requestTeamworkGraph(ECHO_QUERY);
        if (errors?.length) throw new Error(errorMessages(errors).join(' | '));
        if (data?.echo !== 'qorren') throw new Error(`Unexpected answer: ${JSON.stringify(data)}`);
        return 'Teamwork Graph answered';
      }),
    );
    next.push(
      await timed('Your recent work (curated query)', async () => {
        const context = await view.getContext();
        if (!context.accountId) throw new Error('No signed-in account in the page context');
        const { data, errors, pages } = await readUserWork(
          (variables) => requestTeamworkGraph(USER_WORK_QUERY, variables),
          userAri(context.accountId),
        );
        const messages = errorMessages(errors);
        if (messages.length && !data) throw new Error(messages.join(' | '));
        const read = `Read ${pages} page${pages === 1 ? '' : 's'}: `;
        return read + describe(summariseUserWork(data)) + (messages.length ? ` Partial errors: ${messages.join(' | ')}` : '');
      }),
    );
    for (const result of next) {
      console.log(`[qorren-twg] ${result.name}: ${result.ok ? 'ok' : 'FAILED'} in ${result.ms} ms (${result.detail})`);
    }
    setResults(next);
    setRunning(false);
  };

  return (
    <Stack space="space.150">
      <Heading as="h2" size="medium">
        Teamwork Graph (development)
      </Heading>
      <Text>
        Reads your own recent Jira work items and Confluence pages through Teamwork Graph, as you. Nothing is
        stored or changed.
      </Text>
      <Inline>
        <LoadingButton isLoading={running} onClick={run}>
          Run Teamwork Graph check
        </LoadingButton>
      </Inline>
      {results.map((result) => (
        <Inline key={result.name} space="space.100" alignBlock="center">
          <Lozenge appearance={result.ok ? 'success' : 'removed'}>{result.ok ? 'ok' : 'failed'}</Lozenge>
          <Text>
            {result.name}: {result.ms} ms. {result.detail}
          </Text>
        </Inline>
      ))}
    </Stack>
  );
};
