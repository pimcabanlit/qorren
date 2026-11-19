// The contract between the setup resolvers and the screens that show setup progress.
// Imported by both the backend (src/resolvers.ts) and the UI Kit frontend (src/frontend), so a
// mismatch between them fails the type check.

import type { DataJobStatus, PlantOverview, StartJobResult, UploadCsvRequest } from './data';
import type {
  ActionResult,
  ConfluencePageList,
  ConfluenceSetupStatus,
  ConfluenceSpaceList,
  IssuePanelData,
  JiraProjectList,
  JiraSetupPreview,
  JiraSetupRequest,
  JiraSetupStatus,
  LinkPolicyRequest,
  MapProjectRequest,
  PolicyKind,
  PolicyTargets,
  ProjectIssueTypes,
} from './integrations';
import type { PlanningResolvers } from './planning';
import type { AgentTestResult, AgentTestRun, AgentTestState } from './agent-test';

/** Where the one-time schema setup of this installation stands. */
export type SetupState = 'SETTING_UP' | 'READY' | 'FAILED';

export interface SetupStatus {
  state: SetupState;
  /** Tables created so far. */
  tablesReady: number;
  /** Tables the data dictionary defines. */
  tablesTotal: number;
  /** For FAILED: what went wrong, in a short line that is safe to show to an admin. */
  error?: string;
}

export interface RunSetupAgainResult {
  /** False when a run was queued less than a minute ago, so this request was not needed. */
  queued: boolean;
}

/** Resolver functions both pages have. */
export type SetupResolvers = {
  getSetupStatus: () => SetupStatus;
  /** Production orders, import batches and quality issues; empty lists before any data is loaded. */
  getPlantOverview: () => PlantOverview;
};

/** Resolver functions behind the global page: the plant overview and the Disruptions page. */
export type GlobalPageResolvers = SetupResolvers & PlanningResolvers;

/** Resolver functions behind the admin page. */
export type AdminPageResolvers = SetupResolvers & {
  runSetupAgain: () => RunSetupAgainResult;
  getDataJobStatus: () => DataJobStatus;
  /** Queues the sample plant load through the same CSV import as any other data. */
  loadSamplePlant: () => StartJobResult;
  /** Checks the file and queues its import. */
  uploadCsv: (request: UploadCsvRequest) => StartJobResult;
  /* Phase 4: the Jira project. Reads change nothing; runJiraSetup and mapJiraProject follow a confirm. */
  getJiraSetup: () => JiraSetupStatus;
  previewJiraSetup: (request: JiraSetupRequest) => JiraSetupPreview;
  runJiraSetup: (request: JiraSetupRequest) => ActionResult;
  listJiraProjects: () => JiraProjectList;
  getProjectIssueTypes: (request: { projectKey: string }) => ProjectIssueTypes | null;
  mapJiraProject: (request: MapProjectRequest) => ActionResult;
  /* Phase 4: Confluence, when it is connected. */
  getConfluenceSetup: () => ConfluenceSetupStatus;
  listConfluenceSpaces: () => ConfluenceSpaceList;
  setConfluenceSpace: (request: { spaceId: string }) => ActionResult;
  listConfluencePages: () => ConfluencePageList;
  getPolicyTargets: () => PolicyTargets;
  linkPolicyPage: (request: LinkPolicyRequest) => ActionResult;
  unlinkPolicyPage: (request: { pageId: string; kind: PolicyKind }) => ActionResult;
  /* Phase 4, task 9: the agent test set. Null for anyone who is not a Jira admin. */
  getAgentTests: () => AgentTestState | null;
  startAgentTestRun: (request: { label: string }) => AgentTestResult<AgentTestRun>;
  /** Records the time; the page then opens the question in Rovo. */
  askAgentTestCase: (request: { runId: string; caseId: string }) => AgentTestResult<AgentTestRun>;
  scoreAgentTestCase: (request: { runId: string; caseId: string; answer: string }) => AgentTestResult<AgentTestRun>;
};

/** Resolver functions behind the Jira issue panel. The issue comes from the panel's context. */
export type IssuePanelResolvers = {
  getIssuePanel: () => IssuePanelData;
};
