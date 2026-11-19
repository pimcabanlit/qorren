// A side menu for the sections of one disruption, styled like Jira's sidebar: grouped rows under small
// subtle headings, a count badge where a section has a count, the open section highlighted, and a button
// that hides the menu so the tables get the whole width. The menu starts at the top of the page; the
// header (the title and actions) sits beside it, above the open section. UI Kit's Sidebar is
// for an app's routed pages, so this is built from Pressable rows. A section is drawn once it has been
// opened and is then only hidden, so it keeps its state and doesn't load again, as it did under Tabs.

import React, { useState } from 'react';
import { Badge, Box, Button, Inline, Pressable, Stack, Text, xcss } from '@forge/react';

export interface NavSection<K extends string> {
  key: K;
  label: string;
  /** Shown as a badge next to the label, such as the number of affected orders. */
  count?: number;
  content: React.ReactNode;
}

export interface NavGroup<K extends string> {
  heading: string;
  sections: Array<NavSection<K>>;
}

const menu = xcss({
  width: '232px',
  minWidth: '232px',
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
  const [visited, setVisited] = useState<ReadonlySet<K>>(() => new Set([selected]));
  // Opening a section adds it to the ones drawn; a state update during render, so it applies at once.
  if (!visited.has(selected)) setVisited(new Set([...visited, selected]));
  const sections = groups.flatMap((g) => g.sections);
  const current = sections.find((s) => s.key === selected);

  const content = (
    <Box xcss={body}>
      <Stack space="space.200">
        {header ?? null}
        <Box>
          {sections
            .filter((s) => s.key === selected || visited.has(s.key))
            .map((s) => (
              <Box key={s.key} xcss={s.key === selected ? undefined : hidden}>
                {s.content}
              </Box>
            ))}
        </Box>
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
      <Box xcss={menu}>
        <Stack space="space.200">
          {groups.map((group) => (
            <Stack key={group.heading} space="space.025">
              <Box paddingInline="space.100" paddingBlockEnd="space.050">
                <Text size="small" weight="bold" color="color.text.subtle">
                  {group.heading}
                </Text>
              </Box>
              {group.sections.map((s) => (
                <Pressable key={s.key} testId="qorren-section-row" xcss={s.key === selected ? rowSelected : row} paddingInline="space.100" paddingBlock="space.075" onClick={() => onSelect(s.key)}>
                  <Inline spread="space-between" alignBlock="center" space="space.100">
                    <Text weight={s.key === selected ? 'medium' : 'regular'} color={s.key === selected ? 'color.text.selected' : 'color.text'}>
                      {s.label}
                    </Text>
                    {s.count === undefined ? null : <Badge appearance={s.key === selected ? 'primary' : 'default'}>{s.count}</Badge>}
                  </Inline>
                </Pressable>
              ))}
            </Stack>
          ))}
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
