// Jira issues for disruptions and actions: find, create, link, and read their status. All as the user.
//
// Each issue Qorren creates carries the issue property `qorren-link` ({kind, recordId}), indexed for
// JQL by the jira:entityProperty module in the manifest. If a run stops after Jira created an issue but
// before Qorren saved its key, the next run finds the issue by that property instead of creating a
// second one. Jira's search index lags a write by a few seconds, so this covers a retry, not two
// clicks in the same second; the screen disables its button while a run is going.

import { route } from '@forge/api';
import { jiraCall, type Atlassian } from '../atlassian/client';

export const LINK_PROPERTY = 'qorren-link';

export interface LinkProperty {
  kind: 'DISRUPTION' | 'ACTION';
  recordId: string;
}

const SUMMARY_MAX = 255;

/** Atlassian Document Format: one paragraph per blank-line-separated block. */
export function adf(textBody: string): unknown {
  const blocks = textBody.split(/\n{2,}/).map((b) => b.trim()).filter((b) => b !== '');
  return {
    type: 'doc',
    version: 1,
    content: (blocks.length > 0 ? blocks : ['(no description)']).map((b) => ({ type: 'paragraph', content: [{ type: 'text', text: b.slice(0, 30_000) }] })),
  };
}

export async function issueExists(atl: Atlassian, key: string): Promise<boolean> {
  try {
    await jiraCall(atl, route`/rest/api/3/issue/${key}?${new URLSearchParams({ fields: 'summary' })}`);
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 404) return false;
    throw error;
  }
}

/** The issue in the project that carries this record's link property, if Jira has indexed it yet. */
export async function findByRecord(atl: Atlassian, projectKey: string, recordId: string): Promise<string | null> {
  if (!/^[A-Z][A-Z0-9_]{1,30}$/.test(projectKey) || !/^[A-Za-z0-9-]{1,64}$/.test(recordId)) return null;
  const page = (await jiraCall(atl, route`/rest/api/3/search/jql`, 'POST', {
    jql: `project = "${projectKey}" AND issue.property['${LINK_PROPERTY}'].recordId = "${recordId}" ORDER BY created ASC`,
    fields: ['summary'],
    maxResults: 1,
  })) as { issues?: Array<{ key: string }> };
  return page.issues?.[0]?.key ?? null;
}

/** Which of duedate and assignee the project's create screen takes for this issue type. */
export async function createFields(atl: Atlassian, projectId: string, issueTypeId: string): Promise<Set<string>> {
  const query = new URLSearchParams({ maxResults: '200' });
  const page = (await jiraCall(atl, route`/rest/api/3/issue/createmeta/${projectId}/issuetypes/${issueTypeId}?${query}`)) as {
    fields?: Array<{ fieldId: string }>;
    results?: Array<{ fieldId: string }>;
  };
  return new Set((page.fields ?? page.results ?? []).map((f) => f.fieldId));
}

export interface NewIssue {
  projectId: string;
  issueTypeId: string;
  summary: string;
  description: string;
  /** YYYY-MM-DD; sent only when the create screen has the field. */
  dueDate?: string | null;
  /** Account ID; sent only when the create screen has the field. */
  assignee?: string | null;
  link: LinkProperty;
}

export async function createIssue(atl: Atlassian, issue: NewIssue, allowed: Set<string>): Promise<string> {
  const fields: Record<string, unknown> = {
    project: { id: issue.projectId },
    issuetype: { id: issue.issueTypeId },
    summary: issue.summary.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX),
    description: adf(issue.description),
  };
  if (issue.dueDate && allowed.has('duedate')) fields.duedate = issue.dueDate;
  if (issue.assignee && allowed.has('assignee')) fields.assignee = { accountId: issue.assignee };
  const created = (await jiraCall(atl, route`/rest/api/3/issue`, 'POST', { fields, properties: [{ key: LINK_PROPERTY, value: issue.link }] })) as { key: string };
  return created.key;
}

/** The "Relates" link type, or the site's first one if it was renamed. */
export async function relatesLinkType(atl: Atlassian): Promise<string> {
  const body = (await jiraCall(atl, route`/rest/api/3/issueLinkType`)) as { issueLinkTypes?: Array<{ name: string }> };
  const types = body.issueLinkTypes ?? [];
  return (types.find((t) => t.name === 'Relates') ?? types[0])?.name ?? 'Relates';
}

export async function isLinked(atl: Atlassian, key: string, otherKey: string): Promise<boolean> {
  const issue = (await jiraCall(atl, route`/rest/api/3/issue/${key}?${new URLSearchParams({ fields: 'issuelinks' })}`)) as {
    fields?: { issuelinks?: Array<{ inwardIssue?: { key: string }; outwardIssue?: { key: string } }> };
  };
  return (issue.fields?.issuelinks ?? []).some((l) => l.inwardIssue?.key === otherKey || l.outwardIssue?.key === otherKey);
}

export async function linkIssues(atl: Atlassian, typeName: string, actionKey: string, disruptionKey: string): Promise<void> {
  await jiraCall(atl, route`/rest/api/3/issueLink`, 'POST', { type: { name: typeName }, inwardIssue: { key: actionKey }, outwardIssue: { key: disruptionKey } });
}

/** The action_status an issue's status maps to: its status category, and "won't do" style resolutions. */
export function actionStatusOf(category: string | undefined, resolution: string | undefined): string {
  if (category === 'done') return resolution && /won.?t|cancel|declin|duplicate|reject/i.test(resolution) ? 'CANCELLED' : 'COMPLETED';
  if (category === 'indeterminate') return 'IN_PROGRESS';
  return 'OPEN';
}

/** The action status of each issue Jira returns; an issue the user can't see (or deleted) is left out. */
export async function issueStatuses(atl: Atlassian, keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < keys.length; i += 100) {
    const body = (await jiraCall(atl, route`/rest/api/3/issue/bulkfetch`, 'POST', { issueIdsOrKeys: keys.slice(i, i + 100), fields: ['status', 'resolution'] })) as {
      issues?: Array<{ key: string; fields?: { status?: { statusCategory?: { key?: string } }; resolution?: { name?: string } | null } }>;
    };
    for (const issue of body.issues ?? []) out.set(issue.key, actionStatusOf(issue.fields?.status?.statusCategory?.key, issue.fields?.resolution?.name ?? undefined));
  }
  return out;
}
