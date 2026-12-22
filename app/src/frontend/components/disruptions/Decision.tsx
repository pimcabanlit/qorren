// Final approval: one guided path, laid out as a list of steps in the style of Jira's own setup lists: a
// circle with an icon for each step on a dashed line, its title, what it does, what it holds, and a status
// line with what to do. First the planner approves the recommended option, approves another feasible one
// (with a reason), or rejects the recommendation (with a reason); every feasible option is listed with its
// key figures, so the choice is in view. Once an option is approved, its follow-up actions can be created in
// Jira after the planner checks the list, and, when Confluence is connected, the decision can be written as a
// page. A step that waits for an earlier one is greyed out with a lock. A Jira flag confirms each step.

import React, { useEffect, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  DynamicTable,
  Heading,
  Icon,
  Image,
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
  Pressable,
  Radio,
  Stack,
  Text,
  TextArea,
  Tooltip,
  User,
  xcss,
} from '@forge/react';
import { ACTION_TYPE_LABELS, RATIONALE_MAX, type ActionView, type DecisionView } from '../../../shared/integrations';
import type { DisruptionDetail, ScenarioCard } from '../../../shared/planning';
import { formatKpi, formatPlantTime, kpiLabel } from '../../../shared/format';
import { flag } from '../../flags';
import { failed, invoke } from '../../invoke';
import { Card } from '../page';
import { actionStatus, StatusLozenge } from '../status';
import { tableHead } from '../table-head';
import { ActionsModal } from './ActionsModal';
import { textValue } from './common';
import { KPI_HINTS, RANK_COLUMN_HINT } from './hints';
import approveIcon from '../../assets/final-approve.svg';
import actionsIcon from '../../assets/final-actions.svg';
import recordIcon from '../../assets/final-record.svg';
import doneIcon from '../../assets/final-done.svg';

const DECISION_WORDS = { APPROVED: 'Approved', MODIFIED: 'Approved instead of the recommendation', REJECTED: 'Recommendation rejected' } as const;

/** "What-if 3 · …" → "Approve what-if 3"; any other option → "Approve this option". */
export function approveLabel(name: string | undefined): string {
  if (!name) return 'Approve';
  const whatIf = /^What-if (\d+)\b/.exec(name);
  return whatIf ? `Approve what-if ${whatIf[1]}` : 'Approve this option';
}

interface Props {
  detail: DisruptionDetail;
  onChanged: () => void;
}

/** Where a step stands: done, the one to do now, one that can be done, or one that waits for an earlier step. */
export type StepState = 'done' | 'current' | 'open' | 'locked';

const STEP_ICONS = { approve: approveIcon, actions: actionsIcon, record: recordIcon } as const;

const circleStyle = { width: '38px', height: '38px', borderRadius: 'radius.full', borderWidth: 'border.width', borderStyle: 'solid', padding: 'space.100', overflow: 'hidden' } as const;
const CIRCLES: Record<StepState, ReturnType<typeof xcss>> = {
  done: xcss({ ...circleStyle, borderColor: 'color.border.success', backgroundColor: 'color.background.success' }),
  current: xcss({ ...circleStyle, borderColor: 'color.border.brand', backgroundColor: 'elevation.surface' }),
  open: xcss({ ...circleStyle, borderColor: 'color.border', backgroundColor: 'elevation.surface' }),
  locked: xcss({ ...circleStyle, borderColor: 'color.border', backgroundColor: 'elevation.surface', opacity: 'opacity.disabled' }),
};
// The dashed line that joins the circles, down their middle. The part above a circle lines it up with the
// step's title; the first step has none to draw there, the last none below.
const lineStyle = { width: '19px', borderRightStyle: 'dashed', borderRightWidth: 'border.width', borderRightColor: 'color.border' } as const;
const lineAbove = xcss({ ...lineStyle, height: '12px' });
const spaceAbove = xcss({ height: '12px' });
const lineBelow = xcss({ ...lineStyle, flexGrow: 1 });
// The step's text: a rule under it, starting at the text, as in Jira's own setup lists; none under the last.
const textStyle = { flexGrow: 1, minWidth: '0px', paddingBlockStart: 'space.250', paddingBlockEnd: 'space.300' } as const;
const stepText = xcss({ ...textStyle, borderBottomStyle: 'solid', borderBottomWidth: 'border.width', borderBottomColor: 'color.border' });
const lastStepText = xcss({ ...textStyle, paddingBlockEnd: 'space.0' });
const divider = xcss({ height: '16px', borderLeftStyle: 'solid', borderLeftWidth: 'border.width', borderLeftColor: 'color.border' });

