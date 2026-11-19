// "Show the working" (the Modals; their ModalTransition is in DisruptionDetail). Selecting a figure on
// Options or Scenario analysis lists every row the figure is made of, with the inputs behind
// each, and says whether those rows add up to the figure shown. Selecting an affected order lists the
// rows the engine read and wrote for it in the original plan: what breaks, its material, the stock of
// each short component over time, its operations against the plan before the disruption, and its finish.
// Nothing here is worked out by a model; the rows come from the option's stored calculation run.

import React, { useEffect, useState } from 'react';
import {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { formatKpi, formatQty, kpiLabel } from '../../../shared/format';
import type { FigureRows, FigureWorking, ImpactStock, OrderImpact } from '../../../shared/working';
import { failed, invoke } from '../../invoke';
import { at, checkText, deliveryText, isZero, minutes, n, qty, shiftText } from './working-text';
import { tableHead } from '../table-head';

/* One figure. */

interface FigureProps {
  scenarioId: string;
  kpi: string;
  onClose: () => void;
}

export const FigureWorkingModal = ({ scenarioId, kpi, onClose }: FigureProps) => {
  const [working, setWorking] = useState<FigureWorking | null>();
  const [message, setMessage] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    invoke('getFigureWorking', { scenarioId, kpi })
      .then((result) => {
        if (!cancelled) setWorking(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) setMessage(failed('load how this figure was worked out', error));
      });
    return () => {
      cancelled = true;
    };
  }, [scenarioId, kpi]);

  const title = working ? `How ${kpiLabel(kpi).toLowerCase()} is worked out for ${working.scenarioName}` : `How ${kpiLabel(kpi).toLowerCase()} is worked out`;
  return (
    <Modal onClose={onClose} width="x-large">
      <ModalHeader>
        <ModalTitle>{title}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        {message ? <Text>{message}</Text> : null}
        {!message && working === undefined ? <Spinner label="Loading the rows behind this figure" /> : null}
        {working === null ? <Text>This figure is no longer stored. The options may have been computed again; close this and look again.</Text> : null}
        {working ? <FigureBody working={working} /> : null}
      </ModalBody>
      <ModalFooter>
        <Button appearance="primary" onClick={onClose}>
          Close
        </Button>
      </ModalFooter>
    </Modal>
  );
};

const FigureBody = ({ working }: { working: FigureWorking }) => {
  const check = checkText(working);
  const count = working.rows.rows.length + working.moreRows;
  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Text weight="semibold">{`${kpiLabel(working.kpi)}: ${formatKpi(working.check.shown, working.unit)}`}</Text>
        <Text>{working.rule}</Text>
      </Stack>
      {count > 0 ? <FigureTable rows={working.rows} kpi={working.kpi} zone={working.timezone} /> : null}
      {working.moreRows > 0 ? <Text>{`Showing the first ${n(working.rows.rows.length)} of ${n(count)} rows, biggest first.`}</Text> : null}
      {check.ok !== null && working.rest ? <Text>{working.rest}</Text> : null}
      {check.ok === null ? (
        <SectionMessage appearance="warning" title="Not added up here">
          <Text>{check.text}</Text>
        </SectionMessage>
      ) : (
        <SectionMessage appearance={check.ok ? 'success' : 'error'} title={check.ok ? 'Checked against the figure shown' : 'Does not match the figure shown'}>
          <Text>{check.text}</Text>
        </SectionMessage>
      )}
      <Source runId={working.source.calculationRunId} tables={working.source.tables} />
    </Stack>
  );
};

const Source = ({ runId, tables }: { runId: string | null; tables: string[] }) => (
  <Text size="small" color="color.text.subtle">
    {`Read from ${tables.join(', ')}${runId ? `, calculation run ${runId}` : ''}. Worked out in code from the engine's stored rows, not by the agent.`}
  </Text>
);

const head = (cells: Array<[string, string]>) => tableHead(cells.map(([key, content]) => ({ key, content })));

