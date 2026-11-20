// Resolvers behind the UI Kit pages. Each page gets its own function, so the global page can't call
// what only the admin page offers. Resolvers have 25 seconds and never run migrations themselves:
// they read status and queue jobs.

import { makeResolver, type Request } from '@forge/resolver';
import { asUserClient, CONFLUENCE_SCOPES, hasScopes, isJiraAdmin, JIRA_SCOPES } from './atlassian/client';
import { kvsSettings } from './atlassian/settings';
import {
  confluenceReady,
  confluenceStatus,
  linkPolicyPage,
  listPages,
  listSpaces,
  policyTargets,
  setSpace,
  unlinkPolicyPage,
  writeDecisionPage,
  type DecisionPageResult,
} from './confluence/pages';
import { forgeExecute } from './data/db';
import { readDataJobRecord } from './data/job-record';
import { canStartDataJob, computeDataJobStatus } from './data/job-status';
import { readPlantOverview } from './data/overview';
import { decodeUpload } from './data/upload';
import { TABLES } from './db/migrations';
import { LATEST_MIGRATION, listExistingTables } from './db/migrate';
import { MAX_EVENT_BODY_BYTES, eventBodyBytes, queueDataJob, queueScenarioRun, queueSchemaMigration, type DataJobBody } from './jobs/queue';
import { getProjectIssueTypes, jiraSetupStatus, listJiraProjects, mapJiraProject, previewJiraSetup, runJiraSetup } from './jira/setup';
import { confirmActions, getActionProposals, syncActionStatuses } from './planning/confirm-actions';
import { decide } from './planning/decisions';
import { recordDisruption } from './planning/disruptions';
import { readHome } from './planning/home';
import { readIssuePanel } from './planning/issue-panel';
import { getDisruption, getDisruptionFormOptions, getWhatIfOptions, listDisruptions } from './planning/read';
import { getOrderImpact } from './planning/order-impact';
import { getOptionTimeline } from './planning/timeline';
import { getFigureWorking } from './planning/working';
import type { FigureWorking, OrderImpact } from './shared/working';
import type { OptionTimeline } from './shared/timeline';
import { createWhatIf, recomputeDisruption, type ScenarioRunBody } from './planning/scenarios';
import { asUserGraph } from './graph/related';
import { readRelatedGraph } from './graph/related-graph';
import { findSimilarDecisions } from './planning/similar';
import { readSetupRecord } from './setup/record';
import { canRetryNow, computeSetupStatus, shouldRequeue } from './setup/status';
import type { DataJobStatus, PlantOverview, StartJobResult } from './shared/data';
import type { RelatedWorkView } from './shared/related-graph';
import type { AgentActivity, DisruptionDetail, DisruptionFormOptions, DisruptionList, HomeView, SaveResult, SimilarDecision, WhatIfOptions } from './shared/planning';
import { readAgentActivity } from './rovo/steps';
import { askCase, kvsRuns, readTestState, scoreAnswer, startRun } from './rovo/test-runs';
import type { AgentTestResult, AgentTestRun, AgentTestState } from './shared/agent-test';
import type {
  ActionProposals,
  ActionResult,
  ConfirmActionsResult,
  ConfluencePageList,
  ConfluenceSetupStatus,
  ConfluenceSpaceList,
  DecisionView,
  IssuePanelData,
  JiraProjectList,
  JiraSetupPreview,
  JiraSetupStatus,
  PolicyTargets,
  ProjectIssueTypes,
} from './shared/integrations';
import type {
  AdminPageResolvers,
  GlobalPageResolvers,
  IssuePanelResolvers,
  RunSetupAgainResult,
  SetupStatus,
} from './shared/setup';

const EXPECTED_TABLES = TABLES;
const NOT_ADMIN = 'Only a Jira admin can change Qorren settings or plant data.';
const log = (line: string) => console.log(`[qorren-setup] ${line}`);

/**
 * Reads setup status. If setup is unfinished and nothing is queued or running (the install event was
 * missed, or a minor version added a migration, which sends no upgrade event), it queues the
 * migration.
 */
