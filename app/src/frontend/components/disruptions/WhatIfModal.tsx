// "Try a change" (the Modal; its ModalTransition is in DisruptionDetail, on the Scenario analysis tab):
// up to three changes of the planner's own on top of the original plan with the disruption. Qorren
// schedules them like any other option and the validator decides whether the result is feasible, so a
// change that breaks a rule (a machine that cannot run the operation, or is down) comes back infeasible
// with the reason. Every machine is offered, its work center shown, so the planner can test that too.

import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  ButtonGroup,
  DatePicker,
  ErrorMessage,
  Heading,
  Inline,
  Label,
  LoadingButton,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Select,
  Spinner,
  Stack,
  Text,
  TimePicker,
} from '@forge/react';
import { CHANGE_TYPE_LABELS, CHANGE_TYPES, WHAT_IF_LIMITS, type ChangeType, type WhatIfOptions } from '../../../shared/planning';
import { EMPTY_CHANGE, whatIfChanges, type ChangeRow } from '../../forms';
import { failed, invoke } from '../../invoke';
import { selected, type Option } from './common';

const TYPE_OPTIONS: Option[] = CHANGE_TYPES.map((t) => ({ value: t, label: CHANGE_TYPE_LABELS[t] }));

interface Props {
  disruptionId: string;
  timeZone: string;
  onClose: () => void;
  /** Called with the new what-if's scenario ID once it is queued. */
  onCreated: (scenarioId: string) => void;
}

export const WhatIfModal = ({ disruptionId, timeZone, onClose, onCreated }: Props) => {
  const [options, setOptions] = useState<WhatIfOptions>();
  const [rows, setRows] = useState<ChangeRow[]>([{ ...EMPTY_CHANGE }]);
  const [message, setMessage] = useState<string>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    invoke('getWhatIfOptions', { disruptionId })
      .then(setOptions)
      .catch((error: unknown) => setMessage(failed('load the operations and machines', error)));
  }, [disruptionId]);

  const lists = useMemo(() => {
    if (!options) return undefined;
    return {
      operations: options.operations.map((o) => ({ value: o.id, label: o.label })),
      workCenterOf: new Map(options.operations.map((o) => [o.id, o.workCenterCode])),
      machines: options.machines,
    };
  }, [options]);

  const update = (index: number, patch: Partial<ChangeRow>) => {
    setRows((current) => current.map((r, i) => (i === index ? { ...r, ...patch } : r)));
    setMessage(undefined);
  };

  const save = async () => {
    const checked = whatIfChanges(rows, timeZone);
    if (!checked.ok) {
      setMessage(checked.message);
      return;
    }
    setSaving(true);
    try {
      const result = await invoke('createWhatIf', { disruptionId, changes: checked.value });
      if (result.ok) onCreated(result.id);
      else setMessage(result.message);
    } catch (error: unknown) {
      setMessage(failed('start the what-if', error));
    } finally {
      setSaving(false);
    }
  };

  const machineOptions = (operationId: string | undefined): Option[] => {
    const center = operationId ? lists?.workCenterOf.get(operationId) : undefined;
    // The operation's own work center first: those are the machines that can run it.
    const machines = [...(lists?.machines ?? [])].sort((a, b) => Number(b.workCenterCode === center) - Number(a.workCenterCode === center));
    return machines.map((m) => ({ value: m.id, label: `${m.code} (${m.workCenterCode})${m.active ? '' : ', inactive'}` }));
  };

  return (
    <Modal onClose={onClose} width="large">
      <ModalHeader>
        <ModalTitle>Try a change</ModalTitle>
      </ModalHeader>
      <ModalBody>
        {!lists && !message ? <Spinner label="Loading the operations and machines" /> : null}
        {lists ? (
          <Stack space="space.300">
            <Text>
              {`Up to ${WHAT_IF_LIMITS.changes} changes, applied to the original plan with the disruption. Qorren schedules the result and checks it like the other options. Times are in ${timeZone}.`}
            </Text>
            {rows.map((row, index) => (
              <Stack key={index} space="space.100">
                <Inline space="space.100" alignBlock="center" spread="space-between">
                  <Heading as="h4" size="xsmall">
                    {`Change ${index + 1}`}
                  </Heading>
                  {rows.length > 1 ? (
                    <Button appearance="subtle" onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>
                      Remove
                    </Button>
                  ) : null}
                </Inline>
                <Label labelFor={`qorren-change-${index}-type`}>What to change</Label>
                <Select
                  inputId={`qorren-change-${index}-type`}
                  options={TYPE_OPTIONS}
                  value={selected(TYPE_OPTIONS, row.type)}
                  onChange={(o: Option | null) => update(index, { type: o?.value as ChangeType | undefined })}
                  placeholder="Choose a change"
                />
                <Label labelFor={`qorren-change-${index}-op`}>Operation</Label>
                <Select
                  inputId={`qorren-change-${index}-op`}
                  options={lists.operations}
                  value={selected(lists.operations, row.operationId)}
                  onChange={(o: Option | null) => update(index, { operationId: o?.value })}
                  placeholder="Choose the operation"
                />
                {row.type === 'ASSIGN_EQUIPMENT' ? (
                  <Stack space="space.050">
                    <Label labelFor={`qorren-change-${index}-machine`}>Machine</Label>
                    <Select
                      inputId={`qorren-change-${index}-machine`}
                      options={machineOptions(row.operationId)}
                      value={selected(machineOptions(row.operationId), row.equipmentId)}
                      onChange={(o: Option | null) => update(index, { equipmentId: o?.value })}
                      placeholder="Choose the machine"
                    />
                  </Stack>
                ) : null}
                {row.type === 'NOT_BEFORE' ? (
                  <Stack space="space.050">
                    <Label labelFor={`qorren-change-${index}-date`}>Start no earlier than</Label>
                    <Inline space="space.100">
                      <DatePicker id={`qorren-change-${index}-date`} value={row.date} onChange={(value) => update(index, { date: value })} />
                      <TimePicker id={`qorren-change-${index}-time`} label="Time" value={row.time} timeIsEditable onChange={(value) => update(index, { time: value })} />
                    </Inline>
                  </Stack>
                ) : null}
                {row.type === 'PLACE_BEFORE' ? (
                  <Stack space="space.050">
                    <Label labelFor={`qorren-change-${index}-before`}>Run it before</Label>
                    <Select
                      inputId={`qorren-change-${index}-before`}
                      options={lists.operations}
                      value={selected(lists.operations, row.beforeOperationId)}
                      onChange={(o: Option | null) => update(index, { beforeOperationId: o?.value })}
                      placeholder="Choose the operation on the same machine"
                    />
                  </Stack>
                ) : null}
              </Stack>
            ))}
            {rows.length < WHAT_IF_LIMITS.changes ? (
              <Inline>
                <Button onClick={() => setRows((current) => [...current, { ...EMPTY_CHANGE }])}>Add another change</Button>
              </Inline>
            ) : null}
          </Stack>
        ) : null}
        {message ? <ErrorMessage>{message}</ErrorMessage> : null}
      </ModalBody>
      <ModalFooter>
        <ButtonGroup label="Try the change">
          <Button appearance="subtle" isDisabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <LoadingButton appearance="primary" isLoading={saving} isDisabled={!lists} onClick={save}>
            Work it out
          </LoadingButton>
        </ButtonGroup>
      </ModalFooter>
    </Modal>
  );
};
