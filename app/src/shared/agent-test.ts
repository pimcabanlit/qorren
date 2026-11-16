// The agent test set on the admin page (Phase 4, task 9): what the resolvers return to the screen.
// The questions and their expectations live in src/rovo/test-set.ts; the screen shows them as text.

/** One fixed question, as the screen shows it. */
export interface AgentTestCaseView {
  caseId: string;
  question: string;
  /** What the answer and the agent's calls must show, one plain line each. */
  expects: string[];
  /** What to do when Rovo asks to confirm an action, in one plain sentence. */
  cards: string;
}

/** One expectation, after scoring. */
export interface AgentTestCheck {
  label: string;
  pass: boolean;
  /** For a failure: what was found instead. */
  detail: string | null;
}

/** One question in a run. */
export interface AgentTestCaseResult {
  caseId: string;
  /** When the question was opened in Rovo (UTC, `YYYY-MM-DD HH:MM:SS`); null until then. */
  askedAt: string | null;
  scoredAt: string | null;
  /** Null until scored. */
  pass: boolean | null;
  /** The agent's action calls attributed to this question, in order. */
  calls: string[];
  checks: AgentTestCheck[];
  /** The start of the scored answer, as text (at most ANSWER_KEPT characters). */
  answer: string | null;
}

export interface AgentTestRunSummary {
  runId: string;
  label: string;
  startedBy: string;
  startedAt: string;
  passed: number;
  scored: number;
  total: number;
  /** Action calls per scored question, to one decimal; null before any is scored. */
  callsPerQuestion: number | null;
}

export interface AgentTestRun extends AgentTestRunSummary {
  cases: AgentTestCaseResult[];
}

export interface AgentTestState {
  cases: AgentTestCaseView[];
  /** The newest run, if any. */
  run: AgentTestRun | null;
  /** Earlier runs, newest first, for comparison. */
  earlier: AgentTestRunSummary[];
  /** The pass mark: the share of questions that must pass. */
  passMark: number;
}

export type AgentTestResult<T> = { ok: true; value: T } | { ok: false; message: string };

/** The longest pasted answer scored. */
export const ANSWER_MAX = 6_000;
/** How much of it a run keeps, so a run of every question stays well inside a KVS value (240 KiB). */
export const ANSWER_KEPT = 1_500;
