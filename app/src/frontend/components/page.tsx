// The building blocks every Qorren page shares, so the pages look like Jira's own: a page header (breadcrumbs,
// title, status and actions on the right), cards with a quiet border, figure tiles, summary boxes (a fact
// with its icon, as on Jira's summary page), and links that open another Qorren page. UI Kit only: Jira
// supplies the font, the component shapes and dark mode.

import React from 'react';
import { Box, Breadcrumbs, BreadcrumbsItem, Heading, Icon, Inline, Pressable, Stack, Text, xcss } from '@forge/react';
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

/**
 * A card's look, one style per tone. A Box takes one xcss style, not a list: Jira drops a list, and the
 * card would show no border at all.
 */
const cardStyle = {
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  borderRadius: 'radius.large',
  backgroundColor: 'elevation.surface',
} as const;

const TONES = {
  neutral: xcss(cardStyle),
  success: xcss({ ...cardStyle, borderColor: 'color.border.success', borderInlineStartWidth: 'border.width.selected' }),
  warning: xcss({ ...cardStyle, borderColor: 'color.border.warning', borderInlineStartWidth: 'border.width.selected' }),
  discovery: xcss({ ...cardStyle, borderColor: 'color.border.discovery', borderInlineStartWidth: 'border.width.selected' }),
  /**
   * Jira's own card: a thin border on all four sides and a soft shadow under it. The border is a real one:
   * a shadow alone draws the edge just outside the box, and a section that scrolls cuts it off at the sides.
   */
  raised: xcss({ ...cardStyle, backgroundColor: 'elevation.surface.raised', boxShadow: 'elevation.shadow.raised' }),
} as const;

export type Tone = keyof typeof TONES;

/**
 * A bordered card. Success, warning and discovery add a coloured edge: green for a decision taken, amber
 * for what needs action, purple for Rovo. Raised is Jira's own card, a border with a soft shadow under it:
 * the Scenario Analysis sections.
 */
export const Card = ({ tone = 'neutral', children, testId }: { tone?: Tone; children: React.ReactNode; testId?: string }) => (
  <Box xcss={TONES[tone]} padding="space.200" testId={testId}>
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

const summaryBox = xcss({
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  borderRadius: 'radius.large',
  backgroundColor: 'elevation.surface',
  height: '100%',
});
const summaryIcon = xcss({ borderRadius: 'radius.medium', backgroundColor: 'elevation.surface.sunken', minWidth: '40px' });
const summaryText = xcss({ flexGrow: 1, minWidth: '0' });

export type SummaryIcon = React.ComponentProps<typeof Icon>['glyph'];

export interface SummaryItem {
  icon: SummaryIcon;
  /** The fact itself, in bold; a long one (a sentence or a list) can set plain to keep it in regular type. */
  value: React.ReactNode;
  /** What the fact is, under it. */
  label: string;
  plain?: boolean;
}

/**
 * One fact as a box, like the boxes on Jira's summary page: an icon on a quiet tile, the fact in bold and
 * what it is under it, in a smaller, subtle type.
 */
export const SummaryBox = ({ icon, value, label, plain = false }: SummaryItem) => (
  <Box xcss={summaryBox} padding="space.200">
    <Inline space="space.150" alignBlock="center">
      <Box xcss={summaryIcon} padding="space.100">
        <Icon glyph={icon} label="" color="color.icon.subtle" />
      </Box>
      <Box xcss={summaryText}>
        <Stack space="space.050">
          <Box>{typeof value === 'string' ? <Text size="large" weight={plain ? 'regular' : 'bold'}>{value}</Text> : value}</Box>
          <Box>
            <Text color="color.text.subtle">{label}</Text>
          </Box>
        </Stack>
      </Box>
    </Inline>
  </Box>
);

/** An even share of the row: every column starts from no width and grows by the same amount. */
const summaryColumn = xcss({ flexGrow: 1, width: '0px', minWidth: '0' });

/**
 * Boxes side by side in even columns, all of one row's height. UI Kit has no grid, so each box is an even
 * share of an Inline.
 */
export const SummaryBoxes = ({ items }: { items: SummaryItem[] }) => (
  <Inline space="space.200" alignBlock="stretch">
    {items.map((item) => (
      <Box key={item.label} xcss={summaryColumn}>
        <SummaryBox {...item} />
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
