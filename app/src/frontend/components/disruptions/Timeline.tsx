// "Before and after" (a Modal; its ModalTransition is in DisruptionDetail). Selecting an option on
// Options or Scenario analysis shows its schedule next to the original plan, machine by machine, over
// the working days around the disruption, one day per tab: what stays, what moves, what pauses for a
// repair, and which orders finish late; then each changed operation in words, before and after. Before and
// after each sit in a card of their own, the plan's name and its hours on one line, and the note on working
// days goes under the tabs, so both cards fit in the dialog on a 1280 by 800 screen in full screen. Nights
// and days off are left out, so each day is one stretch of working time, and a day on its own is wide
// enough for every job to carry its order number. The layout is worked out in code
// (src/planning/timeline.ts) from the stored schedule.

import React, { useEffect, useState } from 'react';
import { Box, Button, DynamicTable, Heading, Inline, Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text, xcss } from '@forge/react';
import { tabText, type OptionTimeline, type TimelineBar, type TimelineRow, type TimelineSegment } from '../../../shared/timeline';
import { failed, invoke } from '../../invoke';
import { Card } from '../page';
import { tableHead } from '../table-head';

const LABEL_WIDTH = '72px';
const label = xcss({ width: LABEL_WIDTH, minWidth: LABEL_WIDTH });
const track = xcss({ flexGrow: 1, minWidth: '0px', overflow: 'hidden' });
// A tab panel sizes to its content; the day takes the modal's full width, as the track's widths assume.
const dayPanel = xcss({ width: '100%' });
const gap = (width: string) => xcss({ width, minWidth: '0px', height: '28px' });

const BAR_COLORS = {
  SAME: { background: 'color.background.neutral', text: 'color.text' },
  MOVED: { background: 'color.background.brand.bold', text: 'color.text.inverse' },
  PAUSED: { background: 'color.background.accent.teal.bolder', text: 'color.text.inverse' },
  CLASH: { background: 'color.background.neutral', text: 'color.text' },
} as const;

const outlined = (bar: TimelineBar) => bar.late || bar.state === 'CLASH';
const barBox = (width: string, bar: TimelineBar) =>
  xcss({
    width,
    minWidth: '0px',
    height: '28px',
    overflow: 'hidden',
    backgroundColor: BAR_COLORS[bar.state].background,
    borderRadius: 'radius.small',
    borderWidth: outlined(bar) ? 'border.width.selected' : 'border.width',
    borderStyle: 'solid',
    borderColor: outlined(bar) ? 'color.border.danger' : 'color.border.inverse',
    // A 28px bar and a 16px line of small text: this centers the order number.
    paddingBlockStart: 'space.050',
  });
const pauseBox = (width: string) =>
  xcss({
    width,
    minWidth: '0px',
    height: '28px',
    backgroundColor: 'color.background.accent.teal.subtlest',
    borderTopWidth: 'border.width',
    borderTopStyle: 'dashed',
    borderBottomWidth: 'border.width',
    borderBottomStyle: 'dashed',
    borderColor: 'color.border.accent.teal',
    overflow: 'hidden',
    paddingBlockStart: 'space.050',
  });
const downBox = (width: string) =>
  xcss({ width, minWidth: '0px', height: '20px', overflow: 'hidden', backgroundColor: 'color.background.danger.subtler', borderRadius: 'radius.small', paddingInline: 'space.050', paddingBlockStart: 'space.025' });
const downGap = (width: string) => xcss({ width, minWidth: '0px', height: '20px' });
const swatch = (bar: TimelineBar) => barBox('20px', bar);

interface Props {
  scenarioId: string;
  onClose: () => void;
}

