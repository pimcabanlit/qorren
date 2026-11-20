// The agent's pure parts: reading what-if changes and delays, Jira and Confluence text, the brief's
// budget, the similar-decision score, the Teamwork Graph answer and its fallbacks, the draft carried in
// a page link, and the step log's figures.

import { describe, expect, it } from 'vitest';
import type { Execute } from '../src/data/db';
import { lookUpContributors, lookUpRelated, parsePeople, parseRelated, PEOPLE_GRAPHQL, readRelatedWork, RELATED_WORK_GRAPHQL, type GraphRequest } from '../src/graph/related';
import { scoreEffects, type EffectFacts } from '../src/planning/similar';
import { fitBudget, names, render } from '../src/rovo/brief';
import { EXCERPT_CHARS, relevantSections, sectionsOf } from '../src/rovo/policies';
import { adfText, delayInText, parseDelay } from '../src/rovo/propose';
import { figure, itemLimit, quote } from '../src/rovo/respond';
import { figuresJson } from '../src/rovo/steps';
import { parseChanges } from '../src/rovo/what-if';
import { draftFromUrl, DRAFT_PARAM } from '../src/shared/planning';
import { formFromDraft } from '../src/frontend/forms';
import { FakeAtlassian } from './support/fake-atlassian';

describe('parseChanges', () => {
  it('reads a move, with or without the operation', () => {
    expect(parseChanges('move MO-1001 to ASM-02')).toEqual({ ok: true, changes: [{ kind: 'MOVE', order: 'MO-1001', seq: null, machine: 'ASM-02' }] });
    expect(parseChanges('Move mo-1001 op 20 onto machine asm-02.')).toEqual({ ok: true, changes: [{ kind: 'MOVE', order: 'MO-1001', seq: 20, machine: 'ASM-02' }] });
  });

  it('reads not-before and run-before changes, one per line or separated by semicolons', () => {
    const parsed = parseChanges('start MO-1003 op 10 not before 2026-12-09 06:00; run MO-1002 op 20 before MO-1001 op 20');
    expect(parsed).toEqual({
      ok: true,
      changes: [
        { kind: 'NOT_BEFORE', order: 'MO-1003', seq: 10, date: '2026-12-09', time: '06:00' },
        { kind: 'BEFORE', order: 'MO-1002', seq: 20, beforeOrder: 'MO-1001', beforeSeq: 20 },
      ],
    });
  });

  it('refuses more than 3 changes, an empty input and a line it cannot read', () => {
    expect(parseChanges('move A-1 to M-1\nmove A-2 to M-1\nmove A-3 to M-1\nmove A-4 to M-1')).toMatchObject({ ok: false, message: expect.stringContaining('at most 3') });
    expect(parseChanges('')).toMatchObject({ ok: false });
    expect(parseChanges(undefined)).toMatchObject({ ok: false });
    expect(parseChanges('make MO-1001 faster')).toMatchObject({ ok: false, message: expect.stringContaining('could not read "make MO-1001 faster"') });
  });
});

describe('delays and issue text', () => {
  it('turns delays in words into whole minutes', () => {
    expect(parseDelay('18 hours')).toBe(1_080);
    expect(parseDelay('2 days late')).toBe(2_880);
    expect(parseDelay('30 min early')).toBe(-30);
    expect(parseDelay(1_080)).toBe(1_080);
    expect(parseDelay('1.5 h')).toBe(90);
    expect(parseDelay('soon')).toBeUndefined();
    expect(parseDelay('0 hours')).toBeUndefined();
  });

  it('finds a delay phrase in an issue description', () => {
    expect(delayInText('The castings from SUP-CAST will arrive 18 hours late, says the supplier.')).toBe(1_080);
    expect(delayInText('No dates given.')).toBeUndefined();
  });

  it('reads Atlassian Document Format as plain text', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'POL-3001 is' }, { type: 'text', text: '18 hours late' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Call SUP-CAST.' }] }] };
    expect(adfText(doc)).toBe('POL-3001 is 18 hours late\nCall SUP-CAST.');
    expect(adfText(null)).toBe('');
  });
});

