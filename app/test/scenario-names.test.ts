// Older scenario sets were stored as "Disrupted plan" and with a letter before each option's name ("B · Earliest
// due date first", later "Option B · Earliest due date first"); every read shows today's names, "Original plan"
// and "Earliest due date first", and leaves what-ifs alone.

import { describe, expect, it } from 'vitest';
import { currentRecommendationText, currentScenarioName } from '../src/shared/planning';

describe('scenario names', () => {
  it('calls the stored "Disrupted plan" the original plan', () => {
    expect(currentScenarioName('Disrupted plan')).toBe('Original plan');
  });

  it('drops the letter that older sets put before an option name', () => {
    expect(currentScenarioName('B · Earliest due date first')).toBe('Earliest due date first');
    expect(currentScenarioName('Option D · Move to other machines')).toBe('Move to other machines');
  });

  it('leaves names that are already current, and what-ifs, as they are', () => {
    expect(currentScenarioName('Earliest due date first')).toBe('Earliest due date first');
    expect(currentScenarioName('Original plan')).toBe('Original plan');
    expect(currentScenarioName('What-if 9 · MO-1002 op 10 (ASM) on CNC-01')).toBe('What-if 9 · MO-1002 op 10 (ASM) on CNC-01');
  });

  it('says how many feasible options the set has now, when a later what-if added one', () => {
    const stored = 'x is the best feasible option: 0 late orders. It ranks first of 4 feasible options. The original plan has 0 late orders.';
    expect(currentRecommendationText(stored, 5)).toBe('x is the best feasible option: 0 late orders. It ranks first of 5 feasible options. The original plan has 0 late orders.');
    expect(currentRecommendationText(stored, 1)).toBe('x is the best feasible option: 0 late orders. It is the only feasible option. The original plan has 0 late orders.');
    expect(currentRecommendationText('x is the best feasible option: y. It is the only feasible option. z', 2)).toBe('x is the best feasible option: y. It ranks first of 2 feasible options. z');
    expect(currentRecommendationText(stored)).toBe(stored);
  });

  it('brings an older recommendation up to date, and leaves a current one alone', () => {
    const older = 'B · Earliest due date first is the best feasible option: 0 late orders. It ranks first of 4 feasible options. The disrupted plan cannot run as it is: 1 error, 1 warning.';
    const current =
      'Earliest due date first is the best feasible option: 0 late orders. It ranks first of 4 feasible options. ' +
      "Keeping the original plan is not an option: it breaks 1 rule, so it can't run. It also has 1 smaller problem. The details are under the original plan in Scenario Analysis.";
    expect(currentRecommendationText(older)).toBe(current);
    expect(currentRecommendationText(`Option ${older.replace('The disrupted plan', 'The original plan')}`)).toBe(current);
    expect(currentRecommendationText(current)).toBe(current);
    // Sets computed before 0.5.1 pointed to the section by its old name, Options.
    expect(currentRecommendationText(current.replace('in Scenario Analysis.', 'in Options.'))).toBe(current);
    expect(currentRecommendationText('x. The original plan cannot run as it is: 2 errors.')).toBe(
      "x. Keeping the original plan is not an option: it breaks 2 rules, so it can't run. The details are under the original plan in Scenario Analysis.",
    );
  });
});