export const TimelineModal = ({ scenarioId, onClose }: Props) => {
  const [timeline, setTimeline] = useState<OptionTimeline | null>();
  const [message, setMessage] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    invoke('getOptionTimeline', { scenarioId })
      .then((result) => {
        if (!cancelled) setTimeline(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) setMessage(failed('load the schedule before and after', error));
      });
    return () => {
      cancelled = true;
    };
  }, [scenarioId]);

  const title = timeline ? (timeline.isOriginal ? 'The original plan, with the disruption' : `Original plan vs ${timeline.scenarioName}`) : 'Before and after';
  return (
    <Modal onClose={onClose} width="x-large">
      <ModalHeader>
        <ModalTitle>{title}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        {message ? <Text>{message}</Text> : null}
        {!message && timeline === undefined ? <Spinner label="Loading the schedule before and after" /> : null}
        {timeline === null ? <Text>This option is no longer stored. The options may have been computed again; close this and look again.</Text> : null}
        {timeline ? <TimelineBody timeline={timeline} /> : null}
      </ModalBody>
      <ModalFooter>
        <Button appearance="primary" onClick={onClose}>
          Close
        </Button>
      </ModalFooter>
    </Modal>
  );
};

export const TimelineBody = ({ timeline }: { timeline: OptionTimeline }) => {
  const [day, setDay] = useState(0);
  return (
    <Stack space="space.200">
      <Stack space="space.100">
        <Box>
          <Text weight="semibold">{timeline.summary}</Text>
        </Box>
        <Legend isOriginal={timeline.isOriginal} />
      </Stack>
      {timeline.machines.length === 0 ? (
        <Text>Nothing changes on any machine in this plan.</Text>
      ) : (
        <Tabs id="qorren-timeline-days" selected={day} onChange={(index: number) => setDay(index)}>
          <TabList>
            {timeline.days.map((d) => (
              <Tab key={d.label}>{tabText(d, timeline.isOriginal)}</Tab>
            ))}
          </TabList>
          {timeline.days.map((d) => (
            <TabPanel key={d.label}>
              <Box xcss={dayPanel} paddingBlockStart="space.100">
                <Stack space="space.200">
                  <Panel title={timeline.isOriginal ? 'The original plan' : 'Before: the original plan'} day={d.label} rows={d.before} testId="qorren-timeline-before" />
                  {d.after ? <Panel title={`After: ${timeline.scenarioName}`} day={d.label} rows={d.after} testId="qorren-timeline-after" /> : null}
                </Stack>
              </Box>
            </TabPanel>
          ))}
        </Tabs>
      )}
      {timeline.machines.length > 0 ? (
        <Text size="small" color="color.text.subtle">
          One working day per tab, from the plant's work calendar: nights and days off, when no shift runs, are left out. Each job shows its order
          number.
        </Text>
      ) : null}
      {timeline.changesOutside > 0 || timeline.machinesLeftOut > 0 ? <Text size="small">{outsideText(timeline)}</Text> : null}
      {timeline.changes.length > 0 ? <Changes timeline={timeline} /> : null}
      <Text size="small" color="color.text.subtle">
        {`Read from ${timeline.source.tables.join(', ')}${timeline.source.calculationRunId ? `, calculation run ${timeline.source.calculationRunId}` : ''}. Drawn in code from the engine's stored schedule, not by the agent.`}
      </Text>
    </Stack>
  );
};

export function outsideText(t: OptionTimeline): string {
  const parts: string[] = [];
  if (t.changesOutside > 0) parts.push(`${t.changesOutside} more changed ${t.changesOutside === 1 ? 'operation is' : 'operations are'} on other days or machines.`);
  if (t.machinesLeftOut > 0) parts.push(`${t.machinesLeftOut} more ${t.machinesLeftOut === 1 ? 'machine has' : 'machines have'} changes and ${t.machinesLeftOut === 1 ? 'is' : 'are'} not drawn.`);
  return `${parts.join(' ')} They are all in the list below.`;
}

