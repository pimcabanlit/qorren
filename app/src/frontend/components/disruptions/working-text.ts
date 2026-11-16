// The words of "show the working" (Working.tsx), kept apart from the screens so they are unit tested
// without the Forge bridge.

import { formatKpi, formatPlantTime, formatQty } from '../../../shared/format';
import type { FigureWorking, OrderImpact } from '../../../shared/working';

export const n = (v: number) => v.toLocaleString('en-US');
export const minutes = (v: number) => `${n(v)} min`;
export const qty = (v: string, uom?: string) => `${formatQty(v)}${uom ? ` ${uom}` : ''}`;
export const isZero = (v: string) => /^-?0(\.0+)?$/.test(v);
export const at = (time: string | null, zone: string) => (time ? formatPlantTime(time, zone) : '');

/** The line under a figure's rows: what they add up to, and whether that is the figure shown. */
export function checkText(w: FigureWorking): { ok: boolean | null; text: string } {
  const { check, unit, kpi } = w;
  if (check.recomputed === null) return { ok: null, text: w.rest };
  const value = formatKpi(check.recomputed, unit);
  const shown = formatKpi(check.shown, unit);
  let how = `These add up to ${value}`;
  if (kpi === 'ON_TIME_RATE' && check.part !== null && check.whole !== null) {
    how = `${n(Number(check.part))} of ${n(Number(check.whole))} orders finish on time: ${n(Number(check.part))} ÷ ${n(Number(check.whole))} × 100 = ${value}`;
  } else if (kpi === 'UTILIZATION' && check.part !== null && check.whole !== null) {
    how = `${n(Number(check.part))} minutes of work ÷ ${n(Number(check.whole))} minutes available × 100 = ${value}`;
  }
  if (check.recomputed === check.shown) return { ok: true, text: `${how}, the figure shown.` };
  return { ok: false, text: `${how}, but the figure shown is ${shown}. The stored figure and its rows disagree; compute the options again.` };
}

/** The order's finish against its due date, in words. */
export function deliveryText(impact: OrderImpact): string {
  const d = impact.delivery;
  if (!d) return 'No finish was worked out for this order.';
  const zone = impact.timezone;
  if (d.expectedCompletion === null) {
    return `It cannot be finished within the planning horizon, which ends ${at(impact.planningEnd, zone)}. It is due ${at(d.due, zone)}, so it counts as late${d.latenessMinutes > 0 ? `, by ${minutes(d.latenessMinutes)} up to the end of the horizon` : ''}.`;
  }
  if (d.latenessMinutes > 0) return `It finishes ${at(d.expectedCompletion, zone)}, ${minutes(d.latenessMinutes)} after it is due (${at(d.due, zone)}).`;
  return `It finishes ${at(d.expectedCompletion, zone)}, ${minutes(d.slackMinutes ?? 0)} before it is due (${at(d.due, zone)}).`;
}

/** The busiest machine shift an operation runs in, in words; a shift with no working time is a machine that is down. */
export function shiftText(shift: NonNullable<OrderImpact['operations'][number]['busiestShift']>, zone: string): string {
  const from = `the shift from ${at(shift.start, zone)}`;
  if (shift.availableMinutes === 0) return `No working time in ${from}: the machine is down, yet ${minutes(shift.loadMinutes)} of work is placed in it.`;
  return `${formatKpi(shift.utilization, 'PERCENT')} busy in ${from}: ${n(shift.loadMinutes)} of ${minutes(shift.availableMinutes)}.`;
}
