// The Disruptions tab's forms (src/frontend/forms.ts): what each one sends, and the message for a
// missing or bad field. The resolvers check again; test/integration/planning.test.ts covers that side.

import { describe, expect, it } from 'vitest';
import { disruptionRequest, EMPTY_CHANGE, EMPTY_DISRUPTION_FORM, whatIfChanges, type DisruptionForm } from '../src/frontend/forms';

const form = (patch: Partial<DisruptionForm>): DisruptionForm => ({ ...EMPTY_DISRUPTION_FORM, ...patch });
const ZONE = 'Asia/Manila';

describe('the disruption form', () => {
  it('sends a late delivery with its delay in minutes', () => {
    expect(disruptionRequest('P1', form({ type: 'MATERIAL_DELAY', purchaseOrderLineId: 'L1', deltaMinutes: ' 1080 ', jiraIssueKey: 'qor-12' }), ZONE)).toEqual({
      ok: true,
      value: { plantId: 'P1', type: 'MATERIAL_DELAY', purchaseOrderLineId: 'L1', deltaMinutes: 1080, jiraIssueKey: 'QOR-12' },
    });
  });

  it('refuses a delay of zero or with a fraction', () => {
    for (const deltaMinutes of ['0', '10.5', '', 'soon']) {
      expect(disruptionRequest('P1', form({ type: 'MATERIAL_DELAY', purchaseOrderLineId: 'L1', deltaMinutes }), ZONE).ok).toBe(false);
    }
  });

  it('sends a machine failure window in UTC, entered in plant time', () => {
    const result = disruptionRequest(
      'P1',
      form({ type: 'EQUIPMENT_FAILURE', equipmentId: 'E1', fromDate: '2026-12-09', fromTime: '06:00', toDate: '2026-12-09', toTime: '14:00' }),
      ZONE,
    );
    expect(result).toEqual({ ok: true, value: { plantId: 'P1', type: 'EQUIPMENT_FAILURE', equipmentId: 'E1', windowStart: '2026-12-08 22:00', windowEnd: '2026-12-09 06:00' } });
  });

  it('leaves the end out when the machine is down to the end of the horizon', () => {
    const result = disruptionRequest('P1', form({ type: 'EQUIPMENT_FAILURE', equipmentId: 'E1', fromDate: '2026-12-09', fromTime: '06:00' }), ZONE);
    expect(result.ok && result.value.windowEnd).toBe(undefined);
  });

  it('refuses a window that ends before it starts, or a half-filled end', () => {
    const base = { type: 'EQUIPMENT_FAILURE' as const, equipmentId: 'E1', fromDate: '2026-12-09', fromTime: '06:00' };
    expect(disruptionRequest('P1', form({ ...base, toDate: '2026-12-09', toTime: '05:00' }), ZONE)).toEqual({ ok: false, message: 'The machine must be back after it went down.' });
    expect(disruptionRequest('P1', form({ ...base, toDate: '2026-12-09' }), ZONE).ok).toBe(false);
  });

  it('sends a quality hold quantity as text, and refuses zero or five decimals', () => {
    expect(disruptionRequest('P1', form({ type: 'QUALITY_HOLD', itemId: 'I1', qty: '12.5' }), ZONE)).toEqual({ ok: true, value: { plantId: 'P1', type: 'QUALITY_HOLD', itemId: 'I1', qty: '12.5' } });
    expect(disruptionRequest('P1', form({ type: 'QUALITY_HOLD', itemId: 'I1', qty: '0' }), ZONE).ok).toBe(false);
    expect(disruptionRequest('P1', form({ type: 'QUALITY_HOLD', itemId: 'I1', qty: '1.00001' }), ZONE).ok).toBe(false);
  });

  it('sends a priority change from 1 to 99 only', () => {
    expect(disruptionRequest('P1', form({ type: 'PRIORITY_CHANGE', orderId: 'O1', newPriority: '1', description: '  Customer call  ' }), ZONE)).toEqual({
      ok: true,
      value: { plantId: 'P1', type: 'PRIORITY_CHANGE', orderId: 'O1', newPriority: 1, description: 'Customer call' },
    });
    expect(disruptionRequest('P1', form({ type: 'PRIORITY_CHANGE', orderId: 'O1', newPriority: '100' }), ZONE).ok).toBe(false);
  });

  it('asks for the plant, the type and the target first', () => {
    expect(disruptionRequest(undefined, form({ type: 'QUALITY_HOLD' }), ZONE)).toEqual({ ok: false, message: 'Choose a plant.' });
    expect(disruptionRequest('P1', form({}), ZONE)).toEqual({ ok: false, message: 'Choose what happened.' });
    expect(disruptionRequest('P1', form({ type: 'PRIORITY_CHANGE', newPriority: '5' }), ZONE)).toEqual({ ok: false, message: 'Choose the order.' });
  });
});

describe('the "Try a change" form', () => {
  it('sends each kind of change, skipping empty rows', () => {
    const result = whatIfChanges(
      [
        { ...EMPTY_CHANGE, type: 'ASSIGN_EQUIPMENT', operationId: 'OP1', equipmentId: 'E2' },
        { ...EMPTY_CHANGE },
        { ...EMPTY_CHANGE, type: 'NOT_BEFORE', operationId: 'OP2', date: '2026-12-09', time: '08:00' },
        { ...EMPTY_CHANGE, type: 'PLACE_BEFORE', operationId: 'OP3', beforeOperationId: 'OP1' },
      ],
      ZONE,
    );
    expect(result).toEqual({
      ok: true,
      value: [
        { type: 'ASSIGN_EQUIPMENT', operationId: 'OP1', equipmentId: 'E2' },
        { type: 'NOT_BEFORE', operationId: 'OP2', notBefore: '2026-12-09 00:00' },
        { type: 'PLACE_BEFORE', operationId: 'OP3', beforeOperationId: 'OP1' },
      ],
    });
  });

  it('needs at least one change and at most three', () => {
    expect(whatIfChanges([{ ...EMPTY_CHANGE }], ZONE)).toEqual({ ok: false, message: 'Add a change to try.' });
    const row = { ...EMPTY_CHANGE, type: 'ASSIGN_EQUIPMENT' as const, operationId: 'OP1', equipmentId: 'E2' };
    expect(whatIfChanges([row, row, row, row], ZONE)).toEqual({ ok: false, message: 'A what-if has at most 3 changes.' });
  });

  it('names the row with the missing field', () => {
    expect(whatIfChanges([{ ...EMPTY_CHANGE, type: 'NOT_BEFORE', operationId: 'OP2' }], ZONE)).toEqual({ ok: false, message: 'Change 1: enter the date and time.' });
    expect(whatIfChanges([{ ...EMPTY_CHANGE, type: 'PLACE_BEFORE', operationId: 'OP2', beforeOperationId: 'OP2' }], ZONE)).toEqual({
      ok: false,
      message: 'Change 1: an operation cannot run before itself.',
    });
  });
});
