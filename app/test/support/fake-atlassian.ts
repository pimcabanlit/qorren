// A small in-memory Jira and Confluence behind the same `Atlassian` seam the app uses, so the Phase 4
// flows are tested end to end without a site: issue types, schemes, projects, issues with properties,
// links, JQL by the qorren-link property, and Confluence spaces and pages. Every request is recorded,
// so a test can say exactly what was written. It answers like the real APIs for the calls Qorren makes,
// and with 404 for anything else.

import type { Route } from '@forge/api';
import type { Atlassian, ProductResponse } from '../../src/atlassian/client';

export interface Call {
  product: 'jira' | 'confluence';
  method: string;
  path: string;
  body: unknown;
}

interface FakeIssue {
  id: string;
  key: string;
  projectId: string;
  fields: Record<string, unknown>;
  properties: Record<string, unknown>;
  status: { category: string; resolution?: string };
}

const respond = (status: number, body?: unknown): ProductResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

export class FakeAtlassian implements Atlassian {
  calls: Call[] = [];
  issueTypes: Array<{ id: string; name: string; hierarchyLevel: number; scope?: unknown }> = [
    { id: '10001', name: 'Task', hierarchyLevel: 0 },
    { id: '10000', name: 'Epic', hierarchyLevel: 1 },
    { id: '10003', name: 'Subtask', hierarchyLevel: -1 },
  ];
  schemes: Array<{ id: string; name: string; typeIds: string[] }> = [{ id: '10000', name: 'Default Issue Type Scheme', typeIds: ['10001', '10000', '10003'] }];
  projects: Array<{ id: string; key: string; name: string; schemeId: string; lead: string }> = [];
  issues: FakeIssue[] = [];
  links: Array<{ type: string; inward: string; outward: string }> = [];
  linkTypes = [{ id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' }];
  /** Fields on the create screen. */
  createScreen = ['summary', 'description', 'duedate', 'assignee', 'issuetype', 'project'];
  /** Display names of the site's people, by account ID; anyone else is "Person <id>". */
  people = new Map<string, string>();
  displayName = (accountId: string) => this.people.get(accountId) ?? `Person ${accountId}`;
  /** When false, JQL doesn't see issues (Jira's index lag). */
  indexed = true;
  /** Throw this status on the nth create of an issue (1-based), once. */
  failCreateAt: number | null = null;
  spaces = [{ id: '98305', key: 'QOR', name: 'Qorren' }];
  pages: Array<{ id: string; title: string; spaceId: string; version: number; body: string }> = [
    { id: '65601', title: 'Safety Stock Policy', spaceId: '98305', version: 3, body: '' },
    { id: '65602', title: 'Changeover Matrix', spaceId: '98305', version: 1, body: '' },
  ];
  private next = 20_000;
  /** Issue creates seen so far. */
  creates = 0;

  private id() {
    this.next += 1;
    return String(this.next);
  }

  writes(product?: 'jira' | 'confluence') {
    return this.calls.filter((c) => c.method !== 'GET' && !(c.path.includes('/search/jql') || c.path.includes('/bulkfetch')) && (!product || c.product === product));
  }

  jira = async (path: Route, init?: { method?: string; body?: string }): Promise<ProductResponse> => this.handle('jira', path, init);
  confluence = async (path: Route, init?: { method?: string; body?: string }): Promise<ProductResponse> => this.handle('confluence', path, init);

  private async handle(product: 'jira' | 'confluence', path: Route, init?: { method?: string; body?: string }): Promise<ProductResponse> {
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    this.calls.push({ product, method, path: path.value, body });
    const [p, q] = path.value.split('?');
    const query = new URLSearchParams(q ?? '');
    return product === 'jira' ? this.jiraRoute(method, p, query, body) : this.confluenceRoute(method, p, query, body);
  }

  private projectView(p: (typeof this.projects)[number]) {
    const scheme = this.schemes.find((s) => s.id === p.schemeId)!;
    return { id: p.id, key: p.key, name: p.name, issueTypes: scheme.typeIds.map((id) => this.issueTypes.find((t) => t.id === id)!) };
  }

  private jiraRoute(method: string, p: string, q: URLSearchParams, body: Record<string, unknown> | undefined): ProductResponse {
    let m: RegExpExecArray | null;
    if (method === 'GET' && p === '/rest/api/3/issuetype') return respond(200, this.issueTypes);
    if (method === 'POST' && p === '/rest/api/3/issuetype') {
      if (this.issueTypes.some((t) => t.name === body!.name)) return respond(409, { errorMessages: ['The issue type name is in use.'] });
      const t = { id: this.id(), name: String(body!.name), hierarchyLevel: Number(body!.hierarchyLevel ?? 0) };
      this.issueTypes.push(t);
      this.schemes[0].typeIds.push(t.id);
      return respond(201, t);
    }
    if (method === 'GET' && p === '/rest/api/3/issuetypescheme') {
      const s = q.get('queryString') ?? '';
      return respond(200, { values: this.schemes.filter((x) => x.name.toLowerCase().includes(s.toLowerCase())).map((x) => ({ id: x.id, name: x.name })), isLast: true });
    }
    if (method === 'GET' && p === '/rest/api/3/issuetypescheme/mapping') {
      const scheme = this.schemes.find((x) => x.id === q.get('issueTypeSchemeId'));
      return respond(200, { values: (scheme?.typeIds ?? []).map((id) => ({ issueTypeSchemeId: scheme!.id, issueTypeId: id })), isLast: true });
    }
    if (method === 'POST' && p === '/rest/api/3/issuetypescheme') {
      const s = { id: this.id(), name: String(body!.name), typeIds: (body!.issueTypeIds as string[]).map(String) };
      this.schemes.push(s);
      return respond(201, { issueTypeSchemeId: s.id });
    }
    if (method === 'GET' && p === '/rest/api/3/project/search') return respond(200, { values: this.projects.map((x) => ({ id: x.id, key: x.key, name: x.name })), isLast: true });
    if (method === 'GET' && (m = /^\/rest\/api\/3\/project\/([^/]+)$/.exec(p))) {
      const project = this.projects.find((x) => x.key === m![1] || x.id === m![1]);
      return project ? respond(200, this.projectView(project)) : respond(404, { errorMessages: ['No project could be found with key.'] });
    }
    if (method === 'POST' && p === '/rest/api/3/project') {
      if (this.projects.some((x) => x.key === body!.key)) return respond(400, { errors: { projectKey: 'A project with that key already exists.' } });
      if (body!.projectTemplateKey && body!.issueTypeScheme) return respond(400, { errorMessages: ['Template and scheme together'] });
      const project = { id: this.id(), key: String(body!.key), name: String(body!.name), schemeId: String(body!.issueTypeScheme ?? '10000'), lead: String(body!.leadAccountId) };
      this.projects.push(project);
      return respond(201, { id: Number(project.id), key: project.key });
    }
    if (method === 'GET' && (m = /^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes\/([^/]+)$/.exec(p))) return respond(200, { fields: this.createScreen.map((f) => ({ fieldId: f })), total: this.createScreen.length });
    if (method === 'POST' && p === '/rest/api/3/issue') {
      this.creates += 1;
      if (this.failCreateAt === this.creates) {
        this.failCreateAt = null;
        return respond(500, { errorMessages: ['Something went wrong'] });
      }
      const fields = body!.fields as Record<string, { id?: string }>;
      const project = this.projects.find((x) => x.id === fields.project.id);
      if (!project) return respond(400, { errors: { project: 'valid project is required' } });
      for (const f of Object.keys(fields)) if (!this.createScreen.includes(f)) return respond(400, { errors: { [f]: `Field '${f}' cannot be set. It is not on the appropriate screen, or unknown.` } });
      const count = this.issues.filter((i) => i.projectId === project.id).length + 1;
      const props = Object.fromEntries(((body!.properties as Array<{ key: string; value: unknown }>) ?? []).map((x) => [x.key, x.value]));
      const issue: FakeIssue = { id: this.id(), key: `${project.key}-${count}`, projectId: project.id, fields: fields as Record<string, unknown>, properties: props, status: { category: 'new' } };
      this.issues.push(issue);
      return respond(201, { id: issue.id, key: issue.key });
    }
    if (method === 'POST' && p === '/rest/api/3/search/jql') {
      const jql = String(body!.jql);
      const project = /project = "([^"]+)"/.exec(jql)?.[1];
      const record = /\.recordId = "([^"]+)"/.exec(jql)?.[1];
      const found = this.indexed
        ? this.issues.filter((i) => this.projects.find((x) => x.id === i.projectId)?.key === project && (i.properties['qorren-link'] as { recordId?: string } | undefined)?.recordId === record)
        : [];
      return respond(200, { issues: found.slice(0, Number(body!.maxResults ?? 50)).map((i) => ({ id: i.id, key: i.key, fields: { summary: i.fields.summary } })) });
    }
    if (method === 'GET' && (m = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(p))) {
      const issue = this.issues.find((i) => i.key === m![1]);
      if (!issue) return respond(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
      const issuelinks = this.links.filter((l) => l.inward === issue.key || l.outward === issue.key).map((l) => (l.inward === issue.key ? { outwardIssue: { key: l.outward } } : { inwardIssue: { key: l.inward } }));
      return respond(200, { id: issue.id, key: issue.key, fields: { summary: issue.fields.summary, issuelinks } });
    }
    if (method === 'GET' && p === '/rest/api/3/issueLinkType') return respond(200, { issueLinkTypes: this.linkTypes });
    if (method === 'POST' && p === '/rest/api/3/issueLink') {
      const b = body as { type: { name: string }; inwardIssue: { key: string }; outwardIssue: { key: string } };
      if (![b.inwardIssue.key, b.outwardIssue.key].every((k) => this.issues.some((i) => i.key === k))) return respond(404, { errorMessages: ['Issue not found'] });
      this.links.push({ type: b.type.name, inward: b.inwardIssue.key, outward: b.outwardIssue.key });
      return respond(201);
    }
    if (method === 'POST' && p === '/rest/api/3/issue/bulkfetch') {
      const keys = (body!.issueIdsOrKeys as string[]) ?? [];
      const issues = this.issues.filter((i) => keys.includes(i.key));
      return respond(200, {
        issues: issues.map((i) => ({
          id: i.id,
          key: i.key,
          fields: {
            summary: i.fields.summary,
            status: { statusCategory: { key: i.status.category } },
            resolution: i.status.resolution ? { name: i.status.resolution } : null,
            // As Jira answers: the assignee's account ID and display name, or null.
            assignee: (i.fields.assignee as { accountId?: string } | undefined)?.accountId
              ? { accountId: (i.fields.assignee as { accountId: string }).accountId, displayName: this.displayName((i.fields.assignee as { accountId: string }).accountId) }
              : null,
          },
        })),
        issueErrors: [],
      });
    }
    return respond(404, { errorMessages: [`Fake Jira has no route ${method} ${p}`] });
  }

  private pageView(x: (typeof this.pages)[number]) {
    return { id: x.id, title: x.title, spaceId: x.spaceId, status: 'current', version: { number: x.version }, _links: { webui: `/spaces/QOR/pages/${x.id}` } };
  }

  private confluenceRoute(method: string, p: string, q: URLSearchParams, body: Record<string, unknown> | undefined): ProductResponse {
    let m: RegExpExecArray | null;
    if (method === 'GET' && p === '/wiki/api/v2/spaces') return respond(200, { results: this.spaces, _links: {} });
    if (method === 'GET' && (m = /^\/wiki\/api\/v2\/spaces\/(\d+)$/.exec(p))) {
      const space = this.spaces.find((s) => s.id === m![1]);
      return space ? respond(200, space) : respond(404, { errors: [{ title: 'Space not found' }] });
    }
    if (method === 'GET' && (m = /^\/wiki\/api\/v2\/spaces\/(\d+)\/pages$/.exec(p))) return respond(200, { results: this.pages.filter((x) => x.spaceId === m![1]).map((x) => this.pageView(x)), _links: {} });
    if (method === 'GET' && p === '/wiki/api/v2/pages') {
      const ids = q.get('id')?.split(',');
      const title = q.get('title');
      const spaceId = q.get('space-id');
      const found = this.pages.filter((x) => (!ids || ids.includes(x.id)) && (!title || x.title === title) && (!spaceId || x.spaceId === spaceId));
      return respond(200, { results: found.map((x) => this.pageView(x)), _links: {} });
    }
    if (method === 'GET' && (m = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(p))) {
      const page = this.pages.find((x) => x.id === m![1]);
      if (!page) return respond(404, { errors: [{ title: 'Page not found' }] });
      return respond(200, q.get('body-format') === 'storage' ? { ...this.pageView(page), body: { storage: { value: page.body, representation: 'storage' } } } : this.pageView(page));
    }
    if (method === 'POST' && p === '/wiki/api/v2/pages') {
      if (this.pages.some((x) => x.spaceId === body!.spaceId && x.title === body!.title)) return respond(400, { errors: [{ title: 'A page with this title already exists' }] });
      const page = { id: this.id(), title: String(body!.title), spaceId: String(body!.spaceId), version: 1, body: String((body!.body as { value: string }).value) };
      this.pages.push(page);
      return respond(200, this.pageView(page));
    }
    return respond(404, { errors: [{ title: `Fake Confluence has no route ${method} ${p}` }] });
  }
}
