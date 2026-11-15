// Small pure pieces of Phase 4: issue status to action status, the issue description format, the
// decision page title, the confirm request the actions screen sends, and auth error detection.

import { describe, expect, it } from 'vitest';
import { failureText, isAuthError, isConfluenceContext, ProductError } from '../src/atlassian/client';
import { decisionPageTitle } from '../src/confluence/pages';
import { confirmActionsRequest } from '../src/frontend/forms';
import { actionStatusOf, adf } from '../src/jira/issues';
import { dueToUtc } from '../src/planning/actions';
import type { ActionProposals } from '../src/shared/integrations';

describe('Phase 4 helpers', () => {
  it('finds Confluence among installation contexts given as plain objects, ARI objects or strings', () => {
    expect(isConfluenceContext({ cloudId: 'c1', resourceOwner: 'confluence' })).toBe(true);
    expect(isConfluenceContext({ cloudId: 'c1', resourceOwner: 'jira' })).toBe(false);
    expect(isConfluenceContext({ ari: 'ari:cloud:confluence::site/c1' })).toBe(true);
    expect(isConfluenceContext({ toString: () => 'ari:cloud:confluence::site/c1' })).toBe(true);
    expect(isConfluenceContext({ toString: () => 'ari:cloud:jira::site/c1' })).toBe(false);
    expect(isConfluenceContext('ari:cloud:confluence::site/c1')).toBe(true);
    expect(isConfluenceContext(null)).toBe(false);
  });

  it("maps a Jira status category to the action's status, and won't-do resolutions to CANCELLED", () => {
    expect(actionStatusOf('new', undefined)).toBe('OPEN');
    expect(actionStatusOf('indeterminate', undefined)).toBe('IN_PROGRESS');
    expect(actionStatusOf('done', 'Done')).toBe('COMPLETED');
    expect(actionStatusOf('done', "Won't Do")).toBe('CANCELLED');
    expect(actionStatusOf('done', 'Duplicate')).toBe('CANCELLED');
    expect(actionStatusOf(undefined, undefined)).toBe('OPEN');
  });

  it('writes one ADF paragraph per block of text, never an empty one', () => {
    expect(adf('One.\n\nTwo.')).toEqual({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One.' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Two.' }] }] });
    expect((adf('') as { content: unknown[] }).content).toHaveLength(1);
  });

  it('gives each decision page a unique title of at most 255 characters', () => {
    const title = decisionPageTitle('x'.repeat(400), '2026-11-16 09:00:00', '0123456789abcdef');
    expect(title.length).toBe(255);
    expect(title.endsWith(' (01234567)')).toBe(true);
    expect(decisionPageTitle('POL-3001 late', '2026-11-16 09:00:00', 'abcdef0123')).toBe('Qorren decision 2026-11-16 · POL-3001 late (abcdef01)');
  });

  it('turns a plant-local due date into the UTC time of its midnight', () => {
    expect(dueToUtc('2026-12-08', 'Asia/Manila')).toBe('2026-12-07 16:00:00');
    expect(dueToUtc('2026-02-30', 'UTC')).toBeUndefined();
  });

  it('sends only ticked actions without an issue, by key', () => {
    const proposals: ActionProposals = {
      decisionId: 'dec-1', jiraReady: true, projectKey: 'QRN', disruptionIssue: { key: 'QRN-1', summary: 's', typeName: 't' },
      actions: [
        { key: 'a', type: 'CONTACT_SUPPLIER', summary: 'A', description: '', dueDate: null, ownerId: null, jiraIssueKey: 'QRN-2' },
        { key: 'b', type: 'UPDATE_SCHEDULE', summary: 'B', description: '', dueDate: '2026-12-08', ownerId: null, jiraIssueKey: null },
        { key: 'c', type: 'EXPEDITE_ORDER', summary: 'C', description: '', dueDate: null, ownerId: null, jiraIssueKey: null },
      ],
    };
    const choices = { a: { include: true, ownerId: null, dueDate: null }, b: { include: true, ownerId: 'u1', dueDate: '2026-12-09' }, c: { include: false, ownerId: null, dueDate: null } };
    expect(confirmActionsRequest(proposals, choices)).toEqual({ ok: true, request: { decisionId: 'dec-1', actions: [{ key: 'b', ownerId: 'u1', dueDate: '2026-12-09' }] } });
    expect(confirmActionsRequest(proposals, { ...choices, b: { ...choices.b, include: false } })).toMatchObject({ ok: false });
  });

  it("recognises Forge's consent error and words product errors plainly", () => {
    expect(isAuthError(Object.assign(new Error('x'), { name: 'NeedsAuthenticationError' }))).toBe(true);
    expect(isAuthError(new Error('x'))).toBe(false);
    expect(failureText('create the issues', new ProductError('Jira', 403, ''))).toContain('did not allow');
    expect(failureText('create the issues', new ProductError('Jira', 400, 'summary: too long'))).toBe('Jira refused to create the issues: summary: too long');
  });
});
