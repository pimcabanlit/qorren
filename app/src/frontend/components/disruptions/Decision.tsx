// The decision part of a disruption (Phase 4, task 2): approve the recommended option, approve
// another feasible one (with a reason), or reject the recommendation (with a reason). Once an option
// is approved, its follow-up actions can be created in Jira after the planner checks the list, and,
// when Confluence is connected, the decision can be written as a page.

import React, { useEffect, useState } from 'react';
import {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Select,
  Stack,
  Text,
  TextArea,
  User,
} from '@forge/react';
import { ACTION_TYPE_LABELS, RATIONALE_MAX, type ActionView, type DecisionView } from '../../../shared/integrations';
import type { DisruptionDetail } from '../../../shared/planning';
import { formatPlantTime } from '../../../shared/format';
import { failed, invoke } from '../../invoke';
import { ActionsModal } from './ActionsModal';
import { selected, textValue, type LozengeAppearance, type Option } from './common';
import { tableHead } from '../table-head';

export const ACTION_STATUS: Record<string, { text: string; appearance: LozengeAppearance }> = {
  OPEN: { text: 'Open', appearance: 'default' },
  IN_PROGRESS: { text: 'In progress', appearance: 'inprogress' },
  COMPLETED: { text: 'Done', appearance: 'success' },
  CANCELLED: { text: 'Cancelled', appearance: 'removed' },
};

const DECISION_WORDS = { APPROVED: 'Approved', MODIFIED: 'Approved instead of the recommendation', REJECTED: 'Recommendation rejected' } as const;

interface Props {
  detail: DisruptionDetail;
  onChanged: () => void;
}

