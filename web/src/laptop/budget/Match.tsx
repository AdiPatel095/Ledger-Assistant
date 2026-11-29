import { useMemo, useState, type CSSProperties } from '@ledger/view';
import { byOrder, type BudgetModel } from '../../app/budget/table.ts';
import { catColor } from '../../app/month.ts';
import { BudgetMath } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { dollars, plural } from '../../ui/format.ts';
import { cx, Icon, Rolling } from '../../ui/kit.tsx';
import { Axis, Channel, Fact, Gutter, Key, Ledger, Readout, Row, Scene, Tabs, Tape, useKeys, useScene, Values, type Piece } from '../kit.tsx';

/**
 * Budgets matched to what things cost. Two tapes on one scale: what every group costs in an average month,
 * solid, over the budgets as outlines. Ticking a group moves its budget to what it costs, on both the tape
 * and its row; nothing is saved until the ticked ones are applied, from this month on.
 */
export function MatchScene({ model }: { model: BudgetModel }) {
  const data = useLedger((s) => s.current);
  const savePlan = useLedger((s) => s.savePlan);
  const { on } = useScene();
  const [months, setMonths] = useState<'3' | '6' | '12'>('6');
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [hot, setHot] = useState<string | null>(null);
  const today = model.today;
  const suggestions = useMemo(() => BudgetMath.suggestedBudgets(data, Number(months), today).sort((a, b) => byOrder(a.category, b.category)), [data, months, today]);
  const ticked = (id: string, change: number) => !skipped.has(id) && Math.abs(change) >= 1;
  const chosen = suggestions.filter((s) => ticked(s.id, s.change));
  const before = suggestions.reduce((n, s) => n + s.current, 0);
  const after = suggestions.reduce((n, s) => n + (ticked(s.id, s.change) ? s.suggested : s.current), 0);
  const costs = suggestions.reduce((n, s) => n + Math.max(0, s.average), 0);
  const takeHome = data.takeHome(today.monthKey, today.year);
  const most = Math.max(1, ...suggestions.map((s) => Math.max(s.current, s.average, s.suggested))) * 1.04;
  const scale = Math.max(1, costs, before, after, takeHome) * 1.04;
  const toggle = (id: string) => setSkipped((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const apply = () => {
    if (!chosen.length) return;
    savePlan(...chosen.map((s) => BudgetMath.apply(s, today)));
    setSkipped(new Set());
  };
  useKeys({ a: apply, A: apply }, on);

  const cost: Piece[] = suggestions.map((s) => ({ id: s.id, amount: Math.max(0, s.average), color: catColor(s.category.color), label: s.category.name, off: hot != null && hot !== s.id }));
  const budget: Piece[] = suggestions.map((s) => ({ id: s.id, amount: ticked(s.id, s.change) ? s.suggested : s.current, color: catColor(s.category.color), label: s.category.name, kind: 'line', off: hot != null && hot !== s.id }));
  const at = suggestions.find((s) => s.id === hot);

  return (
    <Scene id="match" name="Match budgets" className="lt-bm" tone={after > before + 0.5 ? 'warn' : after < before - 0.5 ? 'pos' : undefined}
      figure={<Rolling value={after} format={dollars} />}
      caption={chosen.length ? `a month with ${plural(chosen.length, 'budget')} moved to what ${chosen.length === 1 ? 'it costs' : 'they cost'}` : 'a month, with the budgets as they are'}
      aside={(
        <>
          <div className="lt-facts">
            <Fact label="Budget a month now"><strong>{dollars(before)}</strong></Fact>
            <Fact label="Take-home"><strong>{dollars(takeHome)}</strong></Fact>
          </div>
          <Tabs label="Months to average" value={months} onChange={setMonths} options={[{ value: '3', label: '3 months' }, { value: '6', label: '6 months' }, { value: '12', label: '12 months' }]} />
          <button type="button" className="btn btn--small btn--primary" disabled={chosen.length === 0} onClick={apply} aria-keyshortcuts="A">
            {chosen.length ? `Apply ${plural(chosen.length, 'budget')}` : 'Nothing to apply'}<Key>A</Key>
          </button>
        </>
      )}>
      <Channel>
        <Gutter title="Costs" label={`a month, over ${months} months`} />
        <Tape scale={scale} pieces={cost} labels="name" onHot={setHot} onPick={toggle} style={{ '--tape-h': '3.75rem' } as CSSProperties} />
        <Values figure={dollars(costs)} />

        <Gutter title="Budget" label={chosen.length ? `with ${plural(chosen.length, 'budget')} moved` : 'as it is'} />
        <Tape className="lt-bg-tape" scale={scale} pieces={budget} limit={takeHome > 0.5 ? takeHome : undefined} labels="name" onHot={setHot} onPick={toggle} style={{ '--tape-h': '3.75rem' } as CSSProperties} />
        <Values figure={dollars(after)} tone={takeHome > 0.5 && after > takeHome + 0.5 ? 'neg' : undefined} note={after !== before ? `was ${dollars(before)}` : undefined} />

        <span /><Axis scale={scale} /><span />
      </Channel>

      <Ledger spread>
        <Row head name="Budget group" values={<><span>Costs</span><span>Budget</span></>}><Axis scale={most} /></Row>
        {suggestions.map((s) => {
          const same = Math.abs(s.change) < 1, is = ticked(s.id, s.change);
          return (
            <Row key={s.id} className={cx('lt-bm-row', same && 'lt-bm-row--same')} dot={catColor(s.category.color)} hot={hot === s.id} onHot={(isHot) => setHot(isHot ? s.id : null)}
              onClick={same ? undefined : () => toggle(s.id)} pressed={same ? undefined : is}
              name={<><Icon name={same ? 'check' : is ? 'check_box' : 'check_box_outline_blank'} fill={is} className="lt-bm-tick" />{s.category.name}</>}
              values={(
                <>
                  <span className="num">{dollars(s.average)}</span>
                  <span className="lt-bm-budget num">
                    <strong>{dollars(is ? s.suggested : s.current)}</strong>
                    <span className={cx('tiny', is ? (s.change > 0 ? 'warn' : 'pos') : 'muted')}>{same ? 'no change' : is ? `was ${dollars(s.current)}` : `could be ${dollars(s.suggested)}`}</span>
                  </span>
                </>
              )}>
              <Tape scale={most} pieces={[{ id: s.id, amount: Math.max(0, s.average), color: catColor(s.category.color) }]} limit={is ? s.suggested : s.current} target
                style={{ '--tape-h': '1.625rem' } as CSSProperties} />
            </Row>
          );
        })}
        {suggestions.length === 0 && <p className="empty lt-bg-empty">No budget groups yet.</p>}
      </Ledger>

      <Readout show={on && !!at}>
        {at && (
          <>
            <span className="lt-readout__line"><span className="lt-swatch" style={{ '--c': catColor(at.category.color) } as CSSProperties} /><strong>{at.category.name}</strong><span className="num">{dollars(at.average)}</span></span>
            <span className="tiny num">a month over {plural(at.months, 'month')}; budget {dollars(at.current)}</span>
          </>
        )}
      </Readout>
    </Scene>
  );
}
