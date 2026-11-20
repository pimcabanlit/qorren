// Phase 4, task 6: related Jira issues and Confluence pages for a disruption, through the Teamwork
// Graph API (Preview), read as the signed-in user, and Qorren's own stored links as the fallback.
//
// - Where the graph starts: the disruption's Jira issue and the issues of its follow-up actions, at
//   most START_ISSUES of them. Their numeric IDs come from Jira, read as the user, so an issue the user
//   can't see is never a starting point.
// - What it asks: persisted Cypher queries, each registered once for the app in TWG Labs by a signed-in
//   app contributor (docs/forge-setup.md, lesson 17); new apps can't send raw Cypher, and no curated
//   query covers these. Per starting issue: the work items it links to (RELATED_WORK_QUERY_TEXT), the
//   work items that link to it (LINKED_IN_QUERY_TEXT) and its assignee (ASSIGNEE_QUERY_TEXT). Per policy
//   page, the people who wrote or edited it (CONTRIBUTORS_QUERY_TEXT, lookUpContributors). TWG Labs runs
//   one relationship in one direction per query, and errors on content_entity_links_entity (Nov 20), so
//   each is its own query. A query whose key isn't set is not asked; without the first, the screen says so.
// - What comes back is filtered by the graph for the user, may repeat an item (one row per
//   relationship), and is untrusted text: shown as titles and links, never followed.
// - Every failure ends in a plain sentence and the stored links, never an error page. Forge's consent
//   error is rethrown so the platform can ask the user.

import api, { route } from '@forge/api';
import { inList, select, type Execute } from '../data/db';
import { jiraCall, rethrowAuth, type Atlassian } from '../atlassian/client';
import { pageHref } from '../planning/decisions';
import { optText, text, type Row } from '../planning/values';
import type { RelatedItem, RelatedWork } from '../shared/planning';

/**
 * The key TWG Labs gave the registered query ("qorren-related-work", registered by Pim on Nov 16 for
 * the qorren app). A query key belongs to the app, not to a site, so one key serves every installation.
 */
export const RELATED_WORK_QUERY_KEY: string | null = 'f6974a4f-2984-400d-9847-bbe0ab4b2bfa';

/**
 * The Cypher registered under RELATED_WORK_QUERY_KEY, kept here so the code says what it asks: the
 * Jira work items the issue links to. `$id` is declared as a required ARI, as in every query below.
 */
export const RELATED_WORK_QUERY_TEXT =
  'MATCH (item:JiraWorkItem {ari: $id})-[:jira_work_item_links_jira_work_item]->(item_1:JiraWorkItem) RETURN item_1';

/** "qorren-linked-in": the Jira work items that link to the issue, the other direction of the query above. */
export const LINKED_IN_QUERY_TEXT = 'MATCH (other:JiraWorkItem)-[:jira_work_item_links_jira_work_item]->(item:JiraWorkItem {ari: $id}) RETURN other';
/** "qorren-assignee": who the issue is assigned to. */
export const ASSIGNEE_QUERY_TEXT = 'MATCH (user:AtlassianUser)-[:atlassian_user_assigned_jira_work_item]->(item:JiraWorkItem {ari: $id}) RETURN user';
/** "qorren-policy-contributors": who wrote or edited a Confluence page. */
export const CONTRIBUTORS_QUERY_TEXT = 'MATCH (user:AtlassianUser)-[:atlassian_user_contributed_to_confluence_page]->(page:ConfluencePage {ari: $id}) RETURN user';

/** The keys TWG Labs gave the queries above (registered by Pim on Nov 20, for the qorren app); null leaves one out. */
export const QUERY_KEYS: { linkedIn: string | null; assignee: string | null; contributors: string | null } = {
  linkedIn: 'b63e4ab2-53df-46e9-9e55-33433540aac6',
  assignee: '4645913f-f32e-4b04-9191-2c6e59acf2b1',
  contributors: '99c160df-df63-41b1-b574-ce82e13e4545',
};

/** How the persisted query is called. Only Jira work items and Confluence pages are selected (the read:graph scopes). */
export const RELATED_WORK_GRAPHQL = `query qorren_relatedWork($queryKey: String!, $queryParams: CypherRequestParams) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25) {
    edges {
      node {
        columns {
          key
          value {
            __typename
            ... on CypherQueryResultNode {
              id
              data {
                __typename
                ... on JiraWorkItem { key summary }
                ... on ConfluencePage { title webUrl }
              }
            }
          }
        }
      }
    }
  }
}`;

