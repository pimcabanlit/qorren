// Final approval: one guided path, with a progress tracker for its steps. First the planner approves the
// recommended option, approves another feasible one (with a reason), or rejects the recommendation (with a
// reason); every feasible option is listed with its key figures, so the choice is in view. Once an option
// is approved, its follow-up actions can be created in Jira after the planner checks the list, and, when
// Confluence is connected, the decision can be written as a page. A Jira flag confirms each step.

import React, { useEffect, useState } from 'react';
import {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  LoadingButton,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  ProgressTracker,
  RadioGroup,
  Stack,
  Text,
  TextArea,
  User,
} from '@forge/react';
import { ACTION_TYPE_LABELS, RATIONALE_MAX, type ActionView, type DecisionView } from '../../../shared/integrations';
import type { DisruptionDetail, ScenarioCard } from '../../../shared/planning';
import { formatKpi, formatPlantTime } from '../../../shared/format';
import { flag } from '../../flags';
import { failed, invoke } from '../../invoke';
import { Card } from '../page';
import { actionStatus, StatusLozenge } from '../status';
import { tableHead } from '../table-head';
import { ActionsModal } from './ActionsModal';
import { textValue } from './common';

const DECISION_WORDS = { APPROVED: 'Approved', MODIFIED: 'Approved instead of the recommendation', REJECTED: 'Recommendation rejected' } as const;

/** "Option B · Earliest due date first" → "Approve option B"; "What-if 3 · …" → "Approve what-if 3". */
export function approveLabel(name: string | undefined): string {
  const option = name ? /^Option ([A-D])\b/.exec(name) : null;
  if (option) return `Approve option ${option[1]}`;
  const whatIf = name ? /^What-if (\d+)\b/.exec(name) : null;
  return whatIf ? `Approve what-if ${whatIf[1]}` : 'Approve';
}

/** An option's key figures in one line, for the choice. */
export function figuresLine(s: ScenarioCard): string {
  const k = new Map(s.kpis.map((x) => [x.name, x]));
  const count = (name: string, one: string, many: string) => {
    const v = k.get(name);
    if (!v) return null;
    const n = formatKpi(v.value, v.unit);
    return `${n} ${n === '1' ? one : many}`;
  };
  const lateness = k.get('TOTAL_LATENESS');
  return [
    count('LATE_ORDERS', 'late order', 'late orders'),
    lateness ? `${formatKpi(lateness.value, lateness.unit)} late` : null,
    count('SAFETY_BREACH_QTY', 'below safety stock', 'below safety stock'),
    count('OPS_MOVED', 'operation moved', 'operations moved'),
  ]
    .filter((x): x is string => x !== null)
    .join(' · ');
}

interface Props {
  detail: DisruptionDetail;
  onChanged: () => void;
}

