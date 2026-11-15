// What every Qorren screen shows while the installation's tables are being created, or if that failed.

import React from 'react';
import { ProgressBar, SectionMessage, Stack, Text } from '@forge/react';
import type { SetupStatus } from '../../shared/setup';

interface Props {
  status: SetupStatus;
  /** Where to send people when setup failed: the admin page offers "Run setup again". */
  failureHint: string;
}

export function SetupProgress({ status, failureHint }: Props) {
  if (status.state === 'FAILED') {
    return (
      <SectionMessage appearance="error" title="Setup did not finish">
        <Text>
          Qorren created {status.tablesReady} of {status.tablesTotal} tables. {failureHint}
        </Text>
        {status.error ? <Text size="small">Error: {status.error}</Text> : null}
      </SectionMessage>
    );
  }
  return (
    <SectionMessage appearance="information" title="Setting up Qorren">
      <Stack space="space.100">
        <Text>
          Creating Qorren&apos;s tables on this site: {status.tablesReady} of {status.tablesTotal} done. On a
          new site this takes two to three minutes. This page updates by itself.
        </Text>
        <ProgressBar
          value={status.tablesTotal === 0 ? 0 : status.tablesReady / status.tablesTotal}
          ariaLabel={`${status.tablesReady} of ${status.tablesTotal} tables created`}
        />
      </Stack>
    </SectionMessage>
  );
}
