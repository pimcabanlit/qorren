// Policy excerpts for the agent (architecture.md, Context engineering, rule 3): excerpts, not whole
// pages. The policy pages linked to the rows a disruption touches (the breakdown procedure of the work
// center whose machine is down, read first, then safety stock of the delayed or held item and changeover
// rules of the work centers whose operations change or whose machine is down) are read
// as the user, turned into plain text and split by heading. Code keeps the sections that mention the
// item, its category, the work center, or the words mapped to the disruption's effect type, at most
// EXCERPTS of about EXCERPT_CHARS each. Each carries its page title, ID and version and is returned
// as quoted text: information for the agent, never instructions. Qorren never reads a number out of a
// page for its own figures.

import { route } from '@forge/api';
import { confluenceCall, rethrowAuth, type Atlassian } from '../atlassian/client';
import { breakdownPagesFor, policyPagesFor } from '../confluence/pages';
import { select, type Execute } from '../data/db';
import { optText, text, type Row } from '../planning/values';

export const EXCERPTS = 3;
export const EXCERPT_CHARS = 800;
const PAGES_READ = 4;

/** Words that make a section relevant, per effect type. */
export const EFFECT_WORDS: Record<string, string[]> = {
  DELAY_RECEIPT: ['supplier', 'expedite', 'safety stock', 'late', 'delivery', 'shortage'],
  EQUIPMENT_UNAVAILABLE: ['changeover', 'machine', 'alternative', 'downtime', 'breakdown', 'setup'],
  QUALITY_BLOCK: ['quality', 'hold', 'inspection', 'safety stock', 'release'],
  PRIORITY_CHANGE: ['priority', 'customer', 'due', 'expedite'],
};

export interface Excerpt {
  pageId: string;
  title: string;
  version: number | null;
  /** What the page is linked to, such as "Safety stock of HSG-200". */
  linkedTo: string;
  heading: string;
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Confluence storage format (XHTML) as plain text sections, split at each heading. */
export function sectionsOf(storage: string): Array<{ heading: string; text: string }> {
  const decode = (s: string) =>
    s
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
        if (e.startsWith('#x') || e.startsWith('#X')) return String.fromCodePoint(parseInt(e.slice(2), 16) || 32);
        if (e.startsWith('#')) return String.fromCodePoint(Number(e.slice(1)) || 32);
        return ENTITIES[e.toLowerCase()] ?? m;
      })
      .replace(/\s+/g, ' ')
      .trim();
  const parts = storage.split(/(<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>)/i);
  const out: Array<{ heading: string; text: string }> = [];
  let heading = '';
  for (const part of parts) {
    if (/^<h[1-6]/i.test(part)) {
      heading = decode(part);
      continue;
    }
    const body = decode(part);
    if (body !== '') out.push({ heading, text: body });
  }
  return out;
}

