// The laptop design (a MacBook Air-class window): its frame and the areas it has built so far.
// An area missing here is shown in its desk version until it is built. See `app/form.ts`.

import { lazy, type ComponentType, type LazyExoticComponent } from '@ledger/view';
import type { FrameProps } from '../app/App.tsx';
import type { Section } from '../app/router.ts';

export const frame: LazyExoticComponent<ComponentType<FrameProps>> | undefined = lazy(() => import('./Frame.tsx'));

export const areas: Partial<Record<Section, LazyExoticComponent<ComponentType>>> = {
  overview: lazy(() => import('./overview/Overview.tsx')),
  spending: lazy(() => import('./spending/Spending.tsx')),
  budget: lazy(() => import('./budget/Budget.tsx')),
  review: lazy(() => import('./review/Review.tsx')),
  credits: lazy(() => import('./credits/Credits.tsx')),
  goals: lazy(() => import('./goals/Goals.tsx')),
  investments: lazy(() => import('./investments/Investments.tsx')),
  plan: lazy(() => import('./plan/Plan.tsx')),
  income: lazy(() => import('./income/Income.tsx')),
  settings: lazy(() => import('./settings/Settings.tsx')),
  events: lazy(() => import('./events/Events.tsx')),
};
