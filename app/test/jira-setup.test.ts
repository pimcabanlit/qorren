// Phase 4, task 1: the Jira project setup against a fake Jira. Done when: on a fresh site setup creates
// the project and its issue types; on a second run it finds them and changes nothing.

import { describe, expect, it } from 'vitest';
import { memorySettings, ROLE_NAMES } from '../src/atlassian/settings';
import { checkRequest, getProjectIssueTypes, jiraSetupStatus, mapJiraProject, previewJiraSetup, runJiraSetup, SCHEME_NAME } from '../src/jira/setup';
import { FakeAtlassian } from './support/fake-atlassian';

const now = new Date('2026-11-16T09:00:00Z');
const request = { projectKey: 'QRN', projectName: 'Qorren' };

describe('Jira project setup', () => {
  it('previews a fresh site without writing anything', async () => {
    const jira = new FakeAtlassian();
    const preview = await previewJiraSetup(jira, request);
    expect(preview).toMatchObject({ ok: true, projectExists: false, nothingToCreate: false });
    if (!preview.ok) throw new Error('expected a preview');
    expect(preview.steps.filter((s) => !s.exists).map((s) => s.what)).toEqual([
      'Issue type Production Disruption',
      'Issue type Material Shortage',
      'Issue type Equipment Downtime',
      'Issue type Quality Hold',
      'Issue type Operational Action',
      `Issue type scheme "${SCHEME_NAME}"`,
      'Project Qorren (QRN), company-managed, with you as lead',
    ]);
    expect(jira.writes()).toEqual([]);
  });

  it('creates the five issue types, the scheme and a business project on a fresh site', async () => {
    const jira = new FakeAtlassian();
    const store = memorySettings();
    const result = await runJiraSetup(jira, store, request, 'admin-1', now);
    expect(result.ok).toBe(true);
    expect(jira.writes().map((c) => `${c.method} ${c.path.split('?')[0]}`)).toEqual([
      ...Array(5).fill('POST /rest/api/3/issuetype'),
      'POST /rest/api/3/issuetypescheme',
      'POST /rest/api/3/project',
    ]);
    const projectCall = jira.writes().find((c) => c.path === '/rest/api/3/project')!;
    expect(projectCall.body).toMatchObject({ key: 'QRN', name: 'Qorren', projectTypeKey: 'business', leadAccountId: 'admin-1' });
    expect(projectCall.body).not.toHaveProperty('projectTemplateKey');
    expect(jira.issueTypes.filter((t) => Object.values(ROLE_NAMES).includes(t.name)).every((t) => t.hierarchyLevel === 0)).toBe(true);
    const saved = await store.readJira();
    expect(saved).toMatchObject({ projectKey: 'QRN', how: 'CREATED', savedBy: 'admin-1' });
    expect(Object.keys(saved!.issueTypes)).toHaveLength(5);
  });

  it('finds everything on a second run and changes nothing in Jira', async () => {
    const jira = new FakeAtlassian();
    const store = memorySettings();
    await runJiraSetup(jira, store, request, 'admin-1', now);
    const before = jira.writes().length;
    const preview = await previewJiraSetup(jira, request);
    expect(preview).toMatchObject({ ok: true, projectExists: true, nothingToCreate: true });
    const again = await runJiraSetup(jira, store, request, 'admin-1', now);
    expect(again).toEqual({ ok: true, message: 'Project QRN and its issue types are already set up. Nothing was changed.' });
    expect(jira.writes()).toHaveLength(before);
    expect((await store.readJira())?.how).toBe('CREATED');
  });

  it('finishes a run that stopped after the issue types, without creating them twice', async () => {
    const jira = new FakeAtlassian();
    for (const name of ['Production Disruption', 'Material Shortage']) jira.issueTypes.push({ id: `t-${name}`, name, hierarchyLevel: 0 });
    const result = await runJiraSetup(jira, memorySettings(), request, 'admin-1', now);
    expect(result.ok).toBe(true);
    expect(jira.writes().filter((c) => c.path === '/rest/api/3/issuetype')).toHaveLength(3);
    const scheme = jira.schemes.find((s) => s.name === SCHEME_NAME)!;
    expect(scheme.typeIds).toContain('t-Production Disruption');
  });

  it('never changes an existing project that lacks the issue types', async () => {
    const jira = new FakeAtlassian();
    jira.projects.push({ id: '10100', key: 'QRN', name: 'Someone else', schemeId: '10000', lead: 'x' });
    const preview = await previewJiraSetup(jira, request);
    expect(preview.ok).toBe(false);
    const result = await runJiraSetup(jira, memorySettings(), request, 'admin-1', now);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Production Disruption');
    expect(jira.writes()).toEqual([]);
  });

  it('refuses a type of the same name at another level, and a bad key', async () => {
    const jira = new FakeAtlassian();
    jira.issueTypes.push({ id: 'e1', name: 'Quality Hold', hierarchyLevel: 1 });
    expect((await previewJiraSetup(jira, request)).ok).toBe(false);
    expect((await runJiraSetup(jira, memorySettings(), request, 'admin-1', now)).ok).toBe(false);
    expect(jira.writes()).toEqual([]);
    expect(checkRequest({ projectKey: 'q', projectName: 'x' }).ok).toBe(false);
    expect(checkRequest({ projectKey: 'qrn2', projectName: 'Qorren' })).toEqual({ ok: true, key: 'QRN2', name: 'Qorren' });
    expect((await runJiraSetup(jira, memorySettings(), request, null, now)).ok).toBe(false);
  });

  it("maps an existing project's issue types, only to types of that project", async () => {
    const jira = new FakeAtlassian();
    jira.projects.push({ id: '10200', key: 'OPS', name: 'Operations', schemeId: '10000', lead: 'x' });
    const types = await getProjectIssueTypes(jira, 'OPS');
    expect(types?.issueTypes.map((t) => t.name)).toEqual(['Task']);
    const store = memorySettings();
    const all = (id: string) => Object.fromEntries(Object.keys(ROLE_NAMES).map((r) => [r, id]));
    expect((await mapJiraProject(jira, store, { projectKey: 'OPS', issueTypes: all('10000') }, 'admin-1', now)).ok).toBe(false);
    const ok = await mapJiraProject(jira, store, { projectKey: 'OPS', issueTypes: all('10001') }, 'admin-1', now);
    expect(ok.ok).toBe(true);
    expect(jira.writes()).toEqual([]);
    const status = await jiraSetupStatus(jira, store, true);
    expect(status.project).toMatchObject({ key: 'OPS', how: 'MAPPED' });
    expect(status.project?.issueTypes.every((t) => t.name === 'Task')).toBe(true);
  });
});
