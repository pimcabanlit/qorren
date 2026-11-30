// Phase 4, task 4: Confluence, when it is connected (the app is also installed in Confluence on this
// site). Everything here is optional: without Confluence the screens hide these options.
//
// - The Qorren space: an existing space the admin picks. Qorren doesn't create spaces.
// - Policy pages: a page (safety stock policy, changeover matrix, breakdown procedure) linked to the
//   rows it documents, as the page ID and version in core_item, core_changeover_rule and
//   core_work_center. Qorren never reads a number out of a page: the values stay in SQL, and the link
//   says which page they came from. A re-import keeps the links (src/data/transform.ts). A breakdown
//   procedure holds no values at all: it is what the plant does when a machine of that work center
//   stops, cited by the decision record, quoted by the agent and shown in Related work.
// - Decision record pages: after the planner confirms, an approved decision is written as a page in
//   the space, with its figures read from SQL and the references behind them. The title is unique per
//   decision, so writing again finds the page instead of making a second one. Its ID and version go in
//   system_integration_mapping.

import { route } from '@forge/api';
import { CONFLUENCE_SCOPES, confluenceCall, confluenceInstalled, failureText, hasScopes, rethrowAuth, type Atlassian } from '../atlassian/client';
import type { SettingsStore } from '../atlassian/settings';
import { inList, insertRows, select, type Execute } from '../data/db';
import { newId } from '../data/ids';
import { readDecisionContext } from '../planning/actions';
import { pageHref, readDecisions } from '../planning/decisions';
import { getDisruption } from '../planning/read';
import { readKpis } from '../planning/scenarios';
import { nowText, parseId, text, timeText, type Row } from '../planning/values';
import { DISRUPTION_TYPE_LABELS } from '../shared/planning';
import { formatKpi, formatPlantTime, kpiLabel } from '../shared/format';
import {
  ACTION_TYPE_LABELS,
  POLICY_KINDS,
  type ActionResult,
  type ConfluencePageList,
  type ConfluenceSetupStatus,
  type ConfluenceSpaceList,
  type LinkPolicyRequest,
  type PolicyTargets,
} from '../shared/integrations';

const PAGE_ID = /^\d{1,20}$/;

/** How a breakdown procedure's link is named, here, in the agent's excerpts and in the decision record. */
export const breakdownLabel = (workCenterCode: string) => `Breakdown procedure of ${workCenterCode}`;
const KPI_ORDER = ['LATE_ORDERS', 'TOTAL_LATENESS', 'SAFETY_BREACH_QTY', 'OPS_MOVED', 'START_SHIFT_MINUTES', 'ON_TIME_RATE', 'UTILIZATION', 'CHANGEOVER_TIME'];

interface PageInfo {
  id: string;
  title: string;
  spaceId: string;
  version: number | null;
}

function pageInfo(p: { id?: unknown; title?: unknown; spaceId?: unknown; version?: { number?: unknown } }): PageInfo {
  return { id: String(p.id), title: String(p.title ?? ''), spaceId: String(p.spaceId ?? ''), version: typeof p.version?.number === 'number' ? p.version.number : null };
}

/** Confluence is usable: installed on this site and this version's scopes granted. */
export const confluenceReady = () => confluenceInstalled() && hasScopes(CONFLUENCE_SCOPES);

