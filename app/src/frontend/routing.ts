// The global page's routes. Jira's sidebar lists Qorren's pages (manifest.yml, jira:globalPage sections)
// and only changes the address; the app reads the path after its own URL and shows that page
// (router.tsx). Pure functions, so the rules are unit tested (test/routing.test.ts).

export type Route =
  | { page: 'overview' }
  | { page: 'disruptions' }
  | { page: 'disruption'; disruptionId: string }
  | { page: 'orders' }
  | { page: 'imports' };

/** The sidebar's routes (manifest.yml), as written after the global page's URL. */
export const ROUTES = { overview: 'overview', disruptions: 'disruptions', orders: 'orders', imports: 'imports' } as const;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A path relative to the app's URL, such as `/disruptions/<id>`, as a route. Anything unknown is the overview. */
export function parseRoute(pathname: string | undefined): Route {
  const parts = (pathname ?? '')
    .split(/[?#]/)[0]
    .split('/')
    .filter((p) => p !== '');
  const [first, second] = parts;
  if (first === ROUTES.disruptions) {
    if (second === undefined) return { page: 'disruptions' };
    let id: string;
    try {
      id = decodeURIComponent(second);
    } catch {
      return { page: 'disruptions' };
    }
    return ID.test(id) && parts.length === 2 ? { page: 'disruption', disruptionId: id } : { page: 'disruptions' };
  }
  if (first === ROUTES.orders && parts.length === 1) return { page: 'orders' };
  if (first === ROUTES.imports && parts.length === 1) return { page: 'imports' };
  return { page: 'overview' };
}

/** The path for a route, relative to the app's URL. */
export function routePath(route: Route): string {
  switch (route.page) {
    case 'overview':
      return `/${ROUTES.overview}`;
    case 'disruptions':
      return `/${ROUTES.disruptions}`;
    case 'disruption':
      return `/${ROUTES.disruptions}/${encodeURIComponent(route.disruptionId)}`;
    case 'orders':
      return `/${ROUTES.orders}`;
    case 'imports':
      return `/${ROUTES.imports}`;
  }
}

/** The page's name, for the browser tab and the sidebar it belongs to. */
export function routeTitle(route: Route): string {
  switch (route.page) {
    case 'overview':
      return 'Overview';
    case 'disruptions':
    case 'disruption':
      return 'Disruptions';
    case 'orders':
      return 'Production orders';
    case 'imports':
      return 'Imports and data quality';
  }
}

/**
 * The app's own URL (`https://site/jira/apps/<app>/<environment>`), from the page's full address and the
 * path the app is showing, for links that open a route in a new tab. Null when they don't line up.
 */
export function appUrl(location: unknown, pathname: string | undefined): string | null {
  if (typeof location !== 'string') return null;
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return null;
  }
  const path = url.pathname.replace(/\/+$/, '');
  const route = (pathname ?? '').replace(/\/+$/, '');
  if (route === '' || route === '/') return `${url.origin}${path}`;
  return path.endsWith(route) ? `${url.origin}${path.slice(0, path.length - route.length)}` : null;
}
