import { motion } from '@ledger/motion';
import { type CSSProperties, type MouseEvent, type ReactNode } from '@ledger/view';
import { cx, Icon } from '../ui/kit.tsx';
import { DRY } from '../data/api.ts';
import { SECTION_INFO, SECTIONS, useRoute, type Section } from './router.ts';
import { useShell } from './shell.ts';

/** What every design's frame is given: it places the areas' navigation, the area itself and LEA its own way. */
export interface FrameProps {
  /** Transactions waiting to be reviewed. */
  review?: number;
  sync?: { text: string; tone: 'ok' | 'busy' | 'bad' };
  /** The active scenario's name. */
  scenario?: string;
  /** LEA, ready to place: beside the area (desk), or wherever the design keeps it. */
  dock?: ReactNode;
  /** LEA with a way to close it, for a design that shows it over the area. */
  lea?: (onClose?: () => void) => ReactNode;
  children: ReactNode;
}

/** The desk frame around every area: the bar of areas, the area itself, LEA down the side; tabs on a narrow window. */
export function Frame({ review = 0, sync, scenario, dock, children }: FrameProps) {
  const { section, go } = useRoute();
  const { leaOpen, toggleLea } = useShell();
  const follow = (s: Section) => (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    go(s);
  };
  const item = (s: Section) => (
    <a key={s} href={SECTION_INFO[s].path} className="nav__item" title={SECTION_INFO[s].title} aria-current={s === section ? 'page' : undefined} onClick={follow(s)}>
      {s === section && <motion.span layoutId="nav-thumb" className="nav__thumb" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
      <Icon name={SECTION_INFO[s].icon} fill={s === section} className="nav__icon" />
      <span className="nav__text">{SECTION_INFO[s].title}</span>
      {s === 'review' && review > 0 && <span className="nav__count">{review}</span>}
    </a>
  );
  return (
    <div className="shell">
      <header className="topbar stage">
        <a className="brand" href="/" onClick={follow('overview')} aria-label="Ledger, overview">
          <Mark />
          <span className="brand__name display">Ledger</span>
        </a>
        <nav className="nav" aria-label="Areas">
          {SECTIONS.filter((s) => s !== 'settings').map(item)}
        </nav>
        <div className="topbar__end">
          {DRY && <span className="pill" style={{ '--pill': 'var(--warn)' } as CSSProperties} title="Opened with ?dry=1">Dry run: nothing is saved</span>}
          {sync && (
            <div className="sync" role="status">
              <span className={cx('sync__dot', sync.tone === 'busy' && 'sync__dot--busy')}
                style={{ '--sync': sync.tone === 'bad' ? 'var(--flare)' : sync.tone === 'busy' ? 'var(--ink)' : undefined } as CSSProperties} />
              <span className="truncate">{sync.text}</span>
            </div>
          )}
          {scenario && (
            <a className="btn" href={SECTION_INFO.plan.path} onClick={follow('plan')} title="The scenario the whole app is showing. Change it in Plan.">
              <Icon name="alt_route" />
              {scenario}
            </a>
          )}
          <button type="button" className={cx('btn', !leaOpen && 'btn--primary')} onClick={toggleLea} aria-pressed={leaOpen}>
            <Icon name="auto_awesome" fill />
            {leaOpen ? 'Hide LEA' : 'Ask LEA'}
          </button>
          <a className="iconbtn" href={SECTION_INFO.settings.path} onClick={follow('settings')} aria-label="Settings" title="Settings"
            aria-current={section === 'settings' ? 'page' : undefined}>
            <Icon name="settings" fill={section === 'settings'} />
          </a>
        </div>
      </header>
      <main className="main">{children}</main>
      {leaOpen && dock && <aside className="side">{dock}</aside>}
      <TabBar section={section} go={go} />
      <button type="button" className="fab" onClick={toggleLea} aria-label="Ask LEA">
        <Icon name="auto_awesome" fill />
      </button>
    </div>
  );
}

/** Three layers, widest at the bottom: the mark. */
export function Mark() {
  return (
    <svg className="brand__mark" viewBox="0 0 28 28" aria-hidden="true">
      <rect x="3" y="4" width="11" height="6" rx="1.5" fill="var(--c11)" />
      <rect x="3" y="11" width="17" height="6" rx="1.5" fill="var(--c3)" />
      <rect x="3" y="18" width="22" height="6" rx="1.5" fill="var(--c5)" />
    </svg>
  );
}

function TabBar({ section, go }: { section: Section; go: (s: Section) => void }) {
  const tabs = SECTIONS.filter((s) => SECTION_INFO[s].tab);
  // Areas without a tab of their own light up the tab they're reached from.
  const home: Partial<Record<Section, Section>> = { review: 'spending', credits: 'spending', income: 'plan', events: 'plan', goals: 'plan', settings: 'overview' };
  const active = home[section] ?? section;
  return (
    <nav className="tabbar stage" aria-label="Areas">
      {tabs.map((s) => (
        <a key={s} href={SECTION_INFO[s].path} className="tab" aria-current={s === active ? 'page' : undefined}
          onClick={(e) => {
            e.preventDefault();
            go(s);
          }}>
          {s === active && <motion.span layoutId="tab-thumb" className="tab__thumb" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
          <Icon name={SECTION_INFO[s].icon} fill={s === active} className="tab__icon" />
          <span className="tab__text">{s === 'investments' ? 'Invest' : s === 'overview' ? 'Today' : SECTION_INFO[s].title}</span>
        </a>
      ))}
    </nav>
  );
}