async function getSetupStatus(): Promise<SetupStatus> {
  const record = await readSetupRecord();
  // Once setup is complete the table count isn't needed, so the usual page load skips the SQL call.
  const tables = record.schemaVersion === LATEST_MIGRATION ? [] : await listExistingTables(log);
  const status = computeSetupStatus(EXPECTED_TABLES, LATEST_MIGRATION, tables, record);
  if (shouldRequeue(status, record, Date.now())) {
    await queueSchemaMigration('SETUP_PAGE');
    log('Setup unfinished and nothing queued: schema migration queued');
  }
  return status;
}

/**
 * Safe to call repeatedly: the migration is idempotent, only one runs at a time, and a request within
 * a minute of the last queued run is ignored. The admin page is shown only to Jira admins.
 */
async function runSetupAgain(): Promise<RunSetupAgainResult> {
  if (!(await isJiraAdmin(asUserClient()))) return { queued: false };
  const record = await readSetupRecord();
  if (!canRetryNow(record, Date.now())) return { queued: false };
  await queueSchemaMigration('ADMIN_RETRY');
  log('Admin asked to run setup again: schema migration queued');
  return { queued: true };
}

async function getDataJobStatus(): Promise<DataJobStatus> {
  return computeDataJobStatus(await readDataJobRecord(), Date.now());
}

/** The overview reads core tables, so it waits for setup; before any import every list is empty. */
async function getPlantOverview(): Promise<PlantOverview> {
  const job = await getDataJobStatus();
  if ((await readSetupRecord()).schemaVersion !== LATEST_MIGRATION) {
    return {
      counts: { orders: 0, items: 0, machines: 0, workCenters: 0, purchaseLines: 0 },
      orders: [],
      batches: [],
      issues: [],
      issueCounts: { errors: 0, warnings: 0 },
      truncated: { orders: false, batches: false, issues: false },
      job,
    };
  }
  return readPlantOverview(forgeExecute, job);
}

/**
 * Queues a plant data job unless setup is unfinished or another data job is queued or running. The
 * admin page is shown only to Jira admins (jira:adminPage), as for runSetupAgain.
 */
async function startDataJob(body: DataJobBody): Promise<StartJobResult> {
  if (!(await isJiraAdmin(asUserClient()))) return { queued: false, message: NOT_ADMIN };
  if ((await readSetupRecord()).schemaVersion !== LATEST_MIGRATION) {
    return { queued: false, message: 'Qorren is still setting up its tables. Try again when setup is complete.' };
  }
  if (!canStartDataJob(await getDataJobStatus())) {
    return { queued: false, message: 'A data import is already running. Wait for it to finish.' };
  }
  if (eventBodyBytes(body) > MAX_EVENT_BODY_BYTES) {
    return { queued: false, message: 'The file is too large to import in one go. Split it into smaller files.' };
  }
  await queueDataJob(body);
  return { queued: true };
}

async function loadSamplePlant(request: Request): Promise<StartJobResult> {
  const result = await startDataJob({ type: 'LOAD_SAMPLE_PLANT', startedBy: accountIdOf(request) });
  if (result.queued) log('Admin asked to load the sample plant: queued');
  return result;
}

async function uploadCsv(request: Request): Promise<StartJobResult> {
  const upload = decodeUpload(request.payload);
  if (!upload.ok) return { queued: false, message: upload.message };
  const result = await startDataJob({
    type: 'IMPORT_CSV',
    table: upload.table,
    fileName: upload.fileName,
    text: upload.text,
    startedBy: accountIdOf(request),
  });
  if (result.queued) log(`Admin uploaded a CSV for ${upload.table}: queued`);
  return result;
}

function accountIdOf(request: Request): string | null {
  const id: unknown = request.context?.accountId;
  return typeof id === 'string' && id !== '' ? id.slice(0, 128) : null;
}

/* Overview and Disruptions pages. Every write takes the account from the Forge context, never from the payload. */

