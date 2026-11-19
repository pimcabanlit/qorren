// One disruption, laid out like a Jira work item: breadcrumbs, then a side menu from the top left with the
// title and the actions beside it (Ask Rovo, the primary one, and Review and approve), and below them the
// open section. The menu keeps the page to one part at a time, in four groups. Overview: Disruption Issue
// (what happened, its type, when it was recorded, its Jira work item and any notes, each a box with its
// icon, as on Jira's summary page, then the three steps from disruption to decision, each with an
// illustration and a button to its section; the title would repeat the first box, so here the actions take
// its place) and Affected orders. Analyze: Scenario Analysis and Custom Scenario. Knowledge: Similar Cases,
// Related work and Agent's work. Decide: Final approval. "Scenario Analysis" opens with the engine's answer,
// the "Initial Insight" card: the recommended (or approved) option with what it changes against the original
// plan. Below it, in a card of its own so the two don't read as one, the table compares the original plan
// (the plan as scheduled, checked against the disruption) with the four options, and the validator's problems. "Custom Scenario" holds "Try a change" and the planner's own what-ifs,
// newest first, in a card, with their problems in a second one. The engine's validator decides feasibility; this screen only shows what it found. While
// anything is computing the screen reads the disruption again every few seconds; a set that failed or
// stalled can be computed again. Tooltips explain feasibility and the ranking; the same facts are in the
// visible text, so nothing depends on hovering. Every figure and every affected order (in the link colour)
// can be selected to show the working: the stored rows it comes from (Working.tsx).

import React, { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  Icon,
  Inline,
  Label,
  Link,
  Lozenge,
  ModalTransition,
  Pressable,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  Tooltip,
  xcss,
} from '@forge/react';
import { DISRUPTION_TYPE_LABELS, WHAT_IF_LIMITS, type DisruptionDetail, type ScenarioCard } from '../../../shared/planning';
import { formatKpi, formatPlantTime, kpiLabel } from '../../../shared/format';
import { failed, invoke } from '../../invoke';
import { Card, PageCrumbs, PageHeader, SummaryBoxes } from '../page';
import { severityStatus, StatusLozenge } from '../status';
import { POLL_MS, selected, StateLozenge, type Option } from './common';
import { AgentActivitySection } from './Agent';
import { AskRovo, RelatedWorkSection, SimilarDecisions } from './Context';
import { DecisionSection } from './Decision';
import { WhatIfModal } from './WhatIfModal';
import { DecisionSteps } from './Steps';
import { SectionNav, type NavGroup } from './SectionNav';
import { FigureWorkingModal, OrderImpactModal } from './Working';
import { TimelineModal } from './Timeline';
import { End, HeadText, Inset, tableHead, WideTable } from '../table-head';

/** The comparison's columns, in the order the ranking reads them. */
const KPI_COLUMNS = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY', 'OPS_MOVED', 'START_SHIFT_MINUTES', 'ON_TIME_RATE', 'UTILIZATION', 'CHANGEOVER_TIME'];

/** A what-if's columns: the figures the ranking reads first. */
const WHAT_IF_KPI_COLUMNS = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY', 'OPS_MOVED'];
const WHAT_IFS_PER_PAGE = 10;

/** What each figure means, shown when the planner points at a column's name. */
export const KPI_HINTS: Record<string, string> = {
  LATE_ORDERS: 'How many production orders finish after their due date.',
  TOTAL_LATENESS: 'All the minutes late added up, across the late orders.',
  SAFETY_BREACH_QTY: 'How far stock falls below the safety level the plant wants to keep, at its lowest point.',
  OPS_MOVED: 'How many operations change machine or order compared with the original plan. Fewer changes are easier on the shop floor.',
  START_SHIFT_MINUTES: 'All the minutes that operations start earlier or later than in the original plan, added up.',
  ON_TIME_RATE: 'The share of production orders that finish by their due date.',
  UTILIZATION: 'How busy the machines are over the planning horizon.',
  CHANGEOVER_TIME: 'Minutes lost switching machines from one product to another.',
};

export const RANKING_HINT =
  'Only feasible options are ranked. Fewest late orders first, then the least total lateness, then the least stock below safety level, ' +
  'then the fewest operations moved, then the least changeover time. A tie goes to the option listed first.';

export const FEASIBLE_HINT =
  'Feasible: the validator checked every operation and found nothing that breaks a hard rule. No machine runs two operations at once, no ' +
  "operation starts before the one it depends on, none runs on a machine that is down or can't do it, and none starts without its material.";

/** The Rank column's hint: how options are ranked, and what feasible means (an option or what-if may say "Can't run"). */
const RANK_COLUMN_HINT = `${RANKING_HINT} ${FEASIBLE_HINT}`;

