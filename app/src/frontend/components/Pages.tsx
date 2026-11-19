// The global page's pages, one per route (routing.ts): the Overview, the Disruptions list, one disruption,
// Production orders, and Imports and data quality. Jira's sidebar lists them; the router shows the one
// the address names.

import React from 'react';
import type { DisruptionDraft } from '../../shared/planning';
import { useNavigation } from '../router';
import { DisruptionDetailView } from './disruptions/DisruptionDetail';
import { DisruptionsPage } from './disruptions/Disruptions';
import { OverviewPage } from './Overview';
import { ImportsPage, ProductionOrdersPage } from './PlantPages';

interface Props {
  /** A disruption the Rovo agent prepared, for the record dialog on the Disruptions page. */
  draft?: DisruptionDraft | null;
  /** Called once that dialog is closed or saved, so it doesn't open again. */
  onDraftDone?: () => void;
}

export const Pages = ({ draft = null, onDraftDone }: Props) => {
  const { route } = useNavigation();
  switch (route.page) {
    case 'overview':
      return <OverviewPage />;
    case 'disruptions':
      return <DisruptionsPage draft={draft} onDraftDone={onDraftDone} />;
    case 'disruption':
      // Keyed, so opening another disruption starts its page afresh.
      return <DisruptionDetailView key={route.disruptionId} disruptionId={route.disruptionId} />;
    case 'orders':
      return <ProductionOrdersPage />;
    case 'imports':
      return <ImportsPage />;
  }
};