const NOT_READY = 'Qorren is still setting up its tables. Try again when setup is complete.';
const setupReady = async () => (await readSetupRecord()).schemaVersion === LATEST_MIGRATION;
const pushScenarioRun = (body: ScenarioRunBody) => queueScenarioRun(body);
const planLog = (line: string) => console.log(`[qorren-planning] ${line}`);

async function listDisruptionsResolver(): Promise<DisruptionList> {
  if (!(await setupReady())) return { plants: [], disruptions: [], truncated: false, ordersAtRisk: 0 };
  return listDisruptions(forgeExecute, new Date());
}

async function getHomeResolver(): Promise<HomeView> {
  if (!(await setupReady())) return { plant: null, openActions: [], openActionCount: 0, recentDecisions: [], dataQuality: { errors: 0, warnings: 0, lastImport: null } };
  return readHome(forgeExecute);
}

async function getDisruptionFormOptionsResolver(request: Request): Promise<DisruptionFormOptions> {
  if (!(await setupReady())) return { plant: null, purchaseLines: [], machines: [], items: [], orders: [] };
  return getDisruptionFormOptions(forgeExecute, payloadOf(request).plantId);
}

async function recordDisruptionResolver(request: Request): Promise<SaveResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  const result = await recordDisruption(forgeExecute, request.payload, accountIdOf(request), new Date(), pushScenarioRun);
  if (result.ok) planLog(`Disruption recorded and its scenarios queued: ${result.id}`);
  return result;
}

async function getDisruptionResolver(request: Request): Promise<DisruptionDetail | null> {
  if (!(await setupReady())) return null;
  const detail = await getDisruption(forgeExecute, payloadOf(request).disruptionId, new Date());
  if (!detail) return null;
  return { ...detail, confluence: confluenceReady() && (await kvsSettings.readConfluence()) !== null };
}

async function recomputeDisruptionResolver(request: Request): Promise<SaveResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  const result = await recomputeDisruption(forgeExecute, payloadOf(request).disruptionId, accountIdOf(request), new Date(), pushScenarioRun);
  if (result.ok) planLog(`Scenarios queued again for ${result.id}`);
  return result;
}

async function getWhatIfOptionsResolver(request: Request): Promise<WhatIfOptions> {
  if (!(await setupReady())) return { operations: [], machines: [] };
  return getWhatIfOptions(forgeExecute, payloadOf(request).disruptionId);
}

async function createWhatIfResolver(request: Request): Promise<SaveResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  const result = await createWhatIf(forgeExecute, request.payload, accountIdOf(request), 'QORREN_UI', new Date(), pushScenarioRun);
  if (result.ok) planLog(`What-if queued: ${result.id}`);
  return result;
}

/*
 * Phase 4: decisions, Jira actions and the Confluence decision record. Jira and Confluence are called
 * as the user, so their permissions apply; the account always comes from the Forge context. Forge's
 * consent error (NeedsAuthenticationError) is never caught here, so the platform can ask the user.
 */

const JIRA_NOT_GRANTED = 'This version of Qorren is waiting for a Jira admin to accept its new permissions (Jira settings > Apps > Manage apps).';

async function decideResolver(request: Request): Promise<SaveResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  const result = await decide(forgeExecute, request.payload, accountIdOf(request), new Date());
  if (result.ok) planLog(`Decision recorded: ${result.id}`);
  return result;
}

async function getActionProposalsResolver(request: Request): Promise<ActionProposals | null> {
  if (!(await setupReady())) return null;
  const proposals = await getActionProposals(forgeExecute, kvsSettings, payloadOf(request).decisionId);
  return proposals && !hasScopes(JIRA_SCOPES) ? { ...proposals, jiraReady: false } : proposals;
}

