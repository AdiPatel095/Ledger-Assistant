// The laptop frame ("Traverse"): the areas down a spine at the left edge, the area itself, and one line along
// the bottom edge that carries the area's scenes, what the whole app is showing, and LEA.

import { Menu } from '@ledger/popup';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from '@ledger/view';
import { Mark, type FrameProps } from '../app/App.tsx';
import { SECTION_INFO, SECTIONS, useRoute, type Section } from '../app/router.ts';
import { useShell, type Appearance } from '../app/shell.ts';
import { DRY } from '../data/api.ts';
import { useLedger } from '../data/store.ts';
import { cx, Icon } from '../ui/kit.tsx';
import { AREA_HUE, covered, FrameSlots, Key, taken, visit } from './kit.tsx';
import './laptop.css.js';

/** The areas on the spine, in order; the key that opens each is its place (the tenth is 0). Settings sits at the foot. */
const AREAS = SECTIONS.filter((s) => s !== 'settings');
const keyOf = (index: number): string => String((index + 1) % 10);

const APPEARANCES: { value: Appearance; icon: string; label: string }[] = [
  { value: 'system', icon: 'contrast', label: 'Appearance: system' },
  { value: 'light', icon: 'light_mode', label: 'Appearance: light' },
  { value: 'dark', icon: 'dark_mode', label: 'Appearance: dark' },
];