const Legend = ({ isOriginal }: { isOriginal: boolean }) => {
  const items: Array<{ key: string; box: ReturnType<typeof xcss>; text: string }> = isOriginal
    ? [
        { key: 'same', box: swatch({ label: '', state: 'SAME', late: false }), text: 'As planned' },
        { key: 'clash', box: swatch({ label: '', state: 'CLASH', late: false }), text: "Can't run as planned" },
        { key: 'down', box: downBox('20px'), text: 'Machine down' },
      ]
    : [
        { key: 'same', box: swatch({ label: '', state: 'SAME', late: false }), text: 'Not changed' },
        { key: 'moved', box: swatch({ label: '', state: 'MOVED', late: false }), text: 'Moved by this option' },
        { key: 'paused', box: swatch({ label: '', state: 'PAUSED', late: false }), text: 'Paused for the repair' },
        { key: 'late', box: swatch({ label: '', state: 'SAME', late: true }), text: 'Order finishes late' },
        { key: 'down', box: downBox('20px'), text: 'Machine down' },
      ];
  return (
    <Inline space="space.200" shouldWrap alignBlock="center">
      {items.map((i) => (
        <Inline key={i.key} space="space.075" alignBlock="center">
          <Box xcss={i.box} />
          <Text size="small">{i.text}</Text>
        </Inline>
      ))}
    </Inline>
  );
};

/** One plan for the day, in a card of its own, so before and after don't read as one chart. */
const Panel = ({ title, day, rows, testId }: { title: string; day: string; rows: TimelineRow[]; testId: string }) => (
  <Card testId={testId}>
    <Stack space="space.100">
      {/* The plan's name and its hours on one line, so before and after both fit in a full-screen dialog. */}
      <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
        <Heading as="h4" size="xsmall">
          {title}
        </Heading>
        <Box>
          <Text size="small" color="color.text.subtle">
            {day}
          </Text>
        </Box>
      </Inline>
      {rows.map((r) => (
        <Inline key={r.machine} space="space.0" alignBlock="start">
          <Box xcss={label} paddingBlockStart="space.050">
            <Text weight="semibold">{r.machine}</Text>
          </Box>
          <Box xcss={track}>
            <Stack space="space.025">
              <Inline space="space.0">
                {r.segments.map((s, i) => (
                  <Segment key={i} segment={s} />
                ))}
              </Inline>
              {r.down ? (
                <Inline space="space.0">
                  {r.down.map((s, i) => (
                    <Segment key={i} segment={s} isDownRow />
                  ))}
                </Inline>
              ) : null}
            </Stack>
          </Box>
        </Inline>
      ))}
    </Stack>
  </Card>
);

const Segment = ({ segment, isDownRow = false }: { segment: TimelineSegment; isDownRow?: boolean }) => {
  switch (segment.kind) {
    case 'GAP':
      return <Box xcss={isDownRow ? downGap(segment.width) : gap(segment.width)} />;
    case 'PAUSE':
      return (
        <Box xcss={pauseBox(segment.width)}>
          <Text size="small" color="color.text.accent.teal" align="center">
            {`${segment.label} paused`}
          </Text>
        </Box>
      );
    case 'DOWN':
      return (
        <Box xcss={downBox(segment.width)}>
          <Text size="small" color="color.text.danger">
            Down
          </Text>
        </Box>
      );
    case 'BAR':
      return (
        <Box xcss={barBox(segment.width, segment.bar)}>
          {segment.showLabel ? (
            <Text size="small" color={BAR_COLORS[segment.bar.state].text} align="center">
              {segment.bar.label}
            </Text>
          ) : null}
        </Box>
      );
  }
};

const Changes = ({ timeline }: { timeline: OptionTimeline }) => (
  <Stack space="space.100">
    <Heading as="h4" size="xsmall">
      What changes, job by job
    </Heading>
    <DynamicTable
      label="What changes, job by job"
      rowsPerPage={10}
      head={tableHead([
        { key: 'op', content: 'Operation' },
        { key: 'before', content: 'Before' },
        { key: 'after', content: 'After' },
        { key: 'note', content: 'Note' },
      ])}
      rows={timeline.changes.map((c) => ({
        key: c.operation,
        cells: [
          { key: 'op', content: c.operation },
          { key: 'before', content: c.before },
          { key: 'after', content: c.after },
          { key: 'note', content: c.note },
        ],
      }))}
    />
    {timeline.moreChanges > 0 ? <Text size="small">{`${timeline.moreChanges} more changed ${timeline.moreChanges === 1 ? 'operation is' : 'operations are'} not listed. Select Operations moved for every one.`}</Text> : null}
  </Stack>
);