/** How the people queries are called: only the account ID and display name are selected (read:graph:user:atlassian). */
export const PEOPLE_GRAPHQL = `query qorren_people($queryKey: String!, $queryParams: CypherRequestParams) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 10) {
    edges {
      node {
        columns {
          key
          value {
            __typename
            ... on CypherQueryResultNode {
              id
              data {
                __typename
                ... on AtlassianUser { accountId name }
              }
            }
          }
        }
      }
    }
  }
}`;

/** Starting issues asked about, in parallel (each graph call took about 2.5 s on the demo site). */
export const START_ISSUES = 4;
/** Items shown, stored links first. */
export const RELATED_SHOWN = 20;

export type GraphResult = { data?: Record<string, unknown> | null; errors?: Array<Record<string, unknown>> };
export type GraphRequest = (query: string, variables: Record<string, unknown>) => Promise<GraphResult>;

/** The Forge client: Teamwork Graph calls always run as the user. */
export const asUserGraph: GraphRequest = async (query, variables) => {
  const response = await api.asUser().requestTeamworkGraph(query, variables);
  if (!response.ok) throw new Error(`Teamwork Graph answered ${response.status}`);
  return (await response.json()) as GraphResult;
};

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,30}-[1-9]\d{0,9}$/;
const CLOUD_ID = /^[0-9a-f-]{36}$/i;
const PAGE_ARI = /^ari:cloud:confluence:[^:]*:page\/(\d+)$/;
const ISSUE_ARI = /^ari:cloud:jira:[^:]*:issue\/(\d+)$/;

export const issueAri = (cloudId: string, issueId: string) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;
export const pageAri = (cloudId: string, pageId: string) => `ari:cloud:confluence:${cloudId}:page/${pageId}`;

/** A site-relative link to an issue. */
export const issueHref = (key: string) => `/browse/${encodeURIComponent(key)}`;

/** The disruption's issue and its action issues, as Qorren stored them: disruption issue first. */
export async function storedLinks(execute: Execute, disruptionId: string): Promise<{ disruptionKeys: string[]; actionKeys: string[]; pages: string[] }> {
  const [d] = await select<Row>(execute, 'SELECT jira_issue_key FROM operational_disruption WHERE disruption_id = ?', [disruptionId]);
  const mapped = await select<Row>(
    execute,
    "SELECT external_id FROM system_integration_mapping WHERE entity_type = 'DISRUPTION' AND target_system = 'JIRA' AND source_system = 'JIRA' AND internal_id = ? ORDER BY created_at, mapping_id LIMIT 5",
    [disruptionId],
  );
  const decisions = await select<Row>(
    execute,
    'SELECT d.decision_id FROM decision_record d JOIN schedule_scenario s ON s.scenario_id = d.scenario_id WHERE s.trigger_reference_id = ? ORDER BY d.decided_at DESC, d.decision_id LIMIT 10',
    [disruptionId],
  );
  const ids = decisions.map((r) => text(r.decision_id));
  const actions = ids.length
    ? await select<Row>(
        execute,
        `SELECT jira_issue_key FROM action_record WHERE decision_id IN (${inList(ids.length)}) AND jira_issue_key IS NOT NULL ORDER BY created_at, action_id LIMIT 20`,
        ids,
      )
    : [];
  const pages = ids.length
    ? await select<Row>(
        execute,
        "SELECT external_id FROM system_integration_mapping WHERE entity_type = 'DECISION' AND target_system = 'CONFLUENCE' AND source_system = 'CONFLUENCE' " +
          `AND internal_id IN (${inList(ids.length)}) ORDER BY created_at DESC, mapping_id LIMIT 5`,
        ids,
      )
    : [];
  const keys = (rows: Array<string | null>) => [...new Set(rows.filter((k): k is string => k !== null && ISSUE_KEY.test(k)))];
  const disruptionKeys = keys([optText(d?.jira_issue_key), ...mapped.map((m) => optText(m.external_id))]);
  return {
    disruptionKeys,
    actionKeys: keys(actions.map((a) => optText(a.jira_issue_key))).filter((k) => !disruptionKeys.includes(k)),
    pages: [...new Set(pages.map((p) => text(p.external_id)))],
  };
}

/** A Jira issue as the user sees it: its numeric ID, summary and assignee. */
export interface IssueInfo {
  id: string;
  summary: string;
  /** From the issue's assignee field, which `read:jira-work` already covers. */
  assignee: { accountId: string; displayName: string } | null;
}

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

