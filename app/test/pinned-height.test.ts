import { describe, expect, it } from 'vitest';
import { pageHeight, pinnedHeight } from '../src/frontend/components/disruptions/pinned-height';

// A 1080-pixel screen whose taskbar takes 40.
const screen = { screenHeight: 1080, availHeight: 1040, fullScreen: false };

describe('the pinned menu and section height', () => {
  it('gives the page the whole screen in full screen (F11), with no browser bars', () => {
    expect(pageHeight({ ...screen, outerHeight: 1080 })).toBe(1080);
    expect(pinnedHeight(pageHeight({ ...screen, outerHeight: 1080 }))).toBe(984);
  });

  it("gives the page the whole screen when the browser's display mode says full screen, whatever the window reports", () => {
    // A laptop screen scaled to 150%: 800 pixels high, the taskbar takes 48.
    const laptop = { screenHeight: 800, availHeight: 752, fullScreen: true };
    expect(pageHeight({ ...laptop, outerHeight: 801 })).toBe(800);
    expect(pageHeight({ ...laptop, outerHeight: 0 })).toBe(800);
    expect(pageHeight({ ...laptop, outerHeight: 800, screenHeight: 0, availHeight: 0 })).toBe(800);
    expect(pageHeight({ ...laptop, fullScreen: false, outerHeight: 801 })).toBe(602);
  });

  it("takes the browser's bars off a maximised window, which can report a little more than the screen leaves it", () => {
    expect(pageHeight({ ...screen, outerHeight: 1056 })).toBe(890);
    expect(pageHeight({ ...screen, outerHeight: 1040 })).toBe(890);
    // With the taskbar hidden, a maximised window is taller than the screen: not full screen.
    expect(pageHeight({ screenHeight: 1080, availHeight: 1080, outerHeight: 1096, fullScreen: false })).toBe(930);
  });

  it('follows a window smaller than the screen', () => {
    expect(pageHeight({ ...screen, outerHeight: 752 })).toBe(602);
  });

  it("falls back on the screen when the window's height isn't known, and on a fixed height when nothing is", () => {
    expect(pageHeight({ ...screen, outerHeight: 0 })).toBe(890);
    expect(pageHeight({ outerHeight: 0, screenHeight: 0, availHeight: 0, fullScreen: false })).toBe(0);
    expect(pinnedHeight(0)).toBe(604);
  });

  it('never goes below 360 pixels', () => {
    expect(pinnedHeight(300)).toBe(360);
  });
});
