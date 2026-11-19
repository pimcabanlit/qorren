// "Record disruption": a dialog over the page, the way Jira creates work. The plant, what happened (four
// cards, so every choice is in view), and the fields that kind needs, with required ones marked. Times are
// entered in the plant's time zone, and a delay in hours or minutes. Recording starts the options
// computing in the background and opens the disruption, which shows "Computing" until they are done. The
// Rovo agent's link (propose-disruption) opens the same dialog filled in, for the planner to check.

import React, { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Button,
  DatePicker,
  ErrorMessage,
  HelperMessage,
  Inline,
  Label,
  LoadingButton,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Pressable,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  TimePicker,
  xcss,
} from '@forge/react';
import { DISRUPTION_TYPES, type DisruptionDraft, type DisruptionFormOptions, type DisruptionList, type DisruptionType } from '../../../shared/planning';
import { formatPlantTime, formatQty, utcToPlantTime } from '../../../shared/format';
import { disruptionRequest, formFromDraft, type DelayUnit, type DisruptionForm } from '../../forms';
import { failed, invoke } from '../../invoke';
import { selected, textValue, type Option } from './common';

/** The four kinds, as cards: a short name and what it covers. */
export const TYPE_CARDS: Record<DisruptionType, { name: string; hint: string }> = {
  MATERIAL_DELAY: { name: 'Late delivery', hint: 'A purchase order line arrives later, or earlier.' },
  EQUIPMENT_FAILURE: { name: 'Machine down', hint: 'A machine is unavailable for a while.' },
  QUALITY_HOLD: { name: 'Quality hold', hint: 'Stock is held and cannot be used.' },
  PRIORITY_CHANGE: { name: 'Priority change', hint: 'An order becomes more or less urgent.' },
};

const UNITS: Option[] = [
  { value: 'HOURS', label: 'hours' },
  { value: 'MINUTES', label: 'minutes' },
];

const typeCard = xcss({
  width: '100%',
  minHeight: '64px',
  textAlign: 'left',
  borderRadius: 'radius.medium',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  backgroundColor: 'elevation.surface',
  ':hover': { backgroundColor: 'elevation.surface.hovered' },
});
const typeCardSelected = xcss({
  width: '100%',
  minHeight: '64px',
  textAlign: 'left',
  borderRadius: 'radius.medium',
  borderWidth: 'border.width.selected',
  borderStyle: 'solid',
  borderColor: 'color.border.selected',
  backgroundColor: 'color.background.selected',
  ':hover': { backgroundColor: 'color.background.selected.hovered' },
});
const half = xcss({ width: '48%', flexGrow: 1 });

const unitField = xcss({ width: '140px' });

/** A label with the required mark, as Jira's forms show it. A Label holds text only, so the mark sits beside it. */
const Required = ({ labelFor, children }: { labelFor: string; children: string }) => (
  <Inline space="space.025" alignBlock="center">
    <Label labelFor={labelFor}>{children}</Label>
    <Text color="color.text.danger">*</Text>
  </Inline>
);

interface Props {
  /** Fields the Rovo agent prepared (propose-disruption), for the planner to check. */
  draft?: DisruptionDraft | null;
  onClose: () => void;
  onRecorded: (disruptionId: string) => void;
  /** The plants, when the page has already read them, so the dialog doesn't read the list again. */
  plants?: DisruptionList['plants'];
}

