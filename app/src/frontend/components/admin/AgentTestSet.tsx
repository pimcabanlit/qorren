// The agent test set on the admin page (Phase 4, task 9). Rovo has no API to ask an agent a question
// from code, so an admin runs each fixed question by hand: "Ask in Rovo" records the time and opens the
// Qorren planner with the question; the admin copies the agent's answer back here; "Score" checks it
// and the agent's action calls (src/rovo/test-set.ts). The pasted answer is shown as plain text only.

import React, { useCallback, useEffect, useState } from 'react';
import { Button, DynamicTable, Heading, Inline, Label, List, ListItem, LoadingButton, Lozenge, SectionMessage, Spinner, Stack, Text, TextArea, Textfield } from '@forge/react';
import { makeInvoke, rovo } from '@forge/bridge';
import type { AgentTestCaseResult, AgentTestRunSummary, AgentTestState } from '../../../shared/agent-test';
import { ANSWER_KEPT, ANSWER_MAX } from '../../../shared/agent-test';
import { QORREN_AGENT } from '../../../shared/planning';
import type { AdminPageResolvers } from '../../../shared/setup';
import { textValue } from '../disruptions/common';
import { tableHead } from '../table-head';

const invoke = makeInvoke<AdminPageResolvers>();

const fail = (what: string, error: unknown) => {
  console.error(`Could not ${what}`, error);
  return `Qorren could not ${what}. Reload the page and try again.`;
};

const percent = (n: number, of: number) => (of === 0 ? '' : ` (${Math.round((n / of) * 100)}%)`);

export function runLine(r: AgentTestRunSummary): string {
  const calls = r.callsPerQuestion === null ? '' : ` ${r.callsPerQuestion} action calls per question.`;
  return `${r.passed} of ${r.scored} scored questions passed${percent(r.passed, r.scored)}; ${r.total - r.scored} not scored yet.${calls}`;
}

const ResultLozenge = ({ c }: { c: AgentTestCaseResult }) =>
  c.pass === true ? (
    <Lozenge appearance="success">Passed</Lozenge>
  ) : c.pass === false ? (
    <Lozenge appearance="removed">Failed</Lozenge>
  ) : c.askedAt ? (
    <Lozenge appearance="inprogress">Asked</Lozenge>
  ) : (
    <Lozenge>Not asked</Lozenge>
  );

