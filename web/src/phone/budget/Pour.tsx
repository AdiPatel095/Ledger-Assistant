import type { CSSProperties } from '@ledger/view';
import type { StageColumn, StagePart } from '../../app/budget/table.ts';
import { dollars } from '../../ui/format.ts';
import { cx } from '../../ui/kit.tsx';
import { Press, Rail } from '../kit.tsx';

/** A part of the period's total, as a row of the pour. */
export interface PourRow extends StagePart {
  /** A budget group (the others are what has no group, and contributions from the bank). */
  group: boolean;
  /** Its amount can be changed for this period. */
  editable: boolean;
  /** An amount is set by hand for this period. */
  changed: boolean;
  /** How much of the amount life events add, and which ones. */
  added: number;
  note?: string;
}

/**
 * A period's take-home poured down the screen. It comes in at the top as one bar, as wide as the take-home;
 * each budget group takes its share out of it, in the table's order, and what's left carries on down to the
 * next. So the colored steps run from the top left to the bottom right, the stream beside them narrows, and
 * the last row is what the head says: what isn't budgeted, hatched, or how far past take-home the budget
 * runs, in red. The line down the right is take-home.
 *
 * It arrives by falling: the stream drops from row to row and each group fills its share as it lands. When
 * an amount changes, the steps below it are pushed along. Groups with nothing in the period wait in a row
 * under it.
 */
export function Pour({ column, rows: every, editing, onEdit, onPeek }: {
  column: StageColumn;
  rows: PourRow[];
  /** The row whose amount is being changed. */
  editing: string | null;
  onEdit: (id: string) => void;
  onPeek: (id: string) => void;
}) {
  // A group with nothing in this period takes nothing out of the stream: it waits under the pour, to be given an amount.
  const rows = every.filter((r) => r.value >= 0.5), none = every.filter((r) => r.group && r.value < 0.5);
  const total = rows.reduce((n, r) => n + r.value, 0);
  const widest = Math.max(column.takeHome, total, 1);
  const take = column.takeHome / widest;
  const free = column.takeHome - total;
  const measured = column.takeHome > 0.5;
  let acc = 0;
  const placed = rows.map((r, i) => {
    const from = acc / widest;
    acc += r.value;
    return { r, from, to: acc / widest, i: i + 1 };
  });
  const lane = (from: number, to: number, i: number, color?: string) => ({ '--from': from.toFixed(5), '--to': to.toFixed(5), '--take': take.toFixed(5), '--i': i, '--c': color }) as CSSProperties;

  return (
    <div className="ph-pour">
      {measured && (
        <div className="ph-pour__row ph-pour__row--source" style={lane(0, 0, 0)}>
          <Text name="Take-home" amount={dollars(column.takeHome)} />
          <span className="ph-pour__lane"><span className="ph-pour__stream" /></span>
        </div>
      )}
      {placed.map(({ r, from, to, i }) => {
        const body = (
          <>
            <Text name={r.name} amount={dollars(r.value)} changed={r.changed} note={r.note} />
            <span className="ph-pour__lane">
              {measured && <span className="ph-pour__stream" />}
              <span className="ph-pour__bite" />
              {r.added >= 0.5 && <span className="ph-pour__events" style={{ '--from': (to - r.added / widest).toFixed(5) } as CSSProperties} />}
              {measured && to > take + 0.0005 && <span className="ph-pour__over" style={{ '--from': Math.max(from, take).toFixed(5) } as CSSProperties} />}
            </span>
          </>
        );
        const className = cx('ph-pour__row', editing === r.id && 'ph-pour__row--editing', !!editing && editing !== r.id && 'ph-pour__row--quiet');
        // The slot is the row's place in the pour, so the screen can bring it into view.
        return (
          <div key={r.id} className="ph-pour__slot" data-row={r.id}>
            {r.group
              ? <Press className={className} style={lane(from, to, i, r.color)} onTap={() => onEdit(r.id)} onHold={() => onPeek(r.id)}
                  label={`${r.name}, ${dollars(r.value)}${r.note ? `; ${r.note}` : ''}`}>{body}</Press>
              : <div className={className} style={lane(from, to, i, r.color)}>{body}</div>}
          </div>
        );
      })}
      {measured && (
        <div className={cx('ph-pour__row ph-pour__row--end', free < -0.5 && 'ph-pour__row--short')} style={lane(Math.min(total, column.takeHome) / widest, free < -0.5 ? 1 : take, rows.length + 1)}>
          <Text name={free < -0.5 ? 'Over take-home' : column.actual ? 'Not spent' : 'Not budgeted'} amount={dollars(Math.abs(free))} tone={free < -0.5 ? 'neg' : undefined} />
          <span className="ph-pour__lane"><span className="ph-pour__rest" /></span>
        </div>
      )}
      {none.length > 0 && (
        <div className="ph-pour__none">
          <span className="label">{column.actual ? 'Nothing spent' : 'No amount'} in {column.title}</span>
          <Rail label="Groups with no amount">
            {none.map((r) => (
              <Press key={r.id} className={cx('ph-chip', editing === r.id && 'ph-pour__chip--editing')} onTap={() => onEdit(r.id)} onHold={() => onPeek(r.id)}>
                <i className="ph-pour__dot" style={{ background: r.color }} />{r.name}{r.changed && <i className="ph-pour__set" />}
              </Press>
            ))}
          </Rail>
        </div>
      )}
      <div className="legend ph-pour__legend" aria-hidden="true">
        <span className="legend__item"><span className="ph-pour__key ph-pour__key--stream" />Take-home left</span>
        <span className="legend__item"><span className="ph-pour__key ph-pour__key--rest" />{column.actual ? 'Not spent' : 'Not budgeted'}</span>
        {rows.some((r) => r.added >= 0.5) && <span className="legend__item"><span className="ph-pour__key ph-pour__key--events" />Life events</span>}
        {rows.some((r) => r.changed) && <span className="legend__item"><span className="ph-pour__set" />Set by hand</span>}
      </div>
    </div>
  );
}

function Text({ name, amount, changed, note, tone }: { name: string; amount: string; changed?: boolean; note?: string; tone?: 'neg' }) {
  return (
    <span className="ph-pour__text">
      <span className="ph-pour__name truncate">{name}</span>
      <span className={cx('ph-pour__amount figure num', tone)}>{amount}{changed && <i className="ph-pour__set" />}</span>
      {note && <span className="ph-pour__note truncate">{note}</span>}
    </span>
  );
}
