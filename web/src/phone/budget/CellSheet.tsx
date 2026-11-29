import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from '@ledger/view';
import { amountText, cellEdit, parseAmount, periodTitle, stepFor, type BudgetModel, type Line as TableLine, type Period } from '../../app/budget/table.ts';
import { monthName } from '../../app/month.ts';
import type { Account, Category } from '../../core/index.ts';
import { dollars, percent } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { still } from '../gestures.ts';
import { Line, Seg, Sheet, SheetBody } from '../kit.tsx';

/**
 * Changing one amount of the budget, as a sheet: the desk's cell editor (the same rules, from the budget's
 * model) in the hand. The amount is dragged on the tape or typed; the pour above the sheet and the head's
 * figure follow before anything is saved. A month's amount can be for that month (a budget group's month
 * carries on to the end of its year) or for the whole year from then on, and a change can be cleared.
 */
export function CellSheet({ model, line, period, note, onDraft, onSave, onClose }: {
  model: BudgetModel;
  /** The line and the period being changed; undefined closes the sheet. */
  line: TableLine | undefined;
  period: Period | undefined;
  /** What the table says about the cell ("Carried on from March"). */
  note?: string;
  /** The line with the amount being dragged or typed, not saved yet; undefined when it's untouched. */
  onDraft: (record: Category | Account | undefined) => void;
  onSave: (record: Category | Account) => void;
  onClose: () => void;
}) {
  // Keeps showing what was being changed while the sheet leaves.
  const [shown, setShown] = useState<{ line: TableLine; period: Period; note?: string } | null>(null);
  const open = !!line && !!period;
  if (line && period && (shown?.line !== line || shown.period !== period)) setShown({ line, period, note });
  if (!shown) return null;
  const id = shown.line.kind === 'group' ? shown.line.category.id : shown.line.account.id;
  return (
    <Sheet open={open} onClose={onClose} className="ph-cell" title={shown.line.kind === 'group' ? shown.line.category.name : shown.line.account.name} detail={periodTitle(shown.period)}>
      <Editor key={`${id}/${shown.period.id}`} model={model} line={shown.line} period={shown.period} note={shown.note} live={open} onDraft={onDraft} onSave={onSave} onClose={onClose} />
    </Sheet>
  );
}

