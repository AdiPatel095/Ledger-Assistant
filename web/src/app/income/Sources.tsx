import type { CSSProperties } from '@ledger/view';
import type { IncomeSource } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Panel } from '../../ui/kit.tsx';
import { giveOwnSetup } from '../plan/model.ts';
import { describe, grows, PRESET_ORDER, PRESETS, sourceRows, type Preset, type StreamModel } from './model.ts';

const pct = (n: number): string => `${(Math.max(0, Math.min(1, n)) * 100).toFixed(2)}%`;

/**
 * Every income source of the scenario: what it brings in, what of that is kept, how it grows, and the
 * years it runs on the same years as the stream above. The amounts are this year's, or the year the
 * pointer is on in the stream. Under the list, a way to add each kind of source, and whose setup the scenario uses.
 */
export function Sources({ model, saved, at, hot, onHot, onOpen, onAdd, onToggle }: {
  model: StreamModel;
  /** The sources as saved, to tell a try from what's saved. */
  saved: IncomeSource[];
  /** The year the pointer is on in the stream, as an index. */
  at: number | null;
  hot: string | null;
  onHot: (id: string | null) => void;
  onOpen: (source: IncomeSource) => void;
  onAdd: (preset?: Preset) => void;
  /** Tries a source out of the plan, or back in it. */
  onToggle: (sourceId: string) => void;
}) {
  const scenario = useLedger((s) => s.data.activeScenario);
  const N = model.years.length, first = model.first;
  const i = at ?? 0;
  const rows = sourceRows(model, saved, at);
  const most = Math.max(1, ...rows.map((row) => row.y.gross));
  const total = model.years[i]!;
  return (
    <Panel title="Income sources" scroll className="inc-srcs"
      detail={rows.length ? `${plural(rows.length, 'source')}${scenario ? ` in ${scenario.name}` : ''}` : undefined}
      action={<button type="button" className="btn btn--small btn--primary" onClick={() => onAdd()}><Icon name="add" />Add a source</button>}>
      {rows.length === 0 ? (
        <p className="empty">No income in this plan yet. Add a salary, your partner's pay, a side income or an RSU grant below.</p>
      ) : (
        <div className="inc-list">
          <div className="inc-list__head label" aria-hidden="true">
            <span>Source</span><span>In {first + i}</span><span>Kept</span><span>How it grows</span><span>{first} to {first + N - 1}</span>
          </div>
          {rows.map(({ r, s, y, note, trying }) => {
            const g = grows(r, first);
            return (
              <div key={s.id} className={cx('inc-src', hot === s.id && 'inc-src--hot', !s.enabled && 'inc-src--out', trying && 'inc-src--trying')} style={{ '--c': r.color } as CSSProperties}
                onPointerEnter={() => onHot(s.id)} onPointerLeave={() => onHot(null)}>
                <button type="button" className="inc-src__main" title={`Edit ${s.name}`} onClick={() => onOpen(s)} onFocus={() => onHot(s.id)} onBlur={() => onHot(null)}>
                  <span className="inc-src__name">
                    <span className="inc-src__swatch inc-hatch" />
                    <span className="inc-src__names">
                      <span className="inc-src__title truncate">{s.name}</span>
                      <span className="tiny muted truncate">{describe(s)}</span>
                    </span>
                  </span>
                  <span className="inc-src__cell">
                    <span className="inc-src__figure num">{y.gross >= 0.5 ? dollars(y.gross) : '–'}</span>
                    <span className="inc-src__bar"><span className="inc-hatch" style={{ width: pct(y.gross / most) }} /></span>
                    {note && <span className="tiny muted truncate">{note}</span>}
                  </span>
                  <span className="inc-src__cell">
                    <span className="inc-src__figure num">{y.gross >= 0.5 ? dollars(y.kept) : '–'}</span>
                    {y.gross >= 0.5 && <span className="tiny muted truncate">{s.isRSU ? 'to savings, after tax' : `${dollars(y.kept / 12)} a month`}</span>}
                  </span>
                  <span className="inc-src__cell inc-src__grows">
                    <span className="num">{g.head}</span>
                    {g.sub && <span className="tiny muted num truncate">{g.sub}</span>}
                  </span>
                  <span className="inc-src__span" aria-hidden="true">
                    {r.from >= 0 && <span className="inc-src__run inc-hatch" style={{ left: pct(r.from / N), width: pct((r.to - r.from + 1) / N) }} />}
                    {at !== null && <span className="inc-src__at" style={{ left: pct((at + 0.5) / N) }} />}
                  </span>
                </button>
                <button type="button" className="btn btn--small inc-src__try" onClick={() => onToggle(s.id)}
                  title={s.enabled ? `See the plan without ${s.name}. Nothing is saved until you keep it.` : `See the plan with ${s.name}. Nothing is saved until you keep it.`}>
                  {s.enabled ? 'Try without' : 'Try with'}
                </button>
              </div>
            );
          })}
          <div className="inc-list__total">
            <span>All of it, in {total.year}</span>
            <span className="num">{dollars(total.gross)}</span>
            <span className="num">{dollars(total.bank + total.savings)}<span className="inc-list__kept"> kept</span></span>
            <span className="inc-list__where small muted">{dollars(total.bank / 12)} a month to the bank{total.savings >= 0.5 ? `, ${compact(total.savings)} to savings` : ''}</span>
          </div>
        </div>
      )}

      <div className="inc-add">
        <div className="inc-add__head">
          <h3 className="title">{rows.length ? 'Add another source' : 'Add a source'}</h3>
        </div>
        <div className="inc-add__tiles">
          {PRESET_ORDER.map((p) => (
            <button key={p} type="button" className="inc-tile" onClick={() => onAdd(p)}>
              <span className="inc-tile__plate"><Icon name={PRESETS[p].icon} />{PRESETS[p].label}</span>
            </button>
          ))}
        </div>
      </div>
      {scenario && (
        <div className={cx('inc-setup small', !scenario.plan && 'inc-setup--real')}>
          <p><strong>{scenario.plan ? `${scenario.name} has its own setup.` : `${scenario.name} follows your real plan.`}</strong></p>
          {!scenario.plan && <div><button type="button" className="btn btn--small" onClick={() => giveOwnSetup(scenario)}><Icon name="content_copy" />Give {scenario.name} its own setup</button></div>}
        </div>
      )}
    </Panel>
  );
}
