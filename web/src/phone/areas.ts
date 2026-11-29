// The areas the phone design has built so far, each loaded when it's first opened. An area missing here is
// shown in its desk version inside the phone frame until it is built. Add an area here and nowhere else.

import { lazy, type ComponentType, type LazyExoticComponent } from '@ledger/view';
import type { Section } from '../app/router.ts';

export const areas: Partial<Record<Section, LazyExoticComponent<ComponentType>>> = {
  overview: lazy(() => import('./overview/Overview.tsx')),
  spending: lazy(() => import('./spending/Spending.tsx')),
  review: lazy(() => import('./review/Review.tsx')),
  budget: lazy(() => import('./budget/Budget.tsx')),
  credits: lazy(() => import('./credits/Credits.tsx')),
  plan: lazy(() => import('./plan/Plan.tsx')),
  income: lazy(() => import('./income/Income.tsx')),
  events: lazy(() => import('./events/Events.tsx')),
  goals: lazy(() => import('./goals/Goals.tsx')),
  investments: lazy(() => import('./investments/Investments.tsx')),
  settings: lazy(() => import('./settings/Settings.tsx')),
};
