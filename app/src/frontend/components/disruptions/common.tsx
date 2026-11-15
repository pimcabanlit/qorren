// Small pieces the Disruptions tab's screens share: the state lozenge, select options and a text field
// handler.

import React from 'react';
import { Lozenge } from '@forge/react';
import type { ScenarioState } from '../../../shared/planning';

export type LozengeAppearance = 'default' | 'success' | 'removed' | 'inprogress' | 'new' | 'moved';

const STATES: Record<ScenarioState, { text: string; appearance: LozengeAppearance }> = {
  COMPUTING: { text: 'Computing', appearance: 'inprogress' },
  COMPUTED: { text: 'Computed', appearance: 'success' },
  FAILED: { text: 'Failed', appearance: 'removed' },
  STALLED: { text: 'Stalled', appearance: 'moved' },
};

export const StateLozenge = ({ state }: { state: ScenarioState | null }) =>
  state ? <Lozenge appearance={STATES[state].appearance}>{STATES[state].text}</Lozenge> : <Lozenge>Not computed</Lozenge>;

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