async function confirmActionsResolver(request: Request): Promise<ConfirmActionsResult> {
  const started = Date.now();
  if (!(await setupReady())) return { ok: false, message: NOT_READY, created: [] };
  if (!hasScopes(JIRA_SCOPES)) return { ok: false, message: JIRA_NOT_GRANTED, created: [] };
  const result = await confirmActions(forgeExecute, asUserClient(), kvsSettings, request.payload, accountIdOf(request), new Date(), () => Date.now() - started);
  planLog(`Actions confirmed: ${result.created.length} Jira issues created${result.ok ? '' : ' (stopped early)'}`);
  return result;
}

async function syncActionsResolver(request: Request): Promise<DecisionView[]> {
  if (!(await setupReady())) return [];
  const detail = await getDisruption(forgeExecute, payloadOf(request).disruptionId, new Date());
  if (!detail) return [];
  if (!hasScopes(JIRA_SCOPES)) return detail.decisions;
  return syncActionStatuses(forgeExecute, asUserClient(), detail.decisions, new Date());
}

async function writeDecisionPageResolver(request: Request): Promise<DecisionPageResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  if (!hasScopes(CONFLUENCE_SCOPES)) return { ok: false, message: 'This version of Qorren is waiting for an admin to accept its Confluence permissions.' };
  const result = await writeDecisionPage(forgeExecute, asUserClient(), kvsSettings, request.payload, accountIdOf(request), new Date(), confluenceReady());
  if (result.ok && result.page) planLog(`Decision record page: ${result.page.id}`);
  return result;
}

/* Phase 4, tasks 6 and 7: related work (Teamwork Graph, read as the user) and similar past decisions. */

async function getSimilarDecisionsResolver(request: Request): Promise<SimilarDecision[]> {
  if (!(await setupReady())) return [];
  return findSimilarDecisions(forgeExecute, payloadOf(request).disruptionId);
}

async function getRelatedWorkResolver(request: Request): Promise<RelatedWorkView> {
  // No diagram without the list: when either can't be read, the section shows the sentence alone.
  const none = (message: string): RelatedWorkView => ({ work: { source: 'STORED', message, items: [] }, graph: { nodes: [], edges: [], graphRead: false } });
  if (!(await setupReady())) return none(NOT_READY);
  const id = payloadOf(request).disruptionId;
  if (typeof id !== 'string' || id === '' || id.length > 64) return none('That disruption no longer exists.');
  if (!hasScopes(JIRA_SCOPES)) return none(JIRA_NOT_GRANTED);
  // The cloud ID and the account come from the Forge context, never the payload; the account only
  // decides whether the approver's box says "You".
  return readRelatedGraph(forgeExecute, asUserClient(), asUserGraph, id, {
    cloudId: request.context?.cloudId,
    log: (line) => console.log(`[qorren-graph] ${line}`),
    viewerAccountId: accountIdOf(request),
  });
}

/* Phase 4, task 8: the agent's checked summary and its steps on a disruption. */

async function getAgentActivityResolver(request: Request): Promise<AgentActivity> {
  if (!(await setupReady())) return { summary: null, steps: [] };
  const id = payloadOf(request).disruptionId;
  if (typeof id !== 'string' || id === '' || id.length > 64) return { summary: null, steps: [] };
  return readAgentActivity(forgeExecute, id);
}

/* Show the working: read-only, from what the engine stored for each computed option. */

async function getFigureWorkingResolver(request: Request): Promise<FigureWorking | null> {
  if (!(await setupReady())) return null;
  const p = payloadOf(request);
  return getFigureWorking(forgeExecute, p.scenarioId, p.kpi);
}

async function getOptionTimelineResolver(request: Request): Promise<OptionTimeline | null> {
  if (!(await setupReady())) return null;
  return getOptionTimeline(forgeExecute, payloadOf(request).scenarioId);
}

async function getOrderImpactResolver(request: Request): Promise<OrderImpact | null> {
  if (!(await setupReady())) return null;
  const p = payloadOf(request);
  return getOrderImpact(forgeExecute, p.disruptionId, p.orderId);
}

/*
 * Admin page, Phase 4. jira:adminPage is shown to Jira admins only, but a resolver can be invoked
 * directly, so every write checks the caller's Administer Jira permission first (isJiraAdmin).
 */