/** The sections of one disruption, in the side menu. */
type Section = 'OVERVIEW' | 'AFFECTED' | 'OPTIONS' | 'SCENARIOS' | 'SIMILAR' | 'RELATED' | 'AGENT' | 'APPROVAL';

const isWhatIf = (s: ScenarioCard) => s.strategy === 'MANUAL';

/** What "show the working" has open: one figure of one option, or one affected order. */
type WorkingOpen = { kind: 'FIGURE'; scenarioId: string; kpi: string } | { kind: 'ORDER'; orderId: string; orderNumber: string } | { kind: 'TIMELINE'; scenarioId: string };
type ShowFigure = (scenarioId: string, kpi: string) => void;
type ShowTimeline = (scenarioId: string) => void;

/** "What-if 9 · MO-1002 op 10 (ASM) on CNC-01" → "What-if 9": its changes are listed under it. */
const whatIfTitle = (s: ScenarioCard) => s.name.split(' · ')[0];

interface Props {
  disruptionId: string;
}

export const DisruptionDetailView = ({ disruptionId }: Props) => {
  const [detail, setDetail] = useState<DisruptionDetail | null>();
  const [loadError, setLoadError] = useState<string>();
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const [notice, setNotice] = useState<string>();
  const [recomputing, setRecomputing] = useState(false);
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [section, setSection] = useState<Section>('OVERVIEW');
  /** The what-if made on this screen since it opened, marked "New" until the planner leaves. */
  const [newWhatIf, setNewWhatIf] = useState<string>();
  const [working, setWorking] = useState<WorkingOpen>();
  const showFigure: ShowFigure = (scenarioId, kpi) => setWorking({ kind: 'FIGURE', scenarioId, kpi });
  const showTimeline: ShowTimeline = (scenarioId) => setWorking({ kind: 'TIMELINE', scenarioId });

  useEffect(() => {
    let cancelled = false;
    invoke('getDisruption', { disruptionId })
      .then((result) => {
        if (cancelled) return;
        setDetail(result);
        setLoadError(undefined);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(failed('load the disruption', error));
      });
    return () => {
      cancelled = true;
    };
  }, [disruptionId, tick]);

  // What-ifs compute on their own, so poll while any card is still computing, not only the set.
  const computing = detail?.scenarios.some((s) => s.state === 'COMPUTING') ?? false;
  useEffect(() => {
    if (!computing) return undefined;
    const timer = setTimeout(reload, POLL_MS);
    return () => clearTimeout(timer);
  }, [computing, detail, reload]);

  const recompute = async () => {
    setRecomputing(true);
    setNotice(undefined);
    try {
      const result = await invoke('recomputeDisruption', { disruptionId });
      if (!result.ok) setNotice(result.message);
      reload();
    } catch (error: unknown) {
      setNotice(failed('start the computation again', error));
    } finally {
      setRecomputing(false);
    }
  };

  const crumbs = [
    { text: 'Qorren', route: { page: 'overview' } as const },
    { text: 'Disruptions', route: { page: 'disruptions' } as const },
  ];

  if (loadError) {
    return (
      <Stack space="space.300">
        <PageHeader breadcrumbs={crumbs} title="Disruption" />
        <SectionMessage appearance="error" title="Something went wrong">
          <Text>{loadError}</Text>
        </SectionMessage>
      </Stack>
    );
  }
  if (detail === undefined) return <Spinner size="large" label="Loading the disruption" />;
  if (detail === null) {
    return (
      <Stack space="space.300">
        <PageHeader breadcrumbs={crumbs} title="Disruption not found" />
        <SectionMessage appearance="warning" title="Disruption not found">
          <Text>It may have been removed. Go back to the list to see the current disruptions.</Text>
        </SectionMessage>
      </Stack>
    );
  }

  const zone = detail.timezone;
  const options = detail.scenarios.filter((s) => !isWhatIf(s));
  const whatIfs = detail.scenarios.filter(isWhatIf).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name, 'en', { numeric: true }));
  const canTry = detail.state === 'COMPUTED' && !detail.decided && detail.whatIfsUsed < WHAT_IF_LIMITS.perDisruption;
  const feasibleCount = detail.scenarios.filter((s) => s.rank !== null).length;
  const approved = detail.scenarios.find((s) => s.decision === 'APPROVED');
  const recommended = detail.recommendation ? detail.scenarios.find((s) => s.scenarioId === detail.recommendation!.scenarioId) : undefined;
  const original = detail.scenarios.find((s) => s.type === 'DISRUPTION');
  const canDecide = detail.state === 'COMPUTED' && !detail.decided && feasibleCount > 0;

  const sections: Array<NavGroup<Section>> = [
    {
      heading: 'Overview',
      sections: [
        {
          key: 'OVERVIEW',
          icon: 'overview',
          label: 'Disruption Issue',
          content: (
            <Panel>
              <Stack space="space.200">
                <SummaryBoxes
                  items={[
                    {
                      icon: 'warning',
                      label: 'What happened',
                      value:
                        detail.effects.length > 1 ? (
                          <Stack space="space.050">
                            {detail.effects.map((e) => (
                              <Text key={e} size="large" weight="bold">
                                {e}
                              </Text>
                            ))}
                          </Stack>
                        ) : (
                          (detail.effects[0] ?? detail.title)
                        ),
                    },
                  ]}
                />
                <SummaryBoxes
                  items={[
                    { icon: 'tools', label: 'Type', value: DISRUPTION_TYPE_LABELS[detail.type] },
                    { icon: 'calendar', label: 'Recorded', value: formatPlantTime(detail.createdAt, zone) },
                    {
                      icon: 'work-item',
                      label: 'Jira work item',
                      value: detail.jiraIssueKey ? (
                        <Text size="large" weight="bold">
                          <Link href={`/browse/${detail.jiraIssueKey}`}>{detail.jiraIssueKey}</Link>
                        </Text>
                      ) : (
                        'None yet'
                      ),
                    },
                  ]}
                />
                {detail.description ? <SummaryBoxes items={[{ icon: 'comment', label: 'Notes', value: detail.description, plain: true }]} /> : null}
                {detail.state === 'COMPUTED' && !detail.recommendation && !detail.decided ? (
                  <SectionMessage appearance="warning" title="No feasible option">
                    <Text>None of the options keeps to every rule. See their problems under Scenario Analysis, or try a change of your own under Custom Scenario.</Text>
                  </SectionMessage>
                ) : null}
                <DecisionSteps detail={detail} feasibleCount={feasibleCount} approved={approved} onOpen={setSection} />
              </Stack>
            </Panel>
          ),
        },
        {
          key: 'AFFECTED',
          icon: 'list-bulleted',
          label: 'Affected orders',
          count: detail.state === 'COMPUTED' ? detail.affectedOrders.length : undefined,
          content: (
            <Panel>
              <AffectedOrders detail={detail} onShow={(orderId, orderNumber) => setWorking({ kind: 'ORDER', orderId, orderNumber })} />
            </Panel>
          ),
        },
      ],
    },
    {
      heading: 'Analyze',
      sections: [
        {
          key: 'OPTIONS',
          icon: 'table',
          label: 'Scenario Analysis',
          count: options.length,
          content: (
            <Panel>
              <Stack space="space.400">
                {approved ? (
                  <Headline label="Approved" scenario={approved} original={original} note="The option the planner approved. Its follow-up actions are under Final approval." onShow={showFigure} />
                ) : recommended && detail.recommendation ? (
                  <Headline
                    label="Initial Insight"
                    scenario={recommended}
                    original={original}
                    note={`Ranked ${recommended.rank ?? 1} of ${feasibleCount} feasible option${feasibleCount === 1 ? '' : 's'} by Qorren's engine, and checked by its validator.`}
                    description={detail.recommendation.description}
                    onShow={showFigure}
                  />
                ) : null}
                <Card tone="raised" testId="qorren-options">
                  <Stack space="space.150">
                    <Stack space="space.050">
                      <Inline space="space.050" alignBlock="center">
                        <Heading as="h2" size="small">
                          Options side by side
                        </Heading>
                        <InfoTip text={RANKING_HINT} />
                      </Inline>
                      {/* In a Box, the paragraph drops the margin Jira gives one on its own. */}
                      <Box>
                        <Text>
                          The original plan is the plan as it was scheduled, checked against the disruption. The four options below it are ways to reschedule around it.
                        </Text>
                      </Box>
                    </Stack>
                    <Comparison scenarios={options} recommendedId={detail.recommendation?.scenarioId} onShow={showFigure} onShowTimeline={showTimeline} />
                  </Stack>
                </Card>
                <Violations scenarios={options} framed />
              </Stack>
            </Panel>
          ),
        },
        {
          key: 'SCENARIOS',
          icon: 'flask',
          label: 'Custom Scenario',
          count: whatIfs.length,
          content: (
            <Panel>
              <CustomScenario
                whatIfs={whatIfs}
                used={detail.whatIfsUsed}
                newWhatIf={newWhatIf}
                feasibleCount={feasibleCount}
                canTry={canTry}
                onTry={() => setWhatIfOpen(true)}
                onShow={showFigure}
                onShowTimeline={showTimeline}
                zone={zone}
              />
            </Panel>
          ),
        },
      ],
    },
    {
      heading: 'Knowledge',
      sections: [
        {
          key: 'SIMILAR',
          icon: 'recent',
          label: 'Similar Cases',
          content: (
            <Panel>
              <SimilarDecisions disruptionId={disruptionId} timeZone={zone} />
            </Panel>
          ),
        },
        {
          key: 'RELATED',
          icon: 'link',
          label: 'Related work',
          content: (
            <Panel>
              <RelatedWorkSection disruptionId={disruptionId} />
            </Panel>
          ),
        },
        {
          key: 'AGENT',
          icon: 'ai-agent',
          label: "Agent's work",
          content: (
            <Panel>
              <AgentActivitySection disruptionId={disruptionId} timeZone={zone} />
            </Panel>
          ),
        },
      ],
    },
    {
      heading: 'Decide',
      sections: [
        {
          key: 'APPROVAL',
          icon: 'check-circle',
          label: 'Final approval',
          content: (
            <Panel>
              <DecisionSection detail={detail} onChanged={reload} />
            </Panel>
          ),
        },
      ],
    },
  ];

  const actions = (
    <>
      <AskRovo jiraIssueKey={detail.jiraIssueKey} effects={detail.effects} />
      {canDecide ? <Button onClick={() => setSection('APPROVAL')}>Review and approve</Button> : null}
    </>
  );
  // On Disruption Issue the title would repeat the first box, so the actions take its place.
  const header = (
    <Stack space="space.200">
      {section === 'OVERVIEW' ? (
        <Inline space="space.100" alignBlock="center" testId="qorren-header-actions">
          {actions}
        </Inline>
      ) : (
        <PageHeader title={detail.title} actions={actions} />
      )}
      {detail.state === 'COMPUTING' ? (
        <SectionMessage appearance="information" title="Working out the options">
          <Text>Qorren is checking the original plan against the disruption and scheduling four ways to recover, then checking each one. This page updates by itself.</Text>
        </SectionMessage>
      ) : null}
      {detail.state === 'FAILED' || detail.state === 'STALLED' ? (
        <SectionMessage appearance={detail.state === 'FAILED' ? 'error' : 'warning'} title={detail.state === 'FAILED' ? 'The options could not be worked out' : 'This is taking too long'}>
          <Stack space="space.100">
            <Text>
              {detail.state === 'FAILED'
                ? 'Something went wrong while computing. Nothing half-finished is shown. Compute again to try once more.'
                : 'The computation stopped before it finished. Nothing half-finished is shown. Compute again to start it over.'}
            </Text>
            <Inline>
              <Button isDisabled={recomputing} onClick={recompute}>
                Compute again
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      ) : null}
      {notice ? <Text>{notice}</Text> : null}
    </Stack>
  );

  return (
    <Stack space="space.300">
      <PageCrumbs items={crumbs} />
      <SectionNav groups={sections} selected={section} onSelect={setSection} header={header} />

      <ModalTransition>
        {whatIfOpen ? (
          <WhatIfModal
            disruptionId={disruptionId}
            timeZone={zone}
            onClose={() => setWhatIfOpen(false)}
            onCreated={(scenarioId) => {
              setWhatIfOpen(false);
              setNewWhatIf(scenarioId);
              setSection('SCENARIOS');
              reload();
            }}
          />
        ) : null}
        {working?.kind === 'TIMELINE' ? <TimelineModal scenarioId={working.scenarioId} onClose={() => setWorking(undefined)} /> : null}
        {working?.kind === 'FIGURE' ? <FigureWorkingModal scenarioId={working.scenarioId} kpi={working.kpi} onClose={() => setWorking(undefined)} /> : null}
        {working?.kind === 'ORDER' ? (
          <OrderImpactModal disruptionId={disruptionId} orderId={working.orderId} orderNumber={working.orderNumber} onClose={() => setWorking(undefined)} />
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

/** The figures the headline card shows, the ones the ranking reads first. */
const HEADLINE_KPIS = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY', 'OPS_MOVED'];

const figureTile = xcss({
  width: '100%',
  textAlign: 'left',
  borderRadius: 'radius.medium',
  backgroundColor: 'elevation.surface.sunken',
  ':hover': { backgroundColor: 'color.background.neutral.subtle.hovered' },
});
const tileBox = xcss({ flexGrow: 1, minWidth: '150px' });

interface HeadlineProps {
  label: 'Initial Insight' | 'Approved';
  scenario: ScenarioCard;
  original: ScenarioCard | undefined;
  note: string;
  description?: string;
  onShow: ShowFigure;
}

/** The engine's answer first: the recommended (or approved) option and what it changes against the original plan. A raised card, like the sections under it; its lozenge is green, never Rovo's purple. */
const Headline = ({ label, scenario, original, note, description, onShow }: HeadlineProps) => {
  const kpis = new Map(scenario.kpis.map((k) => [k.name, k]));
  // An original plan that can't run keeps every start time, so its figures (nothing late) would mislead.
  const before = new Map((original?.feasible ? original.kpis : []).map((k) => [k.name, k]));
  return (
    <Card tone="raised" testId="qorren-headline">
      <Stack space="space.150">
        <Inline space="space.100" rowSpace="space.050" alignBlock="center" shouldWrap>
          <Lozenge appearance="success" isBold>
            {label}
          </Lozenge>
          <Text size="small" color="color.text.subtle">
            {note}
          </Text>
        </Inline>
        <Heading as="h2" size="medium">
          {scenario.name}
        </Heading>
        {description ? <Text>{description}</Text> : null}
        <Inline space="space.100" rowSpace="space.100" shouldWrap>
          {HEADLINE_KPIS.filter((name) => kpis.has(name)).map((name) => {
            const k = kpis.get(name)!;
            const was = before.get(name);
            return (
              <Box key={name} xcss={tileBox}>
                <Pressable testId="qorren-figure" xcss={figureTile} padding="space.150" onClick={() => onShow(scenario.scenarioId, name)}>
                  <Stack space="space.025">
                    <Text size="small" color="color.text.subtle">
                      {kpiLabel(name)}
                    </Text>
                    <Text size="large" weight="bold">
                      {formatKpi(k.value, k.unit)}
                    </Text>
                    {was ? (
                      <Text size="small" color="color.text.subtlest">
                        {`Original plan: ${formatKpi(was.value, was.unit)}`}
                      </Text>
                    ) : null}
                  </Stack>
                </Pressable>
              </Box>
            );
          })}
        </Inline>
      </Stack>
    </Card>
  );
};

const Panel = ({ children }: { children: React.ReactNode }) => <Box paddingBlock="space.200">{children}</Box>;

/** An information icon that explains on hover; the icon's label carries the same text for screen readers. */
const InfoTip = ({ text }: { text: string }) => (
  <Tooltip content={text}>
    <Icon glyph="info" label={text} />
  </Tooltip>
);

/** A column name that explains itself on hover. */
const Hint = ({ label, hint }: { label: string; hint?: string }) =>
  hint ? (
    <Tooltip content={hint}>
      <HeadText>{label}</HeadText>
    </Tooltip>
  ) : (
    <HeadText>{label}</HeadText>
  );

const AffectedOrders = ({ detail, onShow }: { detail: DisruptionDetail; onShow: (orderId: string, orderNumber: string) => void }) => {
  const zone = detail.timezone;
  return (
    <Stack space="space.100">
      <Heading as="h2" size="small">
        Affected orders
      </Heading>
      {detail.affectedOrders.length === 0 ? (
        <Text>{detail.state === 'COMPUTED' ? 'No order breaks in the original plan.' : 'Shown once the original plan is checked.'}</Text>
      ) : (
        <Stack space="space.100">
          <Text>The orders that break if nothing changes, and the orders that wait for them.</Text>
          <DynamicTable
            label="Affected orders"
            rowsPerPage={20}
            head={tableHead([
                { key: 'order', content: 'Order', width: 12 },
                { key: 'item', content: 'Item', width: 10 },
                { key: 'due', content: 'Due', width: 20 },
                { key: 'priority', content: <Hint label="Priority" hint="1 is the most urgent." />, width: 9 },
                { key: 'problem', content: 'What breaks', width: 49 },
              ])}
            rows={detail.affectedOrders.map((o) => ({
              key: o.orderNumber,
              cells: [
                {
                  key: 'order',
                  content: <TextLink testId="qorren-order" onClick={() => onShow(o.productionOrderId, o.orderNumber)}>{o.orderNumber}</TextLink>,
                },
                { key: 'item', content: o.itemCode },
                { key: 'due', content: formatPlantTime(o.due, zone) },
                { key: 'priority', content: String(o.priority) },
                { key: 'problem', content: o.problem },
              ],
            }))}
          />
          <Text size="small" color="color.text.subtle">Select an order to see the rows behind it, step by step.</Text>
        </Stack>
      )}
    </Stack>
  );
};

/**
 * The Rank column: the option's place in the ranking, its decision, or "Can't run" when the validator found
 * rules it breaks. The original plan isn't an option to rank, so it shows nothing: its Problems say why.
 */
function rankCell(s: ScenarioCard) {
  if (s.state !== 'COMPUTED') return <StateLozenge state={s.state} />;
  if (s.type === 'DISRUPTION') return null;
  const decision =
    s.decision === 'APPROVED' ? <Lozenge appearance="success" isBold>Approved</Lozenge> : s.decision === 'REJECTED' ? <Lozenge appearance="danger">Rejected</Lozenge> : null;
  if (!s.feasible) {
    return (
      <Inline space="space.050" alignBlock="center">
        <Tooltip content={`It can't run: the validator found ${countText(s.errorCount, 'error')}, rules this plan breaks. They are listed under "Problems the validator found". Its figures are left out, because they would describe a plan that can't happen.`}>
          <Lozenge appearance="danger">Can't run</Lozenge>
        </Tooltip>
        {decision}
      </Inline>
    );
  }
  return (
    <Inline space="space.050" alignBlock="center">
      <RankBadge rank={s.rank} />
      {decision}
    </Inline>
  );
}

const countText = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

function problems(s: ScenarioCard): string {
  if (s.state !== 'COMPUTED') return '';
  if (s.errorCount === 0 && s.warningCount === 0) return 'None';
  return [...(s.errorCount > 0 ? [countText(s.errorCount, 'error')] : []), ...(s.warningCount > 0 ? [countText(s.warningCount, 'warning')] : [])].join(', ');
}

const textLink = xcss({
  backgroundColor: 'color.background.neutral.subtle',
  borderRadius: 'radius.small',
  textAlign: 'start',
  paddingInline: 'space.0',
  ':hover': { textDecoration: 'underline' },
});

/** Text in the link colour that opens something on this page, such as an option's schedule or an order's rows. */
const TextLink = ({ children, onClick, testId, weight = 'medium' }: { children: string; onClick: () => void; testId: string; weight?: 'medium' | 'bold' }) => (
  <Pressable testId={testId} xcss={textLink} onClick={onClick}>
    <Text color="color.link" weight={weight}>
      {children}
    </Text>
  </Pressable>
);

/** An option's name: selecting it shows its schedule before and after. */
const OptionNameCell = ({ name, isBold, onClick }: { name: string; isBold: boolean; onClick: () => void }) => (
  <TextLink testId="qorren-timeline" weight={isBold ? 'bold' : 'medium'} onClick={onClick}>
    {name}
  </TextLink>
);

/** Figures where the larger value is better; for the rest, smaller is better. Machine use is neither. */
const HIGHER_IS_BETTER = new Set(['ON_TIME_RATE']);
const NO_BEST = new Set(['UTILIZATION']);

/**
 * The best value of each figure among the feasible options, as the number; a figure where every feasible
 * option has the same value has none, since nothing stands out.
 */
export function bestValues(scenarios: ScenarioCard[], columns: string[]): Map<string, number> {
  const feasible = scenarios.filter((s) => s.rank !== null);
  const best = new Map<string, number>();
  for (const name of columns) {
    if (NO_BEST.has(name)) continue;
    const values = feasible.map((s) => s.kpis.find((k) => k.name === name)?.value).filter((v): v is string => v !== undefined).map(Number);
    if (values.length < 2 || values.every((v) => v === values[0])) continue;
    best.set(name, HIGHER_IS_BETTER.has(name) ? Math.max(...values) : Math.min(...values));
  }
  return best;
}

const figure = xcss({
  backgroundColor: 'color.background.neutral.subtle',
  borderRadius: 'radius.small',
  textAlign: 'right',
  ':hover': { backgroundColor: 'color.background.neutral.subtle.hovered', textDecoration: 'underline' },
});

/** A figure in a table: selecting it shows the working. Right-aligned, bold when it is the best. */
const FigureCell = ({ text, isBest, onClick }: { text: string; isBest: boolean; onClick: () => void }) => (
  <End>
    <Pressable testId="qorren-figure" xcss={figure} paddingInline="space.050" onClick={onClick}>
      <Text color="color.link" weight={isBest ? 'bold' : 'regular'}>
        {text}
      </Text>
    </Pressable>
  </End>
);

const kpiCells = (s: ScenarioCard, columns: string[], onShow: ShowFigure, best: Map<string, number>) => {
  const kpis = new Map(s.kpis.map((k) => [k.name, k]));
  return columns.map((name) => {
    const k = kpis.get(name);
    return {
      key: name,
      content: !s.feasible && s.state === 'COMPUTED' ? <End><Text color="color.text.subtlest">–</Text></End> : k ? <FigureCell text={formatKpi(k.value, k.unit)} isBest={s.rank !== null && best.get(name) === Number(k.value)} onClick={() => onShow(s.scenarioId, name)} /> : '',
    };
  });
};

const kpiHead = (columns: string[]) => columns.map((name) => ({ key: name, content: <End><Hint label={kpiLabel(name)} hint={KPI_HINTS[name]} /></End> }));

/** An option's place in the ranking, as a badge: the first is the blue one. */
const RankBadge = ({ rank }: { rank: number | null }) => (rank === null ? null : <Badge appearance={rank === 1 ? 'primary' : 'default'}>{rank}</Badge>);

/** The options side by side; the recommended one's row is highlighted (a what-if can outrank them all). */
const Comparison = ({ scenarios, recommendedId, onShow, onShowTimeline }: { scenarios: ScenarioCard[]; recommendedId?: string; onShow: ShowFigure; onShowTimeline: ShowTimeline }) => {
  const best = bestValues(scenarios, KPI_COLUMNS);
  const recommended = scenarios.findIndex((s) => s.scenarioId === recommendedId);
  return (
    <WideTable>
      <DynamicTable
        label="Options side by side"
        highlightedRowIndex={recommended >= 0 ? recommended : undefined}
        head={tableHead(
          [
            { key: 'option', content: 'Option' },
            { key: 'rank', content: <Hint label="Rank" hint={RANK_COLUMN_HINT} /> },
            ...kpiHead(KPI_COLUMNS),
            { key: 'problems', content: 'Problems' },
          ],
          { inset: true },
        )}
        rows={scenarios.map((s) => ({
          key: s.scenarioId,
          cells: [
            {
              key: 'option',
              content: (
                <Inset>
                  {s.state === 'COMPUTED' ? (
                    <OptionNameCell name={s.name} isBold={s.scenarioId === recommendedId} onClick={() => onShowTimeline(s.scenarioId)} />
                  ) : (
                    <Text weight={s.scenarioId === recommendedId ? 'bold' : 'regular'}>{s.name}</Text>
                  )}
                </Inset>
              ),
            },
            { key: 'rank', content: rankCell(s) },
            ...kpiCells(s, KPI_COLUMNS, onShow, best),
            { key: 'problems', content: problems(s) },
          ],
        }))}
      />
    </WideTable>
  );
};

interface CustomScenarioProps {
  whatIfs: ScenarioCard[];
  used: number;
  newWhatIf: string | undefined;
  feasibleCount: number;
  canTry: boolean;
  onTry: () => void;
  onShow: ShowFigure;
  onShowTimeline: ShowTimeline;
  zone: string;
}

const CustomScenario = ({ whatIfs, used, newWhatIf, feasibleCount, canTry, onTry, onShow, onShowTimeline, zone }: CustomScenarioProps) => {
  const fresh = whatIfs.find((s) => s.scenarioId === newWhatIf);
  const whatIfBest = bestValues(whatIfs, WHAT_IF_KPI_COLUMNS);
  return (
    <Stack space="space.400">
      <Card tone="raised" testId="qorren-whatifs">
        <Stack space="space.150">
          <Stack space="space.050">
            <Inline space="space.200" alignBlock="center" spread="space-between">
              <Heading as="h2" size="small">
                Custom Scenario
              </Heading>
              <Inline space="space.150" alignBlock="center">
                <Text size="small" color="color.text.subtle">{`${used} of ${WHAT_IF_LIMITS.perDisruption} what-ifs used`}</Text>
                <Button iconBefore="add" isDisabled={!canTry} onClick={onTry}>
                  Try a change
                </Button>
              </Inline>
            </Inline>
            {/* In a Box, the paragraph drops the margin Jira gives one on its own. */}
            <Box>
              <Text>
                Test an idea of your own on the original plan: run an operation on another machine, start it later, or run it before another one. Qorren
                schedules it and checks it, the same way as the four options.
              </Text>
            </Box>
          </Stack>

          {fresh ? <FreshWhatIf scenario={fresh} feasibleCount={feasibleCount} /> : null}

          {whatIfs.length === 0 ? (
            <EmptyState header="No what-ifs yet" description="Try a change to see how it compares with the options." width="narrow" />
          ) : (
            <WideTable minWidth="840px" onePage={whatIfs.length <= WHAT_IFS_PER_PAGE}>
              <DynamicTable
                label="What-ifs, newest first"
                rowsPerPage={WHAT_IFS_PER_PAGE}
                head={tableHead(
                  [
                    { key: 'whatif', content: 'What-if' },
                    { key: 'rank', content: <Hint label="Rank" hint={RANK_COLUMN_HINT} /> },
                    ...kpiHead(WHAT_IF_KPI_COLUMNS),
                    { key: 'problems', content: 'Problems' },
                  ],
                  { inset: true },
                )}
                rows={whatIfs.map((s) => ({
                  key: s.scenarioId,
                  cells: [
                    { key: 'whatif', content: <WhatIfCell scenario={s} isNew={s.scenarioId === newWhatIf} zone={zone} onShowTimeline={onShowTimeline} /> },
                    { key: 'rank', content: rankCell(s) },
                    ...kpiCells(s, WHAT_IF_KPI_COLUMNS, onShow, whatIfBest),
                    { key: 'problems', content: problems(s) },
                  ],
                }))}
              />
            </WideTable>
          )}
        </Stack>
      </Card>

      <Violations key={newWhatIf ?? 'none'} scenarios={whatIfs} initial={newWhatIf} framed />
    </Stack>
  );
};

/**
 * A what-if's first cell: its name (which opens its schedule) with when it was made beside it, and its
 * changes under it. Each line in a Box, so Jira's paragraph margin doesn't push them apart.
 */
const WhatIfCell = ({ scenario: s, isNew, zone, onShowTimeline }: { scenario: ScenarioCard; isNew: boolean; zone: string; onShowTimeline: ShowTimeline }) => (
  <Inset>
    <Stack space="space.025">
      <Inline space="space.100" alignBlock="center">
        {s.state === 'COMPUTED' ? (
          <OptionNameCell name={whatIfTitle(s)} isBold={s.rank === 1} onClick={() => onShowTimeline(s.scenarioId)} />
        ) : (
          <Text weight={s.rank === 1 ? 'bold' : 'medium'}>{whatIfTitle(s)}</Text>
        )}
        {isNew ? <Lozenge appearance="information" isBold>New</Lozenge> : null}
        <Box>
          <Text size="small" color="color.text.subtlest">
            {formatPlantTime(s.createdAt, zone)}
          </Text>
        </Box>
      </Inline>
      {s.changes.map((c) => (
        <Box key={c}>
          <Text size="small" color="color.text.subtle">
            {c}
          </Text>
        </Box>
      ))}
    </Stack>
  </Inset>
);

/** What happened to the what-if the planner just made. */
const FreshWhatIf = ({ scenario, feasibleCount }: { scenario: ScenarioCard; feasibleCount: number }) => {
  const title = whatIfTitle(scenario);
  if (scenario.state === 'COMPUTING') {
    return (
      <SectionMessage appearance="information" title={`Working out ${title}`}>
        <Text>Qorren is scheduling your change and checking it. This page updates by itself.</Text>
      </SectionMessage>
    );
  }
  if (scenario.state !== 'COMPUTED') {
    return (
      <SectionMessage appearance="error" title={`${title} could not be worked out`}>
        <Text>Try the change again.</Text>
      </SectionMessage>
    );
  }
  if (scenario.feasible) {
    return (
      <SectionMessage appearance="success" title={`${title} is feasible`}>
        <Text>
          {scenario.rank === null
            ? 'It is marked "New" in the list below.'
            : `It ranks ${scenario.rank} of ${feasibleCount} feasible options${scenario.rank === 1 ? ', so it is now the recommended option' : ''}. It is marked "New" in the list below.`}
        </Text>
      </SectionMessage>
    );
  }
  return (
    <SectionMessage appearance="warning" title={`${title} is infeasible`}>
      <Text>{`The validator found ${countText(scenario.errorCount, 'error')}. They are listed under "Problems the validator found" below.`}</Text>
    </SectionMessage>
  );
};

/** The validator's problems for one option or what-if at a time. Framed, they are a card of their own, on Scenario Analysis and Custom Scenario. */
const Violations = ({ scenarios, initial, framed = false }: { scenarios: ScenarioCard[]; initial?: string; framed?: boolean }) => {
  const withProblems = scenarios.filter((s) => s.state === 'COMPUTED' && s.violations.length > 0);
  const options: Option[] = withProblems.map((s) => ({ value: s.scenarioId, label: isWhatIf(s) ? whatIfTitle(s) : s.name }));
  const [chosen, setChosen] = useState<string | undefined>(initial);
  if (withProblems.length === 0) return null;
  const scenario = withProblems.find((s) => s.scenarioId === chosen) ?? withProblems[0];
  const total = scenario.errorCount + scenario.warningCount;
  const id = `qorren-violations-${isWhatIf(scenario) ? 'whatifs' : 'options'}`;

  const problems = (
    <Stack space="space.100">
      {framed ? (
        <Heading as="h2" size="small">
          Problems the validator found
        </Heading>
      ) : (
        <Heading as="h3" size="xsmall">
          Problems the validator found
        </Heading>
      )}
      <Label labelFor={id}>{isWhatIf(withProblems[0]) ? 'What-if' : 'Option'}</Label>
      <Select inputId={id} options={options} value={selected(options, scenario.scenarioId)} onChange={(o: Option | null) => setChosen(o?.value)} />
      <DynamicTable
        label={`Problems in ${scenario.name}`}
        rowsPerPage={20}
        head={tableHead([
            { key: 'severity', content: 'Severity' },
            { key: 'type', content: 'Rule' },
            { key: 'description', content: 'What is wrong' },
          ])}
        rows={scenario.violations.map((v, i) => ({
          key: `${scenario.scenarioId}-${i}`,
          cells: [
            { key: 'severity', content: <StatusLozenge status={severityStatus(v.severity)} /> },
            { key: 'type', content: v.constraintType.charAt(0) + v.constraintType.slice(1).toLowerCase() },
            { key: 'description', content: v.description },
          ],
        }))}
      />
      {total > scenario.violations.length ? <Text size="small">{`Showing ${scenario.violations.length} of ${total.toLocaleString('en-US')}, errors first.`}</Text> : null}
      <Text size="small" color="color.text.subtle">An error means the plan cannot run. A warning means it can, but something is off, such as stock below its safety level.</Text>
    </Stack>
  );
  return framed ? (
    <Card tone="raised" testId={isWhatIf(withProblems[0]) ? 'qorren-whatif-problems' : 'qorren-problems'}>
      {problems}
    </Card>
  ) : (
    problems
  );
};
