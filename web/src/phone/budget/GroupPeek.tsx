import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from '@ledger/view';
import { eventNames, eventsAdded, growsText, periodTitle, type BudgetModel } from '../../app/budget/table.ts';
import { catColor } from '../../app/month.ts';
import { dollars, plural, share } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { useScrub } from '../gestures.ts';
import { AreaKey, Line, Readout, Sheet, SheetBody } from '../kit.tsx';
import type { Stop } from './Amounts.tsx';
import { runScale, stopAt } from './Run.tsx';

/**
 * A budget group through time, in the sheet a press and hold opens: the group's row of the desk's table as
 * a strip of columns (solid where it was spent, lighter where it's budgeted) that the thumb reads across,
 * with what the plan says about the period it's on: what life events add to it and which ones, how the
 * group starts and grows, how much of take-home it takes. The period the thumb leaves is the one the
 * screen then stands on, so "Change amount" changes that one.
 */
export function GroupPeek({ model, stops, at, group, onClose, onEdit, onStop }: {
  model: BudgetModel;
  stops: Stop[];
  /** The stop the screen stands on. */
  at: number;
  /** The group to show; null closes the sheet. */
  group: string | null;
  onClose: () => void;
  onEdit: (id: string) => void;
  onStop: (period: string) => void;
}) {
  const [shown, setShown] = useState(group);
  if (group && group !== shown) setShown(group);
  const [read, setRead] = useState<number | null>(null);
  const last = useRef<number | null>(null);
  const lifted = useRef(false);
  const count = stops.length;
  const { edges, real } = useMemo(() => runScale(model, stops), [model, stops]);
  const scrub = useScrub({
    onRead: ({ fx }) => {
      const i = stopAt(edges, fx);
      if (i === last.current) return;
      last.current = i;
      setRead(i);
    },
    onEnd: () => {
      if (lifted.current && last.current !== null) onStop(stops[last.current].period.id);
      lifted.current = false;
      last.current = null;
      setRead(null);
    },
  });

  const index = model.groups.findIndex((c) => c.id === shown);
  const c = model.groups[index];
  if (!c) return null;
  const i = Math.min(count - 1, read ?? at);
  const stop = stops[i], p = stop.period, f = model.figures[stop.index];
  const values = stops.map((s) => Math.max(0, model.figures[s.index].values[index]));
  // The strip is in today's dollars, like the one on the screen.
  const most = Math.max(1, ...values.map((v, n) => v * real[n]));
  const value = values[i];
  const added = f.actual ? 0 : eventsAdded(model.events, c.id, p);
  const names = added >= 0.5 ? eventNames(model.events, c.id, p) : [];
  const cell = model.rows.find((r) => r.key === c.id)?.cells?.[stop.index];
  const changes = Object.keys(c.overrides ?? {}).length;
  const subs = model.data.children(c.id).length;
  const color = catColor(c.color);

  return (
    <Sheet open={group !== null} onClose={onClose} title={c.name}>
      <SheetBody>
        <Readout value={dollars(value)} caption={`${f.actual ? 'spent' : 'budgeted'} in ${periodTitle(p)}${p.kind === 'year' ? ', a month' : ''}`} />
        <div className="ph-gt" style={{ '--c': color } as CSSProperties} {...scrub}
          onPointerUp={(e: PointerEvent<HTMLElement>) => { lifted.current = true; scrub.onPointerUp(e); }}>
          {values.map((v, n) => (
            <span key={stops[n].period.id} className={cx('ph-gt__col', !model.figures[stops[n].index].actual && 'ph-gt__col--plan', n === i && 'ph-gt__col--at')}
              style={{ left: `${(edges[n] * 100).toFixed(3)}%`, width: `calc(${((edges[n + 1] - edges[n]) * 100).toFixed(3)}% - 1px)`, height: `${Math.max(1.5, ((v * real[n]) / most) * 100).toFixed(2)}%` }} />
          ))}
          <span className="ph-gt__cursor" style={{ left: `${(((edges[i] + edges[i + 1]) / 2) * 100).toFixed(3)}%` }} />
        </div>
        <div>
          {added >= 0.5 && <Line dot={color} label={names.length ? names.join(', ') : 'Life events'} sub={names.length > 1 ? 'life events add' : 'a life event adds'} value={dollars(added)} />}
          {cell?.title && added < 0.5 && <Line label={cell.title} value="" />}
          <Line label="Starts at" sub={growsText(c)} value={dollars(c.monthlyBudget)} />
          {f.takeHome > 0.5 && <Line label="Of take-home" value={share(value / f.takeHome)} />}
          {cell?.changed && <Line label="This amount" value="set by hand" />}
          {changes > 0 && <Line label="Set by hand in all" value={plural(changes, 'amount')} />}
        </div>
        {cell?.editable && (
          <button type="button" className="ph-btn ph-btn--primary ph-btn--wide" onClick={() => onEdit(c.id)}>
            <Icon name="tune" />Change the amount for {periodTitle(p)}
          </button>
        )}
        <AreaKey to="budget" rest={['categories', c.id]} label="Subcategories" detail={subs} onGo={onClose} />
      </SheetBody>
    </Sheet>
  );
}
