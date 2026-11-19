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

/** A head cell's content on the band. The last cell's band bleeds to the left only (see above). */
export const HeadCell = ({ children, last = false }: { children?: React.ReactNode; last?: boolean }) => {
  const cell = (
    <Bleed inline="space.100" block="space.050">
      <Box backgroundColor="elevation.surface.sunken" paddingInline="space.100" paddingBlock="space.050" xcss={band}>
        {children}
      </Box>
    </Bleed>
  );
  return last ? <Box paddingInlineEnd="space.100">{cell}</Box> : cell;
};

type HeadCellSpec = { key: string; content: React.ReactNode } & Record<string, unknown>;

/** A DynamicTable head with every cell on the band. A plain name takes the head's own type. */
export const tableHead = (cells: HeadCellSpec[]) => ({
  cells: cells.map((cell, i) => ({ ...cell, content: <HeadCell last={i === cells.length - 1}>{cell.content}</HeadCell> })),
});

/** A cell's content against the cell's right edge, for numbers, as Jira aligns them. */
export const End = ({ children }: { children: React.ReactNode }) => (
  <Inline alignInline="end">
    {children}
  </Inline>
);

const scroll = xcss({ overflowX: 'auto' });
const wide = xcss({ minWidth: '1150px' });

/**
 * A table with many columns: it keeps at least the width its column names need on one or two lines, and
 * scrolls sideways in a narrower space rather than squeezing them.
 */
export const WideTable = ({ children }: { children: React.ReactNode }) => (
  <Box xcss={scroll}>
    <Box xcss={wide}>{children}</Box>
  </Box>
);
