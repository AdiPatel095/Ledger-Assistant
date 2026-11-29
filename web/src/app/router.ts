import { flushSync } from '@ledger/view';
import { create } from '@ledger/store';

/** Every top-level area. The phone shows five as tabs; the bar across the top lists them all. */
export const SECTIONS = ['overview', 'spending', 'budget', 'review', 'credits', 'plan', 'accounts', 'income', 'events', 'goals', 'investments', 'settings'] as const;
export type Section = (typeof SECTIONS)[number];

interface SectionInfo {
  title: string;
  icon: string;
  path: string;
  /** One of the phone's five tabs. */
  tab?: boolean;
}

export const SECTION_INFO: Record<Section, SectionInfo> = {
  overview: { title: 'Overview', icon: 'space_dashboard', path: '/', tab: true },
  spending: { title: 'Spending', icon: 'credit_card', path: '/spending', tab: true },
  budget: { title: 'Budget', icon: 'table_chart', path: '/budget', tab: true },
  review: { title: 'To review', icon: 'checklist', path: '/review' },
  credits: { title: 'Card credits', icon: 'redeem', path: '/credits' },
  plan: { title: 'Plan', icon: 'trending_up', path: '/plan', tab: true },
  accounts: { title: 'Accounts', icon: 'account_balance', path: '/accounts' },
  income: { title: 'Income', icon: 'payments', path: '/income' },
  events: { title: 'Life events', icon: 'signpost', path: '/events' },
  goals: { title: 'Goals', icon: 'flag', path: '/goals' },
  investments: { title: 'Investments', icon: 'pie_chart', path: '/investments', tab: true },
  settings: { title: 'Settings', icon: 'settings', path: '/settings' },
};

interface RouteState {
  section: Section;
  /** The rest of the path after the area, for screens inside it. */
  rest: string[];
  go: (section: Section, ...rest: string[]) => void;
}

/** Screens that have moved to another area: income by period was a screen of Plan and is now in Income; account growth was too, and is now Accounts. */
function moved(section: Section, rest: string[]): { section: Section; rest: string[] } {
  if (section === 'plan' && rest[0] === 'income') return { section: 'income', rest: ['periods'] };
  if (section === 'plan' && rest[0] === 'accounts' && formIsDesk()) return { section: 'accounts', rest: rest.slice(1) };
  return { section, rest };
}

/** The 4K design, whose Plan no longer has an accounts screen (the laptop and phone designs keep theirs). */
function formIsDesk(): boolean {
  try {
    return (localStorage.getItem('ledger.form') ?? (window.innerWidth >= 2400 ? 'desk' : '')) === 'desk';
  } catch {
    return window.innerWidth >= 2400;
  }
}

/** The address of a screen. */
function pathOf(section: Section, rest: string[]): string {
  const base = SECTION_INFO[section].path === '/' ? '' : SECTION_INFO[section].path;
  return [base, ...rest.map(encodeURIComponent)].join('/') || '/';
}

function read(): Pick<RouteState, 'section' | 'rest'> {
  const parts = location.pathname.split('/').filter(Boolean);
  const first = parts[0] ?? '';
  const section = (SECTIONS as readonly string[]).includes(first) ? (first as Section) : 'overview';
  const asked = { section, rest: section === 'overview' ? [] : parts.slice(1) };
  const now = moved(asked.section, asked.rest);
  // An old address is rewritten in place, so Back doesn't land on it again.
  if (now.section !== asked.section) history.replaceState(null, '', pathOf(now.section, now.rest) + location.search + location.hash);
  return now;
}

// Where the last press landed: a change of area floods its color out from there.
let press = { x: window.innerWidth / 2, y: 0 };
window.addEventListener('pointerdown', (e) => { press = { x: e.clientX, y: e.clientY }; }, { capture: true, passive: true });

/** Shows an area. Every area has its own hue (`data-area` on the page), so the page changes color with it. */
function show(next: Pick<RouteState, 'section' | 'rest'>): void {
  const root = document.documentElement;
  const apply = () => {
    root.dataset.area = next.section;
    useRoute.setState(next);
  };
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (root.dataset.area === next.section || still || !document.startViewTransition) {
    apply();
    return;
  }
  root.style.setProperty('--flood-x', `${press.x}px`);
  root.style.setProperty('--flood-y', `${press.y}px`);
  document.startViewTransition(() => flushSync(apply));
}

export const useRoute = create<RouteState>(() => ({
  ...read(),
  go: (to, ...parts) => {
    const { section, rest } = moved(to, parts);
    const path = pathOf(section, rest);
    if (path !== location.pathname) history.pushState(null, '', path);
    show({ section, rest });
    window.scrollTo(0, 0);
  },
}));

document.documentElement.dataset.area = useRoute.getState().section;
window.addEventListener('popstate', () => show(read()));
