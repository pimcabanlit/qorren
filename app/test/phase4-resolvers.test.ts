// The Phase 4 resolvers: the account always comes from the Forge context and the issue from the
// panel's context, never from the payload; nothing reaches Jira while this version's permissions are
// not granted; and Forge's consent error reaches the platform untouched.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const readSetupRecord = vi.fn();
const readIssuePanel = vi.fn();
const decide = vi.fn();
const confirmActions = vi.fn();
const runJiraSetup = vi.fn();
const hasScopes = vi.fn();
const isJiraAdmin = vi.fn();
const readRelatedGraph = vi.fn();
const startRun = vi.fn();
const askCase = vi.fn();
const scoreAnswer = vi.fn();
const readTestState = vi.fn();
vi.mock('../src/setup/record', () => ({ readSetupRecord }));
vi.mock('../src/db/migrate', () => ({ LATEST_MIGRATION: 'v069', listExistingTables: vi.fn() }));
vi.mock('../src/planning/issue-panel', () => ({ readIssuePanel }));
vi.mock('../src/rovo/test-runs', () => ({ startRun, askCase, scoreAnswer, readTestState, kvsRuns: {} }));
vi.mock('../src/graph/related-graph', async (original) => ({ ...(await original<typeof import('../src/graph/related-graph')>()), readRelatedGraph }));
vi.mock('../src/planning/decisions', async (original) => ({ ...(await original<typeof import('../src/planning/decisions')>()), decide }));
vi.mock('../src/planning/confirm-actions', async (original) => ({ ...(await original<typeof import('../src/planning/confirm-actions')>()), confirmActions }));
vi.mock('../src/jira/setup', async (original) => ({ ...(await original<typeof import('../src/jira/setup')>()), runJiraSetup }));
vi.mock('../src/atlassian/client', async (original) => ({ ...(await original<typeof import('../src/atlassian/client')>()), hasScopes, isJiraAdmin, asUserClient: () => ({}) }));

const { adminPageHandler, globalPageHandler, issuePanelHandler } = await import('../src/resolvers');

const runtime = { principal: { accountId: 'acc-1' } };