export const RecordDisruptionModal = ({ draft, onClose, onRecorded, plants: known }: Props) => {
  const [plants, setPlants] = useState<DisruptionList['plants']>();
  const [plantId, setPlantId] = useState<string>();
  const [options, setOptions] = useState<DisruptionFormOptions>();
  const [form, setForm] = useState<DisruptionForm>(() => formFromDraft(draft));
  const [message, setMessage] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string>();

  useEffect(() => {
    const use = (list: DisruptionList['plants']) => {
      setPlants(list);
      const drafted = list.find((p) => p.plantId === draft?.plantId);
      if (drafted) setPlantId(drafted.plantId);
      else if (list.length === 1) setPlantId(list[0].plantId);
    };
    if (known) {
      use(known);
      return;
    }
    invoke('listDisruptions')
      .then((list) => use(list.plants))
      .catch((error: unknown) => setLoadError(failed('load the plants', error)));
    // The plants are read once, when the dialog opens.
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
  const chooseType = (type: DisruptionType) =>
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

  const plantOptions = (plants ?? []).map((p) => ({ value: p.plantId, label: p.name }));

  let body: React.ReactNode;
  if (loadError) {
    body = (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  } else if (!plants) {
    body = <Spinner label="Loading the form" />;
  } else {
    body = (
      <Stack space="space.200">
        <Text size="small" color="color.text.subtle">
          Required fields are marked with an asterisk *
        </Text>
        {draft ? (
          <SectionMessage appearance="discovery" title="Filled in from a link">
            <Text>This form was filled in from the link you opened, such as one from the Qorren planner agent. Check every field, then record the disruption yourself.</Text>
          </SectionMessage>
        ) : null}

        <Stack space="space.050">
          <Required labelFor="qorren-plant">Plant</Required>
          <Select inputId="qorren-plant" options={plantOptions} value={selected(plantOptions, plantId)} onChange={(o: Option | null) => setPlantId(o?.value)} placeholder="Choose a plant" />
          {options?.plant ? (
            <HelperMessage>{`Plan from ${formatPlantTime(options.plant.planningStart, zone)} to ${formatPlantTime(options.plant.planningEnd, zone)}, times in ${zone}.`}</HelperMessage>
          ) : null}
        </Stack>

        {plantId && !lists ? <Spinner label="Loading the plant" /> : null}

        {lists ? (
          <Stack space="space.200">
            <Stack space="space.075">
              <Text weight="bold" size="small">
                What happened <Text color="color.text.danger">*</Text>
              </Text>
              <Inline space="space.100" rowSpace="space.100" shouldWrap>
                {DISRUPTION_TYPES.map((t) => (
                  <Box key={t} xcss={half}>
                    <Pressable testId={`qorren-type-${t}`} xcss={form.type === t ? typeCardSelected : typeCard} padding="space.150" onClick={() => chooseType(t)}>
                      <Stack space="space.025">
                        <Text weight="medium" color={form.type === t ? 'color.text.selected' : 'color.text'}>
                          {TYPE_CARDS[t].name}
                        </Text>
                        <Text size="small" color="color.text.subtle">
                          {TYPE_CARDS[t].hint}
                        </Text>
                      </Stack>
                    </Pressable>
                  </Box>
                ))}
              </Inline>
            </Stack>

            {form.type === 'MATERIAL_DELAY' ? (
              <Stack space="space.200">
                <Stack space="space.050">
                  <Required labelFor="qorren-line">Purchase order line</Required>
                  <Select inputId="qorren-line" options={lists.lines} value={selected(lists.lines, form.purchaseOrderLineId)} onChange={(o: Option | null) => set({ purchaseOrderLineId: o?.value })} placeholder="Choose the late delivery" />
                </Stack>
                <Stack space="space.050">
                  <Required labelFor="qorren-delay">Delay</Required>
                  <Inline space="space.100" alignBlock="center">
                    <Textfield id="qorren-delay" type="number" width={120} value={form.delay} onChange={(e) => set({ delay: textValue(e) })} />
                    <Box xcss={unitField}>
                      <Select
                        inputId="qorren-delay-unit"
                        options={UNITS}
                        value={selected(UNITS, form.delayUnit)}
                        onChange={(o: Option | null) => set({ delayUnit: (o?.value as DelayUnit | undefined) ?? 'HOURS' })}
                      />
                    </Box>
                  </Inline>
                  <HelperMessage>How much later than expected it arrives. Use a negative number for a delivery that comes early.</HelperMessage>
                </Stack>
              </Stack>
            ) : null}

            {form.type === 'EQUIPMENT_FAILURE' ? (
              <Stack space="space.200">
                <Stack space="space.050">
                  <Required labelFor="qorren-machine">Machine</Required>
                  <Select inputId="qorren-machine" options={lists.machines} value={selected(lists.machines, form.equipmentId)} onChange={(o: Option | null) => set({ equipmentId: o?.value })} placeholder="Choose the machine" />
                </Stack>
                <Stack space="space.050">
                  <Required labelFor="qorren-from-date">Down from</Required>
                  <Inline space="space.100">
                    <DatePicker id="qorren-from-date" value={form.fromDate} onChange={(value) => set({ fromDate: value })} />
                    <TimePicker id="qorren-from-time" label="Time down from" value={form.fromTime} timeIsEditable onChange={(value) => set({ fromTime: value })} />
                  </Inline>
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="qorren-to-date">Back at</Label>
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
                  <Required labelFor="qorren-item">Item</Required>
                  <Select inputId="qorren-item" options={lists.items} value={selected(lists.items, form.itemId)} onChange={(o: Option | null) => set({ itemId: o?.value })} placeholder="Choose the item on hold" />
                </Stack>
                <Stack space="space.050">
                  <Required labelFor="qorren-qty">Quantity on hold</Required>
                  <Textfield id="qorren-qty" width={160} value={form.qty} onChange={(e) => set({ qty: textValue(e) })} />
                  <HelperMessage>Taken from the stock at the planning start, so it cannot be used until released.</HelperMessage>
                </Stack>
              </Stack>
            ) : null}

            {form.type === 'PRIORITY_CHANGE' ? (
              <Stack space="space.200">
                <Stack space="space.050">
                  <Required labelFor="qorren-order">Production order</Required>
                  <Select inputId="qorren-order" options={lists.orders} value={selected(lists.orders, form.orderId)} onChange={(o: Option | null) => set({ orderId: o?.value })} placeholder="Choose the order" />
                </Stack>
                <Stack space="space.050">
                  <Required labelFor="qorren-priority">New priority</Required>
                  <Textfield id="qorren-priority" type="number" width={120} value={form.newPriority} onChange={(e) => set({ newPriority: textValue(e) })} />
                  <HelperMessage>1 is the most urgent, 99 the least.</HelperMessage>
                </Stack>
              </Stack>
            ) : null}

            {form.type ? (
              <Stack space="space.200">
                <Stack space="space.050">
                  <Label labelFor="qorren-jira">Jira work item</Label>
                  <Textfield id="qorren-jira" placeholder="QRN-12" width={200} value={form.jiraIssueKey} onChange={(e) => set({ jiraIssueKey: textValue(e) })} />
                  <HelperMessage>The work item that tracks this disruption, if there is one.</HelperMessage>
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="qorren-description">Notes</Label>
                  <TextArea id="qorren-description" maxLength={2000} value={form.description} onChange={(e) => set({ description: textValue(e) })} />
                </Stack>
              </Stack>
            ) : null}
          </Stack>
        ) : null}

        {message ? <ErrorMessage>{message}</ErrorMessage> : null}
      </Stack>
    );
  }

  return (
    <Modal onClose={saving ? undefined : onClose} width="medium">
      <ModalHeader>
        <ModalTitle>Record disruption</ModalTitle>
      </ModalHeader>
      <ModalBody>{body}</ModalBody>
      <ModalFooter>
        <Button appearance="subtle" isDisabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <LoadingButton appearance="primary" isLoading={saving} isDisabled={!lists || !form.type || !!loadError} onClick={save}>
          Record disruption
        </LoadingButton>
      </ModalFooter>
    </Modal>
  );
};
