// The one seam between Qorren and the Jira and Confluence REST APIs. Every call is made as the signed-in
// user (asUser), so Jira's and Confluence's own permissions decide what a person can see and change, and
// is a Route built with `route`, which refuses `/`, `?`, `#` and `..` in an interpolated value. Tests
// pass a fake `Atlassian` instead of the Forge one.
//
// A missing scope or a user who has not yet allowed Qorren to act for them throws Forge's
// NeedsAuthenticationError. Code that catches errors rethrows that one (see `rethrowAuth`), so the
// platform can show its consent prompt instead of a vague failure.

import api, { getAppContext, permissions, route, type Route } from '@forge/api';

export interface ProductResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}

export type ProductRequest = (path: Route, init?: { method?: string; body?: string; headers?: Record<string, string> }) => Promise<ProductResponse>;

export interface Atlassian {
  jira: ProductRequest;
  confluence: ProductRequest;
}

/** The Forge client, acting as the user behind the current resolver call. */
export function asUserClient(): Atlassian {
  return {
    jira: (path, init) => api.asUser().requestJira(path, init),
    confluence: (path, init) => api.asUser().requestConfluence(path, init),
  };
}

/** A call that answered with an error status. `detail` is Jira's or Confluence's own message, shortened. */
export class ProductError extends Error {
  constructor(
    readonly product: 'Jira' | 'Confluence',
    readonly status: number,
    readonly detail: string,
  ) {
    super(`${product} answered ${status}${detail ? `: ${detail}` : ''}`);
    this.name = 'ProductError';
  }
}

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

/** Calls the product and returns its JSON body (null for an empty one), or throws ProductError. */
export async function call(product: 'Jira' | 'Confluence', request: ProductRequest, path: Route, method = 'GET', body?: unknown): Promise<unknown> {
  const response = await request(path, { method, headers: JSON_HEADERS, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const raw = await response.text();
  if (!response.ok) throw new ProductError(product, response.status, errorDetail(raw));
  if (raw.trim() === '') return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export const jiraCall = (atl: Atlassian, path: Route, method = 'GET', body?: unknown) => call('Jira', atl.jira, path, method, body);
export const confluenceCall = (atl: Atlassian, path: Route, method = 'GET', body?: unknown) => call('Confluence', atl.confluence, path, method, body);

/** Jira's `errorMessages` and `errors`, or Confluence's `errors[].title`, in at most 300 characters. */
function errorDetail(raw: string): string {
  try {
    const body = JSON.parse(raw) as { errorMessages?: unknown; errors?: unknown; message?: unknown };
    const parts: string[] = [];
    if (Array.isArray(body.errorMessages)) parts.push(...body.errorMessages.filter((m): m is string => typeof m === 'string'));
    if (Array.isArray(body.errors)) {
      for (const e of body.errors) if (e && typeof e === 'object' && typeof (e as { title?: unknown }).title === 'string') parts.push((e as { title: string }).title);
    } else if (body.errors && typeof body.errors === 'object') {
      for (const [k, v] of Object.entries(body.errors)) if (typeof v === 'string') parts.push(`${k}: ${v}`);
    }
    if (parts.length === 0 && typeof body.message === 'string') parts.push(body.message);
    return parts.join(' ').slice(0, 300);
  } catch {
    return '';
  }
}

/** True for Forge's "the user must allow access" error, which must reach the platform untouched. */
export function isAuthError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { name?: unknown; code?: unknown };
  return e.name === 'NeedsAuthenticationError' || e.code === 'NEEDS_AUTHENTICATION_ERR' || e.name === 'NEEDS_AUTHENTICATION_ERR';
}

export function rethrowAuth(error: unknown): void {
  if (isAuthError(error)) throw error;
}

/** A sentence for the screen from a failed call; the detail goes to the log. */
export function failureText(what: string, error: unknown): string {
  if (error instanceof ProductError) {
    if (error.status === 401 || error.status === 403) return `${error.product} did not allow Qorren to ${what}. You may not have the permission it needs.`;
    if (error.status === 404) return `${error.product} could not find what Qorren needed to ${what}.`;
    return `${error.product} refused to ${what}${error.detail ? `: ${error.detail}` : '.'}`;
  }
  return `Qorren could not ${what}. Try again in a moment.`;
}

/** The Jira and Confluence scopes this version asks for, checked before a screen offers what needs them. */
export const JIRA_SCOPES = ['read:jira-work', 'write:jira-work', 'manage:jira-configuration'] as const;
export const CONFLUENCE_SCOPES = ['read:space:confluence', 'read:page:confluence', 'write:page:confluence'] as const;

/** True when the installed version has been granted every scope in the list (an upgrade may be pending). */
export function hasScopes(scopes: readonly string[]): boolean {
  try {
    return scopes.every((s) => permissions.hasScope(s));
  } catch {
    // Outside the Forge runtime (tests, local tools) there is nothing to check against.
    return true;
  }
}

/**
 * Whether one of the installation's contexts is Confluence. The runtime passes the contexts through as
 * it received them: on Forge they are plain objects (no `toString()` giving the ARI, despite the type),
 * so this reads `resourceOwner` or any ARI inside the object, and accepts a bare ARI string too.
 */
export function isConfluenceContext(context: unknown): boolean {
  if (typeof context === 'string') return context.startsWith('ari:cloud:confluence::');
  if (typeof context !== 'object' || context === null) return false;
  const owner = (context as { resourceOwner?: unknown }).resourceOwner;
  if (typeof owner === 'string' && owner.toLowerCase() === 'confluence') return true;
  const own = (context as { toString?: unknown }).toString;
  const text = typeof own === 'function' && own !== Object.prototype.toString ? String(context) : JSON.stringify(context);
  return text.includes('ari:cloud:confluence::');
}

let contextShapeLogged = false;

/** True when the app is also installed in Confluence on this site: then Confluence is "connected". */
export function confluenceInstalled(): boolean {
  let contexts: unknown[];
  try {
    contexts = (getAppContext().installation?.contexts ?? []) as unknown[];
  } catch {
    return false;
  }
  const found = contexts.some(isConfluenceContext);
  if (!found && !contextShapeLogged) {
    // Once per instance: the shape of what the runtime gave, without IDs, so a miss can be diagnosed.
    contextShapeLogged = true;
    const shape = contexts.map((c) => (typeof c === 'object' && c !== null ? `{${Object.keys(c).join(',')}}` : typeof c));
    console.log(`[qorren-confluence] No Confluence context among ${contexts.length}: ${shape.join(' ')}`);
  }
  return found;
}

/**
 * True when the signed-in user has Jira's Administer permission. The admin page is shown only to Jira
 * admins, but its resolver function could still be invoked directly, so every admin write checks this
 * on the server first.
 */
export async function isJiraAdmin(atl: Atlassian): Promise<boolean> {
  try {
    const body = (await jiraCall(atl, route`/rest/api/3/mypermissions?${new URLSearchParams({ permissions: 'ADMINISTER' })}`)) as {
      permissions?: { ADMINISTER?: { havePermission?: boolean } };
    };
    return body?.permissions?.ADMINISTER?.havePermission === true;
  } catch (error) {
    rethrowAuth(error);
    return false;
  }
}
