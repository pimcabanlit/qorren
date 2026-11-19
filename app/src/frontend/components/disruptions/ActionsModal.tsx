// The Jira actions of an approved decision, for the planner to check before anything is created: the
// list Qorren built from the schedule, with an owner and a due date per action that the planner can
// change, and a box to leave an action out. Only "Create" writes to Jira. An action that already has
// its work item is shown with its key and isn't created again.

import React, { useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  DatePicker,
  Label,
  LoadingButton,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  UserPicker,
} from '@forge/react';
import { ACTION_TYPE_LABELS, type ActionProposals } from '../../../shared/integrations';
import { confirmActionsRequest, type ActionChoice } from '../../forms';
import { failed, invoke } from '../../invoke';

interface Props {
  decisionId: string;
  onClose: () => void;
  /** Called with Qorren's sentence on what it created, for the flag. */
  onCreated: (message: string) => void;
}

export const ActionsModal = ({ decisionId, onClose, onCreated }: Props) => {
  const [proposals, setProposals] = useState<ActionProposals | null>();
  const [choices, setChoices] = useState<Record<string, ActionChoice>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    invoke('getActionProposals', { decisionId })
      .then((p) => {
        setProposals(p);
        if (p) setChoices(Object.fromEntries(p.actions.map((a) => [a.key, { include: true, ownerId: a.ownerId, dueDate: a.dueDate }])));
      })
      .catch((error: unknown) => setNotice({ ok: false, text: failed('read the action list', error) }));
  }, [decisionId]);

  const set = (key: string, patch: Partial<ActionChoice>) => setChoices((c) => ({ ...c, [key]: { ...c[key], ...patch } }));
  const pending = proposals ? proposals.actions.filter((a) => !a.jiraIssueKey && choices[a.key]?.include) : [];

  const create = async () => {
    if (!proposals) return;
    const request = confirmActionsRequest(proposals, choices);
    if (!request.ok) return setNotice({ ok: false, text: request.message });
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await invoke('confirmActions', request.request);
      setNotice({ ok: result.ok, text: result.message });
      if (result.ok) onCreated(result.message);
      else if (result.created.length > 0) setProposals(await invoke('getActionProposals', { decisionId }));
    } catch (error) {
      setNotice({ ok: false, text: failed('create the Jira work items', error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} width="large">
      <ModalHeader>
        <ModalTitle>Create the follow-up actions in Jira</ModalTitle>
      </ModalHeader>
      <ModalBody>
        {proposals === undefined && !notice ? <Spinner label="Loading the actions" /> : null}
        {proposals === null ? <Text>This decision has no actions to create.</Text> : null}
        {proposals && !proposals.jiraReady ? (
          <SectionMessage appearance="warning" title="No Jira project yet">
            <Text>A Jira admin sets up Qorren's project in Jira settings, Apps, Qorren admin. The actions can be created after that.</Text>
          </SectionMessage>
        ) : null}
        {proposals && proposals.jiraReady ? (
          <Stack space="space.200">
            <Text>
              {proposals.disruptionIssue.key
                ? `Each work item is linked to the disruption's work item ${proposals.disruptionIssue.key}.`
                : `Qorren first creates the disruption's work item in ${proposals.projectKey} (${proposals.disruptionIssue.typeName}: ${proposals.disruptionIssue.summary}), then links each action to it.`}
            </Text>
            {proposals.actions.length === 0 ? <Text>The approved option changes nothing that needs a follow-up action.</Text> : null}
            {proposals.actions.map((a) => {
              const c = choices[a.key] ?? { include: true, ownerId: null, dueDate: null };
              return (
                <Stack key={a.key} space="space.100">
                  <Checkbox
                    label={a.jiraIssueKey ? `${a.summary} (${a.jiraIssueKey})` : a.summary}
                    isChecked={a.jiraIssueKey ? true : c.include}
                    isDisabled={Boolean(a.jiraIssueKey)}
                    onChange={(e: { target: { checked?: boolean } }) => set(a.key, { include: Boolean(e.target.checked) })}
                  />
                  <Text size="small" color="color.text.subtle">{`${ACTION_TYPE_LABELS[a.type]}. ${a.description}`}</Text>
                  {!a.jiraIssueKey && c.include ? (
                    <Stack space="space.100">
                      <UserPicker label="Owner" name={`owner-${a.key}`} defaultValue={c.ownerId ?? undefined} onChange={(u) => set(a.key, { ownerId: u?.id ?? null })} />
                      <Label labelFor={`qorren-due-${a.key}`}>Due date</Label>
                      <DatePicker id={`qorren-due-${a.key}`} value={c.dueDate ?? ''} onChange={(value: string) => set(a.key, { dueDate: value || null })} />
                    </Stack>
                  ) : null}
                </Stack>
              );
            })}
          </Stack>
        ) : null}
        {notice ? (
          <SectionMessage appearance={notice.ok ? 'success' : 'warning'}>
            <Text>{notice.text}</Text>
          </SectionMessage>
        ) : null}
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>
          Close
        </Button>
        {proposals && proposals.jiraReady && pending.length > 0 ? (
          <LoadingButton appearance="primary" isLoading={busy} onClick={create}>
            {`Create ${pending.length} work item${pending.length === 1 ? '' : 's'} in ${proposals.projectKey}`}
          </LoadingButton>
        ) : null}
      </ModalFooter>
    </Modal>
  );
};