/** Summaries, numeric IDs and assignees of the issues the user can see; the rest are left out. */
async function readIssues(atl: Atlassian, keys: string[]): Promise<Map<string, IssueInfo>> {
  const out = new Map<string, IssueInfo>();
  if (keys.length === 0) return out;
  const body = (await jiraCall(atl, route`/rest/api/3/issue/bulkfetch`, 'POST', { issueIdsOrKeys: keys, fields: ['summary', 'assignee'] })) as {
    issues?: Array<{ id?: unknown; key?: unknown; fields?: { summary?: unknown; assignee?: { accountId?: unknown; displayName?: unknown } | null } }>;
  };
  for (const issue of body?.issues ?? []) {
    if (typeof issue.key !== 'string' || typeof issue.id !== 'string') continue;
    const a = issue.fields?.assignee;
    const assignee =
      a && typeof a.accountId === 'string' && ACCOUNT_ID.test(a.accountId) && typeof a.displayName === 'string' && a.displayName.trim() !== ''
        ? { accountId: a.accountId, displayName: a.displayName.trim().slice(0, 100) }
        : null;
    out.set(issue.key, { id: issue.id, summary: typeof issue.fields?.summary === 'string' ? issue.fields.summary : '', assignee });
  }
  return out;
}

interface GraphNode {
  __typename?: string;
  id?: string;
  data?: { __typename?: string; key?: string | null; summary?: string | null; title?: string | null; webUrl?: string | null } | null;
}

/** The Jira work items and Confluence pages in one customQuery answer, as related items. */
export function parseRelated(data: Record<string, unknown> | null | undefined, via: string): RelatedItem[] {
  const edges = (data?.customQuery as { edges?: Array<{ node?: { columns?: Array<{ value?: GraphNode | null } | null> } | null } | null> } | null | undefined)?.edges ?? [];
  const out: RelatedItem[] = [];
  for (const edge of edges) {
    for (const column of edge?.node?.columns ?? []) {
      const node = column?.value;
      if (!node || node.__typename !== 'CypherQueryResultNode' || typeof node.id !== 'string') continue;
      const d = node.data;
      if (d?.__typename === 'JiraWorkItem') {
        const key = typeof d.key === 'string' && ISSUE_KEY.test(d.key) ? d.key : null;
        const id = key ?? ISSUE_ARI.exec(node.id)?.[1];
        if (!id) continue;
        out.push({ kind: 'ISSUE', id, title: typeof d.summary === 'string' ? d.summary.slice(0, 255) : null, href: key ? issueHref(key) : null, via });
      } else if (d?.__typename === 'ConfluencePage') {
        const id = PAGE_ARI.exec(node.id)?.[1];
        if (!id) continue;
        const web = typeof d.webUrl === 'string' && /^https:\/\//.test(d.webUrl) ? d.webUrl : null;
        out.push({ kind: 'PAGE', id, title: typeof d.title === 'string' ? d.title.slice(0, 255) : null, href: web ?? pageHref(id), via });
      }
    }
  }
  return out;
}

/** A person the graph returned: an Atlassian account and its display name. */
export interface GraphPerson {
  accountId: string;
  name: string;
}

const USER_ARI = /^ari:cloud:identity::user\/([A-Za-z0-9:_-]{1,128})$/;
/** People in a customQuery answer, each once, in the graph's order; anything that isn't a named account is left out. */
export function parsePeople(data: Record<string, unknown> | null | undefined): GraphPerson[] {
  const edges = (data?.customQuery as { edges?: Array<{ node?: { columns?: Array<{ value?: PersonNode | null } | null> } | null } | null> } | null | undefined)?.edges ?? [];
  const out: GraphPerson[] = [];
  for (const edge of edges) {
    for (const column of edge?.node?.columns ?? []) {
      const node = column?.value;
      if (!node || node.__typename !== 'CypherQueryResultNode' || node.data?.__typename !== 'AtlassianUser') continue;
      const fromData = typeof node.data.accountId === 'string' && ACCOUNT_ID.test(node.data.accountId) ? node.data.accountId : null;
      const accountId = fromData ?? (typeof node.id === 'string' ? USER_ARI.exec(node.id)?.[1] : undefined);
      const name = typeof node.data.name === 'string' ? node.data.name.trim().slice(0, 100) : '';
      if (!accountId || !name || out.some((p) => p.accountId === accountId)) continue;
      out.push({ accountId, name });
    }
  }
  return out;
}

interface PersonNode {
  __typename?: string;
  id?: string;
  data?: { __typename?: string; accountId?: string | null; name?: string | null } | null;
}

