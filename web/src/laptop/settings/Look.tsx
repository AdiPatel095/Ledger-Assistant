import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from '@ledger/view';
import { useForm, type Form } from '../../app/form.ts';
import { APPEARANCES, MAX_SIZE } from '../../app/settings/model.ts';
import { useShell, type Appearance } from '../../app/shell.ts';
import { Toggle } from '../../ui/forms.tsx';
import { cx, Icon } from '../../ui/kit.tsx';
import { Channel, Gutter, Key, Ledger, Line, Ruler, Scene, Tape, useKeys, useScene, Values, type Tick } from '../kit.tsx';

/** The size the page's text is at now, as a multiple of the browser's own. */
const shown = (): number => (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;
// The ruler starts where this design's fitted size can: a 12px root in the smallest laptop window, 75%.
const MIN_SIZE = 0.75;
const TICKS = [MIN_SIZE, 1, 1.25, 1.5, 1.75, 2];
const clamp = (n: number): number => Math.round(Math.min(MAX_SIZE, Math.max(MIN_SIZE, n)) * 100) / 100;
/** Shows an appearance without choosing it. */
const wear = (appearance: Appearance): void => {
  if (appearance === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = appearance;
};
const DESIGNS: { value: Form | 'auto'; label: string }[] = [
  { value: 'auto', label: 'Fit the window' }, { value: 'desk', label: '4K' }, { value: 'laptop', label: 'Laptop' }, { value: 'phone', label: 'Phone' },
];
const NAMES: Record<Form, string> = { desk: '4K', laptop: 'Laptop', phone: 'Phone' };

/**
 * How Ledger looks in this window. The figure is the text size, and the channel is its ruler: the size is
 * dragged along it and the whole page re-sizes as it moves. Under it, the appearance (each drawn as the page
 * it gives, and tried on while the pointer rests on it) and which of the three designs this window uses.
 */
export function LookScene() {
  const { on } = useScene();
  const { appearance, setAppearance, textScale, setTextScale } = useShell();
  const { form, choice, choose } = useForm();
  const [held, setHeld] = useState(false);
  const [over, setOver] = useState<Appearance | null>(null);
  const [, measured] = useState(0);
  const drag = useRef<{ x: number; start: number; width: number } | null>(null);
  // A size the window picks changes with the window.
  useEffect(() => {
    const again = () => measured((n) => n + 1);
    window.addEventListener('resize', again);
    return () => window.removeEventListener('resize', again);
  }, []);
  // Leaving the scene in any way puts the chosen appearance back.
  useEffect(() => () => wear(useShell.getState().appearance), []);

  const value = textScale > 0 ? textScale : shown();
  const span = (MAX_SIZE - MIN_SIZE) * 100;
  const part = Math.min(1, Math.max(0, (value - MIN_SIZE) / (MAX_SIZE - MIN_SIZE)));

  // The ruler changes length as the text does, so the size follows how far the pointer has moved, not where it is.
  const hold = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const box = e.currentTarget.getBoundingClientRect();
    const onGrip = (e.target as Element).closest('.lt-st-grip');
    const start = onGrip ? value : clamp(MIN_SIZE + ((e.clientX - box.left) / Math.max(1, box.width)) * (MAX_SIZE - MIN_SIZE));
    drag.current = { x: e.clientX, start, width: box.width };
    setHeld(true);
    if (!onGrip) setTextScale(start);
  };
  const pull = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const next = clamp(d.start + ((e.clientX - d.x) / Math.max(1, d.width)) * (MAX_SIZE - MIN_SIZE));
    if (next !== useShell.getState().textScale) setTextScale(next);
  };
  const release = () => {
    drag.current = null;
    setHeld(false);
  };
  const step = (by: number) => setTextScale(clamp(Math.round((value + by) * 20) / 20));
  useKeys({ '-': () => step(-0.05), '=': () => step(0.05), '+': () => step(0.05), f: () => setTextScale(0), F: () => setTextScale(0) }, on);

  const ticks: Tick[] = TICKS.map((t) => ({ at: t * 100, label: `${Math.round(t * 100)}%`, on: t === 1 }));
  const preview = (next: Appearance | null) => {
    setOver(next);
    wear(next ?? useShell.getState().appearance);
  };

  return (
    <Scene id="look" name="Appearance" figure={`${Math.round(value * 100)}%`} caption={textScale > 0 ? 'text size, set by hand' : 'text size, fitted to this window'}>
      <Channel className="lt-st-size">
        <Gutter title="Text size" label={`${Math.round(MIN_SIZE * 100)}% to ${Math.round(MAX_SIZE * 100)}%`}>
          <span className="lt-st-steps">
            <button type="button" className="lt-st-step" onClick={() => step(-0.05)} disabled={value <= MIN_SIZE} aria-label="Smaller text" aria-keyshortcuts="-"><Icon name="text_decrease" /><Key>−</Key></button>
            <button type="button" className="lt-st-step" onClick={() => step(0.05)} disabled={value >= MAX_SIZE} aria-label="Larger text" aria-keyshortcuts="="><Key>+</Key><Icon name="text_increase" /></button>
          </span>
        </Gutter>
        <Line>
          <div className={cx('lt-st-ruler', held && 'lt-st-ruler--held')} role="slider" tabIndex={0} aria-label="Text size" aria-valuemin={MIN_SIZE * 100} aria-valuemax={MAX_SIZE * 100} aria-valuenow={Math.round(value * 100)} aria-valuetext={`${Math.round(value * 100)}%`}
            onPointerDown={hold} onPointerMove={pull} onPointerUp={release} onPointerCancel={release}
            onKeyDown={(e) => { const by = e.key === 'ArrowUp' ? 0.05 : e.key === 'ArrowDown' ? -0.05 : 0; if (by) { e.preventDefault(); step(by); } }}>
            <Tape scale={span} pieces={[{ id: 'size', amount: (value - MIN_SIZE) * 100, color: 'var(--accent)' }]} live={held} style={{ '--tape-h': '4.5rem' } as CSSProperties}>
              <span className="lt-st-grip" style={{ left: `${part * 100}%` }} />
            </Tape>
          </div>
          <Ruler side="below" scale={span} origin={MIN_SIZE * 100} ticks={ticks} />
        </Line>
        <Values>
          <Toggle value={textScale === 0} onChange={(fit) => setTextScale(fit ? 0 : clamp(shown()))} label="Fit the window" hint={`${window.innerWidth.toLocaleString('en-US')} px wide`} />
        </Values>
      </Channel>

      <Ledger className="lt-st-look">
        <section className="lt-st-set" aria-label="Appearance">
          <header className="lt-st-set__head"><h2 className="title">Appearance</h2>{over && over !== appearance && <span className="label">trying {over}</span>}</header>
          <div className="lt-st-options" role="group" aria-label="Appearance" onPointerLeave={() => preview(null)}>
            {APPEARANCES.map((a) => (
              <button key={a.value} type="button" className="lt-st-option" aria-pressed={appearance === a.value}
                onPointerEnter={() => preview(a.value)} onFocus={() => preview(a.value)} onBlur={() => preview(null)} onClick={() => { setAppearance(a.value); setOver(null); }}>
                <span className="lt-st-option__draw">{a.value === 'system' ? <><Mini scheme="light" /><Mini scheme="dark" /></> : <Mini scheme={a.value} />}</span>
                <span className="lt-st-option__name"><Icon name={appearance === a.value ? 'radio_button_checked' : 'radio_button_unchecked'} fill={appearance === a.value} />{a.label}</span>
              </button>
            ))}
          </div>
        </section>
        <section className="lt-st-set" aria-label="Design">
          <header className="lt-st-set__head"><h2 className="title">Design</h2><span className="label">this window uses {NAMES[form]}</span></header>
          <div className="lt-st-options lt-st-options--four" role="group" aria-label="Design">
            {DESIGNS.map((d) => {
              const is = (choice ?? 'auto') === d.value;
              return (
                <button key={d.value} type="button" className="lt-st-option" aria-pressed={is} onClick={() => choose(d.value === 'auto' ? null : d.value)}>
                  <span className="lt-st-option__draw lt-st-option__draw--device">
                    {d.value === 'auto' ? <><Device form="desk" /><Device form="laptop" /><Device form="phone" /></> : <Device form={d.value} />}
                  </span>
                  <span className="lt-st-option__name"><Icon name={is ? 'radio_button_checked' : 'radio_button_unchecked'} fill={is} />{d.label}</span>
                </button>
              );
            })}
          </div>
        </section>
      </Ledger>
    </Scene>
  );
}

/** This design's page in miniature, in one appearance: the spine, a figure, the channel with its tape, rows, the line. */
function Mini({ scheme }: { scheme: 'light' | 'dark' }) {
  return (
    <span className="lt-st-mini" style={{ colorScheme: scheme }} aria-hidden="true">
      <span className="lt-st-mini__spine" />
      <span className="lt-st-mini__head"><span className="lt-st-mini__fig" /></span>
      <span className="lt-st-mini__channel"><span className="lt-st-mini__tape" /></span>
      <span className="lt-st-mini__ledger"><span /><span /><span /></span>
      <span className="lt-st-mini__strip" />
    </span>
  );
}

/** One of the three designs as the window it's made for. */
function Device({ form }: { form: Form }) {
  return (
    <span className={cx('lt-st-device', `lt-st-device--${form}`)} aria-hidden="true">
      <span className="lt-st-device__a" /><span className="lt-st-device__b" /><span className="lt-st-device__c" />
    </span>
  );
}
