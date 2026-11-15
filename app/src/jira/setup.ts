// Phase 4, task 1: the Jira project Qorren writes to. The admin page either creates a Qorren project
// with its five issue types (after the admin confirms what will be created), or maps an existing
// project's issue types to Qorren's roles. Every step looks before it creates, by name or key, so
// running setup again finds what is there and changes nothing.
//
// Creating, in order: the issue types that don't exist yet (global, base level), an issue type scheme
// named "Qorren issue types" with the five, then a company-managed business project that uses the
// scheme, with the admin as lead. A run that stops halfway is finished by the next one. An existing
// project is never changed: if it lacks a type, the admin maps it or picks another key.

import { route } from '@forge/api';
import { jiraCall, rethrowAuth, type Atlassian } from '../atlassian/client';
import { ISSUE_ROLES, ROLE_NAMES, type IssueRole, type JiraSettings, type SettingsStore } from '../atlassian/settings';
import type { ActionResult, JiraProjectList, JiraSetupPreview, JiraSetupRequest, JiraSetupStatus, MapProjectRequest, ProjectIssueTypes } from '../shared/integrations';

export const SCHEME_NAME = 'Qorren issue types';
export const DEFAULT_PROJECT = { key: 'QRN', name: 'Qorren' };

interface IssueType {
  id: string;
  name: string;
  hierarchyLevel: number;
  /** Set for a team-managed project's own types, which other projects can't use. */
  scope?: unknown;
}

