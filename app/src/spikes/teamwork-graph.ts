// Phase 1 spike (build-plan.md, task 4): can Qorren read Jira and Confluence through Teamwork Graph?
// The admin page's development panel runs these queries as the signed-in admin, through
// requestTeamworkGraph in @forge/bridge (Teamwork Graph calls only run as a user). It uses a curated
// query, which needs no registration; persisted Cypher queries can only be registered by a signed-in
// app contributor in a browser (docs/forge-setup.md, lesson 17). The answers go in docs/forge-setup.md,
// and this code goes once Phase 4 has the agent's real Teamwork Graph reads.

/** Checks the connection: echo returns its argument without reading any graph data. */
export const ECHO_QUERY = 'query qorren_echo { echo(myString: "qorren") }';

/**
 * The curated atlassianUserWorkQuery: recent work of one user across products. Only Jira work items and
 * Confluence pages are selected, matching the read:graph scopes in the manifest; other types come back
 * with just their type name. A page holds at most 25 rows, so the check reads up to USER_WORK_PAGES.
 */
export const USER_WORK_QUERY = `query qorren_userWork($userId: ID!, $after: String) {
  atlassianUserWorkQuery(userId: $userId, first: 25, after: $after) {
    edges {
      node {
        __typename
        ... on JiraWorkItem { key summary }
        ... on ConfluencePage { title }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** How many pages of 25 the check reads: other types, such as projects, can fill the first page. */
export const USER_WORK_PAGES = 4;

/** The Teamwork Graph ARI of an Atlassian account. */
export function userAri(accountId: string): string {
  return `ari:cloud:identity::user/${accountId}`;
}

export interface UserWorkSummary {
  jiraWorkItems: number;
  confluencePages: number;
  /** Other object types, such as goals or comments, counted by type name. */
  other: Record<string, number>;
  /** Up to three examples of each of the two types, as "KEY: summary" or a page title. */
  examples: string[];
  hasNextPage: boolean;
}

interface WorkNode {
  __typename?: string;
  key?: string | null;
  summary?: string | null;
  title?: string | null;
}

/** Counts what atlassianUserWorkQuery returned. Tolerates missing parts: Teamwork Graph omits what the user or app cannot read. */
export function summariseUserWork(data: Record<string, unknown> | null | undefined): UserWorkSummary {
  const connection = data?.atlassianUserWorkQuery as
    | { edges?: Array<{ node?: WorkNode } | null>; pageInfo?: { hasNextPage?: boolean } }
    | null
    | undefined;
  const summary: UserWorkSummary = {
    jiraWorkItems: 0,
    confluencePages: 0,
    other: {},
    examples: [],
    hasNextPage: connection?.pageInfo?.hasNextPage ?? false,
  };
  let jiraExamples = 0;
  let pageExamples = 0;
  for (const edge of connection?.edges ?? []) {
    const node = edge?.node;
    if (!node?.__typename) continue;
    if (node.__typename === 'JiraWorkItem') {
      summary.jiraWorkItems += 1;
      if (jiraExamples < 3) summary.examples.push(`${node.key ?? 'Work item'}: ${node.summary ?? ''}`.trim());
      jiraExamples += 1;
    } else if (node.__typename === 'ConfluencePage') {
      summary.confluencePages += 1;
      if (pageExamples < 3) summary.examples.push(`Page: ${node.title ?? 'untitled'}`);
      pageExamples += 1;
    } else {
      summary.other[node.__typename] = (summary.other[node.__typename] ?? 0) + 1;
    }
  }
  return summary;
}

type WorkConnection = {
  edges?: Array<{ node?: WorkNode } | null>;
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
} | null;

type GraphResult = { data?: Record<string, unknown> | null; errors?: Array<Record<string, unknown>> };

/**
 * Reads up to `maxPages` pages of atlassianUserWorkQuery through `request` and returns them as one
 * result, in the shape summariseUserWork reads. Stops early when there are no more pages.
 */
export async function readUserWork(
  request: (variables: Record<string, unknown>) => Promise<GraphResult>,
  userId: string,
  maxPages = USER_WORK_PAGES,
): Promise<{ data: Record<string, unknown> | null; errors: Array<Record<string, unknown>>; pages: number }> {
  const edges: Array<{ node?: WorkNode } | null> = [];
  const errors: Array<Record<string, unknown>> = [];
  let after: string | null | undefined;
  let hasNextPage = false;
  let pages = 0;
  let gotData = false;
  while (pages < maxPages) {
    const result = await request({ userId, after: after ?? null });
    pages += 1;
    errors.push(...(result.errors ?? []));
    const connection = result.data?.atlassianUserWorkQuery as WorkConnection | undefined;
    if (!connection) break;
    gotData = true;
    edges.push(...(connection.edges ?? []));
    hasNextPage = connection.pageInfo?.hasNextPage ?? false;
    after = connection.pageInfo?.endCursor;
    if (!hasNextPage || !after) break;
  }
  const data = gotData ? { atlassianUserWorkQuery: { edges, pageInfo: { hasNextPage } } } : null;
  return { data, errors, pages };
}

/** The messages of GraphQL errors, shortened for display. */
export function errorMessages(errors: Array<Record<string, unknown>> | undefined): string[] {
  return (errors ?? []).map((error) => String(error.message ?? JSON.stringify(error)).slice(0, 300));
}
