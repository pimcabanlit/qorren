// How tall the disruption page's side menu and open section may be (SectionNav), from what the UI Kit
// runtime knows of the window and the screen. Pure, so it can be tested without Forge.

/**
 * How tall the menu and the column beside it may be, so that Jira's page doesn't scroll and they stay put.
 * UI Kit allows no sticky position and drops vh and calc(), and its code can't read the page's height, so
 * this is worked out from the browser window's (outerHeight) or, where that isn't known, the screen's: less
 * the browser's own bars, Jira's top bar and the breadcrumbs. In full screen (F11) the window fills the
 * screen and has no bars, so the page gets all of it. Full screen is read from the browser's display mode,
 * which the app's frame shares with Jira's page: on a scaled laptop screen the window's height and the
 * screen's need not match exactly. Too tall and the page scrolls a little before they
 * stop; too short and there is space under them.
 */
const BROWSER_BARS = 150;
/** Jira's top bar (48px) and the breadcrumbs with the space under them (48px). */
const ABOVE_MENU = 96;

/** What the UI Kit runtime knows of the window and the screen; 0 where it doesn't. */
export interface WindowSize {
  /** The browser window's height, its bars included. */
  outerHeight: number;
  /** The screen's height, and that without the operating system's own bars (the taskbar or dock). */
  screenHeight: number;
  availHeight: number;
  /** The browser is in full screen, by its display mode. */
  fullScreen: boolean;
}

export const windowSize = (): WindowSize => {
  const g = globalThis as {
    outerHeight?: number;
    screen?: { height?: number; availHeight?: number };
    matchMedia?: (query: string) => { matches: boolean };
  };
  return {
    outerHeight: g.outerHeight ?? 0,
    screenHeight: g.screen?.height ?? 0,
    availHeight: g.screen?.availHeight ?? 0,
    fullScreen: g.matchMedia?.('(display-mode: fullscreen)').matches ?? false,
  };
};

/** The height of the browser's page area, or 0 if nothing is known. */
export function pageHeight({ outerHeight, screenHeight, availHeight, fullScreen }: WindowSize): number {
  // Full screen: the page has the whole screen, with no browser bars. Where the display mode isn't known,
  // a window exactly the screen's height is full screen. A maximised window is not: it is a little taller
  // than the space it is given (Windows) or shorter than the screen (macOS).
  if (fullScreen || (outerHeight > 0 && outerHeight === screenHeight)) return screenHeight || outerHeight;
  // A maximised window can report a few pixels more than the screen leaves it.
  const window = outerHeight > 0 && availHeight > 0 ? Math.min(outerHeight, availHeight) : outerHeight || availHeight;
  return window > 0 ? window - BROWSER_BARS : 0;
}

export function pinnedHeight(page: number): number {
  return Math.max(360, (page > 0 ? page : 700) - ABOVE_MENU);
}
