// Small pieces the disruption screens share: the state lozenge, select options and a text field handler.

import React from 'react';
import type { ScenarioState } from '../../../shared/planning';
import { NOT_COMPUTED, SCENARIO_STATE, StatusLozenge } from '../status';

export const StateLozenge = ({ state }: { state: ScenarioState | null }) => <StatusLozenge status={state ? SCENARIO_STATE[state] : NOT_COMPUTED} />;

export interface Option {
  label: string;
  value: string;
}

/** The option for a Select's controlled value: null clears it. */
export const selected = (options: Option[], value: string | undefined): Option | null => options.find((o) => o.value === value) ?? null;

/** UI Kit sends a text field's change as a serialised event. */
export const textValue = (event: { target: { value?: unknown } }): string => (typeof event.target.value === 'string' ? event.target.value : '');

/** While a set is computing, the screens read it again this often. */
export const POLL_MS = 5_000;