function Editor({ model, line, period, note, live, onDraft, onSave, onClose }: {
  model: BudgetModel;
  line: TableLine;
  period: Period;
  note?: string;
  live: boolean;
  onDraft: (record: Category | Account | undefined) => void;
  onSave: (record: Category | Account) => void;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<'month' | 'year'>(period.kind);
  const cell = cellEdit(model, line, period, scope);
  const [text, setText] = useState(() => amountText(cell.value));
  const [touched, setTouched] = useState(false);
  const [held, setHeld] = useState(false);
  const amount = parseAmount(text);

  // Another scope edits another amount.
  useEffect(() => {
    setText(amountText(cell.value));
    setTouched(false);
    // Only when the scope changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  useEffect(() => {
    if (live) onDraft(touched && amount !== undefined ? cell.set(cell.key, amount) : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touched, amount, cell.key, live]);

  const type = (next: string) => {
    setText(next);
    setTouched(true);
  };
  const delta = amount === undefined ? 0 : amount - cell.planned;
  const month = period.kind === 'month' ? period.month : undefined;

  return (
    <SheetBody>
      {month && (
        <Seg label="What the amount applies to" value={scope} onChange={setScope}
          options={[
            { value: 'month', label: line.kind === 'group' && month.month < 12 ? `${monthName(month)} on` : `${monthName(month)} only` },
            { value: 'year', label: `From ${period.year} on` },
          ]} />
      )}
      <label className="ph-cell__amount" data-held={held ? '' : undefined}>
        <span className="ph-cell__sign figure">$</span>
        <input className="ph-cell__input figure" type="text" inputMode="decimal" value={text} aria-label={`${cell.name}, ${periodTitle(cell.editing)}, dollars ${cell.unit}`}
          onChange={(e) => type(e.target.value)} onFocus={(e) => e.target.select()} />
        <span className="label">{cell.unit}</span>
      </label>
      <Tape value={amount ?? 0} step={stepFor(Math.max(cell.planned, cell.value))} onChange={(n) => type(amountText(n))} onHeld={setHeld} />
      <p className={cx('ph-cell__delta small num', amount === undefined ? 'neg' : Math.abs(delta) < 0.005 ? 'muted' : undefined)}>
        {amount === undefined ? 'Enter an amount of zero or more.'
          : Math.abs(delta) < 0.005 ? `The same as the plan's ${dollars(cell.planned)}.`
          : <><strong>{dollars(Math.abs(delta))} {delta > 0 ? 'more' : 'less'}</strong> than the {dollars(cell.planned)} the plan would use.</>}
      </p>
      {(cell.fromEvents >= 0.5 || note || cell.inside.length > 0) && (
        <div>
          {cell.fromEvents >= 0.5 && <Line label="Life events add" sub="on top of this amount" value={`${dollars(cell.fromEvents)} a month`} />}
          {note && cell.fromEvents < 0.5 && <Line label={note} value="" />}
          {cell.editing.kind === 'year' && !cell.editing.monthly && cell.inside.map((m) => (
            <div key={m.month.key} className="ph-line">
              <span className="ph-line__label">
                <span className="truncate">{monthName(m.month)}{line.kind === 'group' && m.month.month < 12 ? ' on' : ''}</span>
                <span className="ph-line__sub tiny muted">its own amount</span>
              </span>
              <span className="ph-line__value num">{dollars(m.value)}</span>
              <button type="button" className="ph-btn" onClick={() => onSave(cell.set(m.month.key, undefined))}>Clear</button>
            </div>
          ))}
        </div>
      )}
      {cell.percentOfPay && line.kind === 'account' && <p className="small warn">Set as {percent(line.account.payPct ?? 0)} of pay, which a yearly amount doesn't replace.</p>}
      <div className="ph-bud__foot">
        {cell.changed && <button type="button" className="ph-btn ph-btn--wide" onClick={() => onSave(cell.set(cell.key, undefined))}>Use the planned {dollars(cell.planned)}</button>}
        <div className="ph-bud__actions">
          <button type="button" className="ph-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="ph-btn ph-btn--primary" disabled={amount === undefined} onClick={() => { if (amount !== undefined) onSave(cell.saved(amount)); }}>Save change</button>
        </div>
      </div>
    </SheetBody>
  );
}

/** How long the tape keeps moving after a flick, as a time constant in ms. */
const COAST = 150;

/**
 * A measuring tape under the thumb: dragged to the right it raises the amount, to the left it lowers it,
 * one notch a pixel, sliding under a fixed needle. Let go while it's moving and it carries on a little
 * before it comes to rest.
 */
function Tape({ value, step, onChange, onHeld }: { value: number; step: number; onChange: (value: number) => void; onHeld: (held: boolean) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; from: number; last: number; t: number; v: number } | null>(null);
  const coast = useRef(0);
  const now = useRef(value);
  now.current = value;
  const snap = (n: number) => Math.max(0, Math.round(n / step) * step);

  // The sheet follows a thumb that drags its content down; a thumb on the tape is moving the amount.
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const keep = (e: TouchEvent) => e.stopPropagation();
    node.addEventListener('touchstart', keep, { passive: true });
    return () => {
      node.removeEventListener('touchstart', keep);
      cancelAnimationFrame(coast.current);
    };
  }, []);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    cancelAnimationFrame(coast.current);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // No such pointer to hold on to: the drag still works while it stays on the tape.
    }
    drag.current = { id: e.pointerId, x: e.clientX, from: now.current, last: e.clientX, t: e.timeStamp, v: 0 };
    onHeld(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const dt = e.timeStamp - d.t;
    if (dt > 0) d.v = 0.55 * d.v + 0.45 * ((e.clientX - d.last) / dt);
    d.last = e.clientX;
    d.t = e.timeStamp;
    const next = snap(d.from + (e.clientX - d.x) * step);
    if (next !== now.current) onChange(next);
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    onHeld(false);
    if (!d || still() || e.timeStamp - d.t > 90 || Math.abs(d.v) < 0.25) return;
    let v = Math.max(-3, Math.min(3, d.v)), at = now.current / step, last = performance.now();
    const run = (t: number) => {
      const dt = Math.min(34, t - last);
      last = t;
      at = Math.max(0, at + v * dt);
      v *= Math.exp(-dt / COAST);
      const next = snap(at * step);
      if (next !== now.current) onChange(next);
      if (Math.abs(v) > 0.03 && at > 0) coast.current = requestAnimationFrame(run);
    };
    coast.current = requestAnimationFrame(run);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    onChange(snap(value + by * step * (e.shiftKey ? 50 : 5)));
  };
  // The tape repeats every ten notches, so it only ever has to move within one repeat.
  const offset = ((value / step) % 100) - 100;
  return (
    <div ref={el} className="ph-tape" role="slider" tabIndex={0} aria-label="Amount" aria-valuenow={value} aria-valuemin={0} aria-valuetext={dollars(value)}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={keys}>
      <span className="ph-tape__strip" style={{ transform: `translateX(${offset.toFixed(1)}px)` }} />
      <span className="ph-tape__needle" />
      <span className="ph-tape__step num">{dollars(step)} a notch</span>
    </div>
  );
}