/** The graph's error types (such as QUERY_NOT_FOUND or FEATURE_UNAVAILABLE), for the log only. */
function errorTypes(errors: Array<Record<string, unknown>> | undefined): string[] {
  return (errors ?? []).map((e) => {
    const ext = e.extensions as { errorType?: unknown; classification?: unknown; code?: unknown } | undefined;
    return String(ext?.errorType ?? ext?.code ?? ext?.classification ?? e.message ?? 'ERROR').slice(0, 100);
  });
}

const MESSAGES = {
  NO_ISSUE: 'This disruption has no Jira issue yet, so there is nothing to look up in Teamwork Graph. Confirming its actions creates one.',
  NOT_SET_UP: "Teamwork Graph isn't set up for Qorren yet, so these are only the links Qorren keeps itself.",
  UNAVAILABLE: "Teamwork Graph couldn't be read just now, so these are only the links Qorren keeps itself.",
  NO_ACCESS: "You can't see this disruption's Jira issues, so Teamwork Graph wasn't asked.",
};

export interface RelatedOptions {
  /** The site's cloud ID, from the Forge context. */
  cloudId: unknown;
  /** The key of the outward links query; RELATED_WORK_QUERY_KEY when left out. */
  queryKey?: string | null;
  /** The other queries' keys, over QUERY_KEYS: null leaves a query out. */
  keys?: Partial<typeof QUERY_KEYS>;
  log?: (line: string) => void;
}

/** Why the graph wasn't asked or didn't answer; null when it answered. */
export type GraphGap = keyof typeof MESSAGES | null;

/** Everything one look-up found: the list and the diagram are both made from it. */
export interface RelatedLookup {
  links: StoredLinks;
  /** The disruption's and its actions' issues the user can see. */
  issues: Map<string, IssueInfo>;
  /** Qorren's own links as list items: disruption issue, action issues, decision record pages. */
  stored: RelatedItem[];
  gap: GraphGap;
  /**
   * Each link the graph returned, from the issue it was asked about, including links Qorren also keeps.
   * `inward`: the item links to that issue, rather than the issue to the item.
   */
  graphLinks: Array<{ from: string; item: RelatedItem; inward?: boolean }>;
  /** Who the graph says each asked-about issue is assigned to, by issue key; only issues it answered for. */
  graphAssignees: Map<string, GraphPerson[]>;
}

export type StoredLinks = Awaited<ReturnType<typeof storedLinks>>;