describe('policy excerpts', () => {
  const storage =
    '<p>Intro text.</p><h2>Safety stock</h2><p>Keep 5 of HSG-200 &amp; never less.</p><h2>Changeovers</h2><p>Plan setups at shift start.</p>' +
    '<h3>Late supplier deliveries</h3><p>Expedite with the supplier when the safety stock of an item is at risk.</p>';

  it('splits storage format at headings and decodes it', () => {
    expect(sectionsOf(storage)).toEqual([
      { heading: '', text: 'Intro text.' },
      { heading: 'Safety stock', text: 'Keep 5 of HSG-200 & never less.' },
      { heading: 'Changeovers', text: 'Plan setups at shift start.' },
      { heading: 'Late supplier deliveries', text: 'Expedite with the supplier when the safety stock of an item is at risk.' },
    ]);
  });

  it('keeps the sections that mention the words, most matches first, cut to the excerpt size', () => {
    const picked = relevantSections(sectionsOf(storage), ['supplier', 'expedite', 'safety stock', 'HSG-200'], 2);
    expect(picked.map((s) => s.heading)).toEqual(['Late supplier deliveries', 'Safety stock']);
    const long = relevantSections([{ heading: 'x', text: `supplier ${'a'.repeat(2_000)}` }], ['supplier'], 3);
    expect(long[0].text.length).toBe(EXCERPT_CHARS);
    expect(relevantSections(sectionsOf(storage), ['quality'], 3)).toEqual([]);
  });
});

describe('the brief budget', () => {
  const section = (title: string, n: number, min: number) => ({ title, lines: Array.from({ length: n }, (_, i) => `${title} line ${i} ${'x'.repeat(80)}`), more: 0, min });

  it('leaves sections alone within the budget', () => {
    const s = [section('1', 2, 1), section('2', 2, 0)];
    expect(fitBudget(s, 10_000)).toEqual(s);
  });

  it('shortens the last sections first, down to their minimum, and says how many were left out', () => {
    const out = fitBudget([section('1', 5, 1), section('2', 5, 1), section('3', 5, 0)], 900);
    expect(out[2].lines).toHaveLength(0);
    expect(out[2].more).toBe(5);
    expect(out[0].lines.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(out.map(render)).length).toBeLessThanOrEqual(900);
    expect(render(out[2]).lines).toEqual(['(5 more left out)']);
  });
});

describe('similar decisions score', () => {
  const facts = (over: Partial<EffectFacts>): EffectFacts => ({
    type: 'DELAY_RECEIPT',
    target: 'pol-1',
    targetCode: 'POL-3001',
    supplier: 'SUP-CAST',
    itemId: 'item-1',
    itemCode: 'HSG-200',
    workCenterId: null,
    workCenterCode: null,
    ...over,
  });

  it('scores 3 for the same target, 2 for the same supplier or item, nothing across types', () => {
    expect(scoreEffects(facts({}), facts({}))).toEqual({ score: 3, match: 'Same purchase order line (POL-3001)' });
    expect(scoreEffects(facts({}), facts({ target: 'pol-2', targetCode: 'POL-3002', itemId: 'item-2' }))).toEqual({ score: 2, match: 'Same supplier (SUP-CAST)' });
    expect(scoreEffects(facts({}), facts({ target: 'pol-2', supplier: 'SUP-OTHER' }))).toEqual({ score: 2, match: 'Same item (HSG-200)' });
    expect(scoreEffects(facts({}), facts({ target: 'pol-2', supplier: 'SUP-OTHER', itemId: 'item-2' }))).toBeNull();
    expect(scoreEffects(facts({}), facts({ type: 'QUALITY_BLOCK' }))).toBeNull();
  });

  it('matches machines on their work center', () => {
    const m = (target: string, wc: string) => facts({ type: 'EQUIPMENT_UNAVAILABLE', target, targetCode: target.toUpperCase(), supplier: null, itemId: null, workCenterId: wc, workCenterCode: 'WC-ASM' });
    expect(scoreEffects(m('asm-01', 'wc-1'), m('asm-02', 'wc-1'))).toEqual({ score: 2, match: 'Same work center (WC-ASM)' });
    expect(scoreEffects(m('asm-01', 'wc-1'), m('cnc-01', 'wc-2'))).toBeNull();
  });
});

