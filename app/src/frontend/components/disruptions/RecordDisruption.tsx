// "Record a disruption": the plant, what happened, and the fields that type needs. Times are entered in
// the plant's time zone. Recording starts the scenarios computing in the background, and the screen
// moves to the disruption, which shows "Computing" until they are done.

import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  ButtonGroup,
  DatePicker,
  ErrorMessage,
  Heading,
  HelperMessage,
  Inline,
  Label,
  LoadingButton,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  TimePicker,
} from '@forge/react';
import { DISRUPTION_TYPE_LABELS, DISRUPTION_TYPES, type DisruptionDraft, type DisruptionFormOptions, type DisruptionList, type DisruptionType } from '../../../shared/planning';
import { formatPlantTime, formatQty, utcToPlantTime } from '../../../shared/format';
import { disruptionRequest, formFromDraft, type DisruptionForm } from '../../forms';
import { failed, invoke } from '../../invoke';
import { selected, textValue, type Option } from './common';

const TYPE_OPTIONS: Option[] = DISRUPTION_TYPES.map((t) => ({ value: t, label: DISRUPTION_TYPE_LABELS[t] }));

interface Props {
  /** Fields the Rovo agent prepared (propose-disruption), for the planner to check. */
  draft?: DisruptionDraft | null;
  onCancel: () => void;
  onRecorded: (disruptionId: string) => void;
}