const notGranted = (): { ok: false; message: string } => ({ ok: false, message: JIRA_NOT_GRANTED });
const notAdmin = (): { ok: false; message: string } => ({ ok: false, message: NOT_ADMIN });
const isAdmin = () => isJiraAdmin(asUserClient());

async function getJiraSetup(): Promise<JiraSetupStatus> {
  return jiraSetupStatus(asUserClient(), kvsSettings, hasScopes(JIRA_SCOPES));
}

async function previewJiraSetupResolver(request: Request): Promise<JiraSetupPreview> {
  if (!hasScopes(JIRA_SCOPES)) return notGranted();
  return previewJiraSetup(asUserClient(), request.payload);
}

async function runJiraSetupResolver(request: Request): Promise<ActionResult> {
  if (!hasScopes(JIRA_SCOPES)) return notGranted();
  if (!(await isAdmin())) return notAdmin();
  const result = await runJiraSetup(asUserClient(), kvsSettings, request.payload, accountIdOf(request), new Date());
  log(`Jira project setup: ${result.ok ? 'done' : 'refused'}`);
  return result;
}

async function listJiraProjectsResolver(): Promise<JiraProjectList> {
  if (!hasScopes(JIRA_SCOPES)) return { projects: [], truncated: false };
  return listJiraProjects(asUserClient());
}

async function getProjectIssueTypesResolver(request: Request): Promise<ProjectIssueTypes | null> {
  if (!hasScopes(JIRA_SCOPES)) return null;
  return getProjectIssueTypes(asUserClient(), payloadOf(request).projectKey);
}

async function mapJiraProjectResolver(request: Request): Promise<ActionResult> {
  if (!hasScopes(JIRA_SCOPES)) return notGranted();
  if (!(await isAdmin())) return notAdmin();
  const result = await mapJiraProject(asUserClient(), kvsSettings, request.payload, accountIdOf(request), new Date());
  log(`Jira project mapped: ${result.ok ? 'done' : 'refused'}`);
  return result;
}

const CONFLUENCE_UNAVAILABLE: ActionResult = { ok: false, message: 'Confluence is not connected to this site, or its permissions are not accepted yet.' };

async function getConfluenceSetup(): Promise<ConfluenceSetupStatus> {
  if (!(await setupReady())) return { connected: false, scopesGranted: false, space: null, policies: [] };
  return confluenceStatus(forgeExecute, asUserClient(), kvsSettings);
}

async function listConfluenceSpaces(): Promise<ConfluenceSpaceList> {
  if (!confluenceReady()) return { spaces: [], truncated: false };
  return listSpaces(asUserClient());
}

async function setConfluenceSpace(request: Request): Promise<ActionResult> {
  if (!confluenceReady()) return CONFLUENCE_UNAVAILABLE;
  if (!(await isAdmin())) return notAdmin();
  return setSpace(asUserClient(), kvsSettings, request.payload, accountIdOf(request), new Date());
}

async function listConfluencePages(): Promise<ConfluencePageList> {
  if (!confluenceReady()) return { pages: [], truncated: false };
  return listPages(asUserClient(), kvsSettings);
}

async function getPolicyTargets(): Promise<PolicyTargets> {
  if (!(await setupReady())) return { items: [], workCenters: [] };
  return policyTargets(forgeExecute);
}

async function linkPolicyPageResolver(request: Request): Promise<ActionResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  if (!confluenceReady()) return CONFLUENCE_UNAVAILABLE;
  if (!(await isAdmin())) return notAdmin();
  return linkPolicyPage(forgeExecute, asUserClient(), kvsSettings, request.payload);
}

async function unlinkPolicyPageResolver(request: Request): Promise<ActionResult> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  if (!(await isAdmin())) return notAdmin();
  return unlinkPolicyPage(forgeExecute, request.payload);
}

/* Admin page, Phase 4, task 9: the agent test set. Admins only, reads included: answers are kept. */

