// A side menu for the sections of one disruption, styled like Jira's sidebar: each group is a row with a
// chevron that folds it away, its sections sit indented under it with an icon each, a count badge where a
// section has a count, the open section highlighted, and a button that hides the menu so the tables get
// the whole width. A folded group opens again when one of its sections is opened from elsewhere (such as
// "Review and approve"). The menu starts at the top of the page; the
// header (the title and actions) sits beside it, above the open section. UI Kit's Sidebar is
// for an app's routed pages, so this is built from Pressable rows. A section is drawn once it has been
// opened and is then only hidden, so it keeps its state and doesn't load again, as it did under Tabs.
// The menu, the title and the actions stay put while the section scrolls: UI Kit allows no sticky
// position, so the menu and each section get a height (pinnedHeight) and scroll on their own. A section
// opens at its top, and keeps where it was scrolled to when the planner comes back to it.

import React, { useState } from 'react';
import { Badge, Box, Button, Icon, Inline, Pressable, Stack, Text, xcss } from '@forge/react';

export type NavIcon = React.ComponentProps<typeof Icon>['glyph'];

export interface NavSection<K extends string> {
  key: K;
  label: string;
  /** Shown as a badge next to the label, such as the number of affected orders. */
  count?: number;
  /** Shown before the label, as in Jira's sidebar. */
  icon?: NavIcon;
  content: React.ReactNode;
}

export interface NavGroup<K extends string> {
  heading: string;
  sections: Array<NavSection<K>>;
}

/**
 * How tall the menu and the column beside it may be, so that Jira's page doesn't scroll and they stay put.
 * UI Kit allows no sticky position and drops vh and calc(), and its code can't read the window's height,
 * so this is worked out from the screen's: less the browser's own bars, Jira's top bar and the breadcrumbs.
 * Too tall and the page scrolls a little before they stop; too short and there is space under them.
 */
const BROWSER_BARS = 150;
/** Jira's top bar (48px) and the breadcrumbs with the space under them (48px). */
const ABOVE_MENU = 96;
/** The title and actions (32px) and the space under them (16px), above the open section. */
const HEADER = 48;

/** The screen's height without the operating system's own bars, where the UI Kit runtime has it; 0 if not. */
const screenHeight = () => (globalThis as { screen?: { availHeight?: number } }).screen?.availHeight ?? 0;

export function pinnedHeight(available: number): number {
  return Math.max(360, (available > 0 ? available - BROWSER_BARS : 700) - ABOVE_MENU);
}

const menu = (height: number) =>
  xcss({
    maxHeight: `${height}px`,
    overflowY: 'auto',
    width: '248px',
    minWidth: '248px',
    paddingInlineEnd: 'space.200',
    borderInlineEndWidth: 'border.width',
    borderRightStyle: 'solid',
    borderInlineEndColor: 'color.border',
  });

const row = xcss({
  width: '100%',
  borderRadius: 'radius.small',
  textAlign: 'left',
  backgroundColor: 'color.background.neutral.subtle',
  ':hover': { backgroundColor: 'color.background.neutral.subtle.hovered' },
});

const rowSelected = xcss({
  width: '100%',
  borderRadius: 'radius.small',
  textAlign: 'left',
  backgroundColor: 'color.background.selected',
  ':hover': { backgroundColor: 'color.background.selected.hovered' },
});

/** The open section takes the rest of the width, and may shrink below its tables' natural width. */
const body = xcss({ flexGrow: 1, minWidth: '0' });
const pinned = (height: number) => xcss({ maxHeight: `${height}px`, overflowY: 'auto' });
const pinnedBody = (height: number) => xcss({ flexGrow: 1, minWidth: '0', maxHeight: `${height}px`, overflowY: 'auto' });
const hidden = xcss({ display: 'none' });

interface Props<K extends string> {
  groups: Array<NavGroup<K>>;
  selected: K;
  onSelect: (key: K) => void;
  /** Shown above whichever section is open: the page's title and actions. */
  header?: React.ReactNode;
}

