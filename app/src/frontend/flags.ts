// Jira's flags (the toasts at the bottom left) for the outcome of a step, as Jira confirms its own: an
// approval, Jira work items created, a decision record written. A flag that can't be shown is logged.

import { showFlag } from '@forge/bridge';

let counter = 0;

export function flag(type: 'success' | 'info' | 'warning' | 'error', title: string, description?: string): void {
  counter += 1;
  try {
    showFlag({ id: `qorren-flag-${counter}`, title, description, type, isAutoDismiss: type === 'success' || type === 'info' });
  } catch (error) {
    console.error('Could not show a flag', error);
  }
}