export default function Frame({ review = 0, sync, scenario, lea, children }: FrameProps) {
  const section = useRoute((s) => s.section);
  const { appearance, setAppearance } = useShell();
  const scenarios = useLedger((s) => s.data.scenarios);
  const active = useLedger((s) => s.data.activeScenario?.id ?? '');
  const saveSettings = useLedger((s) => s.saveSettings);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [leaOpen, setLeaOpen] = useState(false);
  // LEA's conversation is loaded the first time it's opened, and kept after that.
  const [leaBorn, setLeaBorn] = useState(false);
  const [picking, setPicking] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLButtonElement>(null);

  const follow = (to: Section) => (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    visit(to);
  };

  const openLea = useCallback(() => {
    setLeaBorn(true);
    setLeaOpen(true);
  }, []);
  const closeLea = useCallback(() => {
    setLeaOpen(false);
    line.current?.focus({ preventScroll: true });
  }, []);
  // The composer takes the keys as soon as the sheet is up.
  useEffect(() => {
    if (!leaOpen) return;
    const timer = window.setTimeout(() => sheet.current?.querySelector<HTMLElement>('.lea__input')?.focus({ preventScroll: true }), 60);
    return () => clearTimeout(timer);
  }, [leaOpen]);

  // The keyboard: a number for an area, comma for Settings, S for the scenario, slash for LEA.
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && leaOpen && !covered()) {
        e.preventDefault();
        closeLea();
        return;
      }
      if (taken(e)) return;
      const area = /^[0-9]$/.test(e.key) ? AREAS[(Number(e.key) + 9) % 10] : undefined;
      if (area) visit(area);
      else if (e.key === ',') visit('settings');
      else if (e.key === '/') openLea();
      else if (e.key === 's' || e.key === 'S') setPicking(true);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [openLea, closeLea, leaOpen]);

  // An Escape that nothing took is the frame's, so the browser doesn't act on it (headless Chrome hides the
  // page on one, which stops every frame after it). It has to be decided after every scene has had the key,
  // and the frame's own listeners are older than any scene's: so the last word is added while the key is on
  // its way down, which puts it after everything already listening.
  useEffect(() => {
    let last: ((e: KeyboardEvent) => void) | undefined;
    const down = (e: KeyboardEvent) => {
      if (last) window.removeEventListener('keydown', last);
      last = undefined;
      if (e.key !== 'Escape') return;
      const mine = (after: KeyboardEvent) => {
        window.removeEventListener('keydown', mine);
        if (after === e && !taken(after)) after.preventDefault();
      };
      last = mine;
      window.addEventListener('keydown', mine);
    };
    window.addEventListener('keydown', down, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      if (last) window.removeEventListener('keydown', last);
    };
  }, []);

  const look = APPEARANCES.find((a) => a.value === appearance) ?? APPEARANCES[0];
  const nextLook = APPEARANCES[(APPEARANCES.indexOf(look) + 1) % APPEARANCES.length];

  return (
    <div className="lt-frame">
      <nav className="lt-spine" aria-label="Areas">
        <a className="lt-spine__mark" href="/" onClick={follow('overview')} aria-label="Ledger, overview"><Mark /></a>
        <div className="lt-spine__areas">
          {AREAS.map((s, i) => (
            <a key={s} href={SECTION_INFO[s].path} className="lt-area" data-band={s} style={{ '--h': AREA_HUE[s] } as CSSProperties}
              aria-current={s === section ? 'page' : undefined} aria-label={SECTION_INFO[s].title} aria-keyshortcuts={keyOf(i)} onClick={follow(s)}>
              <span className="lt-area__flag">
                <Icon name={SECTION_INFO[s].icon} fill={s === section} className="lt-area__icon" />
                <span className="lt-area__name">{SECTION_INFO[s].title}</span>
              </span>
              <Key>{keyOf(i)}</Key>
              {s === 'review' && review > 0 && <span className="lt-area__count">{review}</span>}
            </a>
          ))}
        </div>
        <div className="lt-spine__foot">
          <button type="button" className="iconbtn" onClick={() => setAppearance(nextLook.value)} aria-label={look.label} title={look.label}>
            <Icon name={look.icon} />
          </button>
          <a className="lt-area lt-area--foot" href={SECTION_INFO.settings.path} data-band="settings" style={{ '--h': AREA_HUE.settings } as CSSProperties}
            aria-current={section === 'settings' ? 'page' : undefined} aria-label="Settings" aria-keyshortcuts="," onClick={follow('settings')}>
            <span className="lt-area__flag">
              <Icon name="settings" fill={section === 'settings'} className="lt-area__icon" />
              <span className="lt-area__name">Settings</span>
            </span>
            <Key>,</Key>
          </a>
        </div>
      </nav>

      <div className="lt-stage">
        <FrameSlots.Provider value={{ index: slot }}>
          <main className="lt-main">{children}</main>
        </FrameSlots.Provider>

        <footer className="lt-strip">
          <div ref={setSlot} className="lt-strip__index" data-title={SECTION_INFO[section].title} />
          <div className="lt-strip__end">
            {sync && (
              <div className="lt-sync" role="status">
                <span className={cx('lt-sync__dot', sync.tone === 'busy' && 'lt-sync__dot--busy', sync.tone === 'bad' && 'lt-sync__dot--bad')} />
                <span className="truncate">{sync.text}</span>
              </div>
            )}
            {DRY && <span className="lt-dry" title="Nothing is saved">Dry run</span>}
            {scenario && (
              <Menu.Root open={picking} onOpenChange={setPicking}>
                <Menu.Trigger className="lt-chip" aria-label={`Scenario: ${scenario}`} aria-keyshortcuts="S">
                  <Icon name="alt_route" />
                  <span className="truncate">{scenario}</span>
                  <Key>S</Key>
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner side="top" align="end" sideOffset={10} style={{ zIndex: 50 }}>
                    <Menu.Popup className="lt-menu">
                      <Menu.RadioGroup value={active} onValueChange={(id: string) => saveSettings((settings) => { settings.activeScenarioId = id; })}>
                        {scenarios.map((s) => (
                          <Menu.RadioItem key={s.id} value={s.id} className="lt-menu__item" closeOnClick>
                            <span className="truncate">{s.name}</span>
                            <Menu.RadioItemIndicator className="lt-menu__on"><Icon name="check" /></Menu.RadioItemIndicator>
                          </Menu.RadioItem>
                        ))}
                      </Menu.RadioGroup>
                      <div className="lt-menu__rule" />
                      <Menu.Item className="lt-menu__item" onClick={() => visit('plan')}>
                        <Icon name="trending_up" />
                        Open Plan
                      </Menu.Item>
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            )}
            <button ref={line} type="button" className={cx('lt-lealine', leaOpen && 'lt-lealine--open')} aria-expanded={leaOpen} aria-keyshortcuts="/"
              onClick={() => (leaOpen ? closeLea() : openLea())}>
              <Icon name="auto_awesome" fill />
              {leaOpen ? 'Hide LEA' : 'Ask LEA'}
              <Key>{leaOpen ? 'esc' : '/'}</Key>
            </button>
          </div>
        </footer>

        <aside ref={sheet} className={cx('lt-lea', leaOpen && 'lt-lea--open')} aria-hidden={!leaOpen} inert={!leaOpen}>
          {leaBorn && lea?.(closeLea)}
        </aside>
      </div>
    </div>
  );
}