interface Project {
  id: string;
  key: string;
  name: string;
  issueTypes: IssueType[];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Jira's default key rule: a capital letter, then capitals or digits, 2 to 10 in all. */
export function checkRequest(input: unknown): { ok: true; key: string; name: string } | { ok: false; message: string } {
  const r = (typeof input === 'object' && input !== null ? input : {}) as Partial<JiraSetupRequest>;
  const key = typeof r.projectKey === 'string' ? r.projectKey.trim().toUpperCase() : '';
  const name = typeof r.projectName === 'string' ? r.projectName.trim() : '';
  if (!/^[A-Z][A-Z0-9]{1,9}$/.test(key)) return { ok: false, message: 'A project key is 2 to 10 capital letters or digits, starting with a letter, such as QRN.' };
  if (name === '' || name.length > 80) return { ok: false, message: 'Give the project a name of up to 80 characters.' };
  return { ok: true, key, name };
}

async function getProject(atl: Atlassian, key: string): Promise<Project | null> {
  try {
    const p = (await jiraCall(atl, route`/rest/api/3/project/${key}`)) as { id: string; key: string; name: string; issueTypes?: IssueType[] };
    return { id: String(p.id), key: p.key, name: p.name, issueTypes: (p.issueTypes ?? []).map((t) => ({ ...t, id: String(t.id) })) };
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

async function globalIssueTypes(atl: Atlassian): Promise<IssueType[]> {
  const all = (await jiraCall(atl, route`/rest/api/3/issuetype`)) as IssueType[];
  return all.filter((t) => !t.scope).map((t) => ({ ...t, id: String(t.id) }));
}

async function findScheme(atl: Atlassian): Promise<{ id: string; typeIds: string[] } | null> {
  const query = new URLSearchParams({ queryString: SCHEME_NAME, maxResults: '50' });
  const page = (await jiraCall(atl, route`/rest/api/3/issuetypescheme?${query}`)) as { values?: Array<{ id: string; name: string }> };
  const scheme = (page.values ?? []).find((s) => s.name === SCHEME_NAME);
  if (!scheme) return null;
  const mappingQuery = new URLSearchParams({ issueTypeSchemeId: String(scheme.id), maxResults: '100' });
  const mapping = (await jiraCall(atl, route`/rest/api/3/issuetypescheme/mapping?${mappingQuery}`)) as { values?: Array<{ issueTypeId: string }> };
  return { id: String(scheme.id), typeIds: (mapping.values ?? []).map((m) => String(m.issueTypeId)) };
}

/** The project's type for each role, by name; null when one is missing. */
function typesByRole(types: IssueType[]): Record<IssueRole, string> | null {
  const out: Partial<Record<IssueRole, string>> = {};
  for (const role of ISSUE_ROLES) {
    const t = types.find((x) => same(x.name, ROLE_NAMES[role]));
    if (!t) return null;
    out[role] = t.id;
  }
  return out as Record<IssueRole, string>;
}

function missingTypes(types: IssueType[]): string[] {
  return ISSUE_ROLES.map((r) => ROLE_NAMES[r]).filter((name) => !types.some((t) => same(t.name, name)));
}

/** Reads what is there and says what "Create" would add. Changes nothing. */
export async function previewJiraSetup(atl: Atlassian, input: unknown): Promise<JiraSetupPreview> {
  const req = checkRequest(input);
  if (!req.ok) return req;
  const project = await getProject(atl, req.key);
  if (project) {
    const missing = missingTypes(project.issueTypes);
    if (missing.length > 0) {
      return {
        ok: false,
        message: `A project with the key ${req.key} already exists, without the issue types ${missing.join(', ')}. Qorren doesn't change an existing project: choose another key, or map that project's issue types below.`,
      };
    }
    return { ok: true, projectKey: project.key, projectName: project.name, projectExists: true, steps: [{ what: `Project ${project.key} with all five issue types`, exists: true }], nothingToCreate: true };
  }
  const types = await globalIssueTypes(atl);
  const steps: Array<{ what: string; exists: boolean }> = [];
  for (const role of ISSUE_ROLES) {
    const t = types.find((x) => same(x.name, ROLE_NAMES[role]));
    if (t && t.hierarchyLevel !== 0) {
      return { ok: false, message: `An issue type named ${ROLE_NAMES[role]} already exists at another level (such as an epic or subtask). Rename it in Jira, or map an existing project below.` };
    }
    steps.push({ what: `Issue type ${ROLE_NAMES[role]}`, exists: Boolean(t) });
  }
  const scheme = await findScheme(atl);
  const typeIds = ISSUE_ROLES.map((role) => types.find((x) => same(x.name, ROLE_NAMES[role]))?.id);
  if (scheme && !typeIds.every((id) => id !== undefined && scheme.typeIds.includes(id))) {
    return { ok: false, message: `An issue type scheme named "${SCHEME_NAME}" exists but lacks some of Qorren's issue types. Add them to it in Jira, or rename it, then check again.` };
  }
  steps.push({ what: `Issue type scheme "${SCHEME_NAME}"`, exists: Boolean(scheme) });
  steps.push({ what: `Project ${req.name} (${req.key}), company-managed, with you as lead`, exists: false });
  return { ok: true, projectKey: req.key, projectName: req.name, projectExists: false, steps, nothingToCreate: false };
}

/**
 * Creates what is missing, in order, then saves the mapping. Each step is safe to repeat: a type,
 * the scheme or the project that already exists is found and used, not created again.
 */
export async function runJiraSetup(atl: Atlassian, store: SettingsStore, input: unknown, accountId: string | null, now: Date): Promise<ActionResult> {
  if (!accountId) return { ok: false, message: 'Qorren could not tell who you are. Reload the page and try again.' };
  const req = checkRequest(input);
  if (!req.ok) return req;
  const created: string[] = [];

  let project = await getProject(atl, req.key);
  if (!project) {
    // Everything that would stop setup is checked before anything is created.
    const types = await globalIssueTypes(atl);
    const ids: Partial<Record<IssueRole, string>> = {};
    for (const role of ISSUE_ROLES) {
      const found = types.find((x) => same(x.name, ROLE_NAMES[role]));
      if (found && found.hierarchyLevel !== 0) return { ok: false, message: `An issue type named ${ROLE_NAMES[role]} already exists at another level. Rename it in Jira first.` };
      if (found) ids[role] = found.id;
    }
    let scheme = await findScheme(atl);
    const schemeFits = (s: { typeIds: string[] }) => ISSUE_ROLES.every((r) => ids[r] !== undefined && s.typeIds.includes(ids[r]!));
    if (scheme && !schemeFits(scheme)) {
      return { ok: false, message: `An issue type scheme named "${SCHEME_NAME}" exists but lacks some of Qorren's issue types. Add them to it in Jira, or rename it, then run setup again.` };
    }

    // 1. The issue types still missing.
    for (const role of ISSUE_ROLES) {
      if (ids[role]) continue;
      const t = (await jiraCall(atl, route`/rest/api/3/issuetype`, 'POST', {
        name: ROLE_NAMES[role],
        description: role === 'OPERATIONAL_ACTION' ? 'A follow-up action from a Qorren decision.' : 'A production disruption tracked by Qorren.',
        hierarchyLevel: 0,
      })) as { id: string };
      ids[role] = String(t.id);
      created.push(`issue type ${ROLE_NAMES[role]}`);
    }
    const typeIds = ISSUE_ROLES.map((r) => ids[r]!);

    // 2. The scheme.
    if (!scheme) {
      const s = (await jiraCall(atl, route`/rest/api/3/issuetypescheme`, 'POST', {
        name: SCHEME_NAME,
        description: "Qorren's issue types: disruptions and the actions decided for them.",
        defaultIssueTypeId: ids.PRODUCTION_DISRUPTION,
        issueTypeIds: typeIds,
      })) as { issueTypeSchemeId: string };
      scheme = { id: String(s.issueTypeSchemeId), typeIds };
      created.push(`issue type scheme "${SCHEME_NAME}"`);
    }

    // 3. The project. A template can't be combined with a scheme, so none is sent.
    await jiraCall(atl, route`/rest/api/3/project`, 'POST', {
      key: req.key,
      name: req.name,
      projectTypeKey: 'business',
      leadAccountId: accountId,
      issueTypeScheme: Number(scheme.id),
      description: 'Production disruptions and the follow-up actions Qorren creates after a planner approves a decision.',
    });
    created.push(`project ${req.key}`);
    project = await getProject(atl, req.key);
    if (!project) return { ok: false, message: `Jira created project ${req.key} but Qorren could not read it back. Reload the page in a moment.` };
  }

  const roles = typesByRole(project.issueTypes);
  if (!roles) {
    return { ok: false, message: `Project ${project.key} lacks the issue types ${missingTypes(project.issueTypes).join(', ')}. Choose another key, or map that project's issue types below.` };
  }
  const previous = await store.readJira();
  const unchanged = previous?.projectId === project.id && ISSUE_ROLES.every((r) => previous.issueTypes[r] === roles[r]);
  await store.saveJira({
    projectId: project.id,
    projectKey: project.key,
    projectName: project.name,
    issueTypes: roles,
    how: created.length > 0 ? 'CREATED' : previous?.projectId === project.id ? previous.how : 'MAPPED',
    savedBy: accountId,
    savedAt: now.toISOString(),
  });
  if (created.length > 0) return { ok: true, message: `Created ${created.join(', ')}. Qorren will create its issues in ${project.key}.` };
  return { ok: true, message: unchanged ? `Project ${project.key} and its issue types are already set up. Nothing was changed.` : `Found project ${project.key} with all five issue types. Nothing was created in Jira; Qorren will use it.` };
}

/** Projects the admin can browse, for "map an existing project". */
export async function listJiraProjects(atl: Atlassian): Promise<JiraProjectList> {
  const query = new URLSearchParams({ maxResults: '50', orderBy: 'name' });
  const page = (await jiraCall(atl, route`/rest/api/3/project/search?${query}`)) as { values?: Array<{ id: string; key: string; name: string }>; isLast?: boolean };
  return { projects: (page.values ?? []).map((p) => ({ id: String(p.id), key: p.key, name: p.name })), truncated: page.isLast === false };
}

export async function getProjectIssueTypes(atl: Atlassian, projectKey: unknown): Promise<ProjectIssueTypes | null> {
  const key = typeof projectKey === 'string' ? projectKey.trim().toUpperCase() : '';
  if (!/^[A-Z][A-Z0-9_]{1,30}$/.test(key)) return null;
  const project = await getProject(atl, key);
  if (!project) return null;
  const types = project.issueTypes.filter((t) => t.hierarchyLevel === 0);
  const suggested = Object.fromEntries(ISSUE_ROLES.map((r) => [r, types.find((t) => same(t.name, ROLE_NAMES[r]))?.id ?? null])) as Record<IssueRole, string | null>;
  return { issueTypes: types.map((t) => ({ id: t.id, name: t.name })), suggested };
}

/** Saves an existing project's types as Qorren's. Each must be one of the project's base-level types. */
export async function mapJiraProject(atl: Atlassian, store: SettingsStore, input: unknown, accountId: string | null, now: Date): Promise<ActionResult> {
  if (!accountId) return { ok: false, message: 'Qorren could not tell who you are. Reload the page and try again.' };
  const r = (typeof input === 'object' && input !== null ? input : {}) as Partial<MapProjectRequest>;
  const key = typeof r.projectKey === 'string' ? r.projectKey.trim().toUpperCase() : '';
  const project = /^[A-Z][A-Z0-9_]{1,30}$/.test(key) ? await getProject(atl, key) : null;
  if (!project) return { ok: false, message: 'Choose a project you can see in Jira.' };
  const allowed = new Set(project.issueTypes.filter((t) => t.hierarchyLevel === 0).map((t) => t.id));
  const chosen = (typeof r.issueTypes === 'object' && r.issueTypes !== null ? r.issueTypes : {}) as Record<string, unknown>;
  const roles: Partial<Record<IssueRole, string>> = {};
  for (const role of ISSUE_ROLES) {
    const id = chosen[role];
    if (typeof id !== 'string' || !allowed.has(id)) return { ok: false, message: `Choose one of ${project.key}'s issue types for ${ROLE_NAMES[role]}.` };
    roles[role] = id;
  }
  await store.saveJira({
    projectId: project.id,
    projectKey: project.key,
    projectName: project.name,
    issueTypes: roles as Record<IssueRole, string>,
    how: 'MAPPED',
    savedBy: accountId,
    savedAt: now.toISOString(),
  });
  return { ok: true, message: `Qorren will create its issues in ${project.key}, with the issue types you chose. Nothing was changed in Jira.` };
}

/** The saved project, with each type's name read from Jira (a renamed type shows its new name). */
export async function jiraSetupStatus(atl: Atlassian, store: SettingsStore, scopesGranted: boolean): Promise<JiraSetupStatus> {
  const s = await store.readJira();
  if (!s) return { scopesGranted, project: null };
  let names = new Map<string, string>();
  if (scopesGranted) {
    const project = await getProject(atl, s.projectKey).catch((error: unknown) => {
      rethrowAuth(error);
      return null;
    });
    names = new Map((project?.issueTypes ?? []).map((t) => [t.id, t.name]));
  }
  return {
    scopesGranted,
    project: {
      key: s.projectKey,
      name: s.projectName,
      how: s.how,
      issueTypes: ISSUE_ROLES.map((role) => ({ role, id: s.issueTypes[role], name: names.get(s.issueTypes[role]) ?? ROLE_NAMES[role] })),
    },
  };
}

export type { JiraSettings };
