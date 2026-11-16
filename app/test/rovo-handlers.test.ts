// The Rovo action wrapper: the account comes from the Forge context and never from an input, nothing
// runs before Qorren's tables are ready, every call is logged as a step whatever its outcome, a failure
// is one plain sentence, Forge's consent error reaches the platform, and a summary that could not be
// saved never looks saved.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const readSetupRecord = vi.fn();
vi.mock('../src/setup/record', () => ({ readSetupRecord }));
vi.mock('../src/db/migrate', () => ({ LATEST_MIGRATION: 'v069', listExistingTables: vi.fn() }));
vi.mock('../src/atlassian/client', async (original) => ({ ...(await original<typeof import('../src/atlassian/client')>()), asUserClient: () => ({}), hasScopes: () => true }));

const { runAction } = await import('../src/rovo/handlers');
const { plain } = await import('../src/rovo/respond');
type Outcome = import('../src/rovo/agent').Outcome;

describe('runAction', () => {
  const statements: Array<{ query: string; params: unknown[] }> = [];
  const execute = vi.fn(async (query: string, params: unknown[]) => {
    statements.push({ query, params });
    return { rows: [] };
  });
  const steps = () => statements.filter((s) => s.query.startsWith('INSERT INTO system_agent_step'));
  const ctx = { principal: { accountId: 'acc-1' } };
  const done: Outcome = { response: plain('Done.'), disruptionId: 'd-1', plantId: 'p-1', status: 'OK', inputSummary: 'disruption=d-1' };

  beforeEach(() => {
    statements.length = 0;
    execute.mockClear();
    readSetupRecord.mockResolvedValue({ schemaVersion: 'v069' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('does nothing and logs nothing without an account in the context', async () => {
    const run = vi.fn();
    const out = await runAction('get-disruption-brief', run, { accountId: 'spoofed' }, undefined, { execute });
    expect(out.summary).toMatch(/could not tell who is asking/);
    expect(run).not.toHaveBeenCalled();
    expect(steps()).toHaveLength(0);
  });

  it('waits for the tables', async () => {
    readSetupRecord.mockResolvedValue({ schemaVersion: 'v060' });
    const run = vi.fn();
    expect((await runAction('get-disruption-brief', run, {}, ctx, { execute })).summary).toMatch(/still setting up/);
    expect(run).not.toHaveBeenCalled();
  });

  it('passes the inputs without the Forge context, and the account and viewed issue from the context', async () => {
    const run = vi.fn(async () => done);
    await runAction('get-disruption-brief', run, { disruption: 'POL-3001', accountId: 'spoofed', context: { cloudId: 'c-1', jira: { issueKey: 'QRN-1' } } }, ctx, { execute });
    const [deps, inputs] = run.mock.calls[0] as unknown as [{ accountId: string; cloudId: string; contextIssueKey: string }, Record<string, unknown>];
    expect(inputs).toEqual({ disruption: 'POL-3001', accountId: 'spoofed' });
    expect(deps).toMatchObject({ accountId: 'acc-1', cloudId: 'c-1', contextIssueKey: 'QRN-1' });
    const [step] = steps();
    expect(step.params).toEqual(expect.arrayContaining(['acc-1', 'get-disruption-brief', 'disruption=d-1', 'Done.', 'OK']));
    expect(step.params).not.toContain('spoofed');
  });

  it('ignores a viewed issue key that is not a key', async () => {
    const run = vi.fn(async () => done);
    await runAction('get-disruption-brief', run, { context: { jira: { issueKey: "QRN-1' OR 1=1" } } }, ctx, { execute });
    expect((run.mock.calls[0] as unknown as [{ contextIssueKey: unknown }])[0].contextIssueKey).toBeNull();
  });

  it("logs every number in the answer, but not the ones in the agent's own notes", async () => {
    const answer: Outcome = {
      ...done,
      response: {
        summary: 'Brief: 2 affected orders.',
        items: [{ section: '3. Options', lines: ['A: Late orders 1 COUNT, Total lateness 120 MINUTES.'] }, { section: '6. Notes from earlier conversations', lines: ['Not among what Qorren returned: 999.'] }],
        total: 2,
        figures: [],
        more: [],
        quoted: [{ source: 'Safety Stock Policy (page 1, version 2), section "Rules"', text: 'Keep 5 days of stock.' }, { source: 'Agent notes saved Dec 8', text: 'It is 999 minutes late.' }],
      },
    };
    await runAction('get-disruption-brief', async () => answer, {}, ctx, { execute });
    const numbers = JSON.parse(steps()[0].params.at(-1) as string) as string[];
    expect(numbers.sort()).toEqual(['1', '120', '2', '5']);
  });

  it('turns a failure into one plain sentence and logs an ERROR step', async () => {
    const out = await runAction('find-affected-orders', async () => { throw new Error('SQL exploded: secret detail'); }, {}, ctx, { execute });
    expect(out.summary).toBe('Qorren hit a problem answering that. Try again in a moment.');
    expect(JSON.stringify(out)).not.toContain('secret detail');
    expect(steps()[0].params).toEqual(expect.arrayContaining(['find-affected-orders', 'ERROR']));
  });

  it("lets Forge's consent error through", async () => {
    const consent = Object.assign(new Error('consent needed'), { name: 'NeedsAuthenticationError' });
    await expect(runAction('get-relevant-policies', async () => { throw consent; }, {}, ctx, { execute })).rejects.toBe(consent);
  });

  it('still answers when the step cannot be logged, but never says a summary was saved when it was not', async () => {
    const failing = vi.fn(async (query: string) => {
      if (query.startsWith('INSERT')) throw new Error('down');
      return { rows: [] };
    });
    expect((await runAction('get-disruption-brief', async () => done, {}, ctx, { execute: failing })).summary).toBe('Done.');
    const saved: Outcome = { ...done, agentText: 'Notes.' };
    expect((await runAction('save-investigation-summary', async () => saved, {}, ctx, { execute: failing })).summary).toMatch(/could not save the summary/);
  });
});
