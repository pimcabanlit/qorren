// One look for every table head: a neutral band, like Jira's list views, with each column name in the
// table head's own type (small, bold, subtle). DynamicTable has no setting for the head's background, so each cell's content
// is a sunken Box that bleeds over the cell's padding. The last cell has no padding on its outer side, so
// its band stops at the table's edge rather than pushing the page sideways. A cell grows to fit its content, so every Box has
// the same height, two lines of text. A name is never cut short: it is plain text, not Text, because
// Text lets a word break anywhere, and a wide table scrolls sideways instead (WideTable).

import React from 'react';
import { Bleed, Box, Inline, xcss } from '@forge/react';

/** Two lines of small text (16px each) and the cell's 4px padding above and below. */
const band = xcss({ height: '40px' });

/** A column name, in the head's own type. Use it inside a Tooltip when the column explains itself on hover. */
export const HeadText = ({ children }: { children: string }) => <Box>{children}</Box>;

/**
 * A head cell's content on the band. The last cell's band bleeds to the left only (see above). An inset
 * first cell keeps its name in from the table's edge, in line with body cells in an Inset.
 */
export const HeadCell = ({ children, last = false, inset = false }: { children?: React.ReactNode; last?: boolean; inset?: boolean }) => {
  const cell = (
    <Bleed inline="space.100" block="space.050">
      <Box
        backgroundColor="elevation.surface.sunken"
        paddingInlineStart={inset ? 'space.200' : 'space.100'}
        paddingInlineEnd="space.100"
        paddingBlock="space.050"
        xcss={band}
      >
        {children}
      </Box>
    </Bleed>
  );
  return last ? <Box paddingInlineEnd="space.100">{cell}</Box> : cell;
};

type HeadCellSpec = { key: string; content: React.ReactNode } & Record<string, unknown>;

/**
 * A DynamicTable head with every cell on the band. A plain name takes the head's own type. With inset, the
 * first column's name keeps a little space from the table's edge: for a table whose rows can be
 * highlighted, with each first cell in an Inset, so its text doesn't touch the highlight's edge.
 */
export const tableHead = (cells: HeadCellSpec[], { inset = false }: { inset?: boolean } = {}) => ({
  cells: cells.map((cell, i) => ({
    ...cell,
    content: (
      <HeadCell last={i === cells.length - 1} inset={inset && i === 0}>
        {cell.content}
      </HeadCell>
    ),
  })),
});

/** A first cell's content, in from the table's edge, under an inset head (tableHead). */
export const Inset = ({ children }: { children: React.ReactNode }) => <Box paddingInlineStart="space.100">{children}</Box>;

/** A cell's content against the cell's right edge, for numbers, as Jira aligns them. */
export const End = ({ children }: { children: React.ReactNode }) => (
  <Inline alignInline="end">
    {children}
  </Inline>
);

const scroll = xcss({ overflowX: 'auto' });
// DynamicTable always leaves 24px under the table for its page buttons. On one page there are none, so this
// takes the space back and a card ends as close under the table as it starts above it.
const scrollOnePage = xcss({ overflowX: 'auto', marginBlockEnd: 'space.negative.300' });
/** xcss takes fixed styles only, so each width a table needs is one of these. */
const MIN_WIDTHS = {
  '1150px': xcss({ minWidth: '1150px' }),
  '840px': xcss({ minWidth: '840px' }),
} as const;

/**
 * A table with many columns: it keeps at least the width its column names need on one or two lines, and
 * scrolls sideways in a narrower space rather than squeezing them. The width is what its columns need:
 * the options' nine, or fewer. Say when the rows run to more than one page, so the page buttons keep their space.
 */
export const WideTable = ({ children, minWidth = '1150px', onePage = true }: { children: React.ReactNode; minWidth?: keyof typeof MIN_WIDTHS; onePage?: boolean }) => (
  <Box xcss={onePage ? scrollOnePage : scroll}>
    <Box xcss={MIN_WIDTHS[minWidth]}>{children}</Box>
  </Box>
);
