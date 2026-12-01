// Settings > Helpers > Crews.
// The page is loaded when it is opened, so it does not weigh on the main bundle.
import { lazy, Suspense } from 'react';
import type { RowDef } from '../model';

const CrewsPage = lazy(() => import('../blocks/CrewsPage').then((m) => ({ default: m.CrewsPage })));

export const crewsRows: RowDef[] = [
  {
    id: 'crews-page',
    group: 'Crews',
    label: 'Crews',
    hint: 'Your crews of agents, and ready-made ones to start from.',
    keywords: 'crews crew team roles agents orchestrator checker difficulty routing standby workers canvas',
    render: (env) => (
      <Suspense fallback={null}>
        <CrewsPage workflows={env.settings.workflows_enabled === true} />
      </Suspense>
    ),
  },
];