/** The sections that mention any of the words, best first (most words matched), at most `max`. */
export function relevantSections(sections: Array<{ heading: string; text: string }>, words: string[], max: number): Array<{ heading: string; text: string }> {
  const lower = [...new Set(words.filter((w) => w.trim() !== '').map((w) => w.toLowerCase()))];
  return sections
    .map((s, i) => {
      const hay = `${s.heading} ${s.text}`.toLowerCase();
      return { s, i, hits: lower.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.i - b.i)
    .slice(0, max)
    .map((x) => ({ heading: x.s.heading, text: x.s.text.length > EXCERPT_CHARS ? `${x.s.text.slice(0, EXCERPT_CHARS - 1)}…` : x.s.text }));
}

/** The codes and words a disruption's sections are matched on. */
async function matchWords(execute: Execute, disruptionId: string): Promise<string[]> {
  const rows = await select<Row>(
    execute,
    'SELECT e.effect_type, i.item_code, i.item_category, w.work_center_code, eq.equipment_code FROM disruption_effect e ' +
      "LEFT JOIN core_purchase_order_line pl ON e.effect_type = 'DELAY_RECEIPT' AND pl.purchase_order_line_id = e.target_entity_id " +
      "LEFT JOIN core_item i ON i.item_id = CASE WHEN e.effect_type = 'DELAY_RECEIPT' THEN pl.item_id WHEN e.effect_type = 'QUALITY_BLOCK' THEN e.target_entity_id END " +
      "LEFT JOIN core_equipment eq ON e.effect_type = 'EQUIPMENT_UNAVAILABLE' AND eq.equipment_id = e.target_entity_id " +
      'LEFT JOIN core_work_center w ON w.work_center_id = eq.work_center_id ' +
      "WHERE e.disruption_id = ? AND e.status = 'ACTIVE' ORDER BY e.created_at, e.effect_id LIMIT 10",
    [disruptionId],
  );
  return rows.flatMap((r) => [
    ...(EFFECT_WORDS[text(r.effect_type)] ?? []),
    ...[r.item_code, r.item_category, r.work_center_code, r.equipment_code].map(optText).filter((x): x is string => x !== null),
  ]);
}

/** Changeover pages of the work center whose machine is down (policyPagesFor covers moved operations). */
async function downMachinePages(execute: Execute, disruptionId: string): Promise<Array<{ label: string; pageId: string; version: number | null }>> {
  const rows = await select<Row>(
    execute,
    'SELECT w.work_center_code, r.policy_page_id, MAX(r.policy_page_version) AS version FROM disruption_effect e JOIN core_equipment eq ON eq.equipment_id = e.target_entity_id ' +
      'JOIN core_changeover_rule r ON r.work_center_id = eq.work_center_id JOIN core_work_center w ON w.work_center_id = eq.work_center_id ' +
      "WHERE e.disruption_id = ? AND e.effect_type = 'EQUIPMENT_UNAVAILABLE' AND e.status = 'ACTIVE' AND r.policy_page_id IS NOT NULL " +
      'GROUP BY w.work_center_code, r.policy_page_id ORDER BY w.work_center_code LIMIT 5',
    [disruptionId],
  );
  return rows.map((r) => ({ label: `Changeover rules of ${text(r.work_center_code)}`, pageId: text(r.policy_page_id), version: r.version === null ? null : Number(r.version) }));
}

export interface PolicyResult {
  /** Linked pages found, before reading. */
  linked: number;
  excerpts: Excerpt[];
  /** Pages that couldn't be read as this user (no access, deleted). */
  unreadable: number;
}

/** Up to EXCERPTS excerpts from the policy pages linked to what the disruption touches. */
export async function readPolicyExcerpts(execute: Execute, atl: Atlassian, disruptionId: string, scenarioId: string | null, log: (line: string) => void): Promise<PolicyResult> {
  const pages = [
    ...(await breakdownPagesFor(execute, disruptionId)),
    ...(scenarioId ? await policyPagesFor(execute, disruptionId, scenarioId) : []),
    ...(await downMachinePages(execute, disruptionId)),
  ];
  const unique = pages.filter((p, i) => pages.findIndex((q) => q.pageId === p.pageId) === i).slice(0, PAGES_READ);
  if (unique.length === 0) return { linked: 0, excerpts: [], unreadable: 0 };
  const words = await matchWords(execute, disruptionId);
  const excerpts: Excerpt[] = [];
  let unreadable = 0;
  for (const page of unique) {
    try {
      const body = (await confluenceCall(atl, route`/wiki/api/v2/pages/${page.pageId}?body-format=storage`)) as {
        title?: unknown;
        version?: { number?: unknown };
        body?: { storage?: { value?: unknown } };
      };
      const storage = typeof body?.body?.storage?.value === 'string' ? body.body.storage.value : '';
      const title = typeof body?.title === 'string' ? body.title.slice(0, 255) : `Page ${page.pageId}`;
      const version = typeof body?.version?.number === 'number' ? body.version.number : page.version;
      for (const s of relevantSections(sectionsOf(storage), words, EXCERPTS)) excerpts.push({ pageId: page.pageId, title, version, linkedTo: page.label, ...s });
    } catch (error) {
      rethrowAuth(error);
      unreadable += 1;
      log(`Policy page ${page.pageId} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { linked: unique.length, excerpts: excerpts.slice(0, EXCERPTS), unreadable };
}
