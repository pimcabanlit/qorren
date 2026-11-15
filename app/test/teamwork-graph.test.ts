import { describe, expect, it } from 'vitest';
import { errorMessages, summariseUserWork, userAri, USER_WORK_QUERY } from '../src/spikes/teamwork-graph';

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
