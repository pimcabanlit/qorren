// Phase 4, task 6: related Jira issues and Confluence pages for a disruption, through the Teamwork
// Graph API (Preview), read as the signed-in user, and Qorren's own stored links as the fallback.
//
// - Where the graph starts: the disruption's Jira issue and the issues of its follow-up actions, at
//   most START_ISSUES of them. Their numeric IDs come from Jira, read as the user, so an issue the user
//   can't see is never a starting point.
// - What it asks: one persisted Cypher query (RELATED_WORK_QUERY_TEXT), registered once for the app in
//   TWG Labs by a signed-in app contributor (docs/forge-setup.md, lesson 17); new apps can't send raw
//   Cypher, and no curated query returns the issues and pages linked to a work item. Until its key is
//   in RELATED_WORK_QUERY_KEY, the graph is not asked and the screen says so.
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
 * Jira work items the issue links to. `$id` is declared as a required ARI. TWG Labs refused a broader
 * query (several relationship types, either direction, linked pages) with a generic error on Nov 16,
 * so pages linked through the graph are a follow-up (docs/forge-setup.md).
 */
export const RELATED_WORK_QUERY_TEXT =
  'MATCH (item:JiraWorkItem {ari: $id})-[:jira_work_item_links_jira_work_item]->(item_1:JiraWorkItem) RETURN item_1';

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

/** Summaries and numeric IDs of the issues the user can see; the rest are left out. */
async function readIssues(atl: Atlassian, keys: string[]): Promise<Map<string, { id: string; summary: string }>> {
  const out = new Map<string, { id: string; summary: string }>();
  if (keys.length === 0) return out;
  const body = (await jiraCall(atl, route`/rest/api/3/issue/bulkfetch`, 'POST', { issueIdsOrKeys: keys, fields: ['summary'] })) as {
    issues?: Array<{ id?: unknown; key?: unknown; fields?: { summary?: unknown } }>;
  };
  for (const issue of body?.issues ?? []) {
    if (typeof issue.key === 'string' && typeof issue.id === 'string') out.set(issue.key, { id: issue.id, summary: typeof issue.fields?.summary === 'string' ? issue.fields.summary : '' });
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
  queryKey?: string | null;
  log?: (line: string) => void;
}

/** Related work for one disruption: Qorren's stored links, and the graph's when it can be read. */
export async function readRelatedWork(execute: Execute, atl: Atlassian, graph: GraphRequest, disruptionId: string, opts: RelatedOptions): Promise<RelatedWork> {
  const log = opts.log ?? (() => {});
  const queryKey = opts.queryKey === undefined ? RELATED_WORK_QUERY_KEY : opts.queryKey;
  const links = await storedLinks(execute, disruptionId);
  const keys = [...links.disruptionKeys, ...links.actionKeys];
  const pageItems: RelatedItem[] = links.pages.map((id) => ({ kind: 'PAGE', id, title: 'Decision record', href: pageHref(id), via: 'Qorren decision record' }));

  let issues = new Map<string, { id: string; summary: string }>();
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
  const storedOnly = (message: string): RelatedWork => ({ source: 'STORED', message, items: stored.slice(0, RELATED_SHOWN) });

  if (keys.length === 0) return storedOnly(MESSAGES.NO_ISSUE);
  if (!queryKey) return storedOnly(MESSAGES.NOT_SET_UP);
  const cloudId = typeof opts.cloudId === 'string' && CLOUD_ID.test(opts.cloudId) ? opts.cloudId : null;
  const starts = keys.filter((k) => issues.has(k)).slice(0, START_ISSUES);
  if (starts.length === 0) return storedOnly(MESSAGES.NO_ACCESS);
  if (!cloudId) return storedOnly(MESSAGES.UNAVAILABLE);

  const answers = await Promise.all(
    starts.map(async (key) => {
      try {
        const result = await graph(RELATED_WORK_GRAPHQL, { queryKey, queryParams: { id: issueAri(cloudId, issues.get(key)!.id) } });
        if (result.errors && result.errors.length > 0) log(`Teamwork Graph errors for ${key}: ${errorTypes(result.errors).join(', ')}`);
        return result.data ? parseRelated(result.data, `Teamwork Graph, linked to ${key}`) : null;
      } catch (error) {
        rethrowAuth(error);
        log(`Teamwork Graph call for ${key} failed: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    }),
  );
  if (answers.every((a) => a === null)) return storedOnly(MESSAGES.UNAVAILABLE);

  // Stored links first, then what only the graph knows, each item once.
  const seen = new Set(stored.map((i) => `${i.kind}:${i.id}`));
  const fromGraph: RelatedItem[] = [];
  for (const item of answers.flatMap((a) => a ?? [])) {
    const id = `${item.kind}:${item.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    fromGraph.push(item);
  }
  return {
    source: 'GRAPH',
    message: fromGraph.length === 0 ? 'Teamwork Graph has nothing else linked to these issues yet.' : null,
    items: [...stored, ...fromGraph].slice(0, RELATED_SHOWN),
  };
}