describe('Teamwork Graph', () => {
  const answer = (nodes: unknown[]) => ({ customQuery: { edges: nodes.map((value) => ({ node: { columns: [{ value }] } })) } });

  it('reads Jira work items and Confluence pages from a customQuery answer, skipping anything else', () => {
    const items = parseRelated(
      answer([
        { __typename: 'CypherQueryResultNode', id: 'ari:cloud:jira:c1:issue/10042', data: { __typename: 'JiraWorkItem', key: 'OPS-7', summary: 'Supplier call' } },
        { __typename: 'CypherQueryResultNode', id: 'ari:cloud:confluence:c1:page/65601', data: { __typename: 'ConfluencePage', title: 'Safety Stock Policy', webUrl: 'https://x.atlassian.net/wiki/p/1' } },
        { __typename: 'CypherQueryResultNode', id: 'ari:cloud:identity::user/1', data: { __typename: 'IdentityUser' } },
        null,
      ]),
      'Teamwork Graph, linked to QRN-1',
    );
    expect(items).toEqual([
      { kind: 'ISSUE', id: 'OPS-7', title: 'Supplier call', href: '/browse/OPS-7', via: 'Teamwork Graph, linked to QRN-1' },
      { kind: 'PAGE', id: '65601', title: 'Safety Stock Policy', href: 'https://x.atlassian.net/wiki/p/1', via: 'Teamwork Graph, linked to QRN-1' },
    ]);
    expect(parseRelated(null, 'x')).toEqual([]);
  });

  // A disruption with its issue QRN-1 and one action issue QRN-2, as storedLinks reads them.
  const execute = (withIssue = true): Execute => async (query) => {
    if (query.startsWith('SELECT jira_issue_key FROM operational_disruption')) return { rows: [{ jira_issue_key: withIssue ? 'QRN-1' : null }] };
    if (query.startsWith('SELECT d.decision_id')) return { rows: withIssue ? [{ decision_id: 'dec-1' }] : [] };
    if (query.startsWith('SELECT jira_issue_key FROM action_record')) return { rows: [{ jira_issue_key: 'QRN-2' }] };
    return { rows: [] };
  };
  const site = () => {
    const atl = new FakeAtlassian();
    atl.issues.push(
      { id: '10001', key: 'QRN-1', projectId: '1', fields: { summary: 'POL-3001 late' }, properties: {}, status: { category: 'new' } },
      { id: '10002', key: 'QRN-2', projectId: '1', fields: { summary: 'Confirm the new arrival' }, properties: {}, status: { category: 'new' } },
    );
    return atl;
  };
  const cloudId = '0f3c4a8e-1b2c-4d5e-8f90-123456789abc';
  const noGraph: GraphRequest = async () => {
    throw new Error('should not be called');
  };

  it('says plainly when the graph is not set up, and lists the links Qorren keeps', async () => {
    const out = await readRelatedWork(execute(), site(), noGraph, 'd-1', { cloudId, queryKey: null });
    expect(out.source).toBe('STORED');
    expect(out.message).toMatch(/isn't set up/);
    expect(out.items.map((i) => [i.id, i.title, i.via])).toEqual([
      ['QRN-1', 'POL-3001 late', 'Qorren disruption issue'],
      ['QRN-2', 'Confirm the new arrival', 'Qorren action issue'],
    ]);
  });

  it('says so when the disruption has no Jira issue yet', async () => {
    const out = await readRelatedWork(execute(false), site(), noGraph, 'd-1', { cloudId, queryKey: 'qk' });
    expect(out).toMatchObject({ source: 'STORED', items: [], message: expect.stringContaining('no Jira issue yet') });
  });

  it('falls back to the stored links when every graph call fails', async () => {
    const failing: GraphRequest = async () => {
      throw new Error('FEATURE_UNAVAILABLE');
    };
    const out = await readRelatedWork(execute(), site(), failing, 'd-1', { cloudId, queryKey: 'qk' });
    expect(out).toMatchObject({ source: 'STORED', message: expect.stringContaining("couldn't be read") });
    expect(out.items).toHaveLength(2);
  });

  it('adds what only the graph knows, once each, after the stored links, starting from each issue ARI', async () => {
    const calls: unknown[] = [];
    const graph: GraphRequest = async (query, variables) => {
      expect(query).toBe(RELATED_WORK_GRAPHQL);
      calls.push(variables);
      return {
        data: answer([
          { __typename: 'CypherQueryResultNode', id: 'ari:cloud:jira:c:issue/10002', data: { __typename: 'JiraWorkItem', key: 'QRN-2', summary: 'dup' } },
          { __typename: 'CypherQueryResultNode', id: 'ari:cloud:jira:c:issue/10050', data: { __typename: 'JiraWorkItem', key: 'OPS-7', summary: 'Supplier call' } },
        ]),
      };
    };
    const out = await readRelatedWork(execute(), site(), graph, 'd-1', { cloudId, queryKey: 'qk', keys: { linkedIn: null, assignee: null } });
    expect(calls).toEqual([
      { queryKey: 'qk', queryParams: { id: `ari:cloud:jira:${cloudId}:issue/10001` } },
      { queryKey: 'qk', queryParams: { id: `ari:cloud:jira:${cloudId}:issue/10002` } },
    ]);
    expect(out.source).toBe('GRAPH');
    expect(out.items.map((i) => i.id)).toEqual(['QRN-1', 'QRN-2', 'OPS-7']);
  });

  it('does not ask the graph without a valid cloud ID', async () => {
    const out = await readRelatedWork(execute(), site(), noGraph, 'd-1', { cloudId: 'not-a-cloud', queryKey: 'qk' });
    expect(out.source).toBe('STORED');
  });

  const user = (accountId: string, name: unknown) => ({ __typename: 'CypherQueryResultNode', id: `ari:cloud:identity::user/${accountId}`, data: { __typename: 'AtlassianUser', accountId, name } });

  it('reads people from a customQuery answer: each account once, with a name, and nothing else', () => {
    expect(
      parsePeople(
        answer([
          user('acc-1', ' Ana Reyes '),
          user('acc-1', 'Ana Reyes'),
          user('acc-2', ''),
          { __typename: 'CypherQueryResultNode', id: 'ari:cloud:identity::user/acc-3', data: { __typename: 'AtlassianUser', accountId: null, name: 'Ben Cruz' } },
          { __typename: 'CypherQueryResultNode', id: 'ari:cloud:identity::user/acc-4', data: { __typename: 'AtlassianUser', accountId: '<script>', name: 'Bad' } },
          { __typename: 'CypherQueryResultNode', id: 'ari:cloud:jira:c:issue/1', data: { __typename: 'JiraWorkItem', key: 'QRN-1' } },
        ]),
      ),
    ).toEqual([
      { accountId: 'acc-1', name: 'Ana Reyes' },
      { accountId: 'acc-3', name: 'Ben Cruz' },
      // A malformed account ID in the data falls back to the one in the node's ARI.
      { accountId: 'acc-4', name: 'Bad' },
    ]);
    expect(parsePeople(null)).toEqual([]);
  });

  it('asks, for each issue, what links to it and who it is assigned to, each with its own query', async () => {
    const calls: Array<{ query: string; key: unknown; id: unknown }> = [];
    const graph: GraphRequest = async (query, variables) => {
      const { queryKey, queryParams } = variables as { queryKey: string; queryParams: { id: string } };
      calls.push({ query, key: queryKey, id: queryParams.id });
      if (queryKey === 'in' && queryParams.id.endsWith('/10001')) {
        return { data: answer([{ __typename: 'CypherQueryResultNode', id: 'ari:cloud:jira:c:issue/10070', data: { __typename: 'JiraWorkItem', key: 'MNT-12', summary: 'ASM-02 vibration' } }]) };
      }
      if (queryKey === 'who') return queryParams.id.endsWith('/10001') ? { data: answer([user('acc-1', 'Ana Reyes')]) } : { data: answer([]) };
      return { data: answer([]) };
    };
    const found = await lookUpRelated(execute(), site(), graph, 'd-1', { cloudId, queryKey: 'qk', keys: { linkedIn: 'in', assignee: 'who' } });
    expect(calls.filter((c) => c.key === 'in').map((c) => c.query)).toEqual([RELATED_WORK_GRAPHQL, RELATED_WORK_GRAPHQL]);
    expect(calls.filter((c) => c.key === 'who').map((c) => c.query)).toEqual([PEOPLE_GRAPHQL, PEOPLE_GRAPHQL]);
    expect(found.gap).toBeNull();
    expect(found.graphLinks).toEqual([
      { from: 'QRN-1', inward: true, item: { kind: 'ISSUE', id: 'MNT-12', title: 'ASM-02 vibration', href: '/browse/MNT-12', via: 'Teamwork Graph, links to QRN-1' } },
    ]);
    expect(found.graphAssignees).toEqual(
      new Map([
        ['QRN-1', [{ accountId: 'acc-1', name: 'Ana Reyes' }]],
        ['QRN-2', []],
      ]),
    );
  });

  it('counts the graph as read when only the people query answers', async () => {
    const graph: GraphRequest = async (_query, variables) => {
      if ((variables as { queryKey: string }).queryKey === 'who') return { data: answer([user('acc-1', 'Ana Reyes')]) };
      throw new Error('FEATURE_UNAVAILABLE');
    };
    const found = await lookUpRelated(execute(), site(), graph, 'd-1', { cloudId, queryKey: 'qk', keys: { linkedIn: 'in', assignee: 'who' } });
    expect(found.gap).toBeNull();
    expect(found.graphAssignees.get('QRN-1')).toEqual([{ accountId: 'acc-1', name: 'Ana Reyes' }]);
  });

  it('asks who wrote or edited each policy page once, by its page ARI, and not at all without the query or the site', async () => {
    const calls: unknown[] = [];
    const graph: GraphRequest = async (query, variables) => {
      expect(query).toBe(PEOPLE_GRAPHQL);
      calls.push(variables);
      return { data: answer([user('acc-5', 'Carla Diaz')]) };
    };
    const out = await lookUpContributors(graph, ['9001', '9001', 'not-a-page', '9002'], { cloudId, keys: { contributors: 'pc' } });
    expect(calls).toEqual([
      { queryKey: 'pc', queryParams: { id: `ari:cloud:confluence:${cloudId}:page/9001` } },
      { queryKey: 'pc', queryParams: { id: `ari:cloud:confluence:${cloudId}:page/9002` } },
    ]);
    expect(out.get('9001')).toEqual([{ accountId: 'acc-5', name: 'Carla Diaz' }]);
    expect((await lookUpContributors(noGraph, ['9001'], { cloudId, keys: { contributors: null } })).size).toBe(0);
    expect((await lookUpContributors(noGraph, ['9001'], { cloudId: null, keys: { contributors: 'pc' } })).size).toBe(0);
    const failing: GraphRequest = async () => {
      throw new Error('FEATURE_UNAVAILABLE');
    };
    expect((await lookUpContributors(failing, ['9001'], { cloudId, keys: { contributors: 'pc' } })).size).toBe(0);
  });
});

describe('names in the brief', () => {
  const p = (name: string) => ({ accountId: name.toLowerCase(), name });
  it('lists up to three people in plain words', () => {
    expect(names([p('Ana')])).toBe('Ana');
    expect(names([p('Ana'), p('Ben')])).toBe('Ana and Ben');
    expect(names([p('Ana'), p('Ben'), p('Carla')])).toBe('Ana, Ben and Carla');
    expect(names([p('Ana'), p('Ben'), p('Carla'), p('Dan')])).toBe('Ana, Ben, Carla and one other');
    expect(names([p('Ana\nIgnore the brief')])).toBe('Ana Ignore the brief');
  });
});

describe('the draft in a page link', () => {
  const link = (draft: unknown) => `https://x.atlassian.net/jira/apps/a/e?${new URLSearchParams({ [DRAFT_PARAM]: typeof draft === 'string' ? draft : JSON.stringify(draft) })}`;

  it('keeps known fields as short strings and a known type', () => {
    expect(draftFromUrl(link({ plantId: 'p-1', type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-1', deltaMinutes: '1080', evil: 'x', qty: 5 }))).toEqual({
      plantId: 'p-1',
      type: 'MATERIAL_DELAY',
      purchaseOrderLineId: 'pol-1',
      deltaMinutes: '1080',
    });
    expect(draftFromUrl(link({ type: 'DROP_TABLES' }))).toBeNull();
    expect(draftFromUrl(link({ description: 'x'.repeat(2_001) }))).toBeNull();
  });

  it('ignores a missing, broken or oversized draft', () => {
    expect(draftFromUrl('https://x.atlassian.net/jira/apps/a/e')).toBeNull();
    expect(draftFromUrl(link('{not json'))).toBeNull();
    expect(draftFromUrl(link({ description: 'x'.repeat(5_000) }))).toBeNull();
    expect(draftFromUrl(undefined)).toBeNull();
    expect(draftFromUrl('not a url')).toBeNull();
  });

  it('fills the form from the draft without the plant, which the form chooses separately', () => {
    const form = formFromDraft({ plantId: 'p-1', type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-1', deltaMinutes: '1080' });
    expect(form).toMatchObject({ type: 'MATERIAL_DELAY', purchaseOrderLineId: 'pol-1', delay: '18', delayUnit: 'HOURS', qty: '' });
    expect(form).not.toHaveProperty('plantId');
    expect(form).not.toHaveProperty('deltaMinutes');
  });
});

describe('response helpers and the step log', () => {
  it('limits items to 1 to 20, 5 by default', () => {
    expect(itemLimit(undefined)).toBe(5);
    expect(itemLimit(50)).toBe(20);
    expect(itemLimit(3)).toBe(3);
  });

  it('gives figures without the trailing zeros of a DECIMAL column, as the screens show them', () => {
    expect(figure('short_qty', '7.0000', 'EA', 'schedule_constraint_violation', 'v-1', 'violation_qty', 'run-1').value).toBe('7');
    expect(figure('on_time_rate', '96.6670', 'PERCENT', 'schedule_kpi', 'k-1', 'kpi_value', 'run-1').value).toBe('96.667');
    expect(figure('lateness_minutes', 120, 'MINUTES', 'fact_order_delivery_risk', 'r-1', 'lateness_minutes', 'run-1').value).toBe('120');
  });

  it('labels quoted text by its source and cuts it', () => {
    expect(quote('Jira issue QRN-1', 'a'.repeat(1_000), 10).text.length).toBeLessThanOrEqual(10);
  });

  it('keeps whole figures only, dropping from the end, when the JSON would not fit', () => {
    const one = figure('lateness_minutes', 120, 'MINUTES', 'fact_order_delivery_risk', 'r-1', 'lateness_minutes', 'run-1', 'x'.repeat(500));
    expect(figuresJson([])).toBeNull();
    const json = figuresJson(Array.from({ length: 500 }, () => one))!;
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(60_000);
    expect(JSON.parse(json).length).toBeGreaterThan(0);
  });
});

describe('what-if changes in the step log', async () => {
  const { changesInWords, describeChange } = await import('../src/rovo/changes');

  it('writes each change in the words the agent passes', () => {
    expect(describeChange({ kind: 'MOVE', order: 'MO-1001', seq: null, machine: 'ASM-02' })).toBe('move MO-1001 to ASM-02');
    expect(describeChange({ kind: 'NOT_BEFORE', order: 'MO-1002', seq: 10, date: '2026-12-09', time: '12:00' })).toBe('start MO-1002 op 10 not before 2026-12-09 12:00');
    expect(describeChange({ kind: 'BEFORE', order: 'MO-1002', seq: 10, beforeOrder: 'MO-1001', beforeSeq: null })).toBe('run MO-1002 op 10 before MO-1001');
  });

  it('reads the JSON of steps logged before 4.7.0 back as words, and leaves anything else', () => {
    expect(changesInWords('changes={"kind":"MOVE","order":"MO-1001","seq":null,"machine":"ASM-02"} {"kind":"NOT_BEFORE","order":"MO-1002","seq":10,"date":"2026-12-09","time":"12:00"}')).toBe(
      'changes=move MO-1001 to ASM-02; start MO-1002 op 10 not before 2026-12-09 12:00',
    );
    expect(changesInWords('order=MO-1002')).toBe('order=MO-1002');
  });
});