const NOT_ADMIN_TEST = { ok: false as const, message: NOT_ADMIN };

async function getAgentTests(): Promise<AgentTestState | null> {
  if (!(await isAdmin())) return null;
  return readTestState(kvsRuns);
}

async function startAgentTestRun(request: Request): Promise<AgentTestResult<AgentTestRun>> {
  if (!(await isAdmin())) return NOT_ADMIN_TEST;
  return startRun(kvsRuns, payloadOf(request).label, accountIdOf(request), new Date());
}

async function askAgentTestCase(request: Request): Promise<AgentTestResult<AgentTestRun>> {
  if (!(await isAdmin())) return NOT_ADMIN_TEST;
  const p = payloadOf(request);
  return askCase(kvsRuns, p.runId, p.caseId, accountIdOf(request), new Date());
}

async function scoreAgentTestCase(request: Request): Promise<AgentTestResult<AgentTestRun>> {
  if (!(await setupReady())) return { ok: false, message: NOT_READY };
  if (!(await isAdmin())) return NOT_ADMIN_TEST;
  const p = payloadOf(request);
  return scoreAnswer(kvsRuns, forgeExecute, { runId: p.runId, caseId: p.caseId, answer: p.answer }, new Date());
}

/* Issue panel. The issue key is the panel's own context, never the payload. */

async function getIssuePanel(request: Request): Promise<IssuePanelData> {
  if (!(await setupReady())) return { state: 'SETTING_UP' };
  const extension = (request.context as { extension?: { issue?: { key?: unknown } } } | undefined)?.extension;
  return readIssuePanel(forgeExecute, extension?.issue?.key, new Date());
}

function payloadOf(request: Request): Record<string, unknown> {
  return typeof request.payload === 'object' && request.payload !== null ? (request.payload as Record<string, unknown>) : {};
}

export const globalPageHandler = makeResolver<GlobalPageResolvers>({
  getSetupStatus,
  getPlantOverview,
  listDisruptions: listDisruptionsResolver,
  getHome: getHomeResolver,
  getDisruptionFormOptions: getDisruptionFormOptionsResolver,
  recordDisruption: recordDisruptionResolver,
  getDisruption: getDisruptionResolver,
  recomputeDisruption: recomputeDisruptionResolver,
  getWhatIfOptions: getWhatIfOptionsResolver,
  createWhatIf: createWhatIfResolver,
  decide: decideResolver,
  getActionProposals: getActionProposalsResolver,
  confirmActions: confirmActionsResolver,
  syncActions: syncActionsResolver,
  writeDecisionPage: writeDecisionPageResolver,
  getSimilarDecisions: getSimilarDecisionsResolver,
  getRelatedWork: getRelatedWorkResolver,
  getAgentActivity: getAgentActivityResolver,
  getFigureWorking: getFigureWorkingResolver,
  getOrderImpact: getOrderImpactResolver,
  getOptionTimeline: getOptionTimelineResolver,
});
export const adminPageHandler = makeResolver<AdminPageResolvers>({
  getSetupStatus,
  getPlantOverview,
  runSetupAgain,
  getDataJobStatus,
  loadSamplePlant,
  uploadCsv,
  getJiraSetup,
  previewJiraSetup: previewJiraSetupResolver,
  runJiraSetup: runJiraSetupResolver,
  listJiraProjects: listJiraProjectsResolver,
  getProjectIssueTypes: getProjectIssueTypesResolver,
  mapJiraProject: mapJiraProjectResolver,
  getConfluenceSetup,
  listConfluenceSpaces,
  setConfluenceSpace,
  listConfluencePages,
  getPolicyTargets,
  linkPolicyPage: linkPolicyPageResolver,
  unlinkPolicyPage: unlinkPolicyPageResolver,
  getAgentTests,
  startAgentTestRun,
  askAgentTestCase,
  scoreAgentTestCase,
});
export const issuePanelHandler = makeResolver<IssuePanelResolvers>({ getIssuePanel });
