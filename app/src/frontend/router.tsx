// Routing inside the global page. Jira's sidebar changes the address; view.createHistory() reads it and
// tells the app when it changes, and the app's own links push a new path the same way, so the browser's
// back button and Jira's sidebar both work. Where there is no history (the tests), routes are kept in
// memory. The page's tab title follows the page.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { view } from '@forge/bridge';
import { parseRoute, routePath, routeTitle, type Route } from './routing';

type History = Awaited<ReturnType<typeof view.createHistory>>;

export interface Navigation {
  route: Route;
  navigate: (route: Route, options?: { replace?: boolean }) => void;
  /** The path the app is showing, relative to its own URL. */
  pathname: string;
}

const RouterContext = createContext<Navigation | null>(null);

/** Gets the page's history, or null where there is none. */
async function openHistory(): Promise<History | null> {
  try {
    return typeof view?.createHistory === 'function' ? await view.createHistory() : null;
  } catch (error) {
    console.error('Could not read the page address', error);
    return null;
  }
}

export const RouterProvider = ({ initial, children }: { initial?: Route; children: React.ReactNode }) => {
  const [history, setHistory] = useState<History | null>();
  const [pathname, setPathname] = useState(() => routePath(initial ?? { page: 'overview' }));

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void openHistory().then((h) => {
      if (cancelled) return;
      setHistory(h);
      if (!h) return;
      setPathname(h.location.pathname);
      unlisten = h.listen((location) => setPathname(location.pathname));
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const route = useMemo(() => parseRoute(pathname), [pathname]);

  useEffect(() => {
    if (typeof view?.changeWindowTitle !== 'function') return;
    view.changeWindowTitle(`${routeTitle(route)} · Qorren`).catch((error: unknown) => console.error('Could not set the page title', error));
  }, [route]);

  const navigate = useCallback(
    (next: Route, options?: { replace?: boolean }) => {
      const path = routePath(next);
      if (history) {
        if (options?.replace) history.replace(path);
        else history.push(path);
      } else setPathname(path);
    },
    [history],
  );

  const value = useMemo(() => ({ route, navigate, pathname }), [route, navigate, pathname]);
  // Until the address is read, nothing is shown: the first page drawn is the one asked for.
  if (history === undefined) return null;
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
};

export function useNavigation(): Navigation {
  const navigation = useContext(RouterContext);
  if (!navigation) throw new Error('useNavigation needs a RouterProvider');
  return navigation;
}