/** The rows behind a figure, with the columns that figure needs. */
export const FigureTable = ({ rows, kpi, zone }: { rows: FigureRows; kpi: string; zone: string }) => {
  const label = `Rows behind ${kpiLabel(kpi).toLowerCase()}`;
  switch (rows.kind) {
    case 'ORDERS':
      return (
        <DynamicTable
          label={label}
          rowsPerPage={25}
          head={head([
            ['order', 'Order'],
            ['item', 'Item'],
            ['due', 'Due'],
            ['finish', 'Finishes'],
            ['late', 'Late by'],
            ['ontime', 'On time'],
          ])}
          rows={rows.rows.map((o, i) => ({
            key: `${i}-${o.orderNumber}`,
            cells: [
              { key: 'order', content: o.orderNumber },
              { key: 'item', content: o.itemCode },
              { key: 'due', content: at(o.due, zone) },
              { key: 'finish', content: o.expectedCompletion ? at(o.expectedCompletion, zone) : 'Not within the planning horizon' },
              { key: 'late', content: minutes(o.latenessMinutes) },
              { key: 'ontime', content: o.onTime ? 'Yes' : 'No' },
            ],
          }))}
        />
      );
    case 'OPERATIONS':
      if (kpi === 'CHANGEOVER_TIME') {
        return (
          <DynamicTable
            label={label}
            rowsPerPage={25}
            head={head([
              ['op', 'Operation'],
              ['machine', 'Machine'],
              ['start', 'Starts'],
              ['after', 'Runs after'],
              ['groups', 'Changeover group'],
              ['minutes', 'Changeover'],
            ])}
            rows={rows.rows.map((o, i) => ({
              key: `${i}-${o.operation}`,
              cells: [
                { key: 'op', content: o.operation },
                { key: 'machine', content: o.machine ?? '' },
                { key: 'start', content: at(o.start, zone) },
                { key: 'after', content: o.previous ?? 'Nothing before it' },
                { key: 'groups', content: `${o.previousCategory ?? 'none'} → ${o.category ?? 'none'}` },
                { key: 'minutes', content: minutes(o.changeoverMinutes) },
              ],
            }))}
          />
        );
      }
      return (
        <DynamicTable
          label={label}
          rowsPerPage={25}
          head={head([
            ['op', 'Operation'],
            ['planned', 'Planned before the disruption'],
            ['now', 'In this option'],
            ...(kpi === 'START_SHIFT_MINUTES' ? ([['shift', 'Start moves by']] as Array<[string, string]>) : []),
            ['why', 'What changed'],
          ])}
          rows={rows.rows.map((o, i) => ({
            key: `${i}-${o.operation}`,
            cells: [
              { key: 'op', content: o.operation },
              { key: 'planned', content: [o.baselineMachine ?? 'no machine', o.baselineStart ? at(o.baselineStart, zone) : 'no start'].join(', ') },
              { key: 'now', content: o.placed ? `${o.machine ?? 'no machine'}, ${at(o.start, zone)}` : 'Not placed' },
              ...(kpi === 'START_SHIFT_MINUTES' ? [{ key: 'shift', content: minutes(o.shiftMinutes ?? 0) }] : []),
              { key: 'why', content: o.why },
            ],
          }))}
        />
      );
    case 'MACHINES':
      return (
        <DynamicTable
          label={label}
          rowsPerPage={25}
          head={head([
            ['machine', 'Machine'],
            ['wc', 'Work center'],
            ['shifts', 'Shifts'],
            ['available', 'Available'],
            ['load', 'Work placed'],
            ['use', 'Use'],
          ])}
          rows={rows.rows.map((m, i) => ({
            key: `${i}-${m.machine}`,
            cells: [
              { key: 'machine', content: m.machine },
              { key: 'wc', content: m.workCenter },
              { key: 'shifts', content: n(m.shifts) },
              { key: 'available', content: minutes(m.availableMinutes) },
              { key: 'load', content: minutes(m.loadMinutes) },
              { key: 'use', content: formatKpi(m.utilization, 'PERCENT') },
            ],
          }))}
        />
      );
    case 'ITEMS':
      return (
        <DynamicTable
          label={label}
          rowsPerPage={25}
          head={head([
            ['item', 'Component'],
            ['safety', 'Safety stock'],
            ['projected', 'Stock at its lowest'],
            ['when', 'When'],
            ['breach', 'Below safety stock'],
          ])}
          rows={rows.rows.map((r, i) => ({
            key: `${i}-${r.itemCode}`,
            cells: [
              { key: 'item', content: r.itemCode },
              { key: 'safety', content: qty(r.safetyStock, r.uom) },
              { key: 'projected', content: qty(r.projectedAtWorst, r.uom) },
              { key: 'when', content: at(r.worstAt, zone) },
              { key: 'breach', content: qty(r.breach, r.uom) },
            ],
          }))}
        />
      );
  }
};

/* One affected order. */

interface OrderProps {
  disruptionId: string;
  orderId: string;
  orderNumber: string;
  onClose: () => void;
}