describe('Phase 4 resolvers', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    readSetupRecord.mockResolvedValue({ schemaVersion: 'v069' });
    hasScopes.mockReturnValue(true);
    isJiraAdmin.mockResolvedValue(true);
    for (const f of [readIssuePanel, decide, confirmActions, runJiraSetup, readRelatedGraph, startRun, askCase, scoreAnswer, readTestState]) f.mockReset();
  });

  it('reads the issue from the panel context, not the payload', async () => {
    readIssuePanel.mockResolvedValue({ state: 'NOT_LINKED' });
    await issuePanelHandler({ call: { functionKey: 'getIssuePanel', payload: { issueKey: 'EVIL-1' } }, context: { extension: { issue: { key: 'QRN-2' } } } }, runtime);
    expect(readIssuePanel).toHaveBeenCalledWith(expect.any(Function), 'QRN-2', expect.any(Date));
  });

  it('shows the setting-up state before the tables exist', async () => {
    readSetupRecord.mockResolvedValue({});
    expect(await issuePanelHandler({ call: { functionKey: 'getIssuePanel' }, context: { extension: { issue: { key: 'QRN-2' } } } }, runtime)).toEqual({ state: 'SETTING_UP' });
    expect(readIssuePanel).not.toHaveBeenCalled();
  });

  it('decides as the account in the context', async () => {
    decide.mockResolvedValue({ ok: true, id: 'dec-1' });
    await globalPageHandler({ call: { functionKey: 'decide', payload: { disruptionId: 'd', scenarioId: 's', verdict: 'APPROVE', decidedBy: 'someone-else' } }, context: { accountId: 'spoofed' } }, runtime);
    expect(decide).toHaveBeenCalledWith(expect.any(Function), expect.anything(), 'acc-1', expect.any(Date));
  });

  it('writes nothing to Jira while the new permissions are not granted', async () => {
    hasScopes.mockReturnValue(false);
    const result = await globalPageHandler({ call: { functionKey: 'confirmActions', payload: { decisionId: 'dec-1', actions: [] } }, context: {} }, runtime);
    expect(result).toMatchObject({ ok: false, created: [] });
    expect(confirmActions).not.toHaveBeenCalled();
    const setup = await adminPageHandler({ call: { functionKey: 'runJiraSetup', payload: { projectKey: 'QRN', projectName: 'Qorren' } }, context: {} }, runtime);
    expect(setup).toMatchObject({ ok: false });
    expect(runJiraSetup).not.toHaveBeenCalled();
  });

  it("lets Forge's consent error through to the platform", async () => {
    const consent = Object.assign(new Error('needs consent'), { name: 'NeedsAuthenticationError', code: 'NEEDS_AUTHENTICATION_ERR' });
    runJiraSetup.mockRejectedValue(consent);
    await expect(adminPageHandler({ call: { functionKey: 'runJiraSetup', payload: {} }, context: {} }, runtime)).rejects.toThrow('needs consent');
  });

  it('refuses admin writes from a caller without the Administer Jira permission', async () => {
    isJiraAdmin.mockResolvedValue(false);
    expect(await adminPageHandler({ call: { functionKey: 'runJiraSetup', payload: { projectKey: 'QRN', projectName: 'Qorren' } }, context: {} }, runtime)).toMatchObject({ ok: false });
    expect(await adminPageHandler({ call: { functionKey: 'mapJiraProject', payload: {} }, context: {} }, runtime)).toMatchObject({ ok: false });
    expect(runJiraSetup).not.toHaveBeenCalled();
  });

  it('creates the Jira setup as the account in the context', async () => {
    runJiraSetup.mockResolvedValue({ ok: true, message: 'done' });
    await adminPageHandler({ call: { functionKey: 'runJiraSetup', payload: { projectKey: 'QRN', projectName: 'Qorren' } }, context: { accountId: 'spoofed' } }, runtime);
    expect(runJiraSetup).toHaveBeenCalledWith(expect.anything(), expect.anything(), { projectKey: 'QRN', projectName: 'Qorren' }, 'acc-1', expect.any(Date));
  });

  it('reads related work with the cloud ID and account from the context, not the payload, and not before Jira access is granted', async () => {
    readRelatedGraph.mockResolvedValue({ work: { source: 'STORED', message: null, items: [] }, graph: { nodes: [], edges: [], graphRead: false } });
    await globalPageHandler(
      { call: { functionKey: 'getRelatedWork', payload: { disruptionId: 'd-1', cloudId: 'evil', viewerAccountId: 'spoofed' } }, context: { cloudId: 'cloud-1', accountId: 'acc-1' } },
      runtime,
    );
    expect(readRelatedGraph).toHaveBeenCalledWith(expect.any(Function), expect.anything(), expect.any(Function), 'd-1', expect.objectContaining({ cloudId: 'cloud-1', viewerAccountId: 'acc-1' }));
    readRelatedGraph.mockClear();
    hasScopes.mockReturnValue(false);
    const out = await globalPageHandler({ call: { functionKey: 'getRelatedWork', payload: { disruptionId: 'd-1' } }, context: {} }, runtime);
    expect(out).toMatchObject({ work: { source: 'STORED', items: [] }, graph: { nodes: [], edges: [] } });
    expect(readRelatedGraph).not.toHaveBeenCalled();
  });

  it("keeps the agent test set to Jira admins, reads included, and asks as the account in the context", async () => {
    isJiraAdmin.mockResolvedValue(false);
    const call = (functionKey: string, payload: unknown = {}) => adminPageHandler({ call: { functionKey, payload }, context: { accountId: 'spoofed' } }, runtime);
    expect(await call('getAgentTests')).toBeNull();
    for (const key of ['startAgentTestRun', 'askAgentTestCase', 'scoreAgentTestCase']) expect(await call(key, { runId: 'r', caseId: 'Q01', answer: 'x' })).toMatchObject({ ok: false });
    for (const f of [readTestState, startRun, askCase, scoreAnswer]) expect(f).not.toHaveBeenCalled();
    isJiraAdmin.mockResolvedValue(true);
    askCase.mockResolvedValue({ ok: true, value: {} });
    await call('askAgentTestCase', { runId: 'r', caseId: 'Q01', askedBy: 'someone-else' });
    expect(askCase).toHaveBeenCalledWith(expect.anything(), 'r', 'Q01', 'acc-1', expect.any(Date));
  });
});