export function SectionNav<K extends string>({ groups, selected, onSelect, header }: Props<K>) {
  const [open, setOpen] = useState(true);
  const [height] = useState(() => pinnedHeight(screenHeight()));
  const [visited, setVisited] = useState<ReadonlySet<K>>(() => new Set([selected]));
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const [shown, setShown] = useState(selected);
  // Opening a section adds it to the ones drawn and unfolds its group; state updates during render, so
  // they apply at once.
  if (!visited.has(selected)) setVisited(new Set([...visited, selected]));
  if (shown !== selected) {
    setShown(selected);
    const group = groups.find((g) => g.sections.some((s) => s.key === selected));
    if (group && folded.has(group.heading)) setFolded(new Set([...folded].filter((h) => h !== group.heading)));
  }
  const toggle = (heading: string) => setFolded(folded.has(heading) ? new Set([...folded].filter((h) => h !== heading)) : new Set([...folded, heading]));
  const sections = groups.flatMap((g) => g.sections);
  const current = sections.find((s) => s.key === selected);

  const content = (
    <Box xcss={open ? pinnedBody(height) : body}>
      <Stack space="space.200">
        {header ?? null}
        {/* Each section scrolls on its own, so one opens at its top and keeps its place when the planner comes back. */}
        {sections
          .filter((s) => s.key === selected || visited.has(s.key))
          .map((s) => (
            <Box key={s.key} xcss={s.key !== selected ? hidden : open && header ? pinned(height - HEADER) : undefined}>
              {s.content}
            </Box>
          ))}
      </Stack>
    </Box>
  );

  if (!open) {
    return (
      <Stack space="space.100">
        <Box>
          <Button appearance="subtle" spacing="compact" iconBefore="chevron-right" onClick={() => setOpen(true)}>
            {current ? `Show menu · ${current.label}${current.count === undefined ? '' : ` (${current.count})`}` : 'Show menu'}
          </Button>
        </Box>
        {content}
      </Stack>
    );
  }

  return (
    <Inline space="space.300" alignBlock="start">
      <Box xcss={menu(height)}>
        <Stack space="space.200">
          {groups.map((group) => {
            const open = !folded.has(group.heading);
            return (
              <Stack key={group.heading} space="space.025">
                <Pressable testId="qorren-section-group" xcss={row} paddingInline="space.100" paddingBlock="space.075" onClick={() => toggle(group.heading)}>
                  <Inline space="space.100" alignBlock="center">
                    <Icon glyph={open ? 'chevron-down' : 'chevron-right'} label={open ? `Fold ${group.heading}` : `Unfold ${group.heading}`} size="small" color="color.text.subtle" />
                    <Text weight="medium">{group.heading}</Text>
                  </Inline>
                </Pressable>
                {open
                  ? group.sections.map((s) => (
                      <Box key={s.key} paddingInlineStart="space.300">
                        <Pressable testId="qorren-section-row" xcss={s.key === selected ? rowSelected : row} paddingInline="space.100" paddingBlock="space.075" onClick={() => onSelect(s.key)}>
                          <Inline spread="space-between" alignBlock="center" space="space.100">
                            <Inline space="space.100" alignBlock="center">
                              {s.icon ? <Icon glyph={s.icon} label="" size="small" color={s.key === selected ? 'color.text.selected' : 'color.text.subtle'} /> : null}
                              <Text weight={s.key === selected ? 'medium' : 'regular'} color={s.key === selected ? 'color.text.selected' : 'color.text'}>
                                {s.label}
                              </Text>
                            </Inline>
                            {s.count === undefined ? null : <Badge appearance={s.key === selected ? 'primary' : 'default'}>{s.count}</Badge>}
                          </Inline>
                        </Pressable>
                      </Box>
                    ))
                  : null}
              </Stack>
            );
          })}
          <Box>
            <Button appearance="subtle" spacing="compact" iconBefore="chevron-left" onClick={() => setOpen(false)}>
              Hide menu
            </Button>
          </Box>
        </Stack>
      </Box>
      {content}
    </Inline>
  );
}
