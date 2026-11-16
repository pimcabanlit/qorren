// One disruption: what happened, the orders it affects, and its options side by side, the disrupted
// plan first and then the feasible options in rank order. The engine's validator decides feasibility;
// this screen only shows what it found. While the options are computing the screen reads them again
// every few seconds; a set that failed or stalled can be computed again. "Try a change" opens the
// what-if form. Below the comparison, the planner decides, then confirms the Jira actions (Phase 4).
// Beside them: similar past decisions, related work from Teamwork Graph, and "Ask Rovo" (Context.tsx).

import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Label,
  List,
  ListItem,
  Lozenge,
  ModalTransition,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { DISRUPTION_TYPE_LABELS, WHAT_IF_LIMITS, type DisruptionDetail, type ScenarioCard } from '../../../shared/planning';
import { formatKpi, formatPlantTime, kpiLabel } from '../../../shared/format';
import { failed, invoke } from '../../invoke';
import { POLL_MS, selected, StateLozenge, type LozengeAppearance, type Option } from './common';
import { AgentActivitySection } from './Agent';
import { AskRovo, RelatedWorkSection, SimilarDecisions } from './Context';
import { DecisionSection } from './Decision';
import { WhatIfModal } from './WhatIfModal';

/** The comparison's columns, in the order the ranking reads them. */
const KPI_COLUMNS = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY', 'OPS_MOVED', 'START_SHIFT_MINUTES', 'ON_TIME_RATE', 'UTILIZATION', 'CHANGEOVER_TIME'];

const RISK: Record<string, LozengeAppearance> = { HIGH: 'removed', MEDIUM: 'moved', LOW: 'default', NONE: 'success' };

interface Props {
  disruptionId: string;
  onBack: () => void;
}

