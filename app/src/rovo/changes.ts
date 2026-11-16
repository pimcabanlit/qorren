// A what-if's changes as the agent reads them in words, and back to words for the step log, so the
// planner sees "move MO-1001 to ASM-02" in the agent's steps, not JSON.

export type ParsedChange =
  | { kind: 'MOVE'; order: string; seq: number | null; machine: string }
  | { kind: 'NOT_BEFORE'; order: string; seq: number | null; date: string; time: string }
  | { kind: 'BEFORE'; order: string; seq: number | null; beforeOrder: string; beforeSeq: number | null };

const op = (order: string, seq: number | null) => (seq === null ? order : `${order} op ${seq}`);

/** One change in the words the agent passes, such as "move MO-1001 to ASM-02". */
export function describeChange(c: ParsedChange): string {
  if (c.kind === 'MOVE') return `move ${op(c.order, c.seq)} to ${c.machine}`;
  if (c.kind === 'NOT_BEFORE') return `start ${op(c.order, c.seq)} not before ${c.date} ${c.time}`;
  return `run ${op(c.order, c.seq)} before ${op(c.beforeOrder, c.beforeSeq)}`;
}

/** Steps logged before 4.7.0 wrote each change as JSON; reads those back as words. Anything else is kept. */
export function changesInWords(input: string): string {
  return input.replace(/\} \{"kind":"/g, '}; {"kind":"').replace(/\{"kind":"(?:MOVE|NOT_BEFORE|BEFORE)"[^{}]*\}/g, (json) => {
    try {
      return describeChange(JSON.parse(json) as ParsedChange);
    } catch {
      return json;
    }
  });
}