export const OrderImpactModal = ({ disruptionId, orderId, orderNumber, onClose }: OrderProps) => {
  const [impact, setImpact] = useState<OrderImpact | null>();
  const [message, setMessage] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    invoke('getOrderImpact', { disruptionId, orderId })
      .then((result) => {
        if (!cancelled) setImpact(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) setMessage(failed(`load how ${orderNumber} is affected`, error));
      });
    return () => {
      cancelled = true;
    };
  }, [disruptionId, orderId, orderNumber]);

  return (
    <Modal onClose={onClose} width="x-large">
      <ModalHeader>
        <ModalTitle>{`How ${orderNumber} is affected`}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        {message ? <Text>{message}</Text> : null}
        {!message && impact === undefined ? <Spinner label={`Loading the rows behind ${orderNumber}`} /> : null}
        {impact === null ? <Text>This order is no longer in the original plan. The options may have been computed again; close this and look again.</Text> : null}
        {impact ? <OrderBody impact={impact} /> : null}
      </ModalBody>
      <ModalFooter>
        <Button appearance="primary" onClick={onClose}>
          Close
        </Button>
      </ModalFooter>
    </Modal>
  );
};

const level = (v: string) => v.toLowerCase();

const OrderBody = ({ impact }: { impact: OrderImpact }) => {
  const zone = impact.timezone;
  return (
    <Stack space="space.300">
      <Stack space="space.050">
        <Text weight="semibold">{`${impact.orderNumber}: ${qty(impact.quantity, impact.uom)} of ${impact.itemCode}, priority ${impact.priority}`}</Text>
        <Text>{`These are the rows Qorren worked out for this order in the ${impact.scenarioName.toLowerCase()}: the plan as it was scheduled, checked against the disruption, before any option changes it.`}</Text>
        {impact.risk ? (
          <Text>{`Risk: material ${level(impact.risk.material)}, capacity ${level(impact.risk.capacity)}, delivery ${level(impact.risk.delivery)}.${impact.risk.reason ? ` ${impact.risk.reason}` : ''}`}</Text>
        ) : null}
      </Stack>

      <Stack space="space.100">
        <Heading as="h4" size="xsmall">
          1. What breaks
        </Heading>
        {impact.problems.length === 0 ? (
          <Text>The validator found nothing wrong with this order itself. It is affected because it waits for an order that is.</Text>
        ) : (
          <DynamicTable
            label={`Problems with ${impact.orderNumber}`}
            head={head([
              ['severity', 'Severity'],
              ['rule', 'Rule'],
              ['what', 'What is wrong'],
            ])}
            rows={impact.problems.map((p, i) => ({
              key: String(i),
              cells: [
                { key: 'severity', content: <Lozenge appearance={p.severity === 'ERROR' ? 'danger' : 'warning'}>{p.severity === 'ERROR' ? 'Error' : 'Warning'}</Lozenge> },
                { key: 'rule', content: p.constraintType.charAt(0) + p.constraintType.slice(1).toLowerCase() },
                { key: 'what', content: p.description },
              ],
            }))}
          />
        )}
        {impact.problemCount > impact.problems.length ? <Text>{`Showing ${impact.problems.length} of ${n(impact.problemCount)}, errors first.`}</Text> : null}
      </Stack>

      <Stack space="space.100">
        <Heading as="h4" size="xsmall">
          2. The material it needs
        </Heading>
        {impact.material.length === 0 ? (
          <Text>It needs no components from stock.</Text>
        ) : (
          <Stack space="space.100">
            <Text>
              Every component is needed when the order&apos;s first operation starts. Free is the stock at the planning start plus receipts arriving
              by then, less what orders needed earlier took. Covered is the smaller of needed and free; short is needed minus covered.
            </Text>
            <DynamicTable
              label={`Material for ${impact.orderNumber}`}
              head={head([
                ['item', 'Component'],
                ['needed', 'Needed (with scrap)'],
                ['by', 'Needed by'],
                ['free', 'Free then'],
                ['covered', 'Covered'],
                ['short', 'Short'],
                ['below', 'Below safety stock then'],
              ])}
              rows={impact.material.map((m, i) => ({
                key: `${i}-${m.itemCode}`,
                cells: [
                  { key: 'item', content: m.itemCode },
                  { key: 'needed', content: m.grossQty === m.neededQty ? qty(m.neededQty, m.uom) : `${qty(m.neededQty, m.uom)} (${formatQty(m.grossQty)} before scrap)` },
                  { key: 'by', content: at(m.requiredBy, zone) },
                  { key: 'free', content: qty(m.availableQty, m.uom) },
                  { key: 'covered', content: qty(m.allocatedQty, m.uom) },
                  { key: 'short', content: isZero(m.shortQty) ? '' : <Lozenge appearance="danger">{qty(m.shortQty, m.uom)}</Lozenge> },
                  { key: 'below', content: isZero(m.belowSafetyQty) ? '' : qty(m.belowSafetyQty, m.uom) },
                ],
              }))}
            />
          </Stack>
        )}
      </Stack>

      {impact.stock.length > 0 ? (
        <Stack space="space.100">
          <Heading as="h4" size="xsmall">
            3. Stock over time
          </Heading>
          <Text>For each component that runs short or falls below safety stock, every point where its stock changes, in time order.</Text>
          {impact.stock.map((s) => (
            <StockTable key={s.itemCode} stock={s} orderNumber={impact.orderNumber} zone={zone} />
          ))}
          {impact.moreStockItems > 0 ? <Text>{`${n(impact.moreStockItems)} more ${impact.moreStockItems === 1 ? 'component runs' : 'components run'} short or below safety stock for this order; see the material table above.`}</Text> : null}
        </Stack>
      ) : null}

      <Stack space="space.100">
        <Heading as="h4" size="xsmall">
          {`${impact.stock.length > 0 ? 4 : 3}. Its operations`}
        </Heading>
        {impact.operations.length === 0 ? (
          <Text>It has no operations in this plan.</Text>
        ) : (
          <DynamicTable
            label={`Operations of ${impact.orderNumber}`}
            head={head([
              ['op', 'Operation'],
              ['planned', 'Planned before the disruption'],
              ['now', 'In this plan'],
              ['minutes', 'Setup + changeover + run'],
              ['shift', 'Busiest shift it runs in'],
              ['status', 'Status'],
            ])}
            rows={impact.operations.map((o, i) => ({
              key: `${i}-${o.operation}`,
              cells: [
                { key: 'op', content: o.operation },
                { key: 'planned', content: [o.baselineMachine ?? 'no machine', o.baselineStart ? at(o.baselineStart, zone) : 'no start'].join(', ') },
                {
                  key: 'now',
                  content: o.placed
                    ? `${o.machine ?? 'no machine'}, ${at(o.start, zone)} to ${at(o.end, zone)}${o.pause ? `; paused ${at(o.pause.start, zone)} to ${at(o.pause.end, zone)} for the repair` : ''}`
                    : 'Could not be placed',
                },
                { key: 'minutes', content: `${n(o.setupMinutes)} + ${n(o.changeoverMinutes)} + ${n(o.runMinutes)} min` },
                {
                  key: 'shift',
                  content: o.busiestShift ? shiftText(o.busiestShift, zone) : '',
                },
                { key: 'status', content: <Lozenge appearance={o.status === 'INFEASIBLE' ? 'danger' : 'success'}>{o.status === 'INFEASIBLE' ? 'Infeasible' : 'Feasible'}</Lozenge> },
              ],
            }))}
          />
        )}
        <Text size="small">A machine shift over 90% busy is a medium capacity risk, over 75% low; an operation that cannot be placed is high.</Text>
      </Stack>

      <Stack space="space.100">
        <Heading as="h4" size="xsmall">
          {`${impact.stock.length > 0 ? 5 : 4}. Its finish`}
        </Heading>
        <Text>{deliveryText(impact)}</Text>
        <Text size="small">Late is a high delivery risk. Finishing with under 4 hours to spare is medium, under a day low.</Text>
      </Stack>

      <Source runId={impact.source.calculationRunId} tables={impact.source.tables} />
    </Stack>
  );
};

