// The three steps from a disruption to a decision, under the Disruption Issue boxes: an illustration, what
// the step is, where this disruption stands on it, and a button that opens its section. It fills the space
// under the boxes the way Jira's own "get started" panels do, and points the planner to the next place to go.

import React from 'react';
import { Box, Button, Heading, Image, Inline, Stack, Text, xcss } from '@forge/react';
import type { DisruptionDetail, ScenarioCard } from '../../../shared/planning';
import { Card } from '../page';
import whatBreaks from '../../assets/step-what-breaks.svg';
import compare from '../../assets/step-compare.svg';
import approve from '../../assets/step-approve.svg';

/** The sections a step opens. */
export type StepSection = 'AFFECTED' | 'OPTIONS' | 'APPROVAL';

interface Step {
  image: string;
  alt: string;
  title: string;
  text: string;
  button: string;
  section: StepSection;
}

/** An even share of the row, as the summary boxes are. */
const column = xcss({ flexGrow: 1, width: '0px', minWidth: '0' });
/**
 * The illustrations' height. With the boxes above, the steps and their buttons fit a 1280 by 800 screen in
 * full screen (F11), so the whole Disruption Issue shows without scrolling.
 */
export const STEP_IMAGE_HEIGHT = 110;

const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

export function steps(detail: DisruptionDetail, feasibleCount: number, approved: ScenarioCard | undefined): Step[] {
  const computed = detail.state === 'COMPUTED';
  return [
    {
      image: whatBreaks,
      alt: 'A card of orders, one of them broken, with a warning',
      title: '1. See what breaks',
      text: computed ? `${plural(detail.affectedOrders.length, 'order')} affected, and what breaks for each.` : 'Shown once Qorren has checked the original plan.',
      button: 'See affected orders',
      section: 'AFFECTED',
    },
    {
      image: compare,
      alt: 'Scenario cards side by side, ranked, one of them unable to run',
      title: '2. Compare the scenarios',
      text: computed
        ? `${plural(feasibleCount, 'feasible scenario')}, ranked by the engine and checked by its validator.`
        : 'Qorren schedules four ways to recover, then checks and ranks them.',
      button: 'Open Scenario Analysis',
      section: 'OPTIONS',
    },
    {
      image: approve,
      alt: 'An approved decision that creates Jira work items',
      title: '3. Approve and act',
      text: approved ? `${approved.name} is approved. Its follow-up work items are under Final approval.` : 'Approve a scenario, then create its follow-up Jira work items.',
      button: 'Go to final approval',
      section: 'APPROVAL',
    },
  ];
}

interface Props {
  detail: DisruptionDetail;
  feasibleCount: number;
  approved: ScenarioCard | undefined;
  onOpen: (section: StepSection) => void;
}

export const DecisionSteps = ({ detail, feasibleCount, approved, onOpen }: Props) => (
  <Card testId="qorren-steps">
    <Stack space="space.200">
      <Heading as="h2" size="medium">
        From disruption to decision in 3 steps
      </Heading>
      <Inline space="space.300" alignBlock="start">
        {steps(detail, feasibleCount, approved).map((s) => (
          <Box key={s.section} xcss={column}>
            <Stack space="space.100">
              <Image src={s.image} alt={s.alt} height={STEP_IMAGE_HEIGHT} />
              <Box>
                <Text size="large" weight="bold">
                  {s.title}
                </Text>
              </Box>
              <Box>
                <Text color="color.text.subtle">{s.text}</Text>
              </Box>
              <Box>
                <Button onClick={() => onOpen(s.section)}>{s.button}</Button>
              </Box>
            </Stack>
          </Box>
        ))}
      </Inline>
    </Stack>
  </Card>
);
