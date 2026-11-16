// The agent test set's runs (Phase 4, task 9), on the admin page. There is no API to put a question to
// a Rovo agent from code, so a Jira admin runs each question by hand: "Ask in Rovo" records the time
// and opens the Qorren planner with the question, the admin copies the answer back, and "Score" checks
// it against the action calls that admin's agent made from that time until the next question was
// asked (test-set.ts).
//
// Runs are small admin records, so they live in Forge KVS, not SQL: an index of the newest RUNS_KEPT
// runs with their totals, and one value per run. A run keeps the start of each answer (ANSWER_KEPT) and
// short check details (DETAIL_MAX), so it stays under the 240 KiB value limit; if it would not, it keeps
// no answers. Only the newest run can be changed; earlier ones are kept for comparison.

import { kvs } from '@forge/kvs';
import { newId } from '../data/ids';
import { nowText } from '../planning/values';
import { ANSWER_KEPT, ANSWER_MAX, type AgentTestCaseResult, type AgentTestResult, type AgentTestRun, type AgentTestRunSummary, type AgentTestState } from '../shared/agent-test';
import type { Execute } from '../data/db';
import { stepsForAccount } from './steps';
import { caseViews, findCase, PASS_MARK, scoreCase, TEST_SET } from './test-set';

export const RUNS_KEPT = 10;
const LABEL_MAX = 60;
const DETAIL_MAX = 200;
/** Below Forge KVS's 240 KiB value limit, with room for the JSON around it. */
const RUN_BYTES_MAX = 200_000;
const INDEX_KEY = 'qorren:agent-test:runs';
const runKey = (runId: string) => `qorren:agent-test:run:${runId}`;

interface StoredCase extends AgentTestCaseResult {
  /** Whose agent calls count: the admin who asked. */
  askedBy: string | null;
}

interface StoredRun extends AgentTestRunSummary {
  cases: StoredCase[];
}

export interface RunStore {
  readIndex: () => Promise<AgentTestRunSummary[]>;
  saveIndex: (runs: AgentTestRunSummary[]) => Promise<void>;
  readRun: (runId: string) => Promise<StoredRun | null>;
  saveRun: (run: StoredRun) => Promise<void>;
  deleteRun: (runId: string) => Promise<void>;
}

export const kvsRuns: RunStore = {
  readIndex: async () => (await kvs.get<AgentTestRunSummary[]>(INDEX_KEY)) ?? [],
  saveIndex: async (runs) => {
    await kvs.set(INDEX_KEY, runs);
  },
  readRun: async (runId) => (await kvs.get<StoredRun>(runKey(runId))) ?? null,
  saveRun: async (run) => {
    await kvs.set(runKey(run.runId), run);
  },
  deleteRun: async (runId) => {
    await kvs.delete(runKey(runId));
  },
};

const summaryOf = (run: StoredRun): AgentTestRunSummary => {
  const scored = run.cases.filter((c) => c.pass !== null);
  const calls = scored.reduce((n, c) => n + c.calls.length, 0);
  return {
    runId: run.runId,
    label: run.label,
    startedBy: run.startedBy,
    startedAt: run.startedAt,
    passed: scored.filter((c) => c.pass).length,
    scored: scored.length,
    total: run.cases.length,
    callsPerQuestion: scored.length === 0 ? null : Math.round((calls / scored.length) * 10) / 10,
  };
};

const view = (run: StoredRun): AgentTestRun => ({
  ...summaryOf(run),
  cases: run.cases.map((c) => ({ caseId: c.caseId, askedAt: c.askedAt, scoredAt: c.scoredAt, pass: c.pass, calls: c.calls, checks: c.checks, answer: c.answer })),
});

const plainLine = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

export async function readTestState(store: RunStore): Promise<AgentTestState> {
  const index = await store.readIndex();
  const newest = index[0] ? await store.readRun(index[0].runId) : null;
  return { cases: caseViews(), run: newest ? view(newest) : null, earlier: newest ? index.slice(1) : index, passMark: PASS_MARK };
}