interface StepRowProps {
  icon: keyof typeof STEP_ICONS;
  title: string;
  description: string;
  state: StepState;
  isFirst: boolean;
  isLast: boolean;
  children?: React.ReactNode;
  meta?: React.ReactNode;
}

/** One step: a circle with its icon on the dashed line, then its title, what it does, what it holds and its status. */
const StepRow = ({ icon, title, description, state, isFirst, isLast, children, meta }: StepRowProps) => (
  <Box testId={`qorren-step-${icon}`}>
    <Inline space="space.200" alignBlock="stretch">
      <Stack>
        <Box xcss={isFirst ? spaceAbove : lineAbove} />
        <Box xcss={CIRCLES[state]}>
          <Image src={state === 'done' ? doneIcon : STEP_ICONS[icon]} alt={state === 'done' ? `${title}: done` : ''} width={20} height={20} />
        </Box>
        {isLast ? null : <Box xcss={lineBelow} />}
      </Stack>
      <Box xcss={isLast ? lastStepText : stepText}>
        <Stack space="space.150">
          <Stack space="space.050">
            <Heading as="h3" size="small">
              {title}
            </Heading>
            {/* In a Box, the paragraph drops the margin Jira gives one on its own. */}
            <Box>
              <Text color={state === 'locked' ? 'color.text.subtlest' : 'color.text'}>{description}</Text>
            </Box>
          </Stack>
          {children}
          {meta}
        </Stack>
      </Box>
    </Inline>
  </Box>
);

const STATUS_ICONS = {
  done: { glyph: 'check-circle', color: 'color.icon.success' },
  todo: { glyph: 'recent', color: 'color.icon.subtle' },
  locked: { glyph: 'lock', color: 'color.icon.subtle' },
} as const;

/** A step's status line: an icon and a few words, then, after a thin rule, what to do. */
const StepMeta = ({ status, text, children }: { status: keyof typeof STATUS_ICONS; text: React.ReactNode; children?: React.ReactNode }) => (
  <Inline space="space.150" alignBlock="center" shouldWrap>
    <Inline space="space.050" alignBlock="center">
      <Icon glyph={STATUS_ICONS[status].glyph} label="" size="small" color={STATUS_ICONS[status].color} />
      {typeof text === 'string' ? (
        <Text size="small" color="color.text.subtle">
          {text}
        </Text>
      ) : (
        text
      )}
    </Inline>
    {children ? <Box xcss={divider} /> : null}
    {children}
  </Inline>
);

const linkAction = xcss({
  backgroundColor: 'color.background.neutral.subtle',
  borderRadius: 'radius.small',
  paddingInline: 'space.0',
  ':hover': { textDecoration: 'underline' },
});

/** An action in a step's status line that isn't the next thing to do: link-coloured text, as in Jira's setup lists. */
const LinkAction = ({ children, onClick, testId }: { children: string; onClick: () => void; testId: string }) => (
  <Pressable testId={testId} xcss={linkAction} onClick={onClick}>
    <Text color="color.link">{children}</Text>
  </Pressable>
);