export const DecisionSection = ({ detail, onChanged }: Props) => {
  const [decisions, setDecisions] = useState<DecisionView[]>(detail.decisions);
  useEffect(() => setDecisions(detail.decisions), [detail.decisions]);

  // The action work items' status lives in Jira: read it once when the screen opens.
  const hasIssues = detail.decisions.some((d) => d.actions.some((a) => a.jiraIssueKey));
  useEffect(() => {
    if (!hasIssues) return undefined;
    let cancelled = false;
    invoke('syncActions', { disruptionId: detail.disruptionId })
      .then((fresh) => {
        if (!cancelled && fresh.length > 0) setDecisions(fresh);
      })
      .catch((error: unknown) => console.error('Could not read the action status from Jira', error));
    return () => {
      cancelled = true;
    };
  }, [detail.disruptionId, hasIssues]);

  const approved = decisions.find((d) => d.status !== 'REJECTED' && detail.scenarios.some((s) => s.scenarioId === d.scenarioId));
  const rejected = decisions.filter((d) => d.status === 'REJECTED');

  // The steps: approve, create the Jira actions, and (with Confluence) write the decision record.
  const actionsDone = !!approved && approved.actions.length > 0 && approved.actions.every((a) => a.jiraIssueKey);
  const pageDone = !!approved?.page;
  const steps = [
    { id: 'approve', label: 'Approve an option', done: !!approved },
    { id: 'actions', label: 'Create Jira actions', done: actionsDone },
    ...(detail.confluence ? [{ id: 'record', label: 'Write the decision record', done: pageDone }] : []),
  ];
  const current = steps.findIndex((s) => !s.done);

  return (
    <Stack space="space.300">
      <Heading as="h2" size="small">
        Final approval
      </Heading>
      <ProgressTracker
        label="Steps to a decision"
        items={steps.map((s, i) => ({
          id: s.id,
          label: s.label,
          percentageComplete: s.done ? 100 : 0,
          status: s.done ? 'visited' : i === current ? 'current' : 'unvisited',
        }))}
      />
      {approved ? <Approved decision={approved} detail={detail} onChanged={onChanged} /> : <Decide detail={detail} onChanged={onChanged} />}
      {rejected.length > 0 ? (
        <Stack space="space.050">
          {rejected.map((d) => (
            <Text key={d.decisionId} size="small" color="color.text.subtle">{`${d.scenarioName} was rejected ${formatPlantTime(d.decidedAt, detail.timezone)}: ${d.rationale ?? ''}`}</Text>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
};

const Decide = ({ detail, onChanged }: Props) => {
  const choices = detail.scenarios
    .filter((s) => s.type === 'ALTERNATIVE' && s.state === 'COMPUTED' && s.feasible && s.decision !== 'REJECTED')
    .sort((a, b) => (a.rank ?? 1_000) - (b.rank ?? 1_000));
  const recommendedId = detail.recommendation?.scenarioId;
  const [scenarioId, setScenarioId] = useState<string | undefined>(recommendedId);
  const [rationale, setRationale] = useState('');
  const [busy, setBusy] = useState<'APPROVE' | 'REJECT'>();
  const [notice, setNotice] = useState<string>();
  useEffect(() => setScenarioId((current) => current ?? recommendedId), [recommendedId]);

  if (detail.state !== 'COMPUTED') return <Text>The decision can be made once the options are computed.</Text>;
  if (choices.length === 0) return <Text>No feasible option to approve. Try a change of your own, or compute the disruption again.</Text>;

  const chosen = choices.find((s) => s.scenarioId === scenarioId);
  const isRecommended = scenarioId !== undefined && scenarioId === recommendedId;
  const needsReason = !isRecommended;
  const options = choices.map((s) => ({
    name: 'qorren-decide-option',
    value: s.scenarioId,
    label: `${s.name}${s.scenarioId === recommendedId ? ' (recommended)' : s.rank !== null ? ` (ranked ${s.rank})` : ''}: ${figuresLine(s)}`,
  }));

  const send = async (verdict: 'APPROVE' | 'REJECT') => {
    if (!scenarioId) return setNotice('Choose an option.');
    if ((verdict === 'REJECT' || needsReason) && rationale.trim() === '') {
      return setNotice(verdict === 'REJECT' ? 'Say why you are rejecting the recommendation.' : 'Say why you are choosing this option instead of the recommended one.');
    }
    setBusy(verdict);
    setNotice(undefined);
    try {
      const result = await invoke('decide', { disruptionId: detail.disruptionId, scenarioId, verdict, rationale });
      if (!result.ok) setNotice(result.message);
      else {
        setRationale('');
        flag(
          'success',
          verdict === 'REJECT' ? 'Recommendation rejected' : `${chosen?.name ?? 'The option'} approved`,
          verdict === 'REJECT' ? 'Choose another option, or try a change of your own.' : 'Next, check and create its follow-up actions in Jira.',
        );
        onChanged();
      }
    } catch (error) {
      setNotice(failed('save the decision', error));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <Stack space="space.200">
      <Stack space="space.075">
        <Text weight="bold" size="small">
          Which option do you approve?
        </Text>
        <RadioGroup name="qorren-decide-option" options={options} value={scenarioId ?? ''} onChange={(e: { target: { value?: unknown } }) => setScenarioId(typeof e.target.value === 'string' ? e.target.value : undefined)} />
      </Stack>
      <Stack space="space.050">
        <Label labelFor="qorren-decide-reason">{needsReason ? 'Why this option (required)' : 'Reason'}</Label>
        <TextArea id="qorren-decide-reason" maxLength={RATIONALE_MAX} value={rationale} onChange={(e) => setRationale(textValue(e))} />
        <Text size="small" color="color.text.subtle">
          {needsReason ? 'Needed to choose another option than the recommended one.' : 'Optional for the recommended option. Needed to reject it.'}
        </Text>
      </Stack>
      <Inline space="space.100">
        <LoadingButton appearance="primary" isLoading={busy === 'APPROVE'} isDisabled={busy !== undefined} onClick={() => void send('APPROVE')}>
          {approveLabel(chosen?.name)}
        </LoadingButton>
        {isRecommended ? (
          <LoadingButton isLoading={busy === 'REJECT'} isDisabled={busy !== undefined} onClick={() => void send('REJECT')}>
            Reject the recommendation
          </LoadingButton>
        ) : null}
      </Inline>
      <Text size="small" color="color.text.subtle">
        Approving records the decision in Qorren only. Jira work items are created in the next step, after you check them.
      </Text>
      {notice ? <Text color="color.text.danger">{notice}</Text> : null}
    </Stack>
  );
};

const Approved = ({ decision, detail, onChanged }: { decision: DecisionView; detail: DisruptionDetail; onChanged: () => void }) => {
  const [actionsOpen, setActionsOpen] = useState(false);
  const [pageOpen, setPageOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState<string>();
  const zone = detail.timezone;
  const allCreated = decision.actions.length > 0 && decision.actions.every((a) => a.jiraIssueKey);

  const writePage = async () => {
    setWriting(true);
    try {
      const result = await invoke('writeDecisionPage', { decisionId: decision.decisionId });
      if (result.ok) {
        setNotice(undefined);
        setPageOpen(false);
        flag('success', 'Decision record written', result.message);
        onChanged();
      } else setNotice(result.message);
    } catch (error) {
      setNotice(failed('write the decision record', error));
    } finally {
      setWriting(false);
    }
  };

  return (
    <Stack space="space.200">
      <Card tone="success">
        <Stack space="space.100">
          <Heading as="h3" size="xsmall">{`${DECISION_WORDS[decision.status]}: ${decision.scenarioName}`}</Heading>
          <Inline space="space.050" alignBlock="center">
            <Text>Decided by</Text>
            <User accountId={decision.decidedBy} />
            <Text>{`on ${formatPlantTime(decision.decidedAt, zone)}.`}</Text>
          </Inline>
          {decision.rationale ? <Text>{`Reason: ${decision.rationale}`}</Text> : null}
        </Stack>
      </Card>

      <Stack space="space.100">
        <Heading as="h3" size="xsmall">
          Follow-up actions
        </Heading>
        {decision.actions.length > 0 ? <ActionsTable actions={decision.actions} /> : <Text color="color.text.subtle">No Jira actions yet.</Text>}
        <Inline space="space.100">
          <Button appearance={decision.actions.length === 0 ? 'primary' : 'default'} onClick={() => setActionsOpen(true)}>
            {decision.actions.length === 0 ? 'Create Jira actions' : 'Review the actions'}
          </Button>
          {detail.confluence && !decision.page ? (
            <Button appearance={allCreated ? 'primary' : 'default'} onClick={() => setPageOpen(true)}>
              Write a decision record in Confluence
            </Button>
          ) : null}
        </Inline>
      </Stack>
      {decision.page ? (
        <Text>
          Decision record: <Link href={decision.page.href} openNewTab>open the Confluence page</Link>
        </Text>
      ) : null}
      {notice ? <Text color="color.text.danger">{notice}</Text> : null}

      <ModalTransition>
        {actionsOpen ? (
          <ActionsModal
            decisionId={decision.decisionId}
            onClose={() => setActionsOpen(false)}
            onCreated={(message) => {
              setActionsOpen(false);
              flag('success', 'Jira work items created', message);
              onChanged();
            }}
          />
        ) : null}
        {pageOpen ? (
          <Modal onClose={() => setPageOpen(false)}>
            <ModalHeader>
              <ModalTitle>Write the decision record?</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>
                Qorren creates one page in the Qorren space, as you, with the disruption, the options compared, this decision, the affected orders, the follow-up actions and the references behind every
                figure. Writing it again later finds the same page.
              </Text>
              {notice ? <Text color="color.text.danger">{notice}</Text> : null}
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setPageOpen(false)}>
                Cancel
              </Button>
              <LoadingButton appearance="primary" isLoading={writing} onClick={writePage}>
                Write the page
              </LoadingButton>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

export const ActionsTable = ({ actions }: { actions: ActionView[] }) => (
  <DynamicTable
    label="Follow-up actions"
    head={tableHead([
      { key: 'action', content: 'Action' },
      { key: 'issue', content: 'Work item' },
      { key: 'owner', content: 'Owner' },
      { key: 'due', content: 'Due' },
      { key: 'status', content: 'Status' },
    ])}
    rows={actions.map((a) => ({
      key: a.actionId,
      cells: [
        {
          key: 'action',
          content: (
            <Stack space="space.050">
              <Text weight="medium">{a.summary}</Text>
              <Text size="small" color="color.text.subtle">
                {ACTION_TYPE_LABELS[a.type] ?? a.type}
              </Text>
            </Stack>
          ),
        },
        { key: 'issue', content: a.jiraIssueKey ? <Link href={`/browse/${a.jiraIssueKey}`}>{a.jiraIssueKey}</Link> : 'Not created' },
        { key: 'owner', content: a.ownerId ? <User accountId={a.ownerId} /> : 'Unassigned' },
        { key: 'due', content: a.dueDate ?? '' },
        { key: 'status', content: <StatusLozenge status={actionStatus(a.status)} /> },
      ],
    }))}
  />
);