export async function confluenceStatus(execute: Execute, atl: Atlassian, store: SettingsStore): Promise<ConfluenceSetupStatus> {
  const connected = confluenceInstalled();
  const scopesGranted = hasScopes(CONFLUENCE_SCOPES);
  const space = await store.readConfluence();
  const policies: ConfluenceSetupStatus['policies'] = [];
  if (connected) {
    const safety = await select<Row>(
      execute,
      'SELECT safety_stock_page_id AS page_id, MAX(safety_stock_page_version) AS version, COUNT(*) AS n FROM core_item WHERE safety_stock_page_id IS NOT NULL ' +
        'GROUP BY safety_stock_page_id ORDER BY safety_stock_page_id LIMIT 50',
    );
    const changeover = await select<Row>(
      execute,
      'SELECT r.policy_page_id AS page_id, MAX(r.policy_page_version) AS version, COUNT(*) AS n, w.work_center_code FROM core_changeover_rule r ' +
        'JOIN core_work_center w ON w.work_center_id = r.work_center_id WHERE r.policy_page_id IS NOT NULL ' +
        'GROUP BY r.policy_page_id, w.work_center_code ORDER BY w.work_center_code, r.policy_page_id LIMIT 50',
    );
    const breakdown = await select<Row>(
      execute,
      'SELECT breakdown_page_id AS page_id, breakdown_page_version AS version, work_center_code FROM core_work_center WHERE breakdown_page_id IS NOT NULL ' +
        'ORDER BY work_center_code LIMIT 50',
    );
    const ids = [...new Set([...safety, ...changeover, ...breakdown].map((r) => text(r.page_id)))].filter((id) => PAGE_ID.test(id));
    const titles = new Map<string, string>();
    if (ids.length > 0 && scopesGranted) {
      try {
        const body = (await confluenceCall(atl, route`/wiki/api/v2/pages?${new URLSearchParams({ id: ids.join(','), limit: '100' })}`)) as { results?: Array<{ id: unknown; title: unknown }> };
        for (const p of body.results ?? []) titles.set(String(p.id), String(p.title));
      } catch (error) {
        rethrowAuth(error);
      }
    }
    const version = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    for (const r of safety) {
      policies.push({ kind: 'SAFETY_STOCK', pageId: text(r.page_id), title: titles.get(text(r.page_id)) ?? null, version: version(r.version), rows: Number(r.n), target: `Safety stock of ${Number(r.n)} item${Number(r.n) === 1 ? '' : 's'}` });
    }
    for (const r of changeover) {
      policies.push({ kind: 'CHANGEOVER', pageId: text(r.page_id), title: titles.get(text(r.page_id)) ?? null, version: version(r.version), rows: Number(r.n), target: `Changeover rules of ${text(r.work_center_code)}` });
    }
    for (const r of breakdown) {
      policies.push({ kind: 'BREAKDOWN', pageId: text(r.page_id), title: titles.get(text(r.page_id)) ?? null, version: version(r.version), rows: 1, target: breakdownLabel(text(r.work_center_code)) });
    }
  }
  return { connected, scopesGranted, space: space ? { id: space.spaceId, key: space.spaceKey, name: space.spaceName } : null, policies };
}

export async function listSpaces(atl: Atlassian): Promise<ConfluenceSpaceList> {
  const query = new URLSearchParams({ limit: '100', status: 'current', sort: 'name' });
  const body = (await confluenceCall(atl, route`/wiki/api/v2/spaces?${query}`)) as { results?: Array<{ id: unknown; key: unknown; name: unknown }>; _links?: { next?: string } };
  return { spaces: (body.results ?? []).map((s) => ({ id: String(s.id), key: String(s.key), name: String(s.name) })), truncated: Boolean(body._links?.next) };
}

export async function setSpace(atl: Atlassian, store: SettingsStore, input: unknown, accountId: string | null, now: Date): Promise<ActionResult> {
  if (!accountId) return { ok: false, message: 'Qorren could not tell who you are. Reload the page and try again.' };
  const spaceId = (input as { spaceId?: unknown } | null)?.spaceId;
  if (typeof spaceId !== 'string' || !PAGE_ID.test(spaceId)) return { ok: false, message: 'Choose a space.' };
  let space: { id: unknown; key: unknown; name: unknown };
  try {
    space = (await confluenceCall(atl, route`/wiki/api/v2/spaces/${spaceId}`)) as typeof space;
  } catch (error) {
    rethrowAuth(error);
    return { ok: false, message: failureText('read that space', error) };
  }
  await store.saveConfluence({ spaceId: String(space.id), spaceKey: String(space.key), spaceName: String(space.name), savedBy: accountId, savedAt: now.toISOString() });
  return { ok: true, message: `Qorren will write decision records to ${String(space.name)}.` };
}