export const DecisionSection = ({ detail, onChanged }: Props) => {
  const [decisions, setDecisions] = useState<DecisionView[]>(detail.decisions);
  useEffect(() => setDecisions(detail.decisions), [detail.decisions]);

  // The action issues' status lives in Jira: read it once when the screen opens.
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

  return (
    <Stack space="space.200">
      <Heading as="h3" size="small">
        Decision
      </Heading>
      {approved ? <Approved decision={approved} detail={detail} onChanged={onChanged} /> : <Decide detail={detail} onChanged={onChanged} />}
      {rejected.length > 0 ? (
        <Stack space="space.050">
          {rejected.map((d) => (
            <Text key={d.decisionId}>{`${d.scenarioName} was rejected ${formatPlantTime(d.decidedAt, detail.timezone)}: ${d.rationale ?? ''}`}</Text>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
};

const Decide = ({ detail, onChanged }: Props) => {
  const choices = detail.scenarios.filter((s) => s.type === 'ALTERNATIVE' && s.state === 'COMPUTED' && s.feasible && s.decision !== 'REJECTED');
  const recommendedId = detail.recommendation?.scenarioId;
  const [scenarioId, setScenarioId] = useState<string | undefined>(recommendedId);
  const [rationale, setRationale] = useState('');
  const [busy, setBusy] = useState<'APPROVE' | 'REJECT'>();
  const [notice, setNotice] = useState<string>();
  useEffect(() => setScenarioId((current) => current ?? recommendedId), [recommendedId]);

  if (detail.state !== 'COMPUTED') return <Text>The decision can be made once the options are computed.</Text>;
  if (choices.length === 0) return <Text>No feasible option to approve. Try a change of your own, or compute the disruption again.</Text>;

  const options: Option[] = choices.map((s) => ({ value: s.scenarioId, label: `${s.name}${s.scenarioId === recommendedId ? ' (recommended)' : ''}` }));
  const isRecommended = scenarioId !== undefined && scenarioId === recommendedId;
  const needsReason = !isRecommended;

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
        onChanged();
      }
    } catch (error) {
      setNotice(failed('save the decision', error));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <Stack space="space.100">
      <Label labelFor="qorren-decide-option">Option</Label>
      <Select inputId="qorren-decide-option" options={options} value={selected(options, scenarioId)} onChange={(o: Option | null) => setScenarioId(o?.value)} />
      <Label labelFor="qorren-decide-reason">{needsReason ? 'Why this option (required)' : 'Reason (required to reject)'}</Label>
      <TextArea id="qorren-decide-reason" maxLength={RATIONALE_MAX} value={rationale} onChange={(e) => setRationale(textValue(e))} />
      <Inline space="space.100">
        <LoadingButton appearance="primary" isLoading={busy === 'APPROVE'} isDisabled={busy !== undefined} onClick={() => void send('APPROVE')}>
          Approve
        </LoadingButton>
        {isRecommended ? (
          <LoadingButton isLoading={busy === 'REJECT'} isDisabled={busy !== undefined} onClick={() => void send('REJECT')}>
            Reject the recommendation
          </LoadingButton>
        ) : null}
      </Inline>
      <Text>Approving records the decision in Qorren only. Jira issues are created in the next step, after you check them.</Text>
      {notice ? <Text>{notice}</Text> : null}
    </Stack>
  );
};

const Approved = ({ decision, detail, onChanged }: { decision: DecisionView; detail: DisruptionDetail; onChanged: () => void }) => {
  const [actionsOpen, setActionsOpen] = useState(false);
  const [pageOpen, setPageOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState<string>();
  const zone = detail.timezone;

  const writePage = async () => {
    setWriting(true);
    try {
      const result = await invoke('writeDecisionPage', { decisionId: decision.decisionId });
      setNotice(result.message);
      if (result.ok) {
        setPageOpen(false);
        onChanged();
      }
    } catch (error) {
      setNotice(failed('write the decision record', error));
    } finally {
      setWriting(false);
    }
  };

  return (
    <Stack space="space.150">
      <SectionMessage appearance="success" title={`${DECISION_WORDS[decision.status]}: ${decision.scenarioName}`}>
        <Stack space="space.050">
          <Inline space="space.050" alignBlock="center">
            <Text>Decided by</Text>
            <User accountId={decision.decidedBy} />
            <Text>{`on ${formatPlantTime(decision.decidedAt, zone)}.`}</Text>
          </Inline>
          {decision.rationale ? <Text>{`Reason: ${decision.rationale}`}</Text> : null}
        </Stack>
      </SectionMessage>

      <Heading as="h4" size="xsmall">
        Follow-up actions
      </Heading>
      {decision.actions.length > 0 ? <ActionsTable actions={decision.actions} /> : <Text>No Jira actions yet.</Text>}
      <Inline space="space.100">
        <Button appearance={decision.actions.length === 0 ? 'primary' : 'default'} onClick={() => setActionsOpen(true)}>
          {decision.actions.length === 0 ? 'Create Jira actions' : 'Review the actions'}
        </Button>
        {detail.confluence && !decision.page ? <Button onClick={() => setPageOpen(true)}>Write a decision record in Confluence</Button> : null}
      </Inline>
      {decision.page ? (
        <Text>
          Decision record: <Link href={decision.page.href} openNewTab>open the Confluence page</Link>
        </Text>
      ) : null}
      {notice ? <Text>{notice}</Text> : null}

      <ModalTransition>
        {actionsOpen ? (
          <ActionsModal
            decisionId={decision.decisionId}
            onClose={() => setActionsOpen(false)}
            onCreated={() => {
              setActionsOpen(false);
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
        { key: 'issue', content: 'Issue' },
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
              <Text size="small">{ACTION_TYPE_LABELS[a.type] ?? a.type}</Text>
            </Stack>
          ),
        },
        { key: 'issue', content: a.jiraIssueKey ? <Link href={`/browse/${a.jiraIssueKey}`}>{a.jiraIssueKey}</Link> : 'Not created' },
        { key: 'owner', content: a.ownerId ? <User accountId={a.ownerId} /> : 'Unassigned' },
        { key: 'due', content: a.dueDate ?? '' },
        { key: 'status', content: <Lozenge appearance={ACTION_STATUS[a.status]?.appearance ?? 'default'}>{ACTION_STATUS[a.status]?.text ?? a.status}</Lozenge> },
      ],
    }))}
  />
);
