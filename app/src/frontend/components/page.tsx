// The building blocks every Qorren page shares, so the pages look like Jira's own: a page header (breadcrumbs,
// title, status and actions on the right), cards with a quiet border, figure tiles, label-and-value
// details, and links that open another Qorren page. UI Kit only: Jira supplies the font, the component
// shapes and dark mode.

import React from 'react';
import { Box, Breadcrumbs, BreadcrumbsItem, Heading, Inline, Pressable, Stack, Text, xcss } from '@forge/react';
import { useProductContext } from '@forge/react';
import { useNavigation } from '../router';
import { appUrl, routePath, type Route } from '../routing';

export interface Crumb {
  text: string;
  route?: Route;
}

/**
 * The app's own URL, once worked out. The page's address may stay the one the app loaded with while the
 * router moves on, so the first address and path that line up are kept.
 */
let knownBase: string | null = null;

/** A crumb's link, when the page's address is known: Breadcrumbs take an address, not a click. */
function useHref(): (route: Route) => string | undefined {
  const { pathname } = useNavigation();
  const location = (useProductContext()?.extension as { location?: unknown } | undefined)?.location;
  const base = appUrl(location, pathname) ?? knownBase;
  if (base) knownBase = base;
  return (route) => (base ? `${base}${routePath(route)}` : undefined);
}

interface PageHeaderProps {
  title: string;
  /**
   * The pages above this one, not the page itself: the title names it, as on Jira's own pages. UI Kit's
   * Breadcrumbs put a separator after the last item too, so the trail reads on into the title.
   */
  breadcrumbs?: Crumb[];
  /** Lozenges and short facts under the title. */
  meta?: React.ReactNode;
  /** Buttons on the right, the primary one last. */
  actions?: React.ReactNode;
  description?: string;
}

/** The breadcrumbs alone, for a page that puts its header somewhere other than the top (a disruption). */
export const PageCrumbs = ({ items }: { items: Crumb[] }) => {
  const href = useHref();
  return (
    <Breadcrumbs>
      {items.map((c) => (
        <BreadcrumbsItem key={c.text} text={c.text} href={c.route ? href(c.route) : undefined} />
      ))}
    </Breadcrumbs>
  );
};

export const PageHeader = ({ title, breadcrumbs, meta, actions, description }: PageHeaderProps) => (
  <Stack space="space.150">
    {breadcrumbs ? <PageCrumbs items={breadcrumbs} /> : null}
    <Inline space="space.200" rowSpace="space.150" alignBlock="start" spread="space-between" shouldWrap>
      <Stack space="space.100">
        <Heading as="h1" size="large">
          {title}
        </Heading>
        {meta ? (
          <Inline space="space.100" rowSpace="space.050" alignBlock="center" shouldWrap>
            {meta}
          </Inline>
        ) : null}
      </Stack>
      {actions ? (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {actions}
        </Inline>
      ) : null}
    </Inline>
    {description ? <Text color="color.text.subtle">{description}</Text> : null}
  </Stack>
);

/** A part of a page under its own heading, with an optional link or button on the right. */
export const PageSection = ({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) => (
  <Stack space="space.150">
    <Inline spread="space-between" alignBlock="center" space="space.100">
      <Heading as="h2" size="small">
        {title}
      </Heading>
      {action ?? null}
    </Inline>
    {children}
  </Stack>
);

const card = xcss({
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  borderRadius: 'radius.large',
  backgroundColor: 'elevation.surface',
});

const TONES = {
  neutral: xcss({ borderColor: 'color.border' }),
  success: xcss({ borderColor: 'color.border.success', borderInlineStartWidth: 'border.width.selected' }),
  warning: xcss({ borderColor: 'color.border.warning', borderInlineStartWidth: 'border.width.selected' }),
  discovery: xcss({ borderColor: 'color.border.discovery', borderInlineStartWidth: 'border.width.selected' }),
} as const;

export type Tone = keyof typeof TONES;

/** A bordered card. A tone other than neutral adds a coloured edge: green for the engine's answer, amber for what needs action, purple for Rovo. */
export const Card = ({ tone = 'neutral', children, testId }: { tone?: Tone; children: React.ReactNode; testId?: string }) => (
  <Box xcss={[card, TONES[tone]]} padding="space.200" testId={testId}>
    {children}
  </Box>
);

const tile = xcss({ flexGrow: 1, minWidth: '170px' });

/** One figure: a label, the figure large, and a line under it. */
export const StatTile = ({ label, value, hint, tone = 'neutral' }: { label: string; value: string; hint?: string; tone?: Tone }) => (
  <Box xcss={tile}>
    <Card tone={tone}>
      <Stack space="space.050">
        <Text size="small" weight="medium" color="color.text.subtle">
          {label}
        </Text>
        <Heading as="h3" size="xlarge">
          {value}
        </Heading>
        {hint ? (
          <Text size="small" color="color.text.subtlest">
            {hint}
          </Text>
        ) : null}
      </Stack>
    </Card>
  </Box>
);

/** A row of tiles that wraps on a narrow page. */
export const Tiles = ({ children }: { children: React.ReactNode }) => (
  <Inline space="space.150" rowSpace="space.150" shouldWrap alignBlock="stretch">
    {children}
  </Inline>
);

const field = xcss({ width: '200px' });
const wideField = xcss({ width: '100%' });

/**
 * Label and value pairs, like a Jira work item's fields: short ones side by side in even columns, a wide
 * one (a sentence or a list) on a row of its own. Each label sits close above its value, in bold and a size
 * larger, and the pairs keep more space between them than within, so each reads as one group.
 */
export const Fields = ({ items }: { items: Array<{ label: string; value: React.ReactNode; wide?: boolean }> }) => (
  <Inline space="space.400" rowSpace="space.300" shouldWrap>
    {items.map((f) => (
      <Box key={f.label} xcss={f.wide ? wideField : field}>
        <Stack space="space.050">
          {/* Each in its own Box: Jira's page styles put a 12px margin on a paragraph that follows another. */}
          <Box>
            <Text size="large" weight="bold">
              {f.label}
            </Text>
          </Box>
          <Box>{typeof f.value === 'string' ? <Text>{f.value}</Text> : f.value}</Box>
        </Stack>
      </Box>
    ))}
  </Inline>
);

const link = xcss({
  backgroundColor: 'color.background.neutral.subtle',
  padding: 'space.0',
  textAlign: 'left',
  ':hover': { textDecoration: 'underline' },
});

/** Text that opens another Qorren page, in the link colour. */
export const RouteLink = ({ route, children, weight }: { route: Route; children: string; weight?: 'regular' | 'medium' | 'bold' }) => {
  const { navigate } = useNavigation();
  return (
    <Pressable xcss={link} onClick={() => navigate(route)}>
      <Text color="color.link" weight={weight}>
        {children}
      </Text>
    </Pressable>
  );
};
