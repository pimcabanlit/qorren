// One look for every table head: a tinted band, with each column name in the table head's own type
// (small, bold, subtle). DynamicTable has no setting for the head's background, so each cell's content
// is a tinted Box that bleeds over the cell's padding. A cell grows to fit its content, so every Box
// has the same fixed height, two lines of text; a longer name is cut short with an ellipsis.

import React from 'react';
import { Bleed, Box, Text, xcss } from '@forge/react';

/** Two lines of small text (16px each) and the cell's 4px padding above and below. */
const band = xcss({ height: '40px' });

/** A column name, in the head's type. Use it inside a Tooltip when the column explains itself on hover. */
export const HeadText = ({ children }: { children: string }) => (
  <Text size="small" weight="bold" color="color.text.subtle" maxLines={2}>
    {children}
  </Text>
);

/** A head cell's content on the tinted band. */
export const HeadCell = ({ children }: { children?: React.ReactNode }) => (
  <Bleed inline="space.100" block="space.050">
    <Box backgroundColor="color.background.accent.blue.subtlest" paddingInline="space.100" paddingBlock="space.050" xcss={band}>
      {typeof children === 'string' ? <HeadText>{children}</HeadText> : children}
    </Box>
  </Bleed>
);

type HeadCellSpec = { key: string; content: React.ReactNode } & Record<string, unknown>;

/** A DynamicTable head with every cell on the band. Text content gets the head's type. */
export const tableHead = (cells: HeadCellSpec[]) => ({
  cells: cells.map((cell) => ({ ...cell, content: <HeadCell>{cell.content}</HeadCell> })),
});