export const AgentTestSet = () => {
  const [state, setState] = useState<AgentTestState | null>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [rovoOn, setRovoOn] = useState<boolean>();
  const [label, setLabel] = useState('');
  const [openId, setOpenId] = useState<string>();
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState<'start' | 'ask' | 'score'>();

  const load = useCallback(() => {
    invoke('getAgentTests').then(setState, (e: unknown) => setError(fail('load the agent test set', e)));
  }, []);

  useEffect(() => {
    load();
    Promise.resolve()
      .then(() => rovo.isEnabled())
      .then(
        (on) => setRovoOn(on === true),
        () => setRovoOn(false),
      );
  }, [load]);

  const start = async () => {
    setBusy('start');
    setNotice(undefined);
    try {
      const result = await invoke('startAgentTestRun', { label });
      if (!result.ok) setNotice(result.message);
      else {
        setLabel('');
        setOpenId(undefined);
        load();
      }
    } catch (e) {
      setNotice(fail('start a run', e));
    } finally {
      setBusy(undefined);
    }
  };

  if (error) return <Text>{error}</Text>;
  if (state === undefined) return <Spinner label="Loading the agent test set" />;
  if (state === null) return null; // Not a Jira admin.

  const run = state.run;
  const question = openId ? state.cases.find((c) => c.caseId === openId) : undefined;
  const result = openId && run ? run.cases.find((c) => c.caseId === openId) : undefined;
  const index = question ? state.cases.indexOf(question) : -1;

  const open = (caseId: string) => {
    setOpenId(caseId);
    setAnswer('');
    setNotice(undefined);
  };

  const ask = async () => {
    if (!run || !question) return;
    setBusy('ask');
    setNotice(undefined);
    try {
      // The time is recorded first, so every call the agent makes for this question comes after it.
      const asked = await invoke('askAgentTestCase', { runId: run.runId, caseId: question.caseId });
      if (!asked.ok) {
        setNotice(asked.message);
        return;
      }
      setState({ ...state, run: asked.value });
      setAnswer('');
      await rovo.open({ type: 'forge', agentKey: QORREN_AGENT.key, agentName: QORREN_AGENT.name, prompt: question.question });
    } catch (e) {
      setNotice(fail('open the question in Rovo', e));
    } finally {
      setBusy(undefined);
    }
  };

  const score = async () => {
    if (!run || !question) return;
    setBusy('score');
    setNotice(undefined);
    try {
      const scored = await invoke('scoreAgentTestCase', { runId: run.runId, caseId: question.caseId, answer });
      if (!scored.ok) setNotice(scored.message);
      else setState({ ...state, run: scored.value });
    } catch (e) {
      setNotice(fail('score the answer', e));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <Stack space="space.200">
      <Heading as="h2" size="medium">
        Agent test set
      </Heading>
      <Text>
        {`${state.cases.length} fixed questions about the sample plant, each with the actions the Qorren planner should call and what its answer must say. Run them after any change to the agent's prompt, actions or brief. For each question: Ask in Rovo, confirm a card only if the question asks for that change (never for an approval or a Jira issue), copy the agent's whole answer, paste it here and Score. Ask the questions one at a time: a question's calls are the ones the agent makes until the next question is asked. At least ${Math.round(state.passMark * 100)}% must pass.`}
      </Text>
      {rovoOn === false ? (
        <SectionMessage appearance="warning" title="Rovo is off on this site">
          <Text>The questions can only be asked where Rovo is on.</Text>
        </SectionMessage>
      ) : null}
      {notice ? <Text>{notice}</Text> : null}

      {run ? (
        <SectionMessage appearance={run.scored === run.total && run.passed / run.total >= state.passMark ? 'success' : 'information'} title={`This run: ${run.label}`}>
          <Text>{runLine(run)}</Text>
        </SectionMessage>
      ) : (
        <Text>No run yet.</Text>
      )}

      {run && !question ? <Text>Click Open on a question below to ask it. The question then shows here, with its Ask in Rovo button.</Text> : null}
      {run && question && result ? (
        <Stack space="space.100">
          <Heading as="h3" size="small">
            {`${question.caseId}: ${question.question}`}
          </Heading>
          <Text>{`Question ${index + 1} of ${state.cases.length}. The list of all questions is below.`}</Text>
          <SectionMessage appearance="information">
            <Text>{question.cards}</Text>
          </SectionMessage>
          <Text>It passes when:</Text>
          <List type="unordered">
            {question.expects.map((e) => (
              <ListItem key={e}>{e}</ListItem>
            ))}
          </List>
          <Inline space="space.100">
            <LoadingButton appearance="primary" isLoading={busy === 'ask'} isDisabled={rovoOn !== true || busy !== undefined} onClick={ask}>
              {result.askedAt ? 'Ask in Rovo again' : 'Ask in Rovo'}
            </LoadingButton>
            {index >= 0 && index < state.cases.length - 1 ? <Button onClick={() => open(state.cases[index + 1].caseId)}>Next question</Button> : null}
          </Inline>
          {result.askedAt ? (
            <Stack space="space.050">
              <Label labelFor="qorren-test-answer">{"The agent's answer, copied from Rovo"}</Label>
              <TextArea id="qorren-test-answer" value={answer} maxLength={ANSWER_MAX} minimumRows={6} onChange={(e) => setAnswer(textValue(e))} />
              <Inline>
                <LoadingButton isLoading={busy === 'score'} isDisabled={answer.trim() === '' || busy !== undefined} onClick={score}>
                  Score
                </LoadingButton>
              </Inline>
            </Stack>
          ) : null}
          {result.pass !== null ? (
            <Stack space="space.050">
              <Inline space="space.100" alignBlock="center">
                <ResultLozenge c={result} />
                <Text>{result.calls.length === 0 ? 'The agent made no action calls.' : `Calls: ${result.calls.join(', ')}.`}</Text>
              </Inline>
              <DynamicTable
                label="Checks"
                head={tableHead([{ key: 'check', content: 'Check' }, { key: 'result', content: '' }, { key: 'detail', content: 'Found' }])}
                rows={result.checks.map((c, i) => ({
                  key: String(i),
                  cells: [
                    { key: 'check', content: c.label },
                    { key: 'result', content: <Lozenge appearance={c.pass ? 'success' : 'removed'}>{c.pass ? 'Pass' : 'Fail'}</Lozenge> },
                    { key: 'detail', content: c.detail ?? '' },
                  ],
                }))}
              />
              {result.answer ? <Text>{`Scored answer${result.answer.length >= ANSWER_KEPT ? ', its start' : ''}: ${result.answer}`}</Text> : null}
            </Stack>
          ) : null}
        </Stack>
      ) : null}

      {run ? (
        <DynamicTable
          label="Questions"
          head={tableHead([
              { key: 'id', content: '' },
              { key: 'question', content: 'Question' },
              { key: 'result', content: 'Result' },
              { key: 'calls', content: 'Action calls' },
              { key: 'open', content: '' },
            ])}
          rows={state.cases.map((q) => {
            const c = run.cases.find((x) => x.caseId === q.caseId);
            return {
              key: q.caseId,
              cells: [
                { key: 'id', content: q.caseId },
                { key: 'question', content: q.question },
                { key: 'result', content: c ? <ResultLozenge c={c} /> : '' },
                { key: 'calls', content: c && c.pass !== null ? String(c.calls.length) : '' },
                { key: 'open', content: <Button onClick={() => open(q.caseId)}>{q.caseId === openId ? 'Open now' : 'Open'}</Button> },
              ],
            };
          })}
        />
      ) : null}

      <Stack space="space.050">
        <Label labelFor="qorren-test-label">{run ? 'Start a new run, named' : 'Start a run, named'}</Label>
        <Textfield id="qorren-test-label" value={label} maxLength={60} placeholder="Baseline" onChange={(e) => setLabel(textValue(e))} />
        <Inline>
          <LoadingButton isLoading={busy === 'start'} isDisabled={busy !== undefined} onClick={start}>
            {run ? 'Start a new run' : 'Start a run'}
          </LoadingButton>
        </Inline>
      </Stack>

      {state.earlier.length > 0 ? (
        <DynamicTable
          label="Earlier runs"
          head={tableHead([{ key: 'label', content: 'Earlier run' }, { key: 'started', content: 'Started (UTC)' }, { key: 'result', content: 'Result' }])}
          rows={state.earlier.map((r) => ({
            key: r.runId,
            cells: [
              { key: 'label', content: r.label },
              { key: 'started', content: r.startedAt.slice(0, 16) },
              { key: 'result', content: runLine(r) },
            ],
          }))}
        />
      ) : null}
    </Stack>
  );
};
