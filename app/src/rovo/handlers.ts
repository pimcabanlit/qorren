// The Forge entry points of the Qorren planner's actions (manifest.yml, `action` modules). Each one
// takes the account from the Forge context (never from an input), checks that Qorren's tables are
// ready, runs the action, and logs the call as a step in system_agent_step, whatever its outcome. The
// agent gets the action's response; a failure is one plain sentence, with the detail in the log.
// Forge's consent error is not caught, so the platform can ask the user.

import { getAppContext, route } from '@forge/api';
import { asUserClient, hasScopes, isAuthError, jiraCall, JIRA_SCOPES } from '../atlassian/client';
import { confluenceReady } from '../confluence/pages';
import { forgeExecute } from '../data/db';
import { readDataJobRecord } from '../data/job-record';
import { canStartDataJob, computeDataJobStatus } from '../data/job-status';
import { LATEST_MIGRATION } from '../db/migrate';
import { asUserGraph } from '../graph/related';
import { queueScenarioRun } from '../jobs/queue';
import { readSetupRecord } from '../setup/record';
import { findAffectedOrders, findSimilar, getOrderContext, getRelevantPolicies, getScenarioComparison, runScenarios, saveSummary, type AgentDeps, type Inputs, type Outcome } from './agent';
import { getDisruptionBrief, NOTES_SECTION, NOTES_SOURCE } from './brief';
import { proposeDisruption } from './propose';
import { numberValues, textsIn } from './numbers';
import { plain, type ActionResponse } from './respond';
import { logStep } from './steps';
import { testWhatIf } from './what-if';

const log = (line: string) => console.log(`[qorren-rovo] ${line}`);

type ActionContext = { principal?: { accountId?: unknown } } | undefined;
type ActionPayload = Inputs & { context?: { cloudId?: unknown; jira?: { issueKey?: unknown } } };

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,30}-[1-9]\d{0,9}$/;

/** The site's base URL, from Jira's server info read as the user. The page URL in the action's context
 * comes from the browser, so it is not used to build links. */
async function siteUrl(): Promise<string | null> {
  try {
    const info = (await jiraCall(asUserClient(), route`/rest/api/3/serverInfo`)) as { baseUrl?: unknown };
    return typeof info?.baseUrl === 'string' && /^https:\/\/[^/]+$/.test(info.baseUrl) ? info.baseUrl : null;
  } catch (error) {
    if (isAuthError(error)) throw error;
    return null;
  }
}

function globalPagePath(): string | null {
  try {
    const app = getAppContext();
    return `/jira/apps/${app.appAri.appId}/${app.environmentAri.environmentId}`;
  } catch {
    return null;
  }
}

/** Wraps an action: context, readiness, the run, and the step log. Exported for tests through `runAction`. */
export async function runAction(
  key: string,
  run: (deps: AgentDeps, input: Inputs) => Promise<Outcome>,
  payload: unknown,
  context: ActionContext,
  overrides: Partial<AgentDeps> = {},
): Promise<ActionResponse> {
  const accountId = typeof context?.principal?.accountId === 'string' && context.principal.accountId !== '' ? context.principal.accountId : null;
  if (!accountId) return plain('Qorren could not tell who is asking, so it did nothing. Ask again from Rovo while signed in.');
  if ((await readSetupRecord()).schemaVersion !== LATEST_MIGRATION) return plain('Qorren is still setting up its tables on this site. Try again in a few minutes.');
  const p = (typeof payload === 'object' && payload !== null ? payload : {}) as ActionPayload;
  const cloudId = typeof p.context?.cloudId === 'string' ? p.context.cloudId : null;
  const viewed = typeof p.context?.jira?.issueKey === 'string' && ISSUE_KEY.test(p.context.jira.issueKey) ? p.context.jira.issueKey : null;
  const deps: AgentDeps = {
    execute: forgeExecute,
    atl: asUserClient(),
    graph: asUserGraph,
    now: () => new Date(),
    push: queueScenarioRun,
    canComputeInline: async () => canStartDataJob(computeDataJobStatus(await readDataJobRecord(), Date.now())),
    confluenceReady,
    accountId,
    cloudId,
    contextIssueKey: viewed,
    siteUrl: () => (hasScopes(JIRA_SCOPES) ? siteUrl() : Promise.resolve(null)),
    globalPagePath,
    log,
    ...overrides,
  };
  const inputs: Inputs = { ...p };
  delete inputs.context;

  let outcome: Outcome;
  try {
    outcome = await run(deps, inputs);
  } catch (error) {
    if (isAuthError(error)) throw error;
    log(`Action ${key} failed: ${error instanceof Error ? error.message : String(error)}`);
    outcome = { response: plain('Qorren hit a problem answering that. Try again in a moment.'), disruptionId: null, plantId: null, status: 'ERROR', inputSummary: null };
  }
  try {
    await logStep(
      deps.execute,
      {
        plantId: outcome.plantId,
        disruptionId: outcome.disruptionId,
        accountId,
        actionKey: key,
        inputSummary: outcome.inputSummary,
        resultSummary: outcome.response.summary,
        figures: outcome.response.figures,
        numbers: answerNumbers(outcome.response),
        agentText: outcome.agentText ?? null,
        status: outcome.status,
      },
      deps.now(),
    );
  } catch (error) {
    // The answer still goes back; a summary that could not be saved must not look saved.
    log(`Step for ${key} not logged: ${error instanceof Error ? error.message : String(error)}`);
    if (outcome.agentText) return plain('Qorren could not save the summary just now. Try again in a moment.');
  }
  log(`Action ${key}: ${outcome.status}`);
  return outcome.response;
}

/**
 * Every number the agent was told in an answer: its summary, its items and its quoted text, except the
 * agent's own notes from earlier conversations, which are its words, not Qorren's.
 */
export function answerNumbers(response: ActionResponse): string[] {
  // A brief's items are numbered sections: their lines count, their titles ("3. Options") do not.
  const items = response.items
    .filter((i) => !(i && typeof i === 'object' && (i as { section?: unknown }).section === NOTES_SECTION))
    .map((i) => (i && typeof i === 'object' && 'section' in i && 'lines' in i ? (i as { lines: unknown }).lines : i));
  const quoted = (response.quoted ?? []).filter((q) => !q.source.startsWith(NOTES_SOURCE)).map((q) => q.text);
  return numberValues([response.summary, ...textsIn(items), ...quoted]);
}

const handler =
  (key: string, run: (deps: AgentDeps, input: Inputs) => Promise<Outcome>) =>
  (payload: unknown, context: ActionContext): Promise<ActionResponse> =>
    runAction(key, run, payload, context);

export const getDisruptionBriefAction = handler('get-disruption-brief', getDisruptionBrief);
export const findAffectedOrdersAction = handler('find-affected-orders', findAffectedOrders);
export const getScenarioComparisonAction = handler('get-scenario-comparison', getScenarioComparison);
export const getOrderContextAction = handler('get-order-context', getOrderContext);
export const getRelevantPoliciesAction = handler('get-relevant-policies', getRelevantPolicies);
export const proposeDisruptionAction = handler('propose-disruption', proposeDisruption);
export const runScenariosAction = handler('run-scenarios', runScenarios);
export const findSimilarDecisionsAction = handler('find-similar-decisions', findSimilar);
export const testWhatIfAction = handler('test-what-if', testWhatIf);
export const saveInvestigationSummaryAction = handler('save-investigation-summary', saveSummary);
