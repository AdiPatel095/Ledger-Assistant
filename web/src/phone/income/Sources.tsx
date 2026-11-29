import { memo, useMemo, type CSSProperties } from '@ledger/view';
import {
  briefOf, describe, grows, PRESET_ORDER, PRESETS, sourceRows, type Preset, type StreamModel,
} from '../../app/income/model.ts';
import { giveOwnSetup } from '../../app/plan/model.ts';
import type { IncomeSource, LedgerData } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { compact, dollars, plural } from '../../ui/format.ts';
import { cx, Icon } from '../../ui/kit.tsx';
import { Deck, Line, SwipeRow } from '../kit.tsx';

/**
 * Every income source of the scenario: what it brings in this year (or its first year, when it starts
 * later), to one scale, what of that is kept, and how it grows. Pressing a row opens the shared editor.
 * Swiping it to the right tries the plan without it (or with it again), and so does the button at its end;
 * nothing is saved until the try is kept. Under the list, the five kinds of source to add.
 */
export const SourcesDeck = memo(function SourcesDeck({ model, saved, onOpen, onAdd, onToggle }: {
  model: StreamModel;
  /** The sources as saved, to tell a try from what's saved. */
  saved: IncomeSource[];
  onOpen: (source: IncomeSource) => void;
  onAdd: (preset?: Preset) => void;
  onToggle: (sourceId: string) => void;
}) {
  const scenario = useLedger((s) => s.data.activeScenario);
  const rows = useMemo(() => sourceRows(model, saved, null), [model, saved]);
  const most = Math.max(1, ...rows.map((row) => row.y.gross));
  const total = model.years[0]!;
  return (
    <Deck title="Sources" detail={rows.length ? `${plural(rows.length, 'source')}${scenario ? ` in ${scenario.name}` : ''}` : undefined} className="ph-srcs">
      {rows.length > 0 && (
        <div className="ph-srcs__list">
          {rows.map(({ r, s, y, note, trying }) => {
            const g = grows(r, model.first);
            return (
              // A row that changes sides (in the plan, out of it) is a new row: the swipe that took it away is done.
              <SwipeRow key={`${s.id}:${s.enabled}`} label={s.enabled ? 'Try without' : 'Try with'} icon={s.enabled ? 'north' : 'south'} onCommit={() => onToggle(s.id)}>
                <div className={cx('ph-src', !s.enabled && 'ph-src--out')} style={{ '--c': r.color } as CSSProperties}>
                  <button type="button" className="ph-src__main" onClick={() => onOpen(s)}>
                    <span className="ph-src__line">
                      <i className="ph-src__swatch" />
                      <span className="ph-src__name truncate">{s.name}</span>
                      <span className="ph-src__value num">{y.gross >= 0.5 ? dollars(y.gross) : '–'}</span>
                    </span>
                    <span className="small muted truncate">{[describe(s), note, trying && 'as a try'].filter(Boolean).join(', ')}</span>
                    <span className="ph-src__bar"><span style={{ width: `${(y.gross / most) * 100}%` }} /></span>
                    {y.gross >= 0.5 && (
                      <span className="ph-src__kept small num">
                        <span>keeps {dollars(y.kept)}{s.isRSU ? ', to savings' : `, ${dollars(y.kept / 12)} a month`}</span>
                        <span className="muted">{g.sub ?? g.head}</span>
                      </span>
                    )}
                  </button>
                  <button type="button" className="ph-iconbtn" onClick={() => onToggle(s.id)} aria-label={s.enabled ? `Try the plan without ${s.name}` : `Try the plan with ${s.name}`}>
                    <Icon name={s.enabled ? 'visibility_off' : 'visibility'} />
                  </button>
                </div>
              </SwipeRow>
            );
          })}
        </div>
      )}
      {rows.length > 0 && (
        <div>
          <Line label={<strong>All of it, in {total.year}</strong>} value={dollars(total.gross)} />
          <Line label="Kept" sub={`${dollars(total.bank / 12)} a month to the bank${total.savings >= 0.5 ? `, ${compact(total.savings)} to savings` : ''}`} value={dollars(total.bank + total.savings)} />
        </div>
      )}
      <div className="ph-srcs__add" role="group" aria-label={rows.length ? 'Add another source' : 'Add a source'}>
        {PRESET_ORDER.map((p) => <button key={p} type="button" className="ph-btn" onClick={() => onAdd(p)}><Icon name={PRESETS[p].icon} />{PRESETS[p].label}</button>)}
      </div>
      {scenario && <p className="small muted">{scenario.plan ? `${scenario.name} has its own setup` : `${scenario.name} follows your real plan`}</p>}
      {scenario && !scenario.plan && (
        <button type="button" className="ph-btn ph-btn--wide" onClick={() => giveOwnSetup(scenario)}><Icon name="content_copy" />Give {scenario.name} its own setup</button>
      )}
    </Deck>
  );
});

/** This year's gross pay as one bar to scale, split into where it goes: taxes, the 401k and HSA, the budget, and what's left. */
export const WhereDeck = memo(function WhereDeck({ data, year }: { data: LedgerData; year: number }) {
  const split = useMemo(() => briefOf(data, year), [data, year]);
  const whole = Math.max(1, split.parts.reduce((n, p) => n + p.value, 0));
  return (
    <Deck title={`Where ${year}'s pay goes`} detail={`${dollars(split.gross)} gross`}>
      <div className="ph-calc__split" aria-hidden="true">
        {split.parts.map((p) => <span key={p.label} className={cx(p.hatch && 'ph-calc__part--hatch')} style={{ '--c': p.color, flexGrow: p.value / whole } as CSSProperties} />)}
      </div>
      <div>
        {split.parts.map((p) => <Line key={p.label} dot={p.color} label={p.label} value={dollars(p.value)} />)}
        {split.left < -0.5 && <Line label="The budget over take-home" value={dollars(-split.left)} tone="neg" />}
      </div>
    </Deck>
  );
});