export async function listPages(atl: Atlassian, store: SettingsStore): Promise<ConfluencePageList> {
  const space = await store.readConfluence();
  if (!space) return { pages: [], truncated: false };
  const query = new URLSearchParams({ limit: '100', sort: 'title', status: 'current' });
  const body = (await confluenceCall(atl, route`/wiki/api/v2/spaces/${space.spaceId}/pages?${query}`)) as { results?: Array<{ id: unknown; title: unknown }>; _links?: { next?: string } };
  return { pages: (body.results ?? []).map((p) => ({ id: String(p.id), title: String(p.title) })), truncated: Boolean(body._links?.next) };
}

export async function policyTargets(execute: Execute): Promise<PolicyTargets> {
  const items = await select<Row>(execute, 'SELECT item_id, item_code, item_name, safety_stock_qty FROM core_item WHERE safety_stock_qty > 0 ORDER BY item_code LIMIT 200');
  const centers = await select<Row>(
    execute,
    'SELECT w.work_center_id, w.work_center_code, w.work_center_name, COUNT(r.changeover_rule_id) AS n FROM core_work_center w ' +
      'LEFT JOIN core_changeover_rule r ON r.work_center_id = w.work_center_id GROUP BY w.work_center_id, w.work_center_code, w.work_center_name ORDER BY w.work_center_code LIMIT 200',
  );
  return {
    items: items.map((r) => ({ id: text(r.item_id), code: text(r.item_code), name: text(r.item_name), safetyStock: text(r.safety_stock_qty).replace(/\.?0+$/, '') })),
    workCenters: centers.map((r) => ({ id: text(r.work_center_id), code: text(r.work_center_code), name: text(r.work_center_name), rules: Number(r.n) })),
  };
}