export const DecisionSection = ({ detail, onChanged }: Props) => {
  const [decisions, setDecisions] = useState<DecisionView[]>(detail.decisions);
  useEffect(() => setDecisions(detail.decisions), [detail.decisions]);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [pageOpen, setPageOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState<string>();
  const zone = detail.timezone;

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
  const created = approved?.actions.filter((a) => a.jiraIssueKey).length ?? 0;
  const actionsDone = !!approved && approved.actions.length > 0 && created === approved.actions.length;
  const page = approved?.page ?? null;
  const actionsState: StepState = !approved ? 'locked' : actionsDone ? 'done' : 'current';
  const recordState: StepState = !approved ? 'locked' : page ? 'done' : actionsDone ? 'current' : 'open';
  const waiting = 'Opens once an option is approved';

  const writePage = async () => {
    if (!approved) return;
    setWriting(true);
    try {
      const result = await invoke('writeDecisionPage', { decisionId: approved.decisionId });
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
    <Card tone="raised" testId="qorren-final-approval">
      <Stack space="space.050">
        <Heading as="h2" size="small">
          Final approval
        </Heading>
        <Box>
          <StepRow
            icon="approve"
            title="Approve an option"
            description={approved ? `${DECISION_WORDS[approved.status]}: ${approved.scenarioName}.` : 'Choose how to reschedule around the disruption. Approving records the decision in Qorren only; Jira work items come in the next step, after you check them.'}
            state={approved ? 'done' : 'current'}
            isFirst
            isLast={false}
            meta={
              approved ? (
                <StepMeta
                  status="done"
                  text={
                    <Inline space="space.050" alignBlock="center">
                      <Text size="small" color="color.text.subtle">
                        Decided by
                      </Text>
                      <User accountId={approved.decidedBy} />
                      <Text size="small" color="color.text.subtle">{`on ${formatPlantTime(approved.decidedAt, zone)}`}</Text>
                    </Inline>
                  }
                />
              ) : null
            }
          >
            {approved ? (approved.rationale ? <Box><Text>{`Reason: ${approved.rationale}`}</Text></Box> : null) : <Decide detail={detail} onChanged={onChanged} />}
            {rejected.length > 0 ? (
              <Stack space="space.050">
                {rejected.map((d) => (
                  <Text key={d.decisionId} size="small" color="color.text.subtle">{`${d.scenarioName} was rejected ${formatPlantTime(d.decidedAt, zone)}: ${d.rationale ?? ''}`}</Text>
                ))}
              </Stack>
            ) : null}
          </StepRow>
          <StepRow
            icon="actions"
            title="Create Jira actions"
            description="Check the follow-up actions drafted from the approved schedule, such as calling a supplier or moving a job, then create them as Jira work items."
            state={actionsState}
            isFirst={false}
            isLast={!detail.confluence}
            meta={
              !approved ? (
                <StepMeta status="locked" text={waiting} />
              ) : actionsDone ? (
                <StepMeta status="done" text={`${created} work item${created === 1 ? '' : 's'} created`}>
                  <LinkAction testId="qorren-review-actions" onClick={() => setActionsOpen(true)}>
                    Review the actions
                  </LinkAction>
                </StepMeta>
              ) : (
                <StepMeta status="todo" text={approved.actions.length === 0 ? 'To do' : `${created} of ${approved.actions.length} created`}>
                  <Button appearance={approved.actions.length === 0 ? 'primary' : 'default'} onClick={() => setActionsOpen(true)}>
                    {approved.actions.length === 0 ? 'Create Jira actions' : 'Review the actions'}
                  </Button>
                </StepMeta>
              )
            }
          >
            {approved && approved.actions.length > 0 ? <ActionsTable actions={approved.actions} /> : null}
          </StepRow>
          {detail.confluence ? (
            <StepRow
              icon="record"
              title="Write the decision record"
              description="One Confluence page with the disruption, the options compared, this decision, the affected orders and the follow-up actions."
              state={recordState}
              isFirst={false}
              isLast
              meta={
                !approved ? (
                  <StepMeta status="locked" text={waiting} />
                ) : page ? (
                  <StepMeta status="done" text="Written">
                    <Link href={page.href} openNewTab>
                      Open the Confluence page
                    </Link>
                  </StepMeta>
                ) : (
                  <StepMeta status="todo" text="To do">
                    <Button appearance={actionsDone ? 'primary' : 'default'} onClick={() => setPageOpen(true)}>
                      Write the decision record
                    </Button>
                  </StepMeta>
                )
              }
            />
          ) : null}
        </Box>
        {notice && !pageOpen ? <Text color="color.text.danger">{notice}</Text> : null}
      </Stack>

      <ModalTransition>
        {actionsOpen && approved ? (
          <ActionsModal
            decisionId={approved.decisionId}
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
    </Card>
  );
};

/**
 * The figures the choice shows, the ones the ranking reads first, with each column's width: its name's
 * width and a little more, so the option's name and its "Recommended" tag keep one line on a 1280px screen.
 */
const CHOICE_COLUMNS = [
  { name: 'LATE_ORDERS', width: xcss({ width: '80px' }) },
  { name: 'TOTAL_LATENESS', width: xcss({ width: '96px' }) },
  { name: 'SAFETY_BREACH_QTY', width: xcss({ width: '120px' }) },
  { name: 'OPS_MOVED', width: xcss({ width: '116px' }) },
];
const rankColumn = xcss({ width: '48px' });
// The option takes the space the other columns leave, whatever its text: from a width of 0, not from its
// text's width, which would squeeze the figures' columns on a row with a long change.
const optionColumn = xcss({ flexGrow: 1, width: '0px', minWidth: '0px' });
// The rows have a fixed height, so a name that wraps runs into the next row. The list keeps the width its
// longest option name, the "Recommended" tag and the figures need, and scrolls sideways in a narrower
// space, such as a 1280px screen with the side menu open.
const choicesScroll = xcss({ overflowX: 'auto' });
const choicesWidth = xcss({ minWidth: '800px' });

/** Rows shown before the list scrolls: the best ranked five. */
export const CHOICES_SHOWN = 5;
/**
 * Every row is the same height, one line or two, so five rows fill the list's height exactly. With
 * Box's border-box sizing, the row's rule is inside its 48px.
 */
const ROW = { height: '48px', paddingInline: 'space.100', borderBottomStyle: 'solid', borderBottomWidth: 'border.width', borderBottomColor: 'color.border' } as const;
const ROWS = {
  oneLine: xcss({ ...ROW, paddingBlock: 'space.150' }),
  twoLines: xcss({ ...ROW, paddingBlock: 'space.050' }),
  oneLineChosen: xcss({ ...ROW, paddingBlock: 'space.150', backgroundColor: 'color.background.selected' }),
  twoLinesChosen: xcss({ ...ROW, paddingBlock: 'space.050', backgroundColor: 'color.background.selected' }),
};
const scrollRows = xcss({ maxHeight: '240px', overflowY: 'auto' });
// The column names on a neutral band, as on every table head, with the head's rule under it.
const headBand = xcss({
  backgroundColor: 'elevation.surface.sunken',
  paddingInline: 'space.100',
  paddingBlock: 'space.100',
  borderBottomStyle: 'solid',
  borderBottomWidth: 'border.width.selected',
  borderBottomColor: 'color.border',
});
// Over a list that scrolls, the head leaves the scroll bar's width at its end, so the figures stay under their names.
const scrollBarSpace = xcss({ width: '15px' });

/** A what-if's changes, in line with its name beside the radio button. */
const underRadio = xcss({ paddingInlineStart: 'space.300' });

/** "What-if 2 · MO-1001 op 10 (ASM) before …" → "What-if 2": its changes are listed under it. */
const choiceTitle = (s: ScenarioCard) => (s.strategy === 'MANUAL' ? s.name.split(' · ')[0] : s.name);

const ColumnName = ({ name, hint, end = false }: { name: string; hint: string | undefined; end?: boolean }) => {
  const text = (
    <Text size="small" weight="bold" color="color.text.subtle" align={end ? 'end' : 'start'}>
      {name}
    </Text>
  );
  return hint ? <Tooltip content={hint}>{text}</Tooltip> : text;
};

/**
 * The feasible options to choose from, best ranked first: a radio button with each option's name (a
 * what-if's changes under it, on one line), its rank, and its key figures in columns, so they line up and
 * compare at a glance. The chosen row is highlighted. Past five options the rows scroll under the column
 * names, so the list never pushes the reason and the approve button out of a full screen.
 */
const ChoiceList = ({ choices, recommendedId, chosenId, onChoose }: { choices: ScenarioCard[]; recommendedId: string | undefined; chosenId: string | undefined; onChoose: (id: string) => void }) => {
  const scrolls = choices.length > CHOICES_SHOWN;
  const rows = choices.map((s) => {
    const kpis = new Map(s.kpis.map((k) => [k.name, k]));
    const changes = s.strategy === 'MANUAL' && s.changes.length > 0 ? s.changes.join('; ') : null;
    const chosen = s.scenarioId === chosenId;
    return (
      <Box key={s.scenarioId} testId="qorren-choice" xcss={changes ? (chosen ? ROWS.twoLinesChosen : ROWS.twoLines) : chosen ? ROWS.oneLineChosen : ROWS.oneLine}>
        <Inline alignBlock="center">
          <Box xcss={optionColumn}>
            <Stack>
              <Inline space="space.100" alignBlock="center">
                <Radio name="qorren-decide-option" value={s.scenarioId} label={choiceTitle(s)} isChecked={chosen} onChange={() => onChoose(s.scenarioId)} />
                {s.scenarioId === recommendedId ? <Lozenge appearance="information">Recommended</Lozenge> : null}
              </Inline>
              {changes ? (
                <Box xcss={underRadio}>
                  <Tooltip content={changes}>
                    <Text size="small" color="color.text.subtle" maxLines={1}>
                      {changes}
                    </Text>
                  </Tooltip>
                </Box>
              ) : null}
            </Stack>
          </Box>
          <Box xcss={rankColumn}>{s.rank === null ? null : <Badge appearance={s.rank === 1 ? 'primary' : 'default'}>{s.rank}</Badge>}</Box>
          {CHOICE_COLUMNS.map(({ name, width }) => {
            const k = kpis.get(name);
            return (
              <Box key={name} xcss={width}>
                <Text align="end">{k ? formatKpi(k.value, k.unit) : '–'}</Text>
              </Box>
            );
          })}
        </Inline>
      </Box>
    );
  });
  return (
    <Box testId="qorren-choices" xcss={choicesScroll}>
      <Box xcss={choicesWidth}>
        <Box xcss={headBand}>
          <Inline alignBlock="center">
            <Box xcss={optionColumn}>
              <ColumnName name="Option" hint={undefined} />
            </Box>
            <Box xcss={rankColumn}>
              <ColumnName name="Rank" hint={RANK_COLUMN_HINT} />
            </Box>
            {CHOICE_COLUMNS.map(({ name, width }) => (
              <Box key={name} xcss={width}>
                <ColumnName name={kpiLabel(name)} hint={KPI_HINTS[name]} end />
              </Box>
            ))}
            {scrolls ? <Box xcss={scrollBarSpace} /> : null}
          </Inline>
        </Box>
        {scrolls ? <Box xcss={scrollRows}>{rows}</Box> : rows}
      </Box>
    </Box>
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
      <ChoiceList choices={choices} recommendedId={recommendedId} chosenId={scenarioId} onChoose={setScenarioId} />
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
      {notice ? <Text color="color.text.danger">{notice}</Text> : null}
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