export const DisruptionDetailView = ({ disruptionId, onBack }: Props) => {
  const [detail, setDetail] = useState<DisruptionDetail | null>();
  const [loadError, setLoadError] = useState<string>();
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const [notice, setNotice] = useState<string>();
  const [recomputing, setRecomputing] = useState(false);
  const [whatIfOpen, setWhatIfOpen] = useState(false);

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

  const backButton = (
    <Inline spread="space-between">
      <Button appearance="subtle" onClick={onBack}>
        Back to disruptions
      </Button>
      {detail ? <AskRovo disruptionId={detail.disruptionId} title={detail.title} /> : null}
    </Inline>
  );

  if (loadError) {
    return (
      <Stack space="space.200">
        {backButton}
        <SectionMessage appearance="error" title="Something went wrong">
          <Text>{loadError}</Text>
        </SectionMessage>
      </Stack>
    );
  }
  if (detail === undefined) return <Spinner size="large" label="Loading the disruption" />;
  if (detail === null) {
    return (
      <Stack space="space.200">
        {backButton}
        <SectionMessage appearance="warning" title="Disruption not found">
          <Text>It may have been removed. Go back to the list to see the current disruptions.</Text>
        </SectionMessage>
      </Stack>
    );
  }

  const zone = detail.timezone;
  const names = new Map(detail.scenarios.map((s) => [s.scenarioId, s.name]));
  const canTry = detail.state === 'COMPUTED' && !detail.decided && detail.whatIfsUsed < WHAT_IF_LIMITS.perDisruption;

  return (
    <Stack space="space.300">
      {backButton}

      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Heading as="h2" size="medium">
            {detail.title}
          </Heading>
          <StateLozenge state={detail.state} />
        </Inline>
        <Text>
          {`${DISRUPTION_TYPE_LABELS[detail.type]}, recorded ${formatPlantTime(detail.createdAt, zone)}${detail.jiraIssueKey ? `, tracked in ${detail.jiraIssueKey}` : ''}.`}
        </Text>
        {detail.effects.length > 1 ? (
          <List type="unordered">
            {detail.effects.map((e) => (
              <ListItem key={e}>{e}</ListItem>
            ))}
          </List>
        ) : null}
        {detail.description ? <Text>{detail.description}</Text> : null}
      </Stack>

      {detail.state === 'COMPUTING' ? (
        <SectionMessage appearance="information" title="Working out the options">
          <Text>Qorren is scheduling the disrupted plan and four ways to recover, then checking each one. This page updates by itself.</Text>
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

      {detail.recommendation ? (
        <SectionMessage appearance="success" title={`Recommended: ${names.get(detail.recommendation.scenarioId) ?? 'an option'}`}>
          <Text>{detail.recommendation.description}</Text>
        </SectionMessage>
      ) : null}
      {detail.state === 'COMPUTED' && !detail.recommendation && !detail.decided ? (
        <SectionMessage appearance="warning" title="No feasible option">
          <Text>None of the options keeps to every rule. Look at their problems below, or try a change of your own.</Text>
        </SectionMessage>
      ) : null}

      <Stack space="space.100">
        <Heading as="h3" size="small">
          Affected orders
        </Heading>
        {detail.affectedOrders.length === 0 ? (
          <Text>{detail.state === 'COMPUTED' ? 'No order breaks in the disrupted plan.' : 'Shown once the disrupted plan is computed.'}</Text>
        ) : (
          <DynamicTable
            label="Affected orders"
            rowsPerPage={20}
            head={{
              cells: [
                { key: 'order', content: 'Order' },
                { key: 'item', content: 'Item' },
                { key: 'due', content: 'Due' },
                { key: 'priority', content: 'Priority' },
                { key: 'problem', content: 'What breaks' },
                { key: 'risk', content: 'Risk' },
              ],
            }}
            rows={detail.affectedOrders.map((o) => ({
              key: o.orderNumber,
              cells: [
                { key: 'order', content: o.orderNumber },
                { key: 'item', content: o.itemCode },
                { key: 'due', content: formatPlantTime(o.due, zone) },
                { key: 'priority', content: String(o.priority) },
                { key: 'problem', content: o.problem },
                { key: 'risk', content: o.risk ? <Lozenge appearance={RISK[o.risk] ?? 'default'}>{o.risk.toLowerCase()}</Lozenge> : '' },
              ],
            }))}
          />
        )}
      </Stack>

      <Stack space="space.100">
        <Inline space="space.200" alignBlock="center" spread="space-between">
          <Heading as="h3" size="small">
            Options side by side
          </Heading>
          <Inline space="space.100" alignBlock="center">
            <Text>{`${detail.whatIfsUsed} of ${WHAT_IF_LIMITS.perDisruption} what-ifs used`}</Text>
            <Button isDisabled={!canTry} onClick={() => setWhatIfOpen(true)}>
              Try a change
            </Button>
          </Inline>
        </Inline>
        <Comparison scenarios={detail.scenarios} />
        <Text>Ranked by late orders, then total lateness, stock below safety level, operations moved and changeover time. Only feasible options are ranked.</Text>
      </Stack>

      <SimilarDecisions disruptionId={disruptionId} timeZone={zone} />

      <DecisionSection detail={detail} onChanged={reload} />

      <RelatedWorkSection disruptionId={disruptionId} />

      <AgentActivitySection disruptionId={disruptionId} timeZone={zone} />

      <Violations scenarios={detail.scenarios} />

      <ModalTransition>
        {whatIfOpen ? (
          <WhatIfModal
            disruptionId={disruptionId}
            timeZone={zone}
            onClose={() => setWhatIfOpen(false)}
            onCreated={() => {
              setWhatIfOpen(false);
              reload();
            }}
          />
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

function feasibility(s: ScenarioCard) {
  if (s.state !== 'COMPUTED') return <StateLozenge state={s.state} />;
  if (s.decision === 'APPROVED') return <Lozenge appearance="success" isBold>Approved</Lozenge>;
  if (s.decision === 'REJECTED') return <Lozenge appearance="removed">Rejected</Lozenge>;
  return s.feasible ? <Lozenge appearance="success">Feasible</Lozenge> : <Lozenge appearance="removed">Infeasible</Lozenge>;
}

function problems(s: ScenarioCard): string {
  if (s.state !== 'COMPUTED') return '';
  if (s.errorCount === 0 && s.warningCount === 0) return 'None';
  const part = (n: number, word: string) => (n === 0 ? [] : [`${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`]);
  return [...part(s.errorCount, 'error'), ...part(s.warningCount, 'warning')].join(', ');
}

const Comparison = ({ scenarios }: { scenarios: ScenarioCard[] }) => (
  <DynamicTable
    label="Options side by side"
    head={{
      cells: [
        { key: 'option', content: 'Option' },
        { key: 'rank', content: 'Rank' },
        { key: 'feasible', content: 'Feasible' },
        ...KPI_COLUMNS.map((name) => ({ key: name, content: kpiLabel(name) })),
        { key: 'problems', content: 'Problems' },
      ],
    }}
    rows={scenarios.map((s) => {
      const kpis = new Map(s.kpis.map((k) => [k.name, k]));
      return {
        key: s.scenarioId,
        cells: [
          {
            key: 'option',
            content:
              s.changes.length > 0 ? (
                <Stack space="space.050">
                  <Text weight="medium">{s.name}</Text>
                  {s.changes.map((c) => (
                    <Text key={c} size="small">
                      {c}
                    </Text>
                  ))}
                </Stack>
              ) : (
                <Text weight={s.rank === 1 ? 'bold' : 'regular'}>{s.name}</Text>
              ),
          },
          { key: 'rank', content: s.rank === null ? '' : String(s.rank) },
          { key: 'feasible', content: feasibility(s) },
          ...KPI_COLUMNS.map((name) => {
            const k = kpis.get(name);
            return { key: name, content: k ? formatKpi(k.value, k.unit) : '' };
          }),
          { key: 'problems', content: problems(s) },
        ],
      };
    })}
  />
);

const Violations = ({ scenarios }: { scenarios: ScenarioCard[] }) => {
  const withProblems = scenarios.filter((s) => s.state === 'COMPUTED' && s.violations.length > 0);
  const options: Option[] = withProblems.map((s) => ({ value: s.scenarioId, label: s.name }));
  const [chosen, setChosen] = useState<string>();
  if (withProblems.length === 0) return null;
  const scenario = withProblems.find((s) => s.scenarioId === chosen) ?? withProblems[0];
  const total = scenario.errorCount + scenario.warningCount;

  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">
        Problems the validator found
      </Heading>
      <Label labelFor="qorren-violations-of">Option</Label>
      <Select inputId="qorren-violations-of" options={options} value={selected(options, scenario.scenarioId)} onChange={(o: Option | null) => setChosen(o?.value)} />
      <DynamicTable
        label={`Problems in ${scenario.name}`}
        rowsPerPage={20}
        head={{
          cells: [
            { key: 'severity', content: 'Severity' },
            { key: 'type', content: 'Rule' },
            { key: 'description', content: 'What is wrong' },
          ],
        }}
        rows={scenario.violations.map((v, i) => ({
          key: `${scenario.scenarioId}-${i}`,
          cells: [
            { key: 'severity', content: <Lozenge appearance={v.severity === 'ERROR' ? 'removed' : 'moved'}>{v.severity === 'ERROR' ? 'Error' : 'Warning'}</Lozenge> },
            { key: 'type', content: v.constraintType.charAt(0) + v.constraintType.slice(1).toLowerCase() },
            { key: 'description', content: v.description },
          ],
        }))}
      />
      {total > scenario.violations.length ? <Text>{`Showing ${scenario.violations.length} of ${total.toLocaleString('en-US')}, errors first.`}</Text> : null}
    </Stack>
  );
};
