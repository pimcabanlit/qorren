// The global page's routes (src/frontend/routing.ts): Jira's sidebar and Qorren's own links change the
// address after the app's URL, and the app reads it back as a page. Anything it doesn't know is the
// Overview, so a stale or hand-edited address never shows a blank page.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appUrl, parseRoute, ROUTES, routePath, routeTitle, type Route } from '../src/frontend/routing';

describe('the global page routes', () => {
  it('reads each sidebar page and a disruption from the path', () => {
    expect(parseRoute('/overview')).toEqual({ page: 'overview' });
    expect(parseRoute('/disruptions')).toEqual({ page: 'disruptions' });
    expect(parseRoute('/disruptions/0b6c7a1e-1d2f-4c9a-9f00-5d3c2b1a0e9f')).toEqual({ page: 'disruption', disruptionId: '0b6c7a1e-1d2f-4c9a-9f00-5d3c2b1a0e9f' });
    expect(parseRoute('/orders')).toEqual({ page: 'orders' });
    expect(parseRoute('imports/')).toEqual({ page: 'imports' });
    expect(parseRoute('/disruptions?qorrenDraft=%7B%7D')).toEqual({ page: 'disruptions' });
  });

  it('shows the Overview for the app root and anything it does not know', () => {
    for (const path of [undefined, '', '/', '/settings', '/orders/MO-1', '/overview/extra']) expect(parseRoute(path)).toEqual({ page: 'overview' });
  });

  it('refuses a disruption id that is not a plain id, and falls back to the list', () => {
    for (const path of ['/disruptions/%3Cscript%3E', '/disruptions/a%2Fb', '/disruptions/%E0%A4%A', `/disruptions/${'x'.repeat(65)}`, '/disruptions/d1/more']) {
      expect(parseRoute(path), path).toEqual({ page: 'disruptions' });
    }
  });

  it('writes every route as a path it reads back the same', () => {
    const routes: Route[] = [{ page: 'overview' }, { page: 'disruptions' }, { page: 'disruption', disruptionId: 'd-1_A' }, { page: 'orders' }, { page: 'imports' }];
    for (const route of routes) expect(parseRoute(routePath(route))).toEqual(route);
    // The sidebar's routes in manifest.yml are these paths without the slash.
    expect(Object.values(ROUTES).map((r) => routePath(parseRoute(r)))).toEqual(['/overview', '/disruptions', '/orders', '/imports']);
  });

  it("matches the sidebar's routes in manifest.yml", () => {
    const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
    const routes = [...manifest.matchAll(/^\s+route: (\S+)$/gm)].map((m) => m[1]);
    expect(routes).toEqual(Object.values(ROUTES));
  });

  it('names each page for the browser tab, a disruption under Disruptions', () => {
    expect(routeTitle({ page: 'disruption', disruptionId: 'd1' })).toBe('Disruptions');
    expect(routeTitle({ page: 'imports' })).toBe('Imports and data quality');
  });

  it("finds the app's own URL from the page address and the path it shows, for links that open in a new tab", () => {
    const app = 'https://acme.atlassian.net/jira/apps/abc/def';
    expect(appUrl(`${app}/disruptions/d1?x=1`, '/disruptions/d1')).toBe(app);
    expect(appUrl(`${app}/`, '/')).toBe(app);
    expect(appUrl(app, '')).toBe(app);
    expect(appUrl(`${app}/orders`, '/disruptions')).toBeNull();
    expect(appUrl(undefined, '/orders')).toBeNull();
    expect(appUrl('not a url', '/orders')).toBeNull();
  });
});
