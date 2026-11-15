// Loads the plant overview, and loads it again every few seconds while a data import is running, so
// the page fills in by itself after an admin loads the sample plant.

import { useCallback, useEffect, useState } from 'react';
import { makeInvoke } from '@forge/bridge';
import type { PlantOverview } from '../shared/data';
import type { GlobalPageResolvers } from '../shared/setup';

const invoke = makeInvoke<GlobalPageResolvers>();
const POLL_MS = 8_000;

export function usePlantOverview() {
  const [overview, setOverview] = useState<PlantOverview>();
  const [loadError, setLoadError] = useState<string>();
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let cancelled = false;
    invoke('getPlantOverview')
      .then((result) => {
        if (cancelled) return;
        setOverview(result);
        setLoadError(undefined);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error('Could not load the plant overview', error);
        setLoadError('Qorren could not load the plant overview. Reload the page to try again.');
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  useEffect(() => {
    const state = overview?.job.state;
    if (state !== 'QUEUED' && state !== 'RUNNING') return undefined;
    const timer = setTimeout(reload, POLL_MS);
    return () => clearTimeout(timer);
  }, [overview, reload]);

  return { overview, loadError };
}