/** Qorren's stored links for one disruption, and what Teamwork Graph links to them when it can be read. */
export async function lookUpRelated(execute: Execute, atl: Atlassian, graph: GraphRequest, disruptionId: string, opts: RelatedOptions): Promise<RelatedLookup> {
  const log = opts.log ?? (() => {});
  const queryKey = opts.queryKey === undefined ? RELATED_WORK_QUERY_KEY : opts.queryKey;
  const links = await storedLinks(execute, disruptionId);
  const keys = [...links.disruptionKeys, ...links.actionKeys];
  const pageItems: RelatedItem[] = links.pages.map((id) => ({ kind: 'PAGE', id, title: 'Decision record', href: pageHref(id), via: 'Qorren decision record' }));

  let issues = new Map<string, IssueInfo>();
  try {
    issues = await readIssues(atl, keys);
  } catch (error) {
    rethrowAuth(error);
    log(`Could not read the disruption's Jira issues: ${error instanceof Error ? error.message : String(error)}`);
  }
  const stored: RelatedItem[] = [
    ...keys.map((key): RelatedItem => ({
      kind: 'ISSUE',
      id: key,
      title: issues.get(key)?.summary ?? null,
      href: issueHref(key),
      via: links.disruptionKeys.includes(key) ? 'Qorren disruption issue' : 'Qorren action issue',
    })),
    ...pageItems,
  ];
  const result = (gap: GraphGap, graphLinks: RelatedLookup['graphLinks'] = [], graphAssignees: RelatedLookup['graphAssignees'] = new Map()): RelatedLookup => ({
    links,
    issues,
    stored,
    gap,
    graphLinks,
    graphAssignees,
  });

  if (keys.length === 0) return result('NO_ISSUE');
  if (!queryKey) return result('NOT_SET_UP');
  const cloudId = typeof opts.cloudId === 'string' && CLOUD_ID.test(opts.cloudId) ? opts.cloudId : null;
  const starts = keys.filter((k) => issues.has(k)).slice(0, START_ISSUES);
  if (starts.length === 0) return result('NO_ACCESS');
  if (!cloudId) return result('UNAVAILABLE');

  const graphKeys = { ...QUERY_KEYS, ...opts.keys };
  // One call per query and starting issue, all at once; a failed call is logged and left out.
  const ask = async <T>(graphql: string, key: string, id: string, what: string, parse: (data: Record<string, unknown>) => T): Promise<T | null> => {
    try {
      const answer = await graph(graphql, { queryKey: key, queryParams: { id } });
      if (answer.errors && answer.errors.length > 0) log(`Teamwork Graph errors for ${what}: ${errorTypes(answer.errors).join(', ')}`);
      return answer.data ? parse(answer.data) : null;
    } catch (error) {
      rethrowAuth(error);
      log(`Teamwork Graph call for ${what} failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };
  const answers = await Promise.all(
    starts.map(async (key) => {
      const ari = issueAri(cloudId, issues.get(key)!.id);
      const [out, inward, assignees] = await Promise.all([
        ask(RELATED_WORK_GRAPHQL, queryKey, ari, key, (data) => parseRelated(data, `Teamwork Graph, linked to ${key}`).map((item) => ({ from: key, item }))),
        graphKeys.linkedIn
          ? ask(RELATED_WORK_GRAPHQL, graphKeys.linkedIn, ari, `${key} (links to it)`, (data) =>
              parseRelated(data, `Teamwork Graph, links to ${key}`).map((item) => ({ from: key, item, inward: true })),
            )
          : Promise.resolve(null),
        graphKeys.assignee ? ask(PEOPLE_GRAPHQL, graphKeys.assignee, ari, `${key} (assignee)`, parsePeople) : Promise.resolve(null),
      ]);
      return { key, out, inward, assignees };
    }),
  );
  if (answers.every((a) => a.out === null && a.inward === null && a.assignees === null)) return result('UNAVAILABLE');
  const graphAssignees = new Map(answers.filter((a) => a.assignees !== null).map((a) => [a.key, a.assignees!]));
  return result(
    null,
    answers.flatMap((a) => [...(a.out ?? []), ...(a.inward ?? [])]),
    graphAssignees,
  );
}

/**
 * Who wrote or edited each Confluence page, through the graph as the user, by page ID. Pages the graph
 * didn't answer for are left out; an empty map when the query isn't registered or the site is unknown.
 */
export async function lookUpContributors(graph: GraphRequest, pageIds: string[], opts: RelatedOptions): Promise<Map<string, GraphPerson[]>> {
  const log = opts.log ?? (() => {});
  const key = { ...QUERY_KEYS, ...opts.keys }.contributors;
  const cloudId = typeof opts.cloudId === 'string' && CLOUD_ID.test(opts.cloudId) ? opts.cloudId : null;
  const ids = [...new Set(pageIds.filter((id) => /^\d{1,20}$/.test(id)))].slice(0, START_ISSUES);
  const out = new Map<string, GraphPerson[]>();
  if (!key || !cloudId || ids.length === 0) return out;
  await Promise.all(
    ids.map(async (id) => {
      try {
        const answer = await graph(PEOPLE_GRAPHQL, { queryKey: key, queryParams: { id: pageAri(cloudId, id) } });
        if (answer.errors && answer.errors.length > 0) log(`Teamwork Graph errors for page ${id}: ${errorTypes(answer.errors).join(', ')}`);
        if (answer.data) out.set(id, parsePeople(answer.data));
      } catch (error) {
        rethrowAuth(error);
        log(`Teamwork Graph call for page ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
  );
  return out;
}

/** Related work for one disruption, as a list: Qorren's stored links, and the graph's when it can be read. */
export async function readRelatedWork(execute: Execute, atl: Atlassian, graph: GraphRequest, disruptionId: string, opts: RelatedOptions): Promise<RelatedWork> {
  return relatedList(await lookUpRelated(execute, atl, graph, disruptionId, opts));
}

/** The list from one look-up: stored links first, then what only the graph knows, each item once. */
export function relatedList(found: RelatedLookup): RelatedWork {
  if (found.gap) return { source: 'STORED', message: MESSAGES[found.gap], items: found.stored.slice(0, RELATED_SHOWN) };
  const seen = new Set(found.stored.map((i) => `${i.kind}:${i.id}`));
  const fromGraph: RelatedItem[] = [];
  for (const { item } of found.graphLinks) {
    const id = `${item.kind}:${item.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    fromGraph.push(item);
  }
  return {
    source: 'GRAPH',
    message: fromGraph.length === 0 ? 'Teamwork Graph has nothing else linked to these issues yet.' : null,
    items: [...found.stored, ...fromGraph].slice(0, RELATED_SHOWN),
  };
}
