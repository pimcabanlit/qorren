// Whether Rovo is on for this site, on the admin page. The Qorren agent needs it, and a site without
// Rovo is the most likely reason the agent is missing (docs/forge-setup.md, lesson 16). Kept from the
// Phase 1 platform-check panel when that spike was removed.

import React, { useEffect, useState } from 'react';
import { Inline, Lozenge, Text } from '@forge/react';
import { rovo } from '@forge/bridge';

export const RovoStatus = () => {
  const [enabled, setEnabled] = useState<boolean | 'unknown'>();

  useEffect(() => {
    rovo.isEnabled().then(setEnabled, (error: unknown) => {
      console.error('Could not ask whether Rovo is enabled', error);
      setEnabled('unknown');
    });
  }, []);

  return (
    <Inline space="space.100" alignBlock="center">
      <Text>Rovo on this site:</Text>
      {enabled === undefined ? (
        <Lozenge>Checking</Lozenge>
      ) : enabled === 'unknown' ? (
        <Lozenge>Could not tell</Lozenge>
      ) : enabled ? (
        <Lozenge appearance="success">On</Lozenge>
      ) : (
        <Lozenge appearance="warning">Off</Lozenge>
      )}
    </Inline>
  );
};