export const RecordDisruption = ({ draft, onCancel, onRecorded }: Props) => {
  const [plants, setPlants] = useState<DisruptionList['plants']>();
  const [plantId, setPlantId] = useState<string>();
  const [options, setOptions] = useState<DisruptionFormOptions>();
  const [form, setForm] = useState<DisruptionForm>(() => formFromDraft(draft));
  const [message, setMessage] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string>();

  useEffect(() => {
    invoke('listDisruptions')
      .then((list) => {
        setPlants(list.plants);
        const drafted = list.plants.find((p) => p.plantId === draft?.plantId);
        if (drafted) setPlantId(drafted.plantId);
        else if (list.plants.length === 1) setPlantId(list.plants[0].plantId);
      })
      .catch((error: unknown) => setLoadError(failed('load the plants', error)));
  }, []);

  useEffect(() => {
    if (!plantId) return undefined;
    let cancelled = false;
    setOptions(undefined);
    invoke('getDisruptionFormOptions', { plantId })
      .then((result) => {
        if (!cancelled) setOptions(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(failed('load the plant for the form', error));
      });
    return () => {
      cancelled = true;
    };
  }, [plantId]);

  const zone = options?.plant?.timezone ?? 'UTC';
  const start = utcToPlantTime(options?.plant?.planningStart, zone);
  const set = (patch: Partial<DisruptionForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setMessage(undefined);
  };
  const chooseType = (type: DisruptionType | undefined) =>
    // A machine failure starts at the planning start unless the planner says otherwise.
    set({ type, fromDate: form.fromDate || start?.date || '', fromTime: form.fromTime || start?.time || '' });

  const lists = useMemo(() => {
    if (!options) return undefined;
    return {
      lines: options.purchaseLines.map((l) => ({
        value: l.id,
        label: `${l.code} · ${l.itemCode} · ${formatQty(l.openQty)} ${l.uom} expected ${formatPlantTime(l.expected, zone)}${l.supplier ? ` from ${l.supplier}` : ''}`,
      })),
      machines: options.machines.map((m) => ({ value: m.id, label: `${m.code} ${m.name} (${m.workCenterCode})${m.active ? '' : ', inactive'}` })),
      items: options.items.map((i) => ({ value: i.id, label: `${i.code} ${i.name} · ${formatQty(i.available)} ${i.uom} in stock` })),
      orders: options.orders.map((o) => ({ value: o.id, label: `${o.number} · ${o.itemCode} · due ${formatPlantTime(o.due, zone)} · priority ${o.priority}` })),
    };
  }, [options, zone]);

  const save = async () => {
    const checked = disruptionRequest(plantId, form, zone);
    if (!checked.ok) {
      setMessage(checked.message);
      return;
    }
    setSaving(true);
    try {
      const result = await invoke('recordDisruption', checked.value);
      if (result.ok) onRecorded(result.id);
      else setMessage(result.message);
    } catch (error: unknown) {
      setMessage(failed('record the disruption', error));
    } finally {
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <Stack space="space.200">
        <SectionMessage appearance="error" title="Something went wrong">
          <Text>{loadError}</Text>
        </SectionMessage>
        <Inline>
          <Button onClick={onCancel}>Back to disruptions</Button>
        </Inline>
      </Stack>
    );
  }
  if (!plants) return <Spinner size="large" label="Loading the form" />;

  const plantOptions = plants.map((p) => ({ value: p.plantId, label: p.name }));

  return (
    <Stack space="space.200">
      <Heading as="h2" size="medium">
        Record a disruption
      </Heading>
      {draft ? (
        <SectionMessage appearance="information" title="Filled in from a link">
          <Text>This form was filled in from the link you opened, such as one from the Qorren planner agent. Check every field, then record the disruption yourself.</Text>
        </SectionMessage>
      ) : null}

      <Stack space="space.050">
        <Label labelFor="qorren-plant">Plant</Label>
        <Select inputId="qorren-plant" options={plantOptions} value={selected(plantOptions, plantId)} onChange={(o: Option | null) => setPlantId(o?.value)} placeholder="Choose a plant" />
        {options?.plant ? (
          <HelperMessage>
            {`Plan from ${formatPlantTime(options.plant.planningStart, zone)} to ${formatPlantTime(options.plant.planningEnd, zone)}, times in ${zone}.`}
          </HelperMessage>
        ) : null}
      </Stack>

      {plantId && !lists ? <Spinner label="Loading the plant" /> : null}

      {lists ? (
        <Stack space="space.200">
          <Stack space="space.050">
            <Label labelFor="qorren-type">What happened</Label>
            <Select
              inputId="qorren-type"
              options={TYPE_OPTIONS}
              value={selected(TYPE_OPTIONS, form.type)}
              onChange={(o: Option | null) => chooseType(o?.value as DisruptionType | undefined)}
              placeholder="Choose what happened"
            />
          </Stack>

          {form.type === 'MATERIAL_DELAY' ? (
            <Stack space="space.200">
              <Stack space="space.050">
                <Label labelFor="qorren-line">Purchase order line</Label>
                <Select inputId="qorren-line" options={lists.lines} value={selected(lists.lines, form.purchaseOrderLineId)} onChange={(o: Option | null) => set({ purchaseOrderLineId: o?.value })} placeholder="Choose the late delivery" />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="qorren-delay">Delay in minutes</Label>
                <Textfield id="qorren-delay" type="number" value={form.deltaMinutes} onChange={(e) => set({ deltaMinutes: textValue(e) })} />
                <HelperMessage>18 hours is 1080. Use a negative number for a delivery that comes early.</HelperMessage>
              </Stack>
            </Stack>
          ) : null}

          {form.type === 'EQUIPMENT_FAILURE' ? (
            <Stack space="space.200">
              <Stack space="space.050">
                <Label labelFor="qorren-machine">Machine</Label>
                <Select inputId="qorren-machine" options={lists.machines} value={selected(lists.machines, form.equipmentId)} onChange={(o: Option | null) => set({ equipmentId: o?.value })} placeholder="Choose the machine" />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="qorren-from-date">Down from</Label>
                <Inline space="space.100">
                  <DatePicker id="qorren-from-date" value={form.fromDate} onChange={(value) => set({ fromDate: value })} />
                  <TimePicker id="qorren-from-time" label="Time down from" value={form.fromTime} timeIsEditable onChange={(value) => set({ fromTime: value })} />
                </Inline>
              </Stack>
              <Stack space="space.050">
                <Label labelFor="qorren-to-date">Back at (optional)</Label>
                <Inline space="space.100">
                  <DatePicker id="qorren-to-date" value={form.toDate} onChange={(value) => set({ toDate: value })} />
                  <TimePicker id="qorren-to-time" label="Time back at" value={form.toTime} timeIsEditable onChange={(value) => set({ toTime: value })} />
                </Inline>
                <HelperMessage>Leave both empty if nobody knows yet: the machine is then down to the end of the plan.</HelperMessage>
              </Stack>
            </Stack>
          ) : null}

          {form.type === 'QUALITY_HOLD' ? (
            <Stack space="space.200">
              <Stack space="space.050">
                <Label labelFor="qorren-item">Item</Label>
                <Select inputId="qorren-item" options={lists.items} value={selected(lists.items, form.itemId)} onChange={(o: Option | null) => set({ itemId: o?.value })} placeholder="Choose the item on hold" />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="qorren-qty">Quantity on hold</Label>
                <Textfield id="qorren-qty" value={form.qty} onChange={(e) => set({ qty: textValue(e) })} />
                <HelperMessage>Taken from the stock at the planning start, so it cannot be used until released.</HelperMessage>
              </Stack>
            </Stack>
          ) : null}

          {form.type === 'PRIORITY_CHANGE' ? (
            <Stack space="space.200">
              <Stack space="space.050">
                <Label labelFor="qorren-order">Production order</Label>
                <Select inputId="qorren-order" options={lists.orders} value={selected(lists.orders, form.orderId)} onChange={(o: Option | null) => set({ orderId: o?.value })} placeholder="Choose the order" />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="qorren-priority">New priority</Label>
                <Textfield id="qorren-priority" type="number" value={form.newPriority} onChange={(e) => set({ newPriority: textValue(e) })} />
                <HelperMessage>1 is the most urgent, 99 the least.</HelperMessage>
              </Stack>
            </Stack>
          ) : null}

          {form.type ? (
            <Stack space="space.200">
              <Stack space="space.050">
                <Label labelFor="qorren-jira">Jira issue (optional)</Label>
                <Textfield id="qorren-jira" placeholder="QOR-12" value={form.jiraIssueKey} onChange={(e) => set({ jiraIssueKey: textValue(e) })} />
                <HelperMessage>The issue that tracks this disruption, if there is one.</HelperMessage>
              </Stack>
              <Stack space="space.050">
                <Label labelFor="qorren-description">Notes (optional)</Label>
                <TextArea id="qorren-description" maxLength={2000} value={form.description} onChange={(e) => set({ description: textValue(e) })} />
              </Stack>
            </Stack>
          ) : null}
        </Stack>
      ) : null}

      {message ? <ErrorMessage>{message}</ErrorMessage> : null}

      <ButtonGroup label="Record the disruption">
        <LoadingButton appearance="primary" isLoading={saving} isDisabled={!lists || !form.type} onClick={save}>
          Record and work out options
        </LoadingButton>
        <Button appearance="subtle" isDisabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </ButtonGroup>
    </Stack>
  );
};
