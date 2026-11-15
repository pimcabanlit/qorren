// Where Qorren writes in Jira and Confluence: the project and its issue types per role, and the
// Confluence space. Small app settings, so they live in Forge KVS, not SQL. Only the admin page writes
// them (jira:adminPage is shown to Jira admins only).

import { kvs } from '@forge/kvs';

/** What each Qorren issue type is for. */
export const ISSUE_ROLES = ['PRODUCTION_DISRUPTION', 'MATERIAL_SHORTAGE', 'EQUIPMENT_DOWNTIME', 'QUALITY_HOLD', 'OPERATIONAL_ACTION'] as const;
export type IssueRole = (typeof ISSUE_ROLES)[number];

/** The issue type names the setup creates (architecture.md, Jira). */
export const ROLE_NAMES: Record<IssueRole, string> = {
  PRODUCTION_DISRUPTION: 'Production Disruption',
  MATERIAL_SHORTAGE: 'Material Shortage',
  EQUIPMENT_DOWNTIME: 'Equipment Downtime',
  QUALITY_HOLD: 'Quality Hold',
  OPERATIONAL_ACTION: 'Operational Action',
};

export interface JiraSettings {
  projectId: string;
  projectKey: string;
  projectName: string;
  /** Issue type ID per role. */
  issueTypes: Record<IssueRole, string>;
  /** CREATED by Qorren's setup, or MAPPED to an existing project. */
  how: 'CREATED' | 'MAPPED';
  savedBy: string;
  savedAt: string;
}

export interface ConfluenceSettings {
  spaceId: string;
  spaceKey: string;
  spaceName: string;
  savedBy: string;
  savedAt: string;
}

const JIRA_KEY = 'qorren:settings:jira';
const CONFLUENCE_KEY = 'qorren:settings:confluence';

export interface SettingsStore {
  readJira: () => Promise<JiraSettings | null>;
  saveJira: (s: JiraSettings) => Promise<void>;
  readConfluence: () => Promise<ConfluenceSettings | null>;
  saveConfluence: (s: ConfluenceSettings) => Promise<void>;
}

export const kvsSettings: SettingsStore = {
  readJira: async () => (await kvs.get<JiraSettings>(JIRA_KEY)) ?? null,
  saveJira: async (s) => {
    await kvs.set(JIRA_KEY, s);
  },
  readConfluence: async () => (await kvs.get<ConfluenceSettings>(CONFLUENCE_KEY)) ?? null,
  saveConfluence: async (s) => {
    await kvs.set(CONFLUENCE_KEY, s);
  },
};

/** An in-memory store, for tests. */
export function memorySettings(): SettingsStore {
  let jira: JiraSettings | null = null;
  let confluence: ConfluenceSettings | null = null;
  return {
    readJira: async () => jira,
    saveJira: async (s) => {
      jira = s;
    },
    readConfluence: async () => confluence,
    saveConfluence: async (s) => {
      confluence = s;
    },
  };
}
