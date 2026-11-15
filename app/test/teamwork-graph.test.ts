import { describe, expect, it } from 'vitest';
import { errorMessages, readUserWork, summariseUserWork, userAri, USER_WORK_QUERY } from '../src/spikes/teamwork-graph';

describe('teamwork graph spike', () => {
  it('builds a user ARI from an account id', () => {
    expect(userAri('712020:abc')).toBe('ari:cloud:identity::user/712020:abc');
  });

  it('passes the user ARI as a variable, never inside the query text', () => {
    expect(USER_WORK_QUERY).toContain('atlassianUserWorkQuery(userId: $userId');
  });

  it('counts work items, pages and other types, with up to three examples of each', () => {
    const edges = [
      ...['A-1', 'A-2', 'A-3', 'A-4'].map((key) => ({ node: { __typename: 'JiraWorkItem', key, summary: `Fix ${key}` } })),
      { node: { __typename: 'ConfluencePage', title: 'Changeover SOP' } },
      { node: { __typename: 'AtlassianGoal' } },
      null,
    ];
    const summary = summariseUserWork({ atlassianUserWorkQuery: { edges, pageInfo: { hasNextPage: true } } });
    expect(summary).toEqual({
      jiraWorkItems: 4,
      confluencePages: 1,
      other: { AtlassianGoal: 1 },
      examples: ['A-1: Fix A-1', 'A-2: Fix A-2', 'A-3: Fix A-3', 'Page: Changeover SOP'],
      hasNextPage: true,
    });
  });

  it('reads an empty or missing result as nothing found', () => {
    expect(summariseUserWork(null)).toMatchObject({ jiraWorkItems: 0, confluencePages: 0, hasNextPage: false });
    expect(summariseUserWork({ atlassianUserWorkQuery: null }).examples).toEqual([]);
  });

  it('shortens error messages for display', () => {
    expect(errorMessages([{ message: 'x'.repeat(400) }])[0]).toHaveLength(300);
    expect(errorMessages(undefined)).toEqual([]);
  });
});

describe('readUserWork', () => {
  const page = (types: string[], endCursor: string | null, hasNextPage: boolean) => ({
    data: {
      atlassianUserWorkQuery: { edges: types.map((t) => ({ node: { __typename: t } })), pageInfo: { hasNextPage, endCursor } },
    },
  });

  it('follows the cursor and joins the pages, up to the page limit', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const pages = [page(['AtlassianProject'], 'c1', true), page(['JiraWorkItem'], 'c2', true), page(['ConfluencePage'], 'c3', true)];
    const result = await readUserWork(async (variables) => {
      calls.push(variables);
      return pages[calls.length - 1];
    }, 'ari:u', 2);
    expect(calls).toEqual([{ userId: 'ari:u', after: null }, { userId: 'ari:u', after: 'c1' }]);
    expect(result.pages).toBe(2);
    expect(summariseUserWork(result.data)).toMatchObject({ jiraWorkItems: 1, other: { AtlassianProject: 1 }, hasNextPage: true });
  });

  it('stops when there are no more pages', async () => {
    let count = 0;
    const result = await readUserWork(async () => {
      count += 1;
      return page(['JiraWorkItem'], null, false);
    }, 'ari:u');
    expect(count).toBe(1);
    expect(summariseUserWork(result.data).hasNextPage).toBe(false);
  });

  it('returns no data and the errors when the first page fails', async () => {
    const result = await readUserWork(async () => ({ data: null, errors: [{ message: 'denied' }] }), 'ari:u');
    expect(result).toEqual({ data: null, errors: [{ message: 'denied' }], pages: 1 });
  });
});