/** Starts a run of every question; the oldest run past RUNS_KEPT is removed. */
export async function startRun(store: RunStore, label: unknown, accountId: string | null, now: Date): Promise<AgentTestResult<AgentTestRun>> {
  if (!accountId) return { ok: false, message: 'Qorren could not tell who you are. Reload the page and try again.' };
  const run: StoredRun = {
    runId: newId(),
    label: plainLine(label, LABEL_MAX) || `Run of ${nowText(now).slice(0, 16)} UTC`,
    startedBy: accountId,
    startedAt: nowText(now),
    passed: 0,
    scored: 0,
    total: TEST_SET.length,
    callsPerQuestion: null,
    cases: TEST_SET.map((c) => ({ caseId: c.caseId, askedAt: null, askedBy: null, scoredAt: null, pass: null, calls: [], checks: [], answer: null })),
  };
  await store.saveRun(run);
  const index = [summaryOf(run), ...(await store.readIndex())];
  await store.saveIndex(index.slice(0, RUNS_KEPT));
  for (const old of index.slice(RUNS_KEPT)) await store.deleteRun(old.runId);
  return { ok: true, value: view(run) };
}

async function newestRun(store: RunStore, runId: unknown): Promise<StoredRun | string> {
  const [newest] = await store.readIndex();
  if (!newest || newest.runId !== runId) return 'Only the newest run can be changed. Reload the page to see it.';
  return (await store.readRun(newest.runId)) ?? 'That run is no longer stored. Start a new run.';
}

async function save(store: RunStore, run: StoredRun): Promise<void> {
  if (Buffer.byteLength(JSON.stringify(run), 'utf8') > RUN_BYTES_MAX) for (const c of run.cases) c.answer = null;
  await store.saveRun(run);
  const index = await store.readIndex();
  await store.saveIndex(index.map((r) => (r.runId === run.runId ? summaryOf(run) : r)));
}

/** Records that a question is being asked now, before the page opens it in Rovo. Asking again starts over. */
export async function askCase(store: RunStore, runId: unknown, caseId: unknown, accountId: string | null, now: Date): Promise<AgentTestResult<AgentTestRun>> {
  if (!accountId) return { ok: false, message: 'Qorren could not tell who you are. Reload the page and try again.' };
  const run = await newestRun(store, runId);
  if (typeof run === 'string') return { ok: false, message: run };
  const c = run.cases.find((x) => x.caseId === caseId);
  if (!c || !findCase(caseId)) return { ok: false, message: 'That question is not in the test set.' };
  Object.assign(c, { askedAt: nowText(now), askedBy: accountId, scoredAt: null, pass: null, calls: [], checks: [], answer: null });
  await save(store, run);
  return { ok: true, value: view(run) };
}

/**
 * Scores the pasted answer against the asking admin's action calls from the moment the question was
 * asked until the next question in the run was asked (or now).
 */
export async function scoreAnswer(
  store: RunStore,
  execute: Execute,
  request: { runId: unknown; caseId: unknown; answer: unknown },
  now: Date,
): Promise<AgentTestResult<AgentTestRun>> {
  const run = await newestRun(store, request.runId);
  if (typeof run === 'string') return { ok: false, message: run };
  const def = findCase(request.caseId);
  const c = run.cases.find((x) => x.caseId === request.caseId);
  if (!def || !c) return { ok: false, message: 'That question is not in the test set.' };
  if (!c.askedAt || !c.askedBy) return { ok: false, message: 'Ask this question in Rovo first, then paste its answer.' };
  if (typeof request.answer !== 'string' || request.answer.trim() === '') return { ok: false, message: "Paste the agent's answer first." };
  const answer = request.answer.replace(/\r\n?/g, '\n').trim().slice(0, ANSWER_MAX);
  const asked = c.askedAt;
  const next = run.cases.map((x) => x.askedAt).filter((t): t is string => t !== null && t > asked).sort()[0];
  const steps = await stepsForAccount(execute, c.askedBy, asked, next ?? nowText(new Date(now.getTime() + 1_000)));
  const scored = scoreCase(def, answer, steps);
  const checks = scored.checks.map((x) => ({ ...x, detail: x.detail && x.detail.length > DETAIL_MAX ? `${x.detail.slice(0, DETAIL_MAX - 1)}…` : x.detail }));
  Object.assign(c, { scoredAt: nowText(now), pass: scored.pass, calls: scored.calls.slice(0, 100), checks, answer: answer.slice(0, ANSWER_KEPT) });
  await save(store, run);
  return { ok: true, value: view(run) };
}
