import { Popover } from '@ledger/popup';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from '@ledger/view';
import type { Account, Category } from '../../core/index.ts';
import { dollars, percent } from '../../ui/format.ts';
import { cx, Icon, Segmented } from '../../ui/kit.tsx';
import { monthName } from '../month.ts';
import { amountText as show, cellEdit, parseAmount as parse, periodTitle, stepFor, type BudgetModel, type Line, type Period } from './table.ts';

/**
 * The editor for one cell of the budget table, anchored to it. The amount can be typed, or dragged
 * sideways on the tape under it; either way the stage's bar follows before anything is saved. A month's
 * cell can set that month (a budget group's month carries on to the end of its year) or the whole year
 * from then on; a change can be cleared back to what the plan would use without it.
 */
export function CellEditor({ model, line, period, anchor, onDraft, onSave, onClose }: {
  model: BudgetModel;
  line: Line;
  period: Period;
  anchor: HTMLElement;
  /** The line with the amount being typed or dragged, not saved yet; undefined when it's untouched. */
  onDraft: (record: Category | Account | undefined) => void;
  onSave: (record: Category | Account) => void;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<'month' | 'year'>(period.kind);
  const { editing, key, name, value, planned, changed, set, saved, unit, inside, fromEvents, percentOfPay } = cellEdit(model, line, period, scope);

  const [text, setText] = useState(() => show(value));
  const [touched, setTouched] = useState(false);
  const amount = parse(text);
  const input = useRef<HTMLInputElement>(null);

  // Another scope edits another amount.
  useEffect(() => {
    setText(show(value));
    setTouched(false);
    // Only when the scope changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  useEffect(() => {
    onDraft(touched && amount !== undefined ? set(key, amount) : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touched, amount, key]);
  useEffect(() => () => onDraft(undefined), [onDraft]);

  // The cell being edited stays lit while the editor is open.
  useEffect(() => {
    anchor.dataset.editing = '1';
    return () => { delete anchor.dataset.editing; };
  }, [anchor]);

  const type = (next: string) => {
    setText(next);
    setTouched(true);
  };
  const save = () => {
    if (amount === undefined) return;
    onSave(saved(amount));
  };

  const delta = amount === undefined ? 0 : amount - planned;

  return (
    <Popover.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} side="bottom" align="end" sideOffset={8} collisionPadding={16} className="cellpop__at">
          <Popover.Popup className="cellpop" initialFocus={input}>
            <form onSubmit={(e) => { e.preventDefault(); save(); }}>
              <header className="cellpop__head">
                <div className="cellpop__titles">
                  <Popover.Title className="title cellpop__title">{name}</Popover.Title>
                  <Popover.Description className="small muted">{periodTitle(period)}</Popover.Description>
                </div>
                <Popover.Close className="iconbtn" aria-label="Close" type="button"><Icon name="close" /></Popover.Close>
              </header>

              {period.kind === 'month' && (
                <Segmented label="What the amount applies to" value={scope} onChange={setScope}
                  options={[
                    { value: 'month', label: line.kind === 'group' && period.month.month < 12 ? `${monthName(period.month)} on` : `${monthName(period.month)} only` },
                    { value: 'year', label: `From ${period.year} on` },
                  ]} />
              )}

              <label className="cellpop__amount">
                <span className="cellpop__sign figure">$</span>
                <input ref={input} className="cellpop__input figure" type="text" inputMode="decimal" value={text} aria-label={`${name}, ${periodTitle(editing)}, dollars ${unit}`}
                  onChange={(e) => type(e.target.value)} onFocus={(e) => e.target.select()} />
                <span className="label">{unit}</span>
              </label>
              <Tape value={amount ?? 0} step={stepFor(Math.max(planned, value))} onChange={(n) => type(show(n))} />

              <p className={cx('cellpop__delta small num', amount === undefined ? 'neg' : Math.abs(delta) < 0.005 ? 'muted' : undefined)}>
                {amount === undefined ? 'Enter an amount of zero or more.'
                  : Math.abs(delta) < 0.005 ? `The same as the plan's ${dollars(planned)}.`
                  : <><strong>{dollars(Math.abs(delta))} {delta > 0 ? 'more' : 'less'}</strong> than the {dollars(planned)} the plan would use.</>}
              </p>
              {fromEvents >= 0.5 && <p className="tiny muted">Life events add {dollars(fromEvents)} a month on top.</p>}
              {percentOfPay && line.kind === 'account' && <p className="tiny warn">This account is set as {percent(line.account.payPct ?? 0)} of pay, which a yearly amount doesn't replace. Set single months here, or change the percent in Plan.</p>}

              {inside.length > 0 && period.kind === 'year' && !period.monthly && (
                <div className="cellpop__months">
                  <span className="label">Months of {period.year} with their own amount</span>
                  {inside.map((m) => (
                    <div key={m.month.key} className="cellpop__month">
                      <span>{monthName(m.month)}{line.kind === 'group' && m.month.month < 12 ? ' on' : ''}</span>
                      <span className="num">{dollars(m.value)}</span>
                      <button type="button" className="btn btn--small" onClick={() => onSave(set(m.month.key, undefined))}>Clear</button>
                    </div>
                  ))}
                </div>
              )}

              <footer className="cellpop__foot">
                {changed && <button type="button" className="btn btn--small btn--quiet" onClick={() => onSave(set(key, undefined))}>Use the planned {dollars(planned)}</button>}
                <span className="spacer" />
                <button type="button" className="btn btn--small" onClick={onClose}>Cancel</button>
                <button type="submit" className="btn btn--small btn--primary" disabled={amount === undefined}>Save change</button>
              </footer>
            </form>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const TICK = 10; // px between ticks; one px of travel is one step of dollars

/**
 * A measuring tape to drag: sideways to the right raises the amount, to the left lowers it. The tape slides
 * under a fixed needle, so the amount reads like a position. Arrow keys move it too.
 */
function Tape({ value, step, onChange }: { value: number; step: number; onChange: (value: number) => void }) {
  const from = useRef<{ x: number; value: number } | null>(null);
  const [held, setHeld] = useState(false);
  const snap = (n: number) => Math.max(0, Math.round(n / step) * step);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // No such pointer to hold on to (a synthetic press): the drag still works while it stays on the tape.
    }
    from.current = { x: e.clientX, value };
    setHeld(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!from.current) return;
    const next = snap(from.current.value + (e.clientX - from.current.x) * step);
    if (next !== value) onChange(next);
  };
  const up = () => {
    from.current = null;
    setHeld(false);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    onChange(snap(value + by * step * (e.shiftKey ? 50 : 5)));
  };
  // The tape repeats every ten ticks, so it only ever has to move within one repeat.
  const period = TICK * 10;
  const offset = ((value / step) % period) - period;
  return (
    <div className={cx('tape', held && 'tape--held')} role="slider" tabIndex={0} aria-label="Drag sideways to raise or lower the amount"
      aria-valuenow={value} aria-valuemin={0} aria-valuetext={dollars(value)}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={keys}>
      <span className="tape__strip" style={{ transform: `translateX(${offset.toFixed(1)}px)` }} />
      <span className="tape__needle" />
      <span className="tape__hint tiny"><Icon name="swipe" />{dollars(step)} a notch</span>
    </div>
  );
}