async function readPage(atl: Atlassian, pageId: string): Promise<PageInfo | null> {
  try {
    return pageInfo((await confluenceCall(atl, route`/wiki/api/v2/pages/${pageId}`)) as Parameters<typeof pageInfo>[0]);
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

/** Links a page of the Qorren space to the rows it documents, with the version it was read at. */
export async function linkPolicyPage(execute: Execute, atl: Atlassian, store: SettingsStore, input: unknown): Promise<ActionResult> {
  const r = (typeof input === 'object' && input !== null ? input : {}) as Partial<Record<keyof LinkPolicyRequest, unknown>>;
  const kind = POLICY_KINDS.find((k) => k === r.kind);
  const pageId = typeof r.pageId === 'string' && PAGE_ID.test(r.pageId) ? r.pageId : undefined;
  const targets = Array.isArray(r.targetIds) ? r.targetIds.map(parseId) : [];
  if (!kind || !pageId) return { ok: false, message: 'Choose a page and what it documents.' };
  if (targets.some((t) => t === undefined) || targets.length > 200) return { ok: false, message: 'Choose the rows again.' };
  const space = await store.readConfluence();
  if (!space) return { ok: false, message: 'Choose the Qorren space first.' };
  let page: PageInfo | null;
  try {
    page = await readPage(atl, pageId);
  } catch (error) {
    rethrowAuth(error);
    return { ok: false, message: failureText('read that page', error) };
  }
  if (!page || page.spaceId !== space.spaceId) return { ok: false, message: `Choose a page in ${space.spaceName}.` };
  const ids = targets as string[];

  if (kind === 'SAFETY_STOCK') {
    const where = ids.length > 0 ? `item_id IN (${inList(ids.length)})` : 'safety_stock_qty > 0';
    const found = await select<Row>(execute, `SELECT COUNT(*) AS n FROM core_item WHERE ${where}`, ids);
    const n = Number(found[0]?.n ?? 0);
    if (n === 0 || (ids.length > 0 && n !== ids.length)) return { ok: false, message: 'Choose items of this site.' };
    await execute(`UPDATE core_item SET safety_stock_page_id = ?, safety_stock_page_version = ? WHERE ${where}`, [page.id, page.version, ...ids]);
    return { ok: true, message: `Linked "${page.title}" to the safety stock of ${n} item${n === 1 ? '' : 's'}.` };
  }
  if (ids.length !== 1) return { ok: false, message: 'Choose one work center.' };
  if (kind === 'BREAKDOWN') {
    const [center] = await select<Row>(execute, 'SELECT work_center_code FROM core_work_center WHERE work_center_id = ?', ids);
    if (!center) return { ok: false, message: 'Choose a work center of this site.' };
    await execute('UPDATE core_work_center SET breakdown_page_id = ?, breakdown_page_version = ? WHERE work_center_id = ?', [page.id, page.version, ids[0]]);
    return { ok: true, message: `Linked "${page.title}" as the breakdown procedure of ${text(center.work_center_code)}.` };
  }
  const [rules] = await select<Row>(execute, 'SELECT COUNT(*) AS n FROM core_changeover_rule WHERE work_center_id = ?', ids);
  const n = Number(rules?.n ?? 0);
  if (n === 0) return { ok: false, message: 'That work center has no changeover rules.' };
  await execute('UPDATE core_changeover_rule SET policy_page_id = ?, policy_page_version = ? WHERE work_center_id = ?', [page.id, page.version, ids[0]]);
  return { ok: true, message: `Linked "${page.title}" to ${n} changeover rule${n === 1 ? '' : 's'}.` };
}

export async function unlinkPolicyPage(execute: Execute, input: unknown): Promise<ActionResult> {
  const r = (typeof input === 'object' && input !== null ? input : {}) as { pageId?: unknown; kind?: unknown };
  const pageId = typeof r.pageId === 'string' && PAGE_ID.test(r.pageId) ? r.pageId : undefined;
  if (!pageId || !POLICY_KINDS.some((k) => k === r.kind)) return { ok: false, message: 'Choose a linked page.' };
  if (r.kind === 'SAFETY_STOCK') await execute('UPDATE core_item SET safety_stock_page_id = NULL, safety_stock_page_version = NULL WHERE safety_stock_page_id = ?', [pageId]);
  else if (r.kind === 'BREAKDOWN') await execute('UPDATE core_work_center SET breakdown_page_id = NULL, breakdown_page_version = NULL WHERE breakdown_page_id = ?', [pageId]);
  else await execute('UPDATE core_changeover_rule SET policy_page_id = NULL, policy_page_version = NULL WHERE policy_page_id = ?', [pageId]);
  return { ok: true, message: 'The link was removed. The page itself was not changed.' };
}

/* --- Decision record pages ------------------------------------------------------------------------ */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const p = (s: string) => `<p>${esc(s)}</p>`;
const table = (head: string[], rows: string[][]) =>
  `<table><tbody><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const user = (accountId: string) => `<ac:link><ri:user ri:account-id="${esc(accountId)}" /></ac:link>`;
const jiraLink = (key: string) => `<a href="/browse/${esc(key)}">${esc(key)}</a>`;
const pageLink = (id: string, label: string) => `<a href="${esc(pageHref(id))}">${esc(label)}</a>`;

const MAPPING_COLUMNS = ['mapping_id', 'entity_type', 'internal_id', 'target_system', 'source_system', 'external_id', 'external_version', 'created_at'];

export type DecisionPageResult = ActionResult & { page?: { id: string; href: string } };

/** The page's title: unique per decision, so writing again finds the page instead of adding one. */
export function decisionPageTitle(disruptionTitle: string, decidedAt: string, decisionId: string): string {
  const suffix = ` (${decisionId.slice(0, 8)})`;
  return `Qorren decision ${decidedAt.slice(0, 10)} · ${disruptionTitle}`.slice(0, 255 - suffix.length) + suffix;
}

/** `connected`: confluenceReady() in the resolver; a test passes true with a fake Confluence. */
export async function writeDecisionPage(
  execute: Execute,
  atl: Atlassian,
  store: SettingsStore,
  input: unknown,
  accountId: string | null,
  now: Date,
  connected: boolean,
): Promise<DecisionPageResult> {
  const refuse = (message: string): DecisionPageResult => ({ ok: false, message });
  if (!accountId) return refuse('Qorren could not tell who you are. Reload the page and try again.');
  if (!connected) return refuse('Confluence is not connected to this site.');
  const space = await store.readConfluence();
  if (!space) return refuse('No Qorren space is chosen yet. A Jira admin chooses one in Jira settings > Apps > Qorren admin.');
  const ctx = await readDecisionContext(execute, (input as { decisionId?: unknown } | null)?.decisionId);
  if (!ctx) return refuse('That decision was not found. Reload the page.');
  if (ctx.status !== 'APPROVED' && ctx.status !== 'MODIFIED') return refuse('Only an approved decision is written as a page.');

  const [existing] = await select<Row>(
    execute,
    "SELECT external_id FROM system_integration_mapping WHERE entity_type = 'DECISION' AND target_system = 'CONFLUENCE' AND source_system = 'CONFLUENCE' AND internal_id = ? ORDER BY created_at, mapping_id LIMIT 1",
    [ctx.decisionId],
  );
  if (existing) return { ok: true, message: 'The decision record page already exists.', page: { id: text(existing.external_id), href: pageHref(text(existing.external_id)) } };

  const detail = await getDisruption(execute, ctx.disruptionId, now);
  const decision = (await readDecisions(execute, ctx.disruptionId, ctx.timezone)).find((d) => d.decisionId === ctx.decisionId);
  if (!detail || !decision || !detail.scenarios.some((s) => s.scenarioId === ctx.scenarioId)) {
    return refuse('This decision belongs to an earlier set of options, so its figures are no longer on screen to write.');
  }
  const title = decisionPageTitle(ctx.disruptionTitle, decision.decidedAt, ctx.decisionId);
  const body = await decisionPageBody(execute, ctx.scenarioId, detail, decision);

  try {
    const query = new URLSearchParams({ 'space-id': space.spaceId, title, status: 'current', limit: '1' });
    const found = (await confluenceCall(atl, route`/wiki/api/v2/pages?${query}`)) as { results?: Array<Parameters<typeof pageInfo>[0]> };
    const page = found.results?.[0]
      ? pageInfo(found.results[0])
      : pageInfo(
          (await confluenceCall(atl, route`/wiki/api/v2/pages`, 'POST', { spaceId: space.spaceId, status: 'current', title, body: { representation: 'storage', value: body } })) as Parameters<
            typeof pageInfo
          >[0],
        );
    await insertRows(execute, 'system_integration_mapping', MAPPING_COLUMNS, [[newId(), 'DECISION', ctx.decisionId, 'CONFLUENCE', 'CONFLUENCE', page.id, page.version, nowText(now)]], [
      'internal_id',
      'external_version',
    ]);
    return { ok: true, message: `Wrote the decision record "${title}" in ${space.spaceName}.`, page: { id: page.id, href: pageHref(page.id) } };
  } catch (error) {
    rethrowAuth(error);
    console.error(`[qorren-confluence] Writing the decision page failed: ${error instanceof Error ? error.message : String(error)}`);
    return refuse(failureText('write the decision record page', error));
  }
}

/** Storage-format XHTML. Every value is escaped; every figure comes from SQL. */
async function decisionPageBody(
  execute: Execute,
  scenarioId: string,
  detail: NonNullable<Awaited<ReturnType<typeof getDisruption>>>,
  decision: NonNullable<Awaited<ReturnType<typeof readDecisions>>>[number],
): Promise<string> {
  const zone = detail.timezone;
  const at = (utc: string) => formatPlantTime(utc, zone);
  const chosen = detail.scenarios.find((s) => s.scenarioId === scenarioId)!;
  const statusWords = decision.status === 'APPROVED' ? 'Approved the recommended option' : 'Approved an option other than the recommended one';

  const kpiIds = (await readKpis(execute, [scenarioId])).get(scenarioId)?.ids ?? new Map<string, string>();
  const [run] = await select<Row>(
    execute,
    "SELECT calculation_run_id, calculation_version, completed_at FROM system_calculation_run WHERE scenario_id = ? AND run_status = 'COMPLETED' ORDER BY completed_at DESC, calculation_run_id LIMIT 1",
    [scenarioId],
  );
  const inputs = await select<Row>(execute, 'SELECT input_type, source_snapshot_id FROM schedule_scenario_input WHERE scenario_id = ? ORDER BY input_type', [scenarioId]);
  const policies = await policyPagesFor(execute, detail.disruptionId, scenarioId);

  const parts: string[] = [];
  parts.push('<h2>Disruption</h2>');
  parts.push(p(`${DISRUPTION_TYPE_LABELS[detail.type]}: ${detail.title}. Recorded ${at(detail.createdAt)}.`));
  if (detail.jiraIssueKey) parts.push(`<p>Tracked in ${jiraLink(detail.jiraIssueKey)}.</p>`);
  if (detail.description) parts.push(p(`Note recorded with it: ${detail.description}`));

  parts.push('<h2>Decision</h2>');
  parts.push(`<p>${esc(statusWords)}: <strong>${esc(chosen.name)}</strong>, by ${user(decision.decidedBy)} on ${esc(at(decision.decidedAt))}.</p>`);
  if (decision.rationale) parts.push(p(`Reason: ${decision.rationale}`));

  parts.push('<h2>Options compared</h2>');
  parts.push(p('Computed by the scheduling engine and checked by its validator. Only feasible options are ranked.'));
  parts.push(
    table(
      ['Option', 'Rank', 'Feasible', ...KPI_ORDER.map(kpiLabel)],
      detail.scenarios
        .filter((s) => s.state === 'COMPUTED')
        .map((s) => {
          const k = new Map(s.kpis.map((x) => [x.name, x]));
          return [
            s.scenarioId === scenarioId ? `<strong>${esc(s.name)}</strong>` : esc(s.name),
            s.rank === null ? '' : String(s.rank),
            s.feasible ? 'Yes' : `No (${s.errorCount} errors)`,
            ...KPI_ORDER.map((name) => (k.get(name) ? esc(formatKpi(k.get(name)!.value, k.get(name)!.unit)) : '')),
          ];
        }),
    ),
  );

  parts.push('<h2>Affected orders</h2>');
  parts.push(
    detail.affectedOrders.length === 0
      ? p('No order breaks in the original plan.')
      : table(
          ['Order', 'Item', 'Due', 'Priority', 'What breaks'],
          detail.affectedOrders.slice(0, 50).map((o) => [esc(o.orderNumber), esc(o.itemCode), esc(at(o.due)), String(o.priority), esc(o.problem)]),
        ),
  );

  parts.push('<h2>Follow-up actions</h2>');
  parts.push(
    decision.actions.length === 0
      ? p('No Jira actions were created for this decision when this page was written.')
      : table(
          ['Action', 'Issue', 'Owner', 'Due'],
          decision.actions.map((a) => [`${esc(ACTION_TYPE_LABELS[a.type] ?? a.type)}: ${esc(a.summary)}`, a.jiraIssueKey ? jiraLink(a.jiraIssueKey) : '', a.ownerId ? user(a.ownerId) : '', esc(a.dueDate ?? '')]),
        ),
  );

  parts.push('<h2>Policies</h2>');
  parts.push(
    policies.length === 0
      ? p('No policy page is linked to the items or work centers involved.')
      : `<ul>${policies.map((x) => `<li>${esc(x.label)}: ${pageLink(x.pageId, `page ${x.pageId}`)}${x.version === null ? '' : ` (version ${x.version})`}</li>`).join('')}</ul>`,
  );

  parts.push('<h2>References</h2>');
  const refs = [
    `Decision ID: ${decision.decisionId}`,
    `Scenario ID: ${scenarioId}`,
    run ? `Calculation run: ${text(run.calculation_run_id)}, engine version ${text(run.calculation_version)}, completed ${timeText(run.completed_at)} UTC` : 'Calculation run: not found',
    ...[...kpiIds.entries()].map(([name, id]) => `${kpiLabel(name)}: schedule_kpi ${id}`),
    ...inputs.map((i) => `${text(i.input_type)} input: import batch ${text(i.source_snapshot_id)}`),
  ];
  parts.push(`<ul>${refs.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`);
  parts.push(p('Written by Qorren from its database after the planner confirmed. Figures are the engine\'s, not a language model\'s.'));
  return parts.join('');
}

/** Policy pages linked to the delayed or held items and to the work centers whose operations change. */
type LinkedPage = { label: string; pageId: string; version: number | null };

/** The breakdown procedure of each work center whose machine the disruption takes down. */
export async function breakdownPagesFor(execute: Execute, disruptionId: string): Promise<LinkedPage[]> {
  const rows = await select<Row>(
    execute,
    'SELECT DISTINCT w.work_center_code, w.breakdown_page_id, w.breakdown_page_version FROM disruption_effect e JOIN core_equipment eq ON eq.equipment_id = e.target_entity_id ' +
      "JOIN core_work_center w ON w.work_center_id = eq.work_center_id WHERE e.disruption_id = ? AND e.effect_type = 'EQUIPMENT_UNAVAILABLE' AND e.status = 'ACTIVE' " +
      'AND w.breakdown_page_id IS NOT NULL ORDER BY w.work_center_code LIMIT 5',
    [disruptionId],
  );
  return rows.map((r) => ({
    label: breakdownLabel(text(r.work_center_code)),
    pageId: text(r.breakdown_page_id),
    version: r.breakdown_page_version === null || r.breakdown_page_version === undefined ? null : Number(r.breakdown_page_version),
  }));
}

/** The policy pages a decision record cites: breakdown procedures first, then safety stock and changeover pages. */
export async function policyPagesFor(execute: Execute, disruptionId: string, scenarioId: string): Promise<LinkedPage[]> {
  const items = await select<Row>(
    execute,
    'SELECT DISTINCT i.item_code, i.safety_stock_page_id, i.safety_stock_page_version FROM disruption_effect e ' +
      "LEFT JOIN core_purchase_order_line pl ON e.effect_type = 'DELAY_RECEIPT' AND pl.purchase_order_line_id = e.target_entity_id " +
      "JOIN core_item i ON i.item_id = CASE WHEN e.effect_type = 'DELAY_RECEIPT' THEN pl.item_id WHEN e.effect_type = 'QUALITY_BLOCK' THEN e.target_entity_id END " +
      "WHERE e.disruption_id = ? AND e.status = 'ACTIVE' AND i.safety_stock_page_id IS NOT NULL ORDER BY i.item_code LIMIT 20",
    [disruptionId],
  );
  const centers = await select<Row>(
    execute,
    'SELECT w.work_center_code, r.policy_page_id, MAX(r.policy_page_version) AS version FROM core_changeover_rule r JOIN core_work_center w ON w.work_center_id = r.work_center_id ' +
      'WHERE r.policy_page_id IS NOT NULL AND r.work_center_id IN (SELECT so.work_center_id FROM schedule_operation so WHERE so.scenario_id = ? AND so.baseline_start IS NOT NULL ' +
      'AND (so.scheduled_start <> so.baseline_start OR NOT (so.equipment_id <=> so.baseline_equipment_id))) GROUP BY w.work_center_code, r.policy_page_id ORDER BY w.work_center_code LIMIT 20',
    [scenarioId],
  );
  const v = (x: unknown) => (x === null || x === undefined ? null : Number(x));
  return [
    ...(await breakdownPagesFor(execute, disruptionId)),
    ...items.map((r) => ({ label: `Safety stock of ${text(r.item_code)}`, pageId: text(r.safety_stock_page_id), version: v(r.safety_stock_page_version) })),
    ...centers.map((r) => ({ label: `Changeover rules of ${text(r.work_center_code)}`, pageId: text(r.policy_page_id), version: v(r.version) })),
  ];
}