const StockTable = ({ stock, orderNumber, zone }: { stock: ImpactStock; orderNumber: string; zone: string }) => (
  <Stack space="space.050">
    <Text weight="semibold">{`${stock.itemCode}, safety stock ${qty(stock.safetyStock, stock.uom)}`}</Text>
    <DynamicTable
      label={`${stock.itemCode} over time`}
      head={head([
        ['when', 'When'],
        ['what', 'What happens'],
        ['in', 'In'],
        ['out', 'Out'],
        ['after', 'Stock after'],
        ['below', 'Below safety stock'],
      ])}
      rows={stock.points.map((p, i) => ({
        key: String(i),
        cells: [
          { key: 'when', content: at(p.time, zone) },
          {
            key: 'what',
            content: p.thisOrder ? (
              <Inline space="space.050" alignBlock="center">
                <Text>{p.what}</Text>
                <Lozenge appearance="information">{orderNumber}</Lozenge>
              </Inline>
            ) : (
              p.what
            ),
          },
          { key: 'in', content: isZero(p.incomingQty) ? '' : formatQty(p.incomingQty) },
          { key: 'out', content: isZero(p.demandQty) ? '' : formatQty(p.demandQty) },
          { key: 'after', content: formatQty(p.projectedQty) },
          { key: 'below', content: isZero(p.belowSafetyQty) ? '' : formatQty(p.belowSafetyQty) },
        ],
      }))}
    />
    {stock.tooMany ? <Text>{`${stock.itemCode} changes too often in the planning horizon to list here.`}</Text> : null}
    {stock.morePoints > 0 ? <Text size="small">{`${n(stock.morePoints)} more points are not shown.`}</Text> : null}
    <Text size="small">Stock after = stock before + in − out. Below zero, the orders taking it are short.</Text>
  </Stack>
);
