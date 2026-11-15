// The global page's resolver calls, typed by the shared contract, so a mismatch fails the type check.

import { makeInvoke } from '@forge/bridge';
import type { GlobalPageResolvers } from '../shared/setup';

export const invoke = makeInvoke<GlobalPageResolvers>();

/** Every resolver failure is logged and shown as one plain sentence; the detail stays in the log. */
export function failed(what: string, error: unknown): string {
  console.error(`Could not ${what}`, error);
  return `Qorren could not ${what}. Try again, or reload the page.`;
}
