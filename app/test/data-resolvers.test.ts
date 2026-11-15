// The admin page's plant data resolvers: they refuse while setup runs or another import runs, check
// the upload, and queue the job with the account that asked.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const readSetupRecord = vi.fn();
const readDataJobRecord = vi.fn();
const queueDataJob = vi.fn();
vi.mock('../src/setup/record', () => ({ readSetupRecord }));
vi.mock('../src/data/job-record', () => ({ readDataJobRecord }));
vi.mock('../src/db/migrate', () => ({ LATEST_MIGRATION: 'v058', listExistingTables: vi.fn() }));
const isJiraAdmin = vi.fn();
vi.mock('../src/atlassian/client', async (original) => ({ ...(await original<typeof import('../src/atlassian/client')>()), isJiraAdmin, asUserClient: () => ({}) }));
vi.mock('../src/jobs/queue', async (original) => ({ ...(await original<typeof import('../src/jobs/queue')>()), queueDataJob }));

const { adminPageHandler } = await import('../src/resolvers');

const call = (functionKey: string, payload?: unknown) =>
  // The platform passes the caller's account in the runtime payload; the page can't set it.
  adminPageHandler({ call: { functionKey, payload }, context: { accountId: 'spoofed' } }, { principal: { accountId: 'acc-1' } }) as Promise<{
    queued: boolean;
    message?: string;
  }>;

describe('plant data resolvers', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    readSetupRecord.mockResolvedValue({ schemaVersion: 'v058' });
    readDataJobRecord.mockResolvedValue({ queue: {}, run: {} });
    queueDataJob.mockReset().mockResolvedValue('job-1');
    isJiraAdmin.mockResolvedValue(true);
  });

  it('refuses a caller without the Administer Jira permission', async () => {
    isJiraAdmin.mockResolvedValue(false);
    expect(await call('loadSamplePlant')).toMatchObject({ queued: false, message: expect.stringContaining('Jira admin') });
    expect(queueDataJob).not.toHaveBeenCalled();
  });

  it('queues the sample plant with the account that asked', async () => {
    await expect(call('loadSamplePlant')).resolves.toEqual({ queued: true });
    expect(queueDataJob).toHaveBeenCalledWith({ type: 'LOAD_SAMPLE_PLANT', startedBy: 'acc-1' });
  });

  it('refuses while setup is unfinished', async () => {
    readSetupRecord.mockResolvedValue({});
    expect(await call('loadSamplePlant')).toMatchObject({ queued: false, message: expect.stringContaining('setting up') });
    expect(queueDataJob).not.toHaveBeenCalled();
  });

  it('refuses while another import is queued', async () => {
    readDataJobRecord.mockResolvedValue({ queue: { queuedAt: new Date().toISOString(), kind: 'CSV_UPLOAD' }, run: {} });
    expect(await call('loadSamplePlant')).toMatchObject({ queued: false, message: expect.stringContaining('already running') });
  });

  it('checks an upload and queues its text, never the base64', async () => {
    const data = Buffer.from('item_code\nX\n').toString('base64');
    await expect(call('uploadCsv', { table: 'raw_item', fileName: 'items.csv', data })).resolves.toEqual({ queued: true });
    expect(queueDataJob).toHaveBeenCalledWith({ type: 'IMPORT_CSV', table: 'raw_item', fileName: 'items.csv', text: 'item_code\nX\n', startedBy: 'acc-1' });
  });

  it('refuses an upload whose event would be too large once its quotes are escaped', async () => {
    const data = Buffer.from('"'.repeat(60_000)).toString('base64');
    expect(await call('uploadCsv', { table: 'raw_item', fileName: 'q.csv', data })).toMatchObject({ queued: false, message: expect.stringContaining('too large') });
    expect(queueDataJob).not.toHaveBeenCalled();
  });

  it('refuses a bad upload with the reason', async () => {
    expect(await call('uploadCsv', { table: 'raw_nothing', fileName: 'x.csv', data: 'YQ==' })).toEqual({ queued: false, message: 'Choose what the file contains.' });
  });
});
