// The phone frame ("Heft"): the area fills the screen in its own color, under the status bar and down to a
// bar of areas at the thumb. The bar holds the three areas used every day, the way to the rest (a sheet of
// every area as a block of its color, with the scenario switch and sync), and LEA, one press from anywhere.

import { motion } from '@ledger/motion';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from '@ledger/view';
import type { FrameProps } from '../app/App.tsx';
import { SECTION_INFO, SECTIONS, useRoute, type Section } from '../app/router.ts';
import { DRY } from '../data/api.ts';
import { useLedger } from '../data/store.ts';
import { cx, Icon } from '../ui/kit.tsx';
import { areas } from './areas.ts';
import { FrameContext, SPRING, type FrameState } from './frame.ts';
import { still, usePressHold } from './gestures.ts';
import { AreaKey, Head, Rail, Sheet, SheetBody } from './kit.tsx';
import './phone.css.js';

/** The areas opened every day: they have a key of their own in the bar. */
const DAILY: Section[] = ['overview', 'spending', 'review'];
/** Names short enough for a key. */
const SHORT: Partial<Record<Section, string>> = { credits: 'Credits', events: 'Events', investments: 'Invest' };

export default function Frame({ review = 0, sync, scenario, lea, children }: FrameProps) {
  const { section, go } = useRoute();
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [ledge, setLedge] = useState<HTMLElement | null>(null);
  const [sheet, setSheet] = useState<'areas' | 'lea' | null>(null);
  // The sheet of areas leaves at once when an area is picked from it: the new color floods over it.
  const [cut, setCut] = useState(false);
  const talk = useRef(false);
  // What was just done with one touch, and the way to take it back.
  const [offer, setOffer] = useState<{ label: string; back: () => void; n: number } | null>(null);

  usePull(root, scroller);
  useKeyboard();
  useAreaColor(section);

  // Every area opens at its top, with nothing left over it.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
    setSheet((s) => (s === 'areas' ? null : s));
    setOffer(null);
  }, [section]);

  // The offer to undo stands for a few seconds, then goes.
  useEffect(() => {
    if (!offer) return;
    const timer = window.setTimeout(() => setOffer(null), 7000);
    return () => clearTimeout(timer);
  }, [offer]);
  const undo = useCallback((label: string, back: () => void) => setOffer((was) => ({ label, back, n: (was?.n ?? 0) + 1 })), []);

  // "Hold to talk": once LEA's sheet is up, start its recorder.
  useEffect(() => {
    if (sheet !== 'lea' || !talk.current) return;
    talk.current = false;
    const timer = window.setTimeout(() => document.querySelector<HTMLButtonElement>('.ph-sheet--lea button[aria-label="Talk to LEA"]')?.click(), 350);
    return () => clearTimeout(timer);
  }, [sheet]);

  const toTop = useCallback(() => scroller.current?.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' }), []);
  const openLea = useCallback((speak?: boolean) => {
    talk.current = !!speak;
    setSheet('lea');
  }, []);
  const state = useMemo<FrameState>(
    () => ({ sync, dry: DRY, review, scenario, scroller, ledge, toTop, openLea, undo }),
    [sync?.text, sync?.tone, review, scenario, ledge, toTop, openLea, undo], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const follow = (s: Section) => (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    if (s === section) toTop();
    else go(s);
  };
  const other = DAILY.includes(section) ? undefined : section;
  const holdLea = usePressHold(() => openLea(true));
  const built = section in areas;

  return (
    <FrameContext.Provider value={state}>
      <div ref={root} className="ph">
        <div className="ph-cap" />
        <div ref={setLedge} className="ph-ledge" />
        <div className="ph-pull stage" aria-hidden="true">
          <span className="ph-pull__mark"><span /><span /><span /></span>
          {sync && <span className="ph-pull__text">{sync.text}</span>}
        </div>
        <div ref={scroller} className="ph-scroll">
          <main className="ph-area">
            {/* An area still in its desk version has no head of its own. */}
            {built ? children : (
              <>
                <Head title={SECTION_INFO[section].title} bare />
                <div className="ph-desk">{children}</div>
              </>
            )}
          </main>
        </div>

        {offer && (
          <div key={offer.n} className="ph-undo" role="status">
            <span className="truncate">{offer.label}</span>
            <button type="button" className="ph-btn" onClick={() => { offer.back(); setOffer(null); }}><Icon name="undo" />Undo</button>
          </div>
        )}

        <nav className="ph-bar stage" aria-label="Areas">
          {DAILY.map((s) => (
            <a key={s} href={SECTION_INFO[s].path} className="ph-key" aria-current={s === section ? 'page' : undefined} onClick={follow(s)}>
              {s === section && <motion.span layoutId="ph-key-thumb" className="ph-key__thumb" transition={SPRING.follow} />}
              <Icon name={SECTION_INFO[s].icon} fill={s === section} className="ph-key__icon" />
              <span className="ph-key__text">{SECTION_INFO[s].title}</span>
              {s === 'review' && review > 0 && <span className="ph-key__count">{review}</span>}
            </a>
          ))}
          <button type="button" className="ph-key" aria-haspopup="dialog" aria-expanded={sheet === 'areas'} aria-current={other ? 'page' : undefined}
            onClick={() => { setCut(false); setSheet('areas'); }}>
            {other && <motion.span layoutId="ph-key-thumb" className="ph-key__thumb" transition={SPRING.follow} />}
            <Icon name={other ? SECTION_INFO[other].icon : 'apps'} fill={!!other} className="ph-key__icon" />
            <span className="ph-key__text">{other ? SHORT[other] ?? SECTION_INFO[other].title : 'All areas'}</span>
          </button>
          <button type="button" className="ph-key ph-key--lea" aria-haspopup="dialog" aria-label="Ask LEA" onClick={() => openLea()} {...holdLea}>
            <Icon name="auto_awesome" fill className="ph-key__icon" />
            <span className="ph-key__text">LEA</span>
          </button>
        </nav>

        <Areas open={sheet === 'areas'} cut={cut} section={section} review={review} sync={sync}
          onClose={() => setSheet(null)} onGo={() => setCut(!still() && 'startViewTransition' in document)} />
        <Sheet open={sheet === 'lea'} onClose={() => setSheet(null)} tall className="ph-sheet--lea">
          {lea?.(() => setSheet(null))}
        </Sheet>
      </div>
    </FrameContext.Provider>
  );
}

/**
 * The sheet of areas. Every area is a block of its own color, so the sheet is the app's palette; pressing
 * one floods the screen with that color from under the thumb. The scenario the whole app is showing is
 * switched here, and the last block syncs.
 */
function Areas({ open, cut, section, review, sync, onClose, onGo }: {
  open: boolean;
  cut: boolean;
  section: Section;
  review: number;
  sync: FrameProps['sync'];
  onClose: () => void;
  onGo: () => void;
}) {
  const scenarios = useLedger((s) => s.data.scenarios);
  const active = useLedger((s) => s.data.activeScenario?.id);
  const saveSettings = useLedger((s) => s.saveSettings);
  const run = useLedger((s) => s.sync);
  return (
    <Sheet open={open} onClose={onClose} cut={cut} title="Ledger" detail={DRY ? <span className="warn">Dry run: nothing is saved</span> : undefined}>
      <SheetBody>
        {scenarios.length > 1 && (
          <div className="ph-scenario">
            <span className="label">Scenario</span>
            <Rail label="Scenario">
              {scenarios.map((s) => (
                <button key={s.id} type="button" className="ph-chip" aria-pressed={s.id === active}
                  onClick={() => saveSettings((settings) => { settings.activeScenarioId = s.id; })}>
                  {s.name}
                </button>
              ))}
            </Rail>
          </div>
        )}
        <div className="ph-areas">
          {SECTIONS.map((s) => (
            <AreaKey key={s} to={s} current={s === section} onGo={s === section ? onClose : onGo}
              detail={s === 'review' && review > 0 ? review : undefined} />
          ))}
          <button type="button" className="ph-synckey" onClick={() => void run()} data-busy={sync?.tone === 'busy' ? '' : undefined}>
            <Icon name="sync" />
            <span className={cx(sync?.tone === 'bad' && 'neg')} style={{ overflowWrap: 'anywhere' } as CSSProperties}>{sync?.text ?? 'Sync'}</span>
          </button>
        </div>
      </SheetBody>
    </Sheet>
  );
}

/* ------------------------------------------------------------------------------------------------------ */

/** How far down the area has to be pulled before letting go syncs, and where it waits while that runs. */
const REACH = 84, WAIT = 62;

/**
 * Pulling the area down from its top syncs. The area follows the thumb with growing resistance, the mark
 * above it spreads and the head's figure widens (`--ph-pull`, `--ph-pull-t`); let go past the reach and it
 * waits there while the sync runs, then settles back.
 */
function usePull(root: RefObject<HTMLDivElement | null>, scroller: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const top = root.current, el = scroller.current;
    if (!top || !el) return;
    let from: { x: number; y: number } | null = null;
    let pulling = false, busy = false, pulled = 0;
    const set = (px: number) => {
      pulled = px;
      top.style.setProperty('--ph-pull', `${px.toFixed(1)}px`);
      top.style.setProperty('--ph-pull-t', Math.min(1, px / REACH).toFixed(3));
    };
    const back = () => {
      top.dataset.pull = 'back';
      set(0);
      window.setTimeout(() => {
        busy = false;
        if (top.dataset.pull === 'back') delete top.dataset.pull;
      }, 520);
    };
    const start = (e: TouchEvent) => {
      from = null;
      if (busy || e.touches.length !== 1 || el.scrollTop > 0) return;
      // Something that scrolls inside the area keeps the gesture until it is back at its own start.
      for (let n = e.target as HTMLElement | null; n && n !== el; n = n.parentElement) {
        if (n.scrollTop > 0) return;
      }
      from = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      pulling = false;
    };
    const move = (e: TouchEvent) => {
      if (!from) return;
      const dx = e.touches[0].clientX - from.x, dy = e.touches[0].clientY - from.y;
      if (!pulling) {
        if (dy <= 0 || dy < Math.abs(dx) * 1.2 || el.scrollTop > 0) {
          if (Math.abs(dx) > 8 || dy < -8) from = null;
          return;
        }
        pulling = true;
        from.y = e.touches[0].clientY;
        top.dataset.pull = 'drag';
      }
      if (e.cancelable) e.preventDefault();
      // The further it's pulled, the harder it gets.
      const limit = REACH * 1.9;
      set(limit * (1 - Math.exp(-Math.max(0, e.touches[0].clientY - from.y) / limit)));
    };
    const end = () => {
      if (!from || !pulling) { from = null; return; }
      from = null;
      pulling = false;
      if (pulled < REACH) return back();
      busy = true;
      top.dataset.pull = 'hold';
      set(WAIT);
      const began = performance.now();
      void useLedger.getState().sync().finally(() => window.setTimeout(back, Math.max(0, 700 - (performance.now() - began))));
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [root, scroller]);
}

/**
 * Keeps `--ph-kb` at the height of the on-screen keyboard, so sheets stand on it instead of under it, and
 * brings the field being typed in to the middle of its sheet.
 */
function useKeyboard(): void {
  useEffect(() => {
    const view = window.visualViewport, page = document.documentElement;
    if (!view) return;
    const measure = () => {
      // Pinching in also shrinks the visual viewport; that isn't a keyboard.
      const covered = Math.abs(view.scale - 1) < 0.01 ? window.innerHeight - view.height - view.offsetTop : 0;
      page.style.setProperty('--ph-kb', `${covered > 80 ? Math.round(covered) : 0}px`);
    };
    const reveal = (e: FocusEvent) => {
      const field = e.target as HTMLElement | null;
      if (!field?.matches?.('input, textarea, select') || !field.closest('.dialog, .ph-sheet')) return;
      window.setTimeout(() => field.scrollIntoView({ block: 'center', behavior: still() ? 'auto' : 'smooth' }), 350);
    };
    measure();
    view.addEventListener('resize', measure);
    view.addEventListener('scroll', measure);
    document.addEventListener('focusin', reveal);
    return () => {
      view.removeEventListener('resize', measure);
      view.removeEventListener('scroll', measure);
      document.removeEventListener('focusin', reveal);
      page.style.removeProperty('--ph-kb');
    };
  }, []);
}

/** The browser's own chrome (Safari's bars, the task switcher) takes the area's deep color too. */
function useAreaColor(section: Section): void {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) return;
    const color = getComputedStyle(document.documentElement).getPropertyValue('--stage').trim();
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    if (!ctx || !color) return;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    meta.content = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  }, [section]);
}
